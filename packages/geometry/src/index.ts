/**
 * @cad-studio/geometry
 * Clean-room deterministic 2D/3D engineering geometry, extraction, diffing, and parametric GLB builder.
 * Zero GPL code. All spatial math, topological checks, and mesh construction are deterministic.
 */

import type {
  AnalysisTask,
  BusinessObject,
  CadCorrectionRecord,
  CadEntity,
  CadPoint2D,
  Drawing,
  DrawingDiffItem,
  ExtractionCategory,
  ExtractionRule,
  ExtractionTemplate,
  QualityIssueItem,
  SourceReference,
} from '@cad-studio/contracts';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';

// --- 1. Basic 2D Deterministic Geometry & Measurement ---

export function distance2D(a: CadPoint2D, b: CadPoint2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function polygonArea2D(points: CadPoint2D[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const cur = points[i];
    const nxt = points[(i + 1) % points.length];
    sum += cur.x * nxt.y - nxt.x * cur.y;
  }
  return Math.abs(sum) * 0.5;
}

export function polylineLength2D(points: CadPoint2D[], closed = false): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    total += distance2D(points[i], points[i + 1]);
  }
  if (closed && points.length > 2) {
    total += distance2D(points[points.length - 1], points[0]);
  }
  return total;
}

export function angleBetweenThreePointsDeg(a: CadPoint2D, vertex: CadPoint2D, c: CadPoint2D): number {
  const ux = a.x - vertex.x;
  const uy = a.y - vertex.y;
  const vx = c.x - vertex.x;
  const vy = c.y - vertex.y;
  const denom = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  if (denom < 1e-12) return 0;
  const cosVal = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / denom));
  return (Math.acos(cosVal) * 180) / Math.PI;
}

export function pointInPolygon2D(pt: CadPoint2D, poly: CadPoint2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function snapPointToEntities(
  cursor: CadPoint2D,
  entities: CadEntity[],
  snapRadiusRaw: number
): { point: CadPoint2D; snapped: boolean; handle?: string } {
  let bestDist = snapRadiusRaw;
  let bestPt = cursor;
  let bestHandle: string | undefined;

  for (const e of entities) {
    if (!e.visible) continue;
    const candidates: CadPoint2D[] = [e.position];
    if (e.vertices?.length) {
      candidates.push(...e.vertices);
    } else {
      candidates.push(
        { x: e.bbox.minX, y: e.bbox.minY },
        { x: e.bbox.maxX, y: e.bbox.minY },
        { x: e.bbox.maxX, y: e.bbox.maxY },
        { x: e.bbox.minX, y: e.bbox.maxY }
      );
    }
    for (const c of candidates) {
      const d = distance2D(cursor, c);
      if (d <= bestDist) {
        bestDist = d;
        bestPt = { x: c.x, y: c.y };
        bestHandle = e.handle;
      }
    }
  }
  return { point: bestPt, snapped: bestHandle !== undefined, handle: bestHandle };
}

// --- 2. Deterministic Rule-Based Extraction Engine (M04) ---

function matchesLayerPattern(layerName: string, pattern: string): boolean {
  const p = pattern.trim();
  if (!p || p === '*' || p === '全部') return true;
  const parts = p.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const target = layerName.toUpperCase();
  return parts.some((tok) => (tok.endsWith('*') ? target.startsWith(tok.slice(0, -1)) : target === tok || target.includes(tok)));
}

function inferLevelFromFileName(fileName: string): string {
  if (/二层|2F|F02|f2/i.test(fileName)) return 'F02';
  if (/三层|3F|F03|f3/i.test(fileName)) return 'F03';
  return 'F01';
}

function classifyDeviceDisplayName(blockName: string, attrs: Record<string, string>): string {
  if (attrs.DEV_TYPE) return attrs.DEV_TYPE.includes('机') ? attrs.DEV_TYPE : attrs.DEV_TYPE;
  const u = blockName.toUpperCase();
  if (u.includes('BULLET')) return '枪式摄像机';
  if (u.includes('DOME')) return '球式摄像机';
  if (u.includes('CAM') || u.includes('CCTV')) return '监控摄像机';
  if (u.includes('FIRE')) return '室内消火栓';
  if (u.includes('ACCESS') || u.includes('ACS')) return '门禁读卡器';
  if (u.includes('DOOR')) return '单扇门';
  return blockName || '工程设备图块';
}

export function extractBusinessObjectsFromDrawing(
  drawing: Drawing,
  projectId: string,
  template: ExtractionTemplate,
  overrideCategory?: ExtractionCategory,
  customRuleOverrides?: Partial<ExtractionRule>
): BusinessObject[] {
  const scaleToM = drawing.coordinateSystem.unitToMeterScale || 0.001;
  const level = inferLevelFromFileName(drawing.fileName);
  const now = new Date().toISOString();
  const baseRule =
    template.rules.find((r) => !overrideCategory || r.targetCategory === overrideCategory) ??
    ({
      id: 'R-AUTO',
      version: '1.0',
      name: template.name,
      targetCategory: overrideCategory ?? 'device',
      layerPattern: '*',
      entityTypes: ['INSERT'],
      blockPattern: '',
      labelRadiusM: 2.0,
      endpointToleranceM: 0.2,
      enabled: true,
    } satisfies ExtractionRule);

  const rule: ExtractionRule = {
    ...baseRule,
    ...(overrideCategory ? { targetCategory: overrideCategory } : {}),
    ...customRuleOverrides,
  };
  const category = rule.targetCategory;
  const ruleVer = `${template.id}@${rule.version}`;

  const textEntities = drawing.entities.filter(
    (e) => (e.type === 'TEXT' || e.type === 'MTEXT') && e.text && e.text.trim().length > 0
  );

  const results: BusinessObject[] = [];

  if (category === 'device') {
    const blockUpper = rule.blockPattern.trim().toUpperCase();
    const candidates = drawing.blockInstances.filter(
      (bi) =>
        matchesLayerPattern(bi.layer, rule.layerPattern) &&
        (!blockUpper || bi.blockName.toUpperCase().includes(blockUpper)) &&
        !bi.blockName.toUpperCase().startsWith('DOOR')
    );

    const codePattern = /^[A-Z]{2,8}[-_]\d{2,5}$/i;
    for (const bi of candidates) {
      const posM = {
        x: Number((bi.insertionPoint.x * scaleToM).toFixed(3)),
        y: Number((bi.insertionPoint.y * scaleToM).toFixed(3)),
      };

      // Find nearest code-like text entity within labelRadiusM
      let nearestText: CadEntity | undefined;
      let nearestDistM = Infinity;
      for (const te of textEntities) {
        if (te.layer === 'A-TABLE') continue;
        const txt = te.text!.trim();
        const distM = distance2D(bi.insertionPoint, te.position) * scaleToM;
        if (distM <= rule.labelRadiusM) {
          const scoreDist = codePattern.test(txt) ? distM : distM + 100;
          if (scoreDist < nearestDistM) {
            nearestDistM = scoreDist;
            nearestText = te;
          }
        }
      }

      const realDistM = nearestText ? Number((distance2D(bi.insertionPoint, nearestText.position) * scaleToM).toFixed(3)) : undefined;
      const code = nearestText?.text?.trim() || bi.attributes.TAG || bi.attributes.CODE || '';
      const sources: SourceReference[] = [
        {
          resourceId: drawing.resourceId,
          resourceVersionId: drawing.resourceVersionId,
          fileName: drawing.fileName,
          sourceKind: 'cad_block',
          sourceObjectId: bi.entityId,
          rawHandle: bi.handle,
          layerOrGroup: bi.layer,
          relationRole: 'primary',
          confidence: 'deterministic',
        },
      ];
      if (nearestText) {
        sources.push({
          resourceId: drawing.resourceId,
          resourceVersionId: drawing.resourceVersionId,
          fileName: drawing.fileName,
          sourceKind: 'cad_text',
          sourceObjectId: nearestText.id,
          rawHandle: nearestText.handle,
          layerOrGroup: nearestText.layer,
          relationRole: 'label_evidence',
          distanceM: realDistM,
          confidence: 'rule_candidate',
        });
      }

      const issues: string[] = [];
      if (!code) issues.push('缺少邻近编号');

      results.push({
        id: `DEV-${drawing.resourceVersionId}-${bi.handle}`,
        projectId,
        resourceVersionId: drawing.resourceVersionId,
        templateId: template.id,
        ruleVersion: ruleVer,
        category: 'device',
        code,
        name: classifyDeviceDisplayName(bi.blockName, bi.attributes),
        layer: bi.layer,
        level,
        positionLocal: posM,
        attributes: {
          code,
          name: classifyDeviceDisplayName(bi.blockName, bi.attributes),
          layer: bi.layer,
          level,
          x_m: posM.x,
          y_m: posM.y,
          blockName: bi.blockName,
          rotationDeg: Number((bi.rotationDeg ?? 0).toFixed(1)),
          evidence: nearestText ? `文字 ${nearestText.handle} (${realDistM}m)` : bi.attributes.TAG ? `块属性 TAG` : '无匹配编号',
          ...bi.attributes,
        },
        reviewState: 'pending',
        issues,
        sources,
        updatedAt: now,
      });
    }

    // Deterministic duplicate code detection
    const codeCounts = new Map<string, number>();
    for (const r of results) {
      if (r.code) codeCounts.set(r.code, (codeCounts.get(r.code) ?? 0) + 1);
    }
    for (const r of results) {
      if (r.code && (codeCounts.get(r.code) ?? 0) > 1 && !r.issues.includes('编号重复')) {
        r.issues.push('编号重复');
      }
    }
  } else if (category === 'space') {
    const roomPolys = drawing.entities.filter(
      (e) =>
        (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') &&
        (e.vertices?.length ?? 0) >= 3 &&
        matchesLayerPattern(e.layer, rule.layerPattern === '*' ? 'A-ROOM,ROOM,AREA' : rule.layerPattern)
    );

    roomPolys.forEach((poly, idx) => {
      const pts = poly.vertices!;
      const closed = Boolean(poly.closed);
      const areaSqm = closed ? Number((polygonArea2D(pts) * scaleToM * scaleToM).toFixed(2)) : null;
      const perimM = Number((polylineLength2D(pts, closed) * scaleToM).toFixed(2));
      const centerRaw = {
        x: (poly.bbox.minX + poly.bbox.maxX) / 2,
        y: (poly.bbox.minY + poly.bbox.maxY) / 2,
      };
      const insideTexts = textEntities.filter((t) => pointInPolygon2D(t.position, pts));
      const codeTxt = insideTexts.find((t) => /^[A-Z]-\d+/i.test(t.text!.trim()));
      const nameTxt = insideTexts.find((t) => t !== codeTxt);

      const code = codeTxt?.text?.trim() || `SPACE-${String(idx + 1).padStart(2, '0')}`;
      const name = nameTxt?.text?.trim() || '建筑空间区域';
      const posM = {
        x: Number((centerRaw.x * scaleToM).toFixed(3)),
        y: Number((centerRaw.y * scaleToM).toFixed(3)),
      };
      const issues: string[] = [];
      if (!closed) issues.push('轮廓未闭合');

      results.push({
        id: `SPC-${drawing.resourceVersionId}-${poly.handle}`,
        projectId,
        resourceVersionId: drawing.resourceVersionId,
        templateId: template.id,
        ruleVersion: ruleVer,
        category: 'space',
        code,
        name,
        layer: poly.layer,
        level,
        positionLocal: posM,
        attributes: {
          code,
          name,
          layer: poly.layer,
          level,
          x_m: posM.x,
          y_m: posM.y,
          closed,
          areaSqm,
          perimeterM: perimM,
          evidence: `多段线 ${poly.handle}`,
        },
        reviewState: 'pending',
        issues,
        sources: [
          {
            resourceId: drawing.resourceId,
            resourceVersionId: drawing.resourceVersionId,
            fileName: drawing.fileName,
            sourceKind: 'cad_entity',
            sourceObjectId: poly.id,
            rawHandle: poly.handle,
            layerOrGroup: poly.layer,
            relationRole: 'boundary',
            confidence: 'deterministic',
          },
        ],
        updatedAt: now,
      });
    });
  } else if (category === 'pipe') {
    const segEntities = drawing.entities.filter(
      (e) =>
        (e.type === 'LINE' || e.type === 'LWPOLYLINE') &&
        (e.vertices?.length ?? 0) >= 2 &&
        matchesLayerPattern(e.layer, rule.layerPattern === '*' ? 'M-PIPE,PIPE' : rule.layerPattern)
    );

    const endpoints: Array<{ id: string; ptM: CadPoint2D }> = [];
    const segData = segEntities.map((e, idx) => {
      const v0 = e.vertices![0];
      const vLast = e.vertices![e.vertices!.length - 1];
      const p1 = { x: v0.x * scaleToM, y: v0.y * scaleToM };
      const p2 = { x: vLast.x * scaleToM, y: vLast.y * scaleToM };
      const lenM = Number((polylineLength2D(e.vertices!, Boolean(e.closed)) * scaleToM).toFixed(3));
      const code = `PIPE-${String(idx + 1).padStart(2, '0')}`;
      endpoints.push({ id: e.id, ptM: p1 }, { id: e.id, ptM: p2 });
      return { e, code, p1, p2, lenM };
    });

    const tol = rule.endpointToleranceM || 0.2;
    for (const seg of segData) {
      const issues: string[] = [];
      for (const ep of [seg.p1, seg.p2]) {
        const hasConnected = endpoints.some((other) => other.id !== seg.e.id && distance2D(ep, other.ptM) <= tol);
        const nearGap = endpoints.find(
          (other) => other.id !== seg.e.id && distance2D(ep, other.ptM) > tol && distance2D(ep, other.ptM) <= 1.2
        );
        if (!hasConnected && nearGap) {
          const gapM = distance2D(ep, nearGap.ptM).toFixed(2);
          issues.push(`疑似断点（端点间隙 ${gapM} m）`);
        }
      }
      const midM = {
        x: Number(((seg.p1.x + seg.p2.x) / 2).toFixed(3)),
        y: Number(((seg.p1.y + seg.p2.y) / 2).toFixed(3)),
      };
      results.push({
        id: `PIP-${drawing.resourceVersionId}-${seg.e.handle}`,
        projectId,
        resourceVersionId: drawing.resourceVersionId,
        templateId: template.id,
        ruleVersion: ruleVer,
        category: 'pipe',
        code: seg.code,
        name: '机电管线管段',
        layer: seg.e.layer,
        level,
        positionLocal: midM,
        attributes: {
          code: seg.code,
          name: '机电管线管段',
          layer: seg.e.layer,
          level,
          x_m: midM.x,
          y_m: midM.y,
          lengthM: seg.lenM,
          evidence: `线段 ${seg.e.handle}`,
        },
        reviewState: 'pending',
        issues: [...new Set(issues)],
        sources: [
          {
            resourceId: drawing.resourceId,
            resourceVersionId: drawing.resourceVersionId,
            fileName: drawing.fileName,
            sourceKind: 'cad_entity',
            sourceObjectId: seg.e.id,
            rawHandle: seg.e.handle,
            layerOrGroup: seg.e.layer,
            relationRole: 'primary',
            confidence: 'deterministic',
          },
        ],
        updatedAt: now,
      });
    }
  } else if (category === 'table_row') {
    const tblTexts = textEntities
      .filter((t) => matchesLayerPattern(t.layer, rule.layerPattern === '*' ? 'A-TABLE,TABLE' : rule.layerPattern))
      .sort((a, b) => b.position.y - a.position.y || a.position.x - b.position.x);

    // Group texts into rows by Y proximity (within 200 raw units)
    const rowBuckets: CadEntity[][] = [];
    for (const t of tblTexts) {
      const bucket = rowBuckets.find((b) => Math.abs(b[0].position.y - t.position.y) <= 220);
      if (bucket) bucket.push(t);
      else rowBuckets.push([t]);
    }
    rowBuckets.forEach((b) => b.sort((x, y) => x.position.x - y.position.x));

    // Skip header row if first cell is '序号'
    const dataRows = rowBuckets.filter((r) => r.length >= 2 && r[0].text?.trim() !== '序号');
    dataRows.forEach((cells, idx) => {
      const vals = cells.map((c) => c.text?.trim() ?? '');
      const code = vals[0] || `ROW-${idx + 1}`;
      const name = vals[1] || '表格记录';
      const spec = vals[2] || '';
      const qty = Number(vals[3] ?? 0) || vals[3] || '';
      const unit = vals[4] || '';
      results.push({
        id: `TBL-${drawing.resourceVersionId}-${idx + 1}`,
        projectId,
        resourceVersionId: drawing.resourceVersionId,
        templateId: template.id,
        ruleVersion: ruleVer,
        category: 'table_row',
        code,
        name,
        layer: cells[0].layer,
        level,
        positionLocal: {
          x: Number((cells[0].position.x * scaleToM).toFixed(3)),
          y: Number((cells[0].position.y * scaleToM).toFixed(3)),
        },
        attributes: {
          code,
          name,
          spec,
          qty,
          unit,
          layer: cells[0].layer,
          level,
          evidence: `表格行 #${idx + 1} (${cells.map((c) => c.handle).join(',')})`,
        },
        reviewState: 'pending',
        issues: [],
        sources: cells.map((c) => ({
          resourceId: drawing.resourceId,
          resourceVersionId: drawing.resourceVersionId,
          fileName: drawing.fileName,
          sourceKind: 'table_cell',
          sourceObjectId: c.id,
          rawHandle: c.handle,
          layerOrGroup: c.layer,
          relationRole: 'primary',
          confidence: 'deterministic',
        })),
        updatedAt: now,
      });
    });
  }

  return results;
}

// --- 3. Deterministic Drawing Version Comparison & Quality Analysis (M05) ---

function entitySignature(e: CadEntity, tolRaw: number): string {
  const q = (v: number) => Math.round(v / Math.max(1, tolRaw));
  return `${e.type}|${e.layer}|${e.blockName ?? ''}|${e.text ?? ''}|${q(e.position.x)},${q(e.position.y)}|${q(e.bbox.maxX - e.bbox.minX)},${q(e.bbox.maxY - e.bbox.minY)}`;
}

export function inspectDrawingQuality(drawing: Drawing): QualityIssueItem[] {
  const scaleToM = drawing.coordinateSystem.unitToMeterScale || 0.001;
  const issues: QualityIssueItem[] = [];

  if (!drawing.coordinateSystem.calibrated) {
    issues.push({
      id: 'QI-UNIT',
      checkKind: 'unit_uncalibrated',
      severity: 'warning',
      layer: '全局',
      description: '图纸 $INSUNITS 未明确声明物理单位，建议在预处理或设置中确认比例。',
    });
  }

  const seenSigs = new Map<string, string>();
  for (const e of drawing.entities) {
    const sig = entitySignature(e, 1);
    if (seenSigs.has(sig)) {
      issues.push({
        id: `QI-DUP-${e.handle}`,
        checkKind: 'duplicate_entity',
        severity: 'warning',
        layer: e.layer,
        entityHandle: e.handle,
        positionLocal: { x: Number((e.position.x * scaleToM).toFixed(2)), y: Number((e.position.y * scaleToM).toFixed(2)) },
        description: `与图元 ${seenSigs.get(sig)} 在同一图层完全重叠（重复 ${e.type}）`,
      });
    } else {
      seenSigs.set(sig, e.handle);
    }

    if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && /ROOM|AREA|SLAB/i.test(e.layer) && !e.closed) {
      issues.push({
        id: `QI-OPEN-${e.handle}`,
        checkKind: 'unclosed_polyline',
        severity: 'error',
        layer: e.layer,
        entityHandle: e.handle,
        positionLocal: { x: Number((e.position.x * scaleToM).toFixed(2)), y: Number((e.position.y * scaleToM).toFixed(2)) },
        description: `空间/区域图层 ${e.layer} 上的多段线 ${e.handle} 未闭合，无法直接作为有效面积边界`,
      });
    }

    if (e.type === 'LINE' && (e.lengthRaw ?? 1) < 1e-3) {
      issues.push({
        id: `QI-ZERO-${e.handle}`,
        checkKind: 'zero_length',
        severity: 'warning',
        layer: e.layer,
        entityHandle: e.handle,
        description: `图元 ${e.handle} 为零长度退化线段`,
      });
    }
  }
  return issues;
}

export function compareDrawings(
  projectId: string,
  base: Drawing,
  compare: Drawing,
  toleranceMm = 20
): AnalysisTask {
  const scaleToM = base.coordinateSystem.unitToMeterScale || 0.001;
  const tolRaw = toleranceMm / ((scaleToM * 1000) || 1);
  const usedCompare = new Set<string>();
  const diffItems: DrawingDiffItem[] = [];
  let unchangedCount = 0;

  // Step 1: exact match within tolerance
  const unmatchedBase: CadEntity[] = [];
  for (const be of base.entities) {
    const exact = compare.entities.find(
      (ce) =>
        !usedCompare.has(ce.id) &&
        ce.type === be.type &&
        ce.layer === be.layer &&
        (ce.blockName ?? '') === (be.blockName ?? '') &&
        (ce.text ?? '') === (be.text ?? '') &&
        Boolean(ce.closed) === Boolean(be.closed) &&
        distance2D(ce.position, be.position) <= tolRaw &&
        Math.abs((ce.bbox.maxX - ce.bbox.minX) - (be.bbox.maxX - be.bbox.minX)) <= tolRaw
    );
    if (exact) {
      usedCompare.add(exact.id);
      unchangedCount++;
    } else {
      unmatchedBase.push(be);
    }
  }

  // Step 2: detect modified (moved block / edited text / closed polyline at same location)
  const stillDeleted: CadEntity[] = [];
  for (const be of unmatchedBase) {
    const modCandidate = compare.entities.find((ce) => {
      if (usedCompare.has(ce.id) || ce.type !== be.type || ce.layer !== be.layer) return false;
      if (be.type === 'INSERT' && be.blockName === ce.blockName) {
        const tagA = be.attributes?.TAG;
        const tagB = ce.attributes?.TAG;
        if (tagA && tagB && tagA === tagB) return true;
        return distance2D(be.position, ce.position) <= 2500 / ((scaleToM * 1000) || 1);
      }
      return distance2D(be.position, ce.position) <= Math.max(tolRaw * 5, 300);
    });

    if (modCandidate) {
      usedCompare.add(modCandidate.id);
      const shiftM = (distance2D(be.position, modCandidate.position) * scaleToM).toFixed(2);
      const detail =
        be.text !== modCandidate.text
          ? `文字内容变更: "${be.text ?? ''}" → "${modCandidate.text ?? ''}"`
          : be.closed !== modCandidate.closed
            ? `闭合状态变更: ${be.closed ? '闭合' : '未闭合'} → ${modCandidate.closed ? '闭合' : '未闭合'}`
            : `空间位置偏移 ${shiftM} m`;
      diffItems.push({
        id: `DIFF-MOD-${diffItems.length + 1}`,
        changeType: 'modified',
        entityType: be.type,
        layer: be.layer,
        handleBase: be.handle,
        handleCompare: modCandidate.handle,
        label: modCandidate.attributes?.TAG || modCandidate.blockName || modCandidate.text || `${be.type} (${be.handle})`,
        positionLocal: {
          x: Number((modCandidate.position.x * scaleToM).toFixed(2)),
          y: Number((modCandidate.position.y * scaleToM).toFixed(2)),
        },
        detail,
        reviewState: 'pending',
      });
    } else {
      stillDeleted.push(be);
    }
  }

  for (const del of stillDeleted) {
    diffItems.push({
      id: `DIFF-DEL-${diffItems.length + 1}`,
      changeType: 'deleted',
      entityType: del.type,
      layer: del.layer,
      handleBase: del.handle,
      label: del.attributes?.TAG || del.blockName || del.text || `${del.type} (${del.handle})`,
      positionLocal: {
        x: Number((del.position.x * scaleToM).toFixed(2)),
        y: Number((del.position.y * scaleToM).toFixed(2)),
      },
      detail: `在对比版本中已删除（原图层 ${del.layer}）`,
      reviewState: 'pending',
    });
  }

  for (const ce of compare.entities) {
    if (usedCompare.has(ce.id)) continue;
    diffItems.push({
      id: `DIFF-ADD-${diffItems.length + 1}`,
      changeType: 'added',
      entityType: ce.type,
      layer: ce.layer,
      handleCompare: ce.handle,
      label: ce.attributes?.TAG || ce.blockName || ce.text || `${ce.type} (${ce.handle})`,
      positionLocal: {
        x: Number((ce.position.x * scaleToM).toFixed(2)),
        y: Number((ce.position.y * scaleToM).toFixed(2)),
      },
      detail: `在对比版本中新增（图层 ${ce.layer}）`,
      reviewState: 'pending',
    });
  }

  const qualityIssues = inspectDrawingQuality(compare);

  return {
    id: `ANL-${Date.now().toString(36).toUpperCase()}`,
    projectId,
    analysisType: 'version_diff',
    baseVersionId: base.resourceVersionId,
    compareVersionId: compare.resourceVersionId,
    toleranceMm,
    status: 'succeeded',
    summary: {
      addedCount: diffItems.filter((d) => d.changeType === 'added').length,
      deletedCount: diffItems.filter((d) => d.changeType === 'deleted').length,
      modifiedCount: diffItems.filter((d) => d.changeType === 'modified').length,
      unchangedCount,
      qualityIssueCount: qualityIssues.length,
    },
    diffItems,
    qualityIssues,
    createdAt: new Date().toISOString(),
  };
}

// --- 4. Clean-Room Parametric 3D Building Builder & Real GLB Exporter (M06) ---

export interface ParametricFloorSpec {
  id: string;
  name: string;
  heightM: number;
  wallHeightM: number;
  slabThicknessM: number;
  wallThicknessM: number;
  visible: boolean;
}

export interface ParametricWallSpec {
  id: string;
  name: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  exterior: boolean;
  sourceHandle?: string;
}

export interface ParametricOpeningSpec {
  id: string;
  kind: 'door' | 'window';
  wallId: string;
  offsetM: number;
  widthM: number;
  heightM: number;
  sillM: number;
}

export interface ParametricDevicePlacement {
  id: string;
  name: string;
  category: string;
  floorId: string;
  xM: number;
  yM: number;
  zM: number;
  wM: number;
  dM: number;
  hM: number;
  sourceHandle?: string;
}

export interface ParametricBuildingConfig {
  sourceVersionId?: string;
  sourceFileName: string;
  unitCalibrated: boolean;
  wallLayer: string;
  floors: ParametricFloorSpec[];
  walls: ParametricWallSpec[];
  openings: ParametricOpeningSpec[];
  devices: ParametricDevicePlacement[];
  facadeStyle: 'curtain_wall' | 'ribbon_window' | 'concrete';
  parapetHeightM: number;
  includePodium: boolean;
  includeEntrance: boolean;
}

export function extractParametricConfigFromDrawing(
  drawing: Drawing | null,
  patchLines: CadCorrectionRecord[] = []
): ParametricBuildingConfig {
  const floors: ParametricFloorSpec[] = [1, 2, 3, 4].map((i) => ({
    id: `F0${i}`,
    name: i === 1 ? '1F 首层' : `${i}F 标准层`,
    heightM: 3.6,
    wallHeightM: 3.2,
    slabThicknessM: 0.22,
    wallThicknessM: 0.24,
    visible: true,
  }));

  if (!drawing) {
    return {
      sourceFileName: '默认标准建筑参数',
      unitCalibrated: true,
      wallLayer: 'A-WALL',
      floors,
      walls: [
        { id: 'W01', name: '南侧外墙', x1: -18, y1: -7.2, x2: 18, y2: -7.2, exterior: true },
        { id: 'W02', name: '东侧外墙', x1: 18, y1: -7.2, x2: 18, y2: 7.2, exterior: true },
        { id: 'W03', name: '北侧外墙', x1: 18, y1: 7.2, x2: -18, y2: 7.2, exterior: true },
        { id: 'W04', name: '西侧外墙', x1: -18, y1: 7.2, x2: -18, y2: -7.2, exterior: true },
      ],
      openings: [
        { id: 'D01', kind: 'door', wallId: 'W01', offsetM: 16.8, widthM: 2.4, heightM: 2.4, sillM: 0 },
        { id: 'N01', kind: 'window', wallId: 'W01', offsetM: 4.0, widthM: 3.6, heightM: 1.6, sillM: 0.9 },
        { id: 'N02', kind: 'window', wallId: 'W03', offsetM: 4.0, widthM: 3.6, heightM: 1.6, sillM: 0.9 },
      ],
      devices: [],
      facadeStyle: 'curtain_wall',
      parapetHeightM: 0.65,
      includePodium: true,
      includeEntrance: true,
    };
  }

  const scale = drawing.coordinateSystem.unitToMeterScale || 0.001;
  const cx = ((drawing.extents.minX + drawing.extents.maxX) / 2) * scale;
  const cy = ((drawing.extents.minY + drawing.extents.maxY) / 2) * scale;

  const wallLayer = drawing.layers.find((l) => /WALL/i.test(l.name))?.name ?? drawing.layers[0]?.name ?? '0';
  const walls: ParametricWallSpec[] = [];
  let wSeq = 1;

  for (const e of drawing.entities) {
    if (e.layer !== wallLayer || !e.vertices || e.vertices.length < 2) continue;
    if (e.type === 'LINE') {
      walls.push({
        id: `W${String(wSeq++).padStart(2, '0')}`,
        name: `墙段 ${e.handle}`,
        x1: Number((e.vertices[0].x * scale - cx).toFixed(3)),
        y1: Number((e.vertices[0].y * scale - cy).toFixed(3)),
        x2: Number((e.vertices[1].x * scale - cx).toFixed(3)),
        y2: Number((e.vertices[1].y * scale - cy).toFixed(3)),
        exterior: false,
        sourceHandle: e.handle,
      });
    } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
      // Take the outer perimeter loop (skip inner offset double-line loop if close)
      if (walls.filter((w) => w.exterior).length >= 4) continue;
      const pts = e.vertices;
      const count = e.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        walls.push({
          id: `W${String(wSeq++).padStart(2, '0')}`,
          name: `外墙段 ${i + 1} (${e.handle})`,
          x1: Number((a.x * scale - cx).toFixed(3)),
          y1: Number((a.y * scale - cy).toFixed(3)),
          x2: Number((b.x * scale - cx).toFixed(3)),
          y2: Number((b.y * scale - cy).toFixed(3)),
          exterior: true,
          sourceHandle: e.handle,
        });
      }
    }
  }

  for (const p of patchLines) {
    if (p.kind === 'patch_line' && p.points.length >= 2) {
      walls.push({
        id: `WP-${wSeq++}`,
        name: `补线闭合墙段`,
        x1: Number((p.points[0].x * scale - cx).toFixed(3)),
        y1: Number((p.points[0].y * scale - cy).toFixed(3)),
        x2: Number((p.points[1].x * scale - cx).toFixed(3)),
        y2: Number((p.points[1].y * scale - cy).toFixed(3)),
        exterior: true,
      });
    }
  }

  const devices: ParametricDevicePlacement[] = drawing.blockInstances
    .filter((bi) => !bi.blockName.toUpperCase().startsWith('DOOR'))
    .map((bi, idx) => {
      const isCam = /CAM|CCTV/i.test(bi.blockName);
      return {
        id: `DEV3D-${idx + 1}`,
        name: bi.attributes.TAG || bi.blockName,
        category: isCam ? '安防' : '机电',
        floorId: 'F01',
        xM: Number((bi.insertionPoint.x * scale - cx).toFixed(3)),
        yM: Number((bi.insertionPoint.y * scale - cy).toFixed(3)),
        zM: isCam ? 2.85 : 0.9,
        wM: isCam ? 0.32 : 0.65,
        dM: isCam ? 0.28 : 0.26,
        hM: isCam ? 0.26 : 0.8,
        sourceHandle: bi.handle,
      };
    });

  const firstExtWall = walls.find((w) => w.exterior) ?? walls[0];
  const openings: ParametricOpeningSpec[] = firstExtWall
    ? [
        { id: 'D01', kind: 'door', wallId: firstExtWall.id, offsetM: 2.0, widthM: 2.2, heightM: 2.3, sillM: 0 },
        { id: 'N01', kind: 'window', wallId: firstExtWall.id, offsetM: 6.0, widthM: 3.2, heightM: 1.6, sillM: 0.9 },
      ]
    : [];

  return {
    sourceVersionId: drawing.resourceVersionId,
    sourceFileName: drawing.fileName,
    unitCalibrated: drawing.coordinateSystem.calibrated,
    wallLayer,
    floors,
    walls: walls.length ? walls : [
      { id: 'W01', name: '外墙 1', x1: -18, y1: -7.2, x2: 18, y2: -7.2, exterior: true },
      { id: 'W02', name: '外墙 2', x1: 18, y1: -7.2, x2: 18, y2: 7.2, exterior: true },
      { id: 'W03', name: '外墙 3', x1: 18, y1: 7.2, x2: -18, y2: 7.2, exterior: true },
      { id: 'W04', name: '外墙 4', x1: -18, y1: 7.2, x2: -18, y2: -7.2, exterior: true },
    ],
    openings,
    devices,
    facadeStyle: 'curtain_wall',
    parapetHeightM: 0.65,
    includePodium: true,
    includeEntrance: true,
  };
}

/**
 * Builds a clean-room Three.js Y-up scene (glTF standard Y-up, local meters) from ParametricBuildingConfig.
 */
export function buildParametricBuildingScene(cfg: ParametricBuildingConfig): THREE.Scene {
  const scene = new THREE.Scene();
  scene.name = 'CADStudio_ParametricBuilding';

  const matConcrete = new THREE.MeshStandardMaterial({ name: 'Concrete', color: 0xb7c4ce, roughness: 0.85, metalness: 0.05 });
  const matWallExt = new THREE.MeshStandardMaterial({ name: 'ExteriorWall', color: 0xcbd5df, roughness: 0.72, metalness: 0.08 });
  const matWallInt = new THREE.MeshStandardMaterial({ name: 'InteriorWall', color: 0xe2e8f0, roughness: 0.8, metalness: 0.04 });
  const matGlass = new THREE.MeshStandardMaterial({ name: 'CurtainGlass', color: 0x5b95be, roughness: 0.2, metalness: 0.35, transparent: true, opacity: 0.75 });
  const matDoor = new THREE.MeshStandardMaterial({ name: 'DoorLeaf', color: 0x94795d, roughness: 0.6, metalness: 0.1 });
  const matDevice = new THREE.MeshStandardMaterial({ name: 'Equipment', color: 0xd99b43, roughness: 0.45, metalness: 0.3 });

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const w of cfg.walls) {
    minX = Math.min(minX, w.x1, w.x2);
    maxX = Math.max(maxX, w.x1, w.x2);
    minY = Math.min(minY, w.y1, w.y2);
    maxY = Math.max(maxY, w.y1, w.y2);
  }
  if (!Number.isFinite(minX)) {
    minX = -18; maxX = 18; minY = -7.2; maxY = 7.2;
  }
  const spanX = Math.max(2, maxX - minX);
  const spanZ = Math.max(2, maxY - minY);
  const centerX = (minX + maxX) / 2;
  const centerZ = -(minY + maxY) / 2;

  const addWallSegmentBox = (
    parent: THREE.Group,
    name: string,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    baseY: number,
    heightY: number,
    thick: number,
    mat: THREE.Material
  ) => {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 0.02 || heightY < 0.02) return;
    const geom = new THREE.BoxGeometry(len, heightY, thick);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = name;
    const midX = (ax + bx) / 2;
    const midZ = -((ay + by) / 2);
    const angle = Math.atan2(-(by - ay), bx - ax);
    mesh.position.set(midX, baseY + heightY / 2, midZ);
    mesh.rotation.y = -angle;
    parent.add(mesh);
  };

  let elevY = 0;
  for (const floor of cfg.floors) {
    if (!floor.visible) {
      elevY += floor.heightM;
      continue;
    }
    const floorGroup = new THREE.Group();
    floorGroup.name = `${floor.id}_${floor.name}`;

    // Slab
    const slabMesh = new THREE.Mesh(new THREE.BoxGeometry(spanX, floor.slabThicknessM, spanZ), matConcrete);
    slabMesh.name = `${floor.id}_Slab`;
    slabMesh.position.set(centerX, elevY + floor.slabThicknessM / 2, centerZ);
    floorGroup.add(slabMesh);

    const wallBaseY = elevY + floor.slabThicknessM;
    for (const w of cfg.walls) {
      const totalLen = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
      if (totalLen < 0.05) continue;
      const ux = (w.x2 - w.x1) / totalLen;
      const uy = (w.y2 - w.y1) / totalLen;
      const wallOpenings = cfg.openings
        .filter((o) => o.wallId === w.id && o.offsetM >= 0 && o.offsetM + o.widthM <= totalLen)
        .sort((a, b) => a.offsetM - b.offsetM);

      const mat = w.exterior ? matWallExt : matWallInt;
      let cursor = 0;
      for (const op of wallOpenings) {
        if (op.offsetM > cursor) {
          addWallSegmentBox(
            floorGroup,
            `${floor.id}_${w.id}_Seg`,
            w.x1 + ux * cursor,
            w.y1 + uy * cursor,
            w.x1 + ux * op.offsetM,
            w.y1 + uy * op.offsetM,
            wallBaseY,
            floor.wallHeightM,
            floor.wallThicknessM,
            mat
          );
        }
        if (op.sillM > 0.02) {
          addWallSegmentBox(
            floorGroup,
            `${floor.id}_${op.id}_Sill`,
            w.x1 + ux * op.offsetM,
            w.y1 + uy * op.offsetM,
            w.x1 + ux * (op.offsetM + op.widthM),
            w.y1 + uy * (op.offsetM + op.widthM),
            wallBaseY,
            op.sillM,
            floor.wallThicknessM,
            mat
          );
        }
        const topRemain = floor.wallHeightM - (op.sillM + op.heightM);
        if (topRemain > 0.02) {
          addWallSegmentBox(
            floorGroup,
            `${floor.id}_${op.id}_Lintel`,
            w.x1 + ux * op.offsetM,
            w.y1 + uy * op.offsetM,
            w.x1 + ux * (op.offsetM + op.widthM),
            w.y1 + uy * (op.offsetM + op.widthM),
            wallBaseY + op.sillM + op.heightM,
            topRemain,
            floor.wallThicknessM,
            mat
          );
        }
        addWallSegmentBox(
          floorGroup,
          `${floor.id}_${op.id}_${op.kind}`,
          w.x1 + ux * op.offsetM,
          w.y1 + uy * op.offsetM,
          w.x1 + ux * (op.offsetM + op.widthM),
          w.y1 + uy * (op.offsetM + op.widthM),
          wallBaseY + op.sillM,
          op.heightM,
          0.07,
          op.kind === 'window' ? matGlass : matDoor
        );
        cursor = op.offsetM + op.widthM;
      }
      if (cursor < totalLen) {
        addWallSegmentBox(
          floorGroup,
          `${floor.id}_${w.id}`,
          w.x1 + ux * cursor,
          w.y1 + uy * cursor,
          w.x2,
          w.y2,
          wallBaseY,
          floor.wallHeightM,
          floor.wallThicknessM,
          mat
        );
      }
    }

    if (cfg.facadeStyle !== 'concrete') {
      const stripH = Math.max(0.4, floor.wallHeightM - 1.1);
      for (const zSide of [centerZ - spanZ / 2 - 0.06, centerZ + spanZ / 2 + 0.06]) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(spanX * 0.96, stripH, 0.05), matGlass);
        panel.name = `${floor.id}_FacadeGlass`;
        panel.position.set(centerX, wallBaseY + 0.8 + stripH / 2, zSide);
        floorGroup.add(panel);
      }
    }

    for (const dev of cfg.devices.filter((d) => d.floorId === floor.id)) {
      const devMesh = new THREE.Mesh(new THREE.BoxGeometry(dev.wM, dev.hM, dev.dM), matDevice);
      devMesh.name = `${floor.id}_${dev.name}`;
      devMesh.position.set(dev.xM, wallBaseY + dev.zM + dev.hM / 2, -dev.yM);
      floorGroup.add(devMesh);
    }

    scene.add(floorGroup);
    elevY += floor.heightM;
  }

  // Roof + parapet
  const roofGroup = new THREE.Group();
  roofGroup.name = 'RF_RoofAndPodium';
  const roofSlab = new THREE.Mesh(new THREE.BoxGeometry(spanX + 0.4, 0.24, spanZ + 0.4), matConcrete);
  roofSlab.name = 'Roof_Slab';
  roofSlab.position.set(centerX, elevY + 0.12, centerZ);
  roofGroup.add(roofSlab);

  if (cfg.parapetHeightM > 0.05) {
    addWallSegmentBox(roofGroup, 'Parapet_S', minX, minY, maxX, minY, elevY + 0.24, cfg.parapetHeightM, 0.18, matWallExt);
    addWallSegmentBox(roofGroup, 'Parapet_N', minX, maxY, maxX, maxY, elevY + 0.24, cfg.parapetHeightM, 0.18, matWallExt);
    addWallSegmentBox(roofGroup, 'Parapet_W', minX, minY, minX, maxY, elevY + 0.24, cfg.parapetHeightM, 0.18, matWallExt);
    addWallSegmentBox(roofGroup, 'Parapet_E', maxX, minY, maxX, maxY, elevY + 0.24, cfg.parapetHeightM, 0.18, matWallExt);
  }

  if (cfg.includePodium) {
    const podium = new THREE.Mesh(new THREE.BoxGeometry(spanX + 1.2, 0.3, spanZ + 1.2), matConcrete);
    podium.name = 'Base_Podium';
    podium.position.set(centerX, -0.15, centerZ);
    roofGroup.add(podium);
  }

  if (cfg.includeEntrance) {
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.18, 2.0), matConcrete);
    canopy.name = 'Entrance_Canopy';
    canopy.position.set(centerX, 2.75, centerZ + spanZ / 2 + 1.0);
    roofGroup.add(canopy);
  }

  scene.add(roofGroup);
  scene.updateMatrixWorld(true);
  return scene;
}

/**
 * Exports a real binary glTF 2.0 (.glb) ArrayBuffer from ParametricBuildingConfig.
 */
export async function exportParametricBuildingGlb(cfg: ParametricBuildingConfig): Promise<ArrayBuffer> {
  const scene = buildParametricBuildingScene(cfg);
  const exporter = new GLTFExporter();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      scene,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(result);
        } else {
          reject(new Error('Expected binary GLB ArrayBuffer from GLTFExporter'));
        }
      },
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
      { binary: true }
    );
  });
}
