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
  ModelQualityCheckItem,
  ModelQualityReport,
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

// --- 4. Clean-Room Parametric 3D Building, Curved Curtain Wall, Sloped Roof Boolean Clipper & Masterplan Site Builder (M06) ---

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
  /** DXF bulge = tan(sweepAngle / 4). 0 = straight, >0 = CCW circular arc, <0 = CW circular arc */
  bulge?: number;
  /** Render as full-height mullioned glass curtain wall bay */
  isCurtain?: boolean;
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

export interface ParametricPlotSpec {
  id: string;
  name: string;
  usage: 'parcel' | 'greenbelt' | 'plaza' | 'parking';
  polygon: CadPoint2D[];
  elevationM: number;
  thicknessM: number;
  sourceHandle?: string;
}

export interface ParametricRoadSpec {
  id: string;
  name: string;
  centerline: CadPoint2D[];
  widthM: number;
  curbWidthM: number;
  elevationM: number;
  sourceHandle?: string;
}

export type ParametricRoofType = 'flat' | 'gable' | 'hip' | 'shed';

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
  roofType?: ParametricRoofType;
  roofPitchDeg?: number;
  roofOverhangM?: number;
  parapetHeightM: number;
  includePodium: boolean;
  includeEntrance: boolean;
  siteEnabled?: boolean;
  plots?: ParametricPlotSpec[];
  roads?: ParametricRoadSpec[];
}

export interface Vec3Plain {
  x: number;
  y: number;
  z: number;
}

/**
 * Exact DXF circular arc sampler from start/end chord and bulge = tan(theta / 4).
 */
export function sampleBulgeArc2D(
  p1: CadPoint2D,
  p2: CadPoint2D,
  bulge = 0,
  maxChordM = 0.6
): CadPoint2D[] {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return [{ x: p1.x, y: p1.y }];
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-4) {
    return [
      { x: p1.x, y: p1.y },
      { x: p2.x, y: p2.y },
    ];
  }
  const b = Math.max(-4, Math.min(4, bulge));
  const theta = 4 * Math.atan(b);
  const sinHalf = Math.sin(Math.abs(theta) / 2);
  if (sinHalf < 1e-6) {
    return [
      { x: p1.x, y: p1.y },
      { x: p2.x, y: p2.y },
    ];
  }
  const radius = chord / (2 * sinHalf);
  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  const centerDist = (chord * (1 - b * b)) / (4 * b);
  const cx = mx + nx * centerDist;
  const cy = my + ny * centerDist;

  const startAng = Math.atan2(p1.y - cy, p1.x - cx);
  const arcLen = radius * Math.abs(theta);
  const steps = Math.max(8, Math.min(64, Math.ceil(arcLen / Math.max(0.2, maxChordM))));
  const pts: CadPoint2D[] = [];
  for (let i = 0; i <= steps; i++) {
    if (i === 0) {
      pts.push({ x: p1.x, y: p1.y });
    } else if (i === steps) {
      pts.push({ x: p2.x, y: p2.y });
    } else {
      const ang = startAng + (theta * i) / steps;
      pts.push({
        x: cx + radius * Math.cos(ang),
        y: cy + radius * Math.sin(ang),
      });
    }
  }
  return pts;
}

export function wallEffectiveLengthM(w: ParametricWallSpec): number {
  const chord = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
  const b = w.bulge ?? 0;
  if (chord < 1e-6 || !Number.isFinite(b) || Math.abs(b) < 1e-4) return chord;
  const theta = 4 * Math.atan(Math.max(-4, Math.min(4, b)));
  const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
  return radius * Math.abs(theta);
}

/**
 * Clean-room Sutherland-Hodgman 3D half-space polygon boolean clipper.
 * Retains vertices inside n·p + planeConstant <= 0.
 */
export function clipPolygonByPlane3D(
  poly: Vec3Plain[],
  planeNormal: Vec3Plain,
  planeConstant: number
): Vec3Plain[] {
  if (poly.length < 3) return [];
  const evalDist = (p: Vec3Plain) =>
    planeNormal.x * p.x + planeNormal.y * p.y + planeNormal.z * p.z + planeConstant;
  const eps = 1e-7;
  const out: Vec3Plain[] = [];

  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = evalDist(a);
    const db = evalDist(b);
    const aIn = da <= eps;
    const bIn = db <= eps;

    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const denom = da - db;
      if (Math.abs(denom) > 1e-12) {
        const t = da / denom;
        out.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t,
        });
      }
    } else if (!aIn && bIn) {
      const denom = da - db;
      if (Math.abs(denom) > 1e-12) {
        const t = da / denom;
        out.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t,
        });
      }
      out.push(b);
    }
  }

  // Deduplicate near-coincident consecutive vertices
  const cleaned: Vec3Plain[] = [];
  for (const p of out) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) > 1e-5) {
      cleaned.push(p);
    }
  }
  if (
    cleaned.length >= 2 &&
    Math.hypot(
      cleaned[0].x - cleaned[cleaned.length - 1].x,
      cleaned[0].y - cleaned[cleaned.length - 1].y,
      cleaned[0].z - cleaned[cleaned.length - 1].z
    ) <= 1e-5
  ) {
    cleaned.pop();
  }
  return cleaned.length >= 3 ? cleaned : [];
}

/**
 * Miter-clamped 2D polyline offset sweep producing a closed ribbon polygon for masterplan roads/curbs.
 */
export function buildPolylineRibbonPolygon2D(
  centerline: CadPoint2D[],
  halfWidthM: number,
  offsetCenterM = 0
): CadPoint2D[] {
  if (!centerline || centerline.length < 2 || halfWidthM <= 1e-4) return [];
  const pts: CadPoint2D[] = [];
  for (const p of centerline) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = pts[pts.length - 1];
    if (!prev || distance2D(prev, p) > 1e-3) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  if (pts.length < 2) return [];

  const leftRail: CadPoint2D[] = [];
  const rightRail: CadPoint2D[] = [];

  for (let i = 0; i < pts.length; i++) {
    const pPrev = i > 0 ? pts[i - 1] : pts[i];
    const pCur = pts[i];
    const pNext = i < pts.length - 1 ? pts[i + 1] : pts[i];

    let d1x = pCur.x - pPrev.x;
    let d1y = pCur.y - pPrev.y;
    let l1 = Math.hypot(d1x, d1y);
    let d2x = pNext.x - pCur.x;
    let d2y = pNext.y - pCur.y;
    let l2 = Math.hypot(d2x, d2y);

    if (l1 < 1e-6 && l2 < 1e-6) continue;
    if (l1 < 1e-6) {
      d1x = d2x;
      d1y = d2y;
      l1 = l2;
    }
    if (l2 < 1e-6) {
      d2x = d1x;
      d2y = d1y;
      l2 = l1;
    }

    const n1x = -d1y / l1;
    const n1y = d1x / l1;
    const n2x = -d2y / l2;
    const n2y = d2x / l2;

    let mx = n1x + n2x;
    let my = n1y + n2y;
    const mLen = Math.hypot(mx, my);
    if (mLen < 1e-5) {
      mx = n2x;
      my = n2y;
    } else {
      mx /= mLen;
      my /= mLen;
    }
    const dot = Math.max(0.42, mx * n2x + my * n2y);
    const scale = Math.min(2.4, 1 / dot);

    const dLeft = (offsetCenterM + halfWidthM) * scale;
    const dRight = (offsetCenterM - halfWidthM) * scale;
    leftRail.push({ x: pCur.x + mx * dLeft, y: pCur.y + my * dLeft });
    rightRail.push({ x: pCur.x + mx * dRight, y: pCur.y + my * dRight });
  }

  if (leftRail.length < 2) return [];
  return [...leftRail, ...rightRail.reverse()];
}

export function buildDefaultMasterplanSurround(walls: ParametricWallSpec[]): {
  plots: ParametricPlotSpec[];
  roads: ParametricRoadSpec[];
} {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const w of walls) {
    for (const pt of sampleBulgeArc2D({ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }, w.bulge ?? 0, 1.0)) {
      minX = Math.min(minX, pt.x);
      maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y);
      maxY = Math.max(maxY, pt.y);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = -18; maxX = 18; minY = -7.2; maxY = 7.2;
  }
  const padX = 7.5;
  const padY = 6.5;
  const roadMargin = 11.5;

  const plots: ParametricPlotSpec[] = [
    {
      id: 'PLT-01',
      name: '总图建筑用地红线地块',
      usage: 'parcel',
      polygon: [
        { x: Number((minX - padX - 8).toFixed(2)), y: Number((minY - padY - 8).toFixed(2)) },
        { x: Number((maxX + padX + 8).toFixed(2)), y: Number((minY - padY - 8).toFixed(2)) },
        { x: Number((maxX + padX + 8).toFixed(2)), y: Number((maxY + padY + 8).toFixed(2)) },
        { x: Number((minX - padX - 8).toFixed(2)), y: Number((maxY + padY + 8).toFixed(2)) },
      ],
      elevationM: -0.36,
      thicknessM: 0.06,
    },
    {
      id: 'PLT-02',
      name: '南侧入口硬质集散广场',
      usage: 'plaza',
      polygon: [
        { x: Number((minX - 2).toFixed(2)), y: Number((minY - padY).toFixed(2)) },
        { x: Number((maxX + 2).toFixed(2)), y: Number((minY - padY).toFixed(2)) },
        { x: Number((maxX + 2).toFixed(2)), y: Number((minY - 0.8).toFixed(2)) },
        { x: Number((minX - 2).toFixed(2)), y: Number((minY - 0.8).toFixed(2)) },
      ],
      elevationM: -0.28,
      thicknessM: 0.08,
    },
    {
      id: 'PLT-03',
      name: '北侧生态景观绿地',
      usage: 'greenbelt',
      polygon: [
        { x: Number((minX - 4).toFixed(2)), y: Number((maxY + 1.0).toFixed(2)) },
        { x: Number((maxX + 4).toFixed(2)), y: Number((maxY + 1.0).toFixed(2)) },
        { x: Number((maxX + 4).toFixed(2)), y: Number((maxY + padY).toFixed(2)) },
        { x: Number((minX - 4).toFixed(2)), y: Number((maxY + padY).toFixed(2)) },
      ],
      elevationM: -0.28,
      thicknessM: 0.1,
    },
  ];

  const roads: ParametricRoadSpec[] = [
    {
      id: 'RD-01',
      name: '园区环建筑车行主干道',
      centerline: [
        { x: Number((minX - roadMargin).toFixed(2)), y: Number((maxY + roadMargin - 2).toFixed(2)) },
        { x: Number((minX - roadMargin).toFixed(2)), y: Number((minY - roadMargin).toFixed(2)) },
        { x: Number((maxX + roadMargin).toFixed(2)), y: Number((minY - roadMargin).toFixed(2)) },
        { x: Number((maxX + roadMargin).toFixed(2)), y: Number((maxY + roadMargin - 2).toFixed(2)) },
      ],
      widthM: 6.0,
      curbWidthM: 0.35,
      elevationM: -0.29,
    },
  ];

  return { plots, roads };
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
    const defaultWalls: ParametricWallSpec[] = [
      { id: 'W01', name: '南侧外墙', x1: -18, y1: -7.2, x2: 18, y2: -7.2, exterior: true, bulge: 0 },
      { id: 'W02', name: '东侧外墙', x1: 18, y1: -7.2, x2: 18, y2: 7.2, exterior: true, bulge: 0 },
      { id: 'W03', name: '北侧外墙', x1: 18, y1: 7.2, x2: -18, y2: 7.2, exterior: true, bulge: 0 },
      { id: 'W04', name: '西侧外墙', x1: -18, y1: 7.2, x2: -18, y2: -7.2, exterior: true, bulge: 0 },
    ];
    const site = buildDefaultMasterplanSurround(defaultWalls);
    return {
      sourceFileName: '默认标准建筑参数',
      unitCalibrated: true,
      wallLayer: 'A-WALL',
      floors,
      walls: defaultWalls,
      openings: [
        { id: 'D01', kind: 'door', wallId: 'W01', offsetM: 16.8, widthM: 2.4, heightM: 2.4, sillM: 0 },
        { id: 'N01', kind: 'window', wallId: 'W01', offsetM: 4.0, widthM: 3.6, heightM: 1.6, sillM: 0.9 },
        { id: 'N02', kind: 'window', wallId: 'W03', offsetM: 4.0, widthM: 3.6, heightM: 1.6, sillM: 0.9 },
      ],
      devices: [],
      facadeStyle: 'curtain_wall',
      roofType: 'flat',
      roofPitchDeg: 22,
      roofOverhangM: 0.6,
      parapetHeightM: 0.65,
      includePodium: true,
      includeEntrance: true,
      siteEnabled: false,
      plots: site.plots,
      roads: site.roads,
    };
  }

  const scale = drawing.coordinateSystem.unitToMeterScale || 0.001;
  const cx = ((drawing.extents.minX + drawing.extents.maxX) / 2) * scale;
  const cy = ((drawing.extents.minY + drawing.extents.maxY) / 2) * scale;

  const wallLayer = drawing.layers.find((l) => /WALL/i.test(l.name))?.name ?? drawing.layers[0]?.name ?? '0';
  const curtainLayers = new Set(
    drawing.layers.filter((l) => /CURTAIN|GLAZ|FACADE|幕墙/i.test(l.name)).map((l) => l.name)
  );
  const roadLayers = new Set(
    drawing.layers.filter((l) => /ROAD|STREET|LANE|DRIVE|道路|车行/i.test(l.name)).map((l) => l.name)
  );
  const plotLayers = new Set(
    drawing.layers.filter((l) => /PLOT|SITE|PARCEL|LAND|GREEN|PLAZA|REDLINE|地块|红线|绿地|广场/i.test(l.name)).map((l) => l.name)
  );

  // Pre-scan wallLayer polylines & bounding extents so we accurately distinguish
  // outer perimeter walls (exterior=true) from interior core loops / partitions (exterior=false),
  // including drawings whose outer walls are drawn with LINE segments instead of LWPOLYLINE.
  let primaryWallPolyHandle = '';
  let maxWallPolySpanArea = -1;
  let wallExtMinX = Infinity, wallExtMaxX = -Infinity, wallExtMinY = Infinity, wallExtMaxY = -Infinity;
  for (const e of drawing.entities) {
    if (!e.vertices || e.vertices.length < 2) continue;
    const isCurtainEnt = curtainLayers.has(e.layer);
    if (e.layer !== wallLayer && !isCurtainEnt) continue;
    let eMinX = Infinity, eMaxX = -Infinity, eMinY = Infinity, eMaxY = -Infinity;
    for (const pt of e.vertices) {
      const mx = pt.x * scale - cx;
      const my = pt.y * scale - cy;
      eMinX = Math.min(eMinX, mx);
      eMaxX = Math.max(eMaxX, mx);
      eMinY = Math.min(eMinY, my);
      eMaxY = Math.max(eMaxY, my);
    }
    wallExtMinX = Math.min(wallExtMinX, eMinX);
    wallExtMaxX = Math.max(wallExtMaxX, eMaxX);
    wallExtMinY = Math.min(wallExtMinY, eMinY);
    wallExtMaxY = Math.max(wallExtMaxY, eMaxY);
    if (!isCurtainEnt && (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE')) {
      const spanArea = (eMaxX - eMinX) * (eMaxY - eMinY);
      if (spanArea > maxWallPolySpanArea) {
        maxWallPolySpanArea = spanArea;
        primaryWallPolyHandle = e.handle;
      }
    }
  }
  const hasWallPolyline = primaryWallPolyHandle !== '';
  const isOnOuterWallPerimeter = (ax: number, ay: number, bx: number, by: number): boolean => {
    if (!Number.isFinite(wallExtMinX)) return true;
    const tol = 0.25;
    const onWest = Math.abs(ax - wallExtMinX) <= tol && Math.abs(bx - wallExtMinX) <= tol;
    const onEast = Math.abs(ax - wallExtMaxX) <= tol && Math.abs(bx - wallExtMaxX) <= tol;
    const onSouth = Math.abs(ay - wallExtMinY) <= tol && Math.abs(by - wallExtMinY) <= tol;
    const onNorth = Math.abs(ay - wallExtMaxY) <= tol && Math.abs(by - wallExtMaxY) <= tol;
    if (onWest || onEast || onSouth || onNorth) return true;
    // Diagonal/angled outer line touching two outer boundary sides
    const touchesA =
      Math.abs(ax - wallExtMinX) <= tol ||
      Math.abs(ax - wallExtMaxX) <= tol ||
      Math.abs(ay - wallExtMinY) <= tol ||
      Math.abs(ay - wallExtMaxY) <= tol;
    const touchesB =
      Math.abs(bx - wallExtMinX) <= tol ||
      Math.abs(bx - wallExtMaxX) <= tol ||
      Math.abs(by - wallExtMinY) <= tol ||
      Math.abs(by - wallExtMaxY) <= tol;
    return touchesA && touchesB;
  };

  const walls: ParametricWallSpec[] = [];
  const roads: ParametricRoadSpec[] = [];
  const plots: ParametricPlotSpec[] = [];
  let wSeq = 1;
  let rSeq = 1;
  let pSeq = 1;

  for (const e of drawing.entities) {
    if (!e.vertices || e.vertices.length < 2) continue;

    // 1. Masterplan Roads
    if (roadLayers.has(e.layer) && (e.type === 'LINE' || e.type === 'LWPOLYLINE' || e.type === 'POLYLINE' || e.type === 'ARC')) {
      const centerline = e.vertices.map((pt) => ({
        x: Number((pt.x * scale - cx).toFixed(3)),
        y: Number((pt.y * scale - cy).toFixed(3)),
      }));
      if (polylineLength2D(centerline, false) >= 1.5) {
        roads.push({
          id: `RD-${String(rSeq++).padStart(2, '0')}`,
          name: `总图道路 ${e.handle}`,
          centerline,
          widthM: 6.0,
          curbWidthM: 0.35,
          elevationM: -0.29,
          sourceHandle: e.handle,
        });
      }
      continue;
    }

    // 2. Masterplan Land Plots
    if (plotLayers.has(e.layer) && (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.vertices.length >= 3) {
      const poly = e.vertices.map((pt) => ({
        x: Number((pt.x * scale - cx).toFixed(3)),
        y: Number((pt.y * scale - cy).toFixed(3)),
      }));
      if (polygonArea2D(poly) >= 2.0) {
        const usage: ParametricPlotSpec['usage'] = /GREEN|绿/i.test(e.layer)
          ? 'greenbelt'
          : /PLAZA|广场/i.test(e.layer)
            ? 'plaza'
            : 'parcel';
        plots.push({
          id: `PLT-${String(pSeq++).padStart(2, '0')}`,
          name: `${usage === 'greenbelt' ? '景观绿地' : usage === 'plaza' ? '铺装广场' : '总图地块'} (${e.handle})`,
          usage,
          polygon: poly,
          elevationM: usage === 'parcel' ? -0.35 : -0.28,
          thicknessM: 0.08,
          sourceHandle: e.handle,
        });
      }
      continue;
    }

    // 3. Building Walls & Curved Curtain Walls
    const isCurtainEnt = curtainLayers.has(e.layer);
    if (e.layer !== wallLayer && !isCurtainEnt) continue;

    if (e.type === 'ARC') {
      const v0 = e.vertices[0];
      const vEnd = e.vertices[e.vertices.length - 1];
      const rawBulge = typeof e.rawProperties?.bulge === 'number' ? e.rawProperties.bulge : 0.35;
      walls.push({
        id: `W${String(wSeq++).padStart(2, '0')}`,
        name: `${isCurtainEnt ? '弧形幕墙' : '弧形外墙'} (${e.handle})`,
        x1: Number((v0.x * scale - cx).toFixed(3)),
        y1: Number((v0.y * scale - cy).toFixed(3)),
        x2: Number((vEnd.x * scale - cx).toFixed(3)),
        y2: Number((vEnd.y * scale - cy).toFixed(3)),
        exterior: true,
        bulge: rawBulge,
        isCurtain: isCurtainEnt,
        sourceHandle: e.handle,
      });
    } else if (e.type === 'LINE') {
      const x1 = Number((e.vertices[0].x * scale - cx).toFixed(3));
      const y1 = Number((e.vertices[0].y * scale - cy).toFixed(3));
      const x2 = Number((e.vertices[1].x * scale - cx).toFixed(3));
      const y2 = Number((e.vertices[1].y * scale - cy).toFixed(3));
      const isExtLine = isCurtainEnt || (!hasWallPolyline && isOnOuterWallPerimeter(x1, y1, x2, y2));
      walls.push({
        id: `W${String(wSeq++).padStart(2, '0')}`,
        name: `${isCurtainEnt ? '幕墙段' : isExtLine ? '外墙段' : '墙段'} ${e.handle}`,
        x1,
        y1,
        x2,
        y2,
        exterior: isExtLine,
        bulge: 0,
        isCurtain: isCurtainEnt,
        sourceHandle: e.handle,
      });
    } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
      const isOuterPoly = isCurtainEnt || e.handle === primaryWallPolyHandle;
      const pts = e.vertices;
      const count = e.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const segBulge =
          typeof e.rawProperties?.[`bulge_${i}`] === 'number'
            ? Number(e.rawProperties[`bulge_${i}`])
            : 0;
        walls.push({
          id: `W${String(wSeq++).padStart(2, '0')}`,
          name: `${isCurtainEnt ? '幕墙段' : isOuterPoly ? '外墙段' : '内墙段'} ${i + 1} (${e.handle})`,
          x1: Number((a.x * scale - cx).toFixed(3)),
          y1: Number((a.y * scale - cy).toFixed(3)),
          x2: Number((b.x * scale - cx).toFixed(3)),
          y2: Number((b.y * scale - cy).toFixed(3)),
          exterior: isOuterPoly,
          bulge: segBulge,
          isCurtain: isCurtainEnt,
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
        bulge: 0,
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

  const finalWalls: ParametricWallSpec[] = walls.length
    ? walls
    : [
        { id: 'W01', name: '外墙 1', x1: -18, y1: -7.2, x2: 18, y2: -7.2, exterior: true, bulge: 0 },
        { id: 'W02', name: '外墙 2', x1: 18, y1: -7.2, x2: 18, y2: 7.2, exterior: true, bulge: 0 },
        { id: 'W03', name: '外墙 3', x1: 18, y1: 7.2, x2: -18, y2: 7.2, exterior: true, bulge: 0 },
        { id: 'W04', name: '外墙 4', x1: -18, y1: 7.2, x2: -18, y2: -7.2, exterior: true, bulge: 0 },
      ];

  const firstStraightExtWall =
    finalWalls.find((w) => w.exterior && !w.isCurtain && Math.abs(w.bulge ?? 0) < 0.05 && wallEffectiveLengthM(w) >= 10) ??
    finalWalls.find((w) => w.exterior && !w.isCurtain && wallEffectiveLengthM(w) >= 6);

  const openings: ParametricOpeningSpec[] = [];
  if (firstStraightExtWall) {
    const wLen = wallEffectiveLengthM(firstStraightExtWall);
    if (wLen >= 5.0) {
      openings.push({
        id: 'D01',
        kind: 'door',
        wallId: firstStraightExtWall.id,
        offsetM: Number(Math.min(2.0, wLen * 0.2).toFixed(2)),
        widthM: Number(Math.min(2.2, wLen * 0.3).toFixed(2)),
        heightM: 2.3,
        sillM: 0,
      });
    }
    if (wLen >= 10.0) {
      openings.push({
        id: 'N01',
        kind: 'window',
        wallId: firstStraightExtWall.id,
        offsetM: 6.0,
        widthM: Number(Math.min(3.2, wLen - 6.5).toFixed(2)),
        heightM: 1.6,
        sillM: 0.9,
      });
    }
  }

  const hasExtractedSite = roads.length > 0 || plots.length > 0;
  const fallbackSite = buildDefaultMasterplanSurround(finalWalls);

  return {
    sourceVersionId: drawing.resourceVersionId,
    sourceFileName: drawing.fileName,
    unitCalibrated: drawing.coordinateSystem.calibrated,
    wallLayer,
    floors,
    walls: finalWalls,
    openings,
    devices,
    facadeStyle: 'curtain_wall',
    roofType: 'flat',
    roofPitchDeg: 22,
    roofOverhangM: 0.6,
    parapetHeightM: 0.65,
    includePodium: true,
    includeEntrance: true,
    siteEnabled: hasExtractedSite,
    plots: plots.length > 0 ? plots : fallbackSite.plots,
    roads: roads.length > 0 ? roads : fallbackSite.roads,
  };
}

/**
 * Extrudes a 3D planar polygon along a thickness normal vector [-thick/2, +thick/2] into a watertight BufferGeometry.
 */
function buildThickClippedPolygonGeometry(poly: Vec3Plain[], normalXZ: { x: number; z: number }, thicknessM: number): THREE.BufferGeometry | null {
  if (poly.length < 3 || thicknessM < 0.01) return null;
  // Ensure polygon winding faces +normalXZ so front, back, and rim triangles form an outward-oriented manifold solid
  let ordered = poly;
  {
    const ux = poly[1].x - poly[0].x, uy = poly[1].y - poly[0].y, uz = poly[1].z - poly[0].z;
    const vx = poly[2].x - poly[0].x, vy = poly[2].y - poly[0].y, vz = poly[2].z - poly[0].z;
    const cxN = uy * vz - uz * vy;
    const czN = ux * vy - uy * vx;
    if (cxN * normalXZ.x + czN * normalXZ.z < 0) {
      ordered = [...poly].reverse();
    }
  }
  const halfT = thicknessM / 2;
  const ox = normalXZ.x * halfT;
  const oz = normalXZ.z * halfT;

  const front = ordered.map((p) => ({ x: p.x + ox, y: p.y, z: p.z + oz }));
  const back = ordered.map((p) => ({ x: p.x - ox, y: p.y, z: p.z - oz }));

  const positions: number[] = [];
  const pushTri = (a: Vec3Plain, b: Vec3Plain, c: Vec3Plain) => {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (area2 < 1e-7) return;
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };

  // Fan triangulation of convex clipped polygon (Sutherland-Hodgman on convex quad produces convex polygon)
  for (let i = 1; i + 1 < ordered.length; i++) {
    pushTri(front[0], front[i], front[i + 1]);
    pushTri(back[0], back[i + 1], back[i]);
  }
  for (let i = 0; i < ordered.length; i++) {
    const j = (i + 1) % ordered.length;
    pushTri(front[i], back[i], back[j]);
    pushTri(front[i], back[j], front[j]);
  }

  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Extrudes a 2D plan polygon (CAD XY in meters -> Three.js X, -Y in XZ plane) along Y [baseY, baseY + heightM].
 */
function buildHorizontalExtrudedPolygonMesh(
  name: string,
  poly2D: CadPoint2D[],
  baseY: number,
  heightM: number,
  material: THREE.Material
): THREE.Mesh | null {
  if (!poly2D || poly2D.length < 3 || heightM < 0.005 || polygonArea2D(poly2D) < 0.02) return null;
  const shape = new THREE.Shape();
  // Map CAD (x, y) to Shape (x, y); after rotateX(-PI/2), Shape (x, y, z_extrude) -> World (x, z_extrude, -y)!
  shape.moveTo(poly2D[0].x, poly2D[0].y);
  for (let i = 1; i < poly2D.length; i++) {
    shape.lineTo(poly2D[i].x, poly2D[i].y);
  }
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, { depth: heightM, bevelEnabled: false, steps: 1 });
  geom.rotateX(-Math.PI / 2);
  geom.translate(0, baseY, 0);
  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom, material);
  mesh.name = name;
  return mesh;
}

/**
 * Builds a clean-room Three.js Y-up scene (glTF standard Y-up, local meters) from ParametricBuildingConfig.
 * Supports:
 * - Multi-storey straight & curved walls + curved mullioned glass curtain walls
 * - Flat parapet roofs AND boolean plane-clipped Gable / Hip / Shed sloped roofs
 * - Masterplan land parcels, plazas, greenbelts, and mitered carriageways with raised curbs
 */
export function buildParametricBuildingScene(cfg: ParametricBuildingConfig): THREE.Scene {
  const scene = new THREE.Scene();
  scene.name = 'CADStudio_ParametricBuilding';

  const matConcrete = new THREE.MeshStandardMaterial({ name: 'Concrete', color: 0xb7c4ce, roughness: 0.85, metalness: 0.05 });
  const matWallExt = new THREE.MeshStandardMaterial({ name: 'ExteriorWall', color: 0xcbd5df, roughness: 0.72, metalness: 0.08 });
  const matWallInt = new THREE.MeshStandardMaterial({ name: 'InteriorWall', color: 0xe2e8f0, roughness: 0.8, metalness: 0.04 });
  const matGlass = new THREE.MeshStandardMaterial({ name: 'CurtainGlass', color: 0x5b95be, roughness: 0.2, metalness: 0.35, transparent: true, opacity: 0.76 });
  const matMullion = new THREE.MeshStandardMaterial({ name: 'CurtainMullion', color: 0x3b4d5e, roughness: 0.4, metalness: 0.65 });
  const matDoor = new THREE.MeshStandardMaterial({ name: 'DoorLeaf', color: 0x94795d, roughness: 0.6, metalness: 0.1 });
  const matDevice = new THREE.MeshStandardMaterial({ name: 'Equipment', color: 0xd99b43, roughness: 0.45, metalness: 0.3 });
  const matRoofTile = new THREE.MeshStandardMaterial({ name: 'SlopedRoof', color: 0x53687e, roughness: 0.65, metalness: 0.15, side: THREE.DoubleSide });
  const matRoadAsphalt = new THREE.MeshStandardMaterial({ name: 'RoadAsphalt', color: 0x39424c, roughness: 0.9, metalness: 0.05 });
  const matRoadCurb = new THREE.MeshStandardMaterial({ name: 'RoadCurb', color: 0x9aa6b2, roughness: 0.8, metalness: 0.05 });
  const matPlotParcel = new THREE.MeshStandardMaterial({ name: 'SiteParcel', color: 0xd8dee4, roughness: 0.92, metalness: 0.02 });
  const matPlotGreen = new THREE.MeshStandardMaterial({ name: 'SiteGreenbelt', color: 0x6ea075, roughness: 0.88, metalness: 0.02 });
  const matPlotPlaza = new THREE.MeshStandardMaterial({ name: 'SitePlaza', color: 0xc5beb3, roughness: 0.82, metalness: 0.04 });

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const w of cfg.walls) {
    const arcPts = sampleBulgeArc2D({ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }, w.bulge ?? 0, 0.8);
    for (const pt of arcPts) {
      minX = Math.min(minX, pt.x);
      maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y);
      maxY = Math.max(maxY, pt.y);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = -18; maxX = 18; minY = -7.2; maxY = 7.2;
  }
  const spanX = Math.max(2, maxX - minX);
  const spanZ = Math.max(2, maxY - minY);
  const centerX = (minX + maxX) / 2;
  const centerZ = -(minY + maxY) / 2;
  const worldMinZ = -maxY;
  const worldMaxZ = -minY;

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

  const addCurvedOrCurtainWall = (
    parent: THREE.Group,
    floorId: string,
    w: ParametricWallSpec,
    wallBaseY: number,
    wallHeightM: number,
    wallThicknessM: number
  ) => {
    const pts = sampleBulgeArc2D({ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }, w.bulge ?? 0, 0.65);
    if (pts.length < 2) return;
    const isGlassCurtain = Boolean(w.isCurtain) || (w.exterior && cfg.facadeStyle === 'curtain_wall' && Math.abs(w.bulge ?? 0) > 1e-3);

    if (isGlassCurtain) {
      const mullionW = 0.065;
      const mullionD = Math.max(0.12, wallThicknessM * 0.6);
      let accLen = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segLen = distance2D(a, b);
        if (segLen < 0.02) continue;
        // Curved glass panel
        addWallSegmentBox(parent, `${floorId}_${w.id}_CurtainGlass_${i + 1}`, a.x, a.y, b.x, b.y, wallBaseY + 0.06, Math.max(0.2, wallHeightM - 0.12), 0.04, matGlass);
        // Bottom & top aluminum transoms
        addWallSegmentBox(parent, `${floorId}_${w.id}_TransomBot_${i + 1}`, a.x, a.y, b.x, b.y, wallBaseY, 0.06, mullionD, matMullion);
        addWallSegmentBox(parent, `${floorId}_${w.id}_TransomTop_${i + 1}`, a.x, a.y, b.x, b.y, wallBaseY + wallHeightM - 0.06, 0.06, mullionD, matMullion);
        if (wallHeightM >= 2.2) {
          addWallSegmentBox(parent, `${floorId}_${w.id}_TransomMid_${i + 1}`, a.x, a.y, b.x, b.y, wallBaseY + 0.95, 0.05, mullionD * 0.9, matMullion);
        }
        // Vertical mullions every ~1.2m or at start/end posts
        if (i === 0 || accLen >= 1.15) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(mullionW, wallHeightM, mullionD), matMullion);
          post.name = `${floorId}_${w.id}_Mullion_${i}`;
          const angle = Math.atan2(-(b.y - a.y), b.x - a.x);
          post.position.set(a.x, wallBaseY + wallHeightM / 2, -a.y);
          post.rotation.y = -angle;
          parent.add(post);
          accLen = 0;
        }
        accLen += segLen;
      }
      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      const endPost = new THREE.Mesh(new THREE.BoxGeometry(mullionW, wallHeightM, mullionD), matMullion);
      endPost.name = `${floorId}_${w.id}_Mullion_End`;
      endPost.position.set(last.x, wallBaseY + wallHeightM / 2, -last.y);
      endPost.rotation.y = -Math.atan2(-(last.y - prev.y), last.x - prev.x);
      parent.add(endPost);
      return;
    }

    // Solid curved wall extruded cleanly as a smooth mitered ribbon
    const ribbon = buildPolylineRibbonPolygon2D(pts, wallThicknessM / 2);
    const curvedMesh = buildHorizontalExtrudedPolygonMesh(
      `${floorId}_${w.id}_CurvedWall`,
      ribbon,
      wallBaseY,
      wallHeightM,
      w.exterior ? matWallExt : matWallInt
    );
    if (curvedMesh) {
      parent.add(curvedMesh);
    }
  };

  let elevY = 0;
  for (const floor of cfg.floors) {
    if (!floor.visible) {
      elevY += floor.heightM;
      continue;
    }
    const floorGroup = new THREE.Group();
    floorGroup.name = `${floor.id}_${floor.name}`;

    // Slab (if curved exterior walls exist, extend slab bounding footprint cleanly)
    const slabMesh = new THREE.Mesh(new THREE.BoxGeometry(spanX, floor.slabThicknessM, spanZ), matConcrete);
    slabMesh.name = `${floor.id}_Slab`;
    slabMesh.position.set(centerX, elevY + floor.slabThicknessM / 2, centerZ);
    floorGroup.add(slabMesh);

    const wallBaseY = elevY + floor.slabThicknessM;
    for (const w of cfg.walls) {
      const hasArc = Math.abs(w.bulge ?? 0) > 1e-3;
      if (hasArc || w.isCurtain) {
        addCurvedOrCurtainWall(floorGroup, floor.id, w, wallBaseY, floor.wallHeightM, floor.wallThicknessM);
        continue;
      }

      const totalLen = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
      if (totalLen < 0.05) continue;
      const ux = (w.x2 - w.x1) / totalLen;
      const uy = (w.y2 - w.y1) / totalLen;
      const wallOpenings = cfg.openings
        .filter((o) => o.wallId === w.id && o.offsetM >= 0 && o.offsetM + o.widthM <= totalLen + 1e-3)
        .sort((a, b) => a.offsetM - b.offsetM);

      const mat = w.exterior ? matWallExt : matWallInt;
      let cursor = 0;
      for (const op of wallOpenings) {
        if (op.offsetM > cursor + 0.02) {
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
          Math.min(op.heightM, Math.max(0.2, floor.wallHeightM - op.sillM)),
          0.07,
          op.kind === 'window' ? matGlass : matDoor
        );
        cursor = Math.max(cursor, op.offsetM + op.widthM);
      }
      if (cursor + 0.02 < totalLen) {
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

    const hasDedicatedCurtain = cfg.walls.some((w) => w.isCurtain || Math.abs(w.bulge ?? 0) > 1e-3);
    if (cfg.facadeStyle !== 'concrete' && !hasDedicatedCurtain) {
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

  // Roof + Boolean Plane-Clipped Gable Walls + Podium
  const roofGroup = new THREE.Group();
  roofGroup.name = 'RF_RoofAndPodium';
  const roofType: ParametricRoofType = cfg.roofType ?? 'flat';
  const pitchDeg = Math.max(5, Math.min(50, cfg.roofPitchDeg ?? 22));
  const overhang = Math.max(0.1, Math.min(2.5, cfg.roofOverhangM ?? 0.6));

  if (roofType === 'flat' || (cfg.roofPitchDeg ?? 22) <= 0.5) {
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
  } else {
    // Ceiling tie slab
    const atticSlab = new THREE.Mesh(new THREE.BoxGeometry(spanX + 0.1, 0.18, spanZ + 0.1), matConcrete);
    atticSlab.name = 'Roof_AtticSlab';
    atticSlab.position.set(centerX, elevY + 0.09, centerZ);
    roofGroup.add(atticSlab);

    const eaveY = elevY + 0.18;
    const tanA = Math.tan((pitchDeg * Math.PI) / 180);
    const roofPlanes: Array<{ n: Vec3Plain; d: number }> = [];
    let maxRidgeDelta = 0;

    if (roofType === 'gable') {
      maxRidgeDelta = (spanZ / 2) * tanA;
      // Plane 1 (North half z <= centerZ): y - tanA * z - (eaveY - tanA * worldMinZ) <= 0
      roofPlanes.push({ n: { x: 0, y: 1, z: -tanA }, d: -(eaveY - tanA * worldMinZ) });
      // Plane 2 (South half z >= centerZ): y + tanA * z - (eaveY + tanA * worldMaxZ) <= 0
      roofPlanes.push({ n: { x: 0, y: 1, z: tanA }, d: -(eaveY + tanA * worldMaxZ) });

      // Sloped roof deck slabs with eave overhang.
      // Note: In Three.js right-handed space, R_x(theta) maps local (0, 0, +z) -> (0, -z*sin(theta), +z*cos(theta)).
      // Therefore northDeck (ridge at +z_local) requires rotation.x = -pitchRad, and southDeck (ridge at -z_local) requires +pitchRad.
      const halfSpanOver = spanZ / 2 + overhang;
      const pitchRad = (pitchDeg * Math.PI) / 180;
      const slopeLen = halfSpanOver / Math.cos(pitchRad);
      const deckThick = 0.16;
      const ridgeY = eaveY + maxRidgeDelta;
      const deckMidY = ridgeY - (halfSpanOver * tanA) / 2 + (deckThick / 2) * Math.cos(pitchRad);

      const northDeck = new THREE.Mesh(new THREE.BoxGeometry(spanX + overhang * 2, deckThick, slopeLen), matRoofTile);
      northDeck.name = 'Roof_GableSlope_North';
      northDeck.position.set(centerX, deckMidY, centerZ - halfSpanOver / 2);
      northDeck.rotation.x = -pitchRad;
      roofGroup.add(northDeck);

      const southDeck = new THREE.Mesh(new THREE.BoxGeometry(spanX + overhang * 2, deckThick, slopeLen), matRoofTile);
      southDeck.name = 'Roof_GableSlope_South';
      southDeck.position.set(centerX, deckMidY, centerZ + halfSpanOver / 2);
      southDeck.rotation.x = pitchRad;
      roofGroup.add(southDeck);

      const ridgeCap = new THREE.Mesh(new THREE.BoxGeometry(spanX + overhang * 2 + 0.08, 0.22, 0.28), matMullion);
      ridgeCap.name = 'Roof_RidgeCap';
      ridgeCap.position.set(centerX, ridgeY + deckThick * Math.cos(pitchRad) + 0.04, centerZ);
      roofGroup.add(ridgeCap);
    } else if (roofType === 'shed') {
      maxRidgeDelta = spanZ * tanA;
      // Single mono-pitch roof plane rising from worldMaxZ (south low eave) toward worldMinZ (north high eave)
      roofPlanes.push({ n: { x: 0, y: 1, z: tanA }, d: -(eaveY + tanA * worldMaxZ) });

      const fullSpanOver = spanZ + overhang * 2;
      const pitchRad = (pitchDeg * Math.PI) / 180;
      const slopeLen = fullSpanOver / Math.cos(pitchRad);
      const deckThick = 0.18;
      const shedDeck = new THREE.Mesh(new THREE.BoxGeometry(spanX + overhang * 2, deckThick, slopeLen), matRoofTile);
      shedDeck.name = 'Roof_ShedSlope';
      shedDeck.position.set(centerX, eaveY + maxRidgeDelta / 2 + (deckThick / 2) * Math.cos(pitchRad), centerZ);
      // North end is -z_local (high) and south end is +z_local (low) -> rotation.x = +pitchRad
      shedDeck.rotation.x = pitchRad;
      roofGroup.add(shedDeck);
    } else {
      // 'hip' (4-way pitched hip roof)
      const shortHalf = Math.min(spanX, spanZ) / 2;
      maxRidgeDelta = shortHalf * tanA;
      roofPlanes.push(
        { n: { x: 0, y: 1, z: -tanA }, d: -(eaveY - tanA * worldMinZ) },
        { n: { x: 0, y: 1, z: tanA }, d: -(eaveY + tanA * worldMaxZ) },
        { n: { x: -tanA, y: 1, z: 0 }, d: -(eaveY - tanA * minX) },
        { n: { x: tanA, y: 1, z: 0 }, d: -(eaveY + tanA * maxX) }
      );

      // Exact hip roof outer vertices with overhang
      const oxMin = minX - overhang, oxMax = maxX + overhang;
      const ozMin = worldMinZ - overhang, ozMax = worldMaxZ + overhang;
      const eaveLowY = eaveY - overhang * tanA;
      const ridgeY = eaveY + maxRidgeDelta;
      const positions: number[] = [];
      const addFace = (pts: Vec3Plain[]) => {
        for (let i = 1; i + 1 < pts.length; i++) {
          positions.push(
            pts[0].x, pts[0].y, pts[0].z,
            pts[i].x, pts[i].y, pts[i].z,
            pts[i + 1].x, pts[i + 1].y, pts[i + 1].z
          );
        }
      };

      const cNW = { x: oxMin, y: eaveLowY, z: ozMin };
      const cNE = { x: oxMax, y: eaveLowY, z: ozMin };
      const cSE = { x: oxMax, y: eaveLowY, z: ozMax };
      const cSW = { x: oxMin, y: eaveLowY, z: ozMax };

      if (spanX >= spanZ) {
        const rxMin = minX + spanZ / 2;
        const rxMax = maxX - spanZ / 2;
        const rW = { x: rxMin, y: ridgeY, z: centerZ };
        const rE = { x: rxMax, y: ridgeY, z: centerZ };
        addFace([cNW, rW, rE, cNE]); // North trapezoid
        addFace([cSE, rE, rW, cSW]); // South trapezoid
        addFace([cSW, rW, cNW]);     // West hip triangle
        addFace([cNE, rE, cSE]);     // East hip triangle
      } else {
        const rzMin = worldMinZ + spanX / 2;
        const rzMax = worldMaxZ - spanX / 2;
        const rN = { x: centerX, y: ridgeY, z: rzMin };
        const rS = { x: centerX, y: ridgeY, z: rzMax };
        addFace([cNW, rN, cNE]);
        addFace([cSE, rS, cSW]);
        addFace([cSW, rS, rN, cNW]);
        addFace([cNE, rN, rS, cSE]);
      }
      const hipGeom = new THREE.BufferGeometry();
      hipGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      hipGeom.computeVertexNormals();
      const hipMesh = new THREE.Mesh(hipGeom, matRoofTile);
      hipMesh.name = 'Roof_HipDeck';
      roofGroup.add(hipMesh);
    }

    // Boolean half-space clip every exterior/gable wall upward extension against the roof planes!
    const topThick = cfg.floors[cfg.floors.length - 1]?.wallThicknessM ?? 0.24;
    const upperCapY = eaveY + maxRidgeDelta + 0.5;
    for (const w of cfg.walls) {
      if (!w.exterior) continue;
      const segPts = sampleBulgeArc2D({ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }, w.bulge ?? 0, 0.8);
      for (let s = 0; s < segPts.length - 1; s++) {
        const a = segPts[s];
        const b = segPts[s + 1];
        const segLen = distance2D(a, b);
        if (segLen < 0.05) continue;
        const az = -a.y;
        const bz = -b.y;
        let poly: Vec3Plain[] = [
          { x: a.x, y: eaveY, z: az },
          { x: b.x, y: eaveY, z: bz },
          { x: b.x, y: upperCapY, z: bz },
          { x: a.x, y: upperCapY, z: az },
        ];
        for (const pl of roofPlanes) {
          poly = clipPolygonByPlane3D(poly, pl.n, pl.d);
          if (poly.length < 3) break;
        }
        if (poly.length >= 3) {
          const dx = b.x - a.x;
          const dz = bz - az;
          const dLen = Math.hypot(dx, dz) || 1;
          const normalXZ = { x: -dz / dLen, z: dx / dLen };
          const gableGeom = buildThickClippedPolygonGeometry(poly, normalXZ, topThick);
          if (gableGeom) {
            const gableMesh = new THREE.Mesh(gableGeom, w.isCurtain ? matGlass : matWallExt);
            gableMesh.name = `GableWall_Clipped_${w.id}_${s + 1}`;
            roofGroup.add(gableMesh);
          }
        }
      }
    }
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

  // Masterplan Site Plots & Roads
  if (cfg.siteEnabled) {
    const siteGroup = new THREE.Group();
    siteGroup.name = 'SITE_MasterplanRoadsAndPlots';

    for (const plt of cfg.plots ?? []) {
      const mat =
        plt.usage === 'greenbelt'
          ? matPlotGreen
          : plt.usage === 'plaza'
            ? matPlotPlaza
            : matPlotParcel;
      const mesh = buildHorizontalExtrudedPolygonMesh(
        `Plot_${plt.id}_${plt.usage}`,
        plt.polygon,
        plt.elevationM,
        Math.max(0.04, plt.thicknessM),
        mat
      );
      if (mesh) siteGroup.add(mesh);
    }

    for (const rd of cfg.roads ?? []) {
      const halfW = Math.max(1.0, rd.widthM / 2);
      const roadPoly = buildPolylineRibbonPolygon2D(rd.centerline, halfW, 0);
      const roadMesh = buildHorizontalExtrudedPolygonMesh(
        `Road_${rd.id}_Carriageway`,
        roadPoly,
        rd.elevationM,
        0.1,
        matRoadAsphalt
      );
      if (roadMesh) siteGroup.add(roadMesh);

      const curbW = Math.max(0.15, rd.curbWidthM || 0.3);
      for (const side of [-1, 1] as const) {
        const curbPoly = buildPolylineRibbonPolygon2D(
          rd.centerline,
          curbW / 2,
          side * (halfW + curbW / 2)
        );
        const curbMesh = buildHorizontalExtrudedPolygonMesh(
          `Road_${rd.id}_Curb_${side > 0 ? 'L' : 'R'}`,
          curbPoly,
          rd.elevationM,
          0.18,
          matRoadCurb
        );
        if (curbMesh) siteGroup.add(curbMesh);
      }
    }

    if (siteGroup.children.length > 0) {
      scene.add(siteGroup);
    }
  }

  scene.updateMatrixWorld(true);
  return scene;
}

/**
 * Deterministic 3D Parametric Model Quality Inspector (5-Dimension Engineering Quality Gate).
 * Ensures generated 3D models (from manual config or AI planning) are physically sane, closed, collision-free, and watertight-clean.
 */
export function evaluateParametricModelQuality(cfg: ParametricBuildingConfig): ModelQualityReport {
  const checks: ModelQualityCheckItem[] = [];
  let score = 100;

  // 1. Scale & Unit Dimension Bounds
  const visibleFloors = cfg.floors.filter((f) => f.visible);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const w of cfg.walls) {
    minX = Math.min(minX, w.x1, w.x2);
    maxX = Math.max(maxX, w.x1, w.x2);
    minY = Math.min(minY, w.y1, w.y2);
    maxY = Math.max(maxY, w.y1, w.y2);
  }
  const spanX = Number.isFinite(minX) ? maxX - minX : 0;
  const spanY = Number.isFinite(minY) ? maxY - minY : 0;

  if (visibleFloors.length === 0) {
    score -= 45;
    checks.push({
      code: 'NO_VISIBLE_FLOOR',
      category: 'scale_unit',
      severity: 'error',
      title: '无可见楼层',
      detail: '当前模型启用楼层数为 0，无法生成有效建筑主体。',
      autoFixable: true,
    });
  }
  const badFloorDim = cfg.floors.find(
    (f) =>
      f.heightM < 2.2 ||
      f.heightM > 15 ||
      f.wallHeightM > f.heightM ||
      f.wallThicknessM < 0.08 ||
      f.wallThicknessM > 1.2 ||
      f.slabThicknessM < 0.06 ||
      f.slabThicknessM > 0.8
  );
  if (badFloorDim || spanX > 800 || spanY > 800) {
    score -= 30;
    checks.push({
      code: 'UNIT_DIMENSION_ANOMALY',
      category: 'scale_unit',
      severity: 'error',
      title: '物理量纲或层高参数超出工程合理区间',
      detail:
        spanX > 800 || spanY > 800
          ? `平面跨度达 ${spanX.toFixed(1)}m × ${spanY.toFixed(1)}m，疑似毫米坐标未折算为米制。`
          : `楼层 ${badFloorDim?.name} 参数异常 (层高 ${badFloorDim?.heightM}m, 墙高 ${badFloorDim?.wallHeightM}m, 墙厚 ${badFloorDim?.wallThicknessM}m)。`,
      autoFixable: true,
    });
  } else {
    checks.push({
      code: 'UNIT_DIMENSION_OK',
      category: 'scale_unit',
      severity: 'pass',
      title: '米制物理量纲与层高板厚合规',
      detail: `建筑平面跨度 ${spanX.toFixed(2)}m × ${spanY.toFixed(2)}m，${visibleFloors.length} 个启用楼层层高与墙板厚度均处于建筑规范区间。`,
      autoFixable: false,
    });
  }

  // 2. Exterior Wall Perimeter Closure & Degenerate Segments
  const extWalls = cfg.walls.filter((w) => w.exterior);
  const endpoints: Array<{ wallId: string; x: number; y: number }> = [];
  let zeroLenWalls = 0;
  for (const w of cfg.walls) {
    if (wallEffectiveLengthM(w) < 0.05) zeroLenWalls++;
  }
  for (const w of extWalls) {
    endpoints.push({ wallId: w.id, x: w.x1, y: w.y1 }, { wallId: w.id, x: w.x2, y: w.y2 });
  }
  let connectedEndpoints = 0;
  for (let i = 0; i < endpoints.length; i++) {
    const ep = endpoints[i];
    const hasNeighbor = endpoints.some(
      (other, j) => i !== j && Math.hypot(ep.x - other.x, ep.y - other.y) <= 0.15
    );
    if (hasNeighbor) connectedEndpoints++;
  }
  const danglingEndpointCount = endpoints.length - connectedEndpoints;
  const perimeterClosedRatio = endpoints.length > 0 ? Number((connectedEndpoints / endpoints.length).toFixed(3)) : 0;

  // Approximate enclosed footprint area
  const footprintAreaSqm = Number((Math.max(0, spanX) * Math.max(0, spanY)).toFixed(2));

  if (danglingEndpointCount > 0 || zeroLenWalls > 0 || extWalls.length < 3) {
    score -= Math.min(25, danglingEndpointCount * 6 + zeroLenWalls * 5 + (extWalls.length < 3 ? 15 : 0));
    checks.push({
      code: 'WALL_CLOSURE_GAP',
      category: 'wall_closure',
      severity: 'warning',
      title: '外墙轮廓存在未闭合端点或退化短墙',
      detail: `检出 ${danglingEndpointCount} 个悬空墙体端点（闭合率 ${(perimeterClosedRatio * 100).toFixed(0)}%），退化极短墙段 ${zeroLenWalls} 条。`,
      autoFixable: true,
    });
  } else {
    checks.push({
      code: 'WALL_CLOSURE_OK',
      category: 'wall_closure',
      severity: 'pass',
      title: '建筑外墙围护结构 100% 闭合',
      detail: `${extWalls.length} 段外墙端点全部在 ≤0.15m 容差内精确交汇，外包基底面积约 ${footprintAreaSqm} m²。`,
      autoFixable: false,
    });
  }

  // 3. Door & Window Opening Bounds & Overlap Check
  const minFloorWallH = visibleFloors.reduce((acc, f) => Math.min(acc, f.wallHeightM), 3.2);
  let validOpenings = 0;
  let openingIssues = 0;
  const byWall = new Map<string, ParametricOpeningSpec[]>();
  for (const op of cfg.openings) {
    const host = cfg.walls.find((w) => w.id === op.wallId);
    const hostLen = host ? wallEffectiveLengthM(host) : 0;
    if (
      !host ||
      op.widthM <= 0.1 ||
      op.heightM <= 0.1 ||
      op.offsetM < -1e-3 ||
      op.offsetM + op.widthM > hostLen + 0.02 ||
      op.sillM < -1e-3 ||
      op.sillM + op.heightM > minFloorWallH + 0.02
    ) {
      openingIssues++;
    } else {
      validOpenings++;
      const arr = byWall.get(op.wallId) ?? [];
      arr.push(op);
      byWall.set(op.wallId, arr);
    }
  }
  for (const [, list] of byWall) {
    const sorted = [...list].sort((a, b) => a.offsetM - b.offsetM);
    for (let i = 0; i + 1 < sorted.length; i++) {
      if (sorted[i].offsetM + sorted[i].widthM > sorted[i + 1].offsetM + 0.01) {
        openingIssues++;
      }
    }
  }
  const validOpeningRatio =
    cfg.openings.length > 0 ? Number((Math.max(0, cfg.openings.length - openingIssues) / cfg.openings.length).toFixed(3)) : 1;

  if (openingIssues > 0) {
    score -= Math.min(18, openingIssues * 6);
    checks.push({
      code: 'OPENING_OUT_OF_BOUNDS',
      category: 'opening_bounds',
      severity: 'warning',
      title: '部分门窗洞口越出宿主墙段或互相重叠',
      detail: `共 ${openingIssues} 处门窗洞口偏移/高度超出宿主墙体有效范围或发生水平碰撞。`,
      autoFixable: true,
    });
  } else {
    checks.push({
      code: 'OPENING_BOUNDS_OK',
      category: 'opening_bounds',
      severity: 'pass',
      title: '门窗洞口宿主几何边界校验通过',
      detail: `${cfg.openings.length} 个门窗构件全部位于宿主墙段净高与净长范围内，无碰撞重叠。`,
      autoFixable: false,
    });
  }

  // 4. Curved Curtain Wall & Sloped Roof Bounds
  const curvedWallCount = cfg.walls.filter((w) => Math.abs(w.bulge ?? 0) > 1e-3).length;
  const roofType = cfg.roofType ?? 'flat';
  const pitch = cfg.roofPitchDeg ?? 22;
  const extremeBulge = cfg.walls.some((w) => Math.abs(w.bulge ?? 0) > 2.2);
  if (extremeBulge || (roofType !== 'flat' && (pitch < 4 || pitch > 52))) {
    score -= 12;
    checks.push({
      code: 'ROOF_OR_ARC_EXTREME',
      category: 'roof_curtain',
      severity: 'warning',
      title: '斜屋顶坡角或弧形幕墙曲率超出常规区间',
      detail: `当前屋顶类型 ${roofType} (坡角 ${pitch}°)，弧形墙段 ${curvedWallCount} 条。建议坡角保持 5°~48°，弧形 bulge 保持 [-1.5, 1.5]。`,
      autoFixable: true,
    });
  } else {
    checks.push({
      code: 'ROOF_CURTAIN_OK',
      category: 'roof_curtain',
      severity: 'pass',
      title: '立面幕墙曲率与屋顶布尔裁剪几何正常',
      detail: `屋顶模式：${roofType}${roofType !== 'flat' ? ` (${pitch}° 坡角半空间布尔裁剪山墙)` : ''}；弧形墙/幕墙段：${curvedWallCount} 条。`,
      autoFixable: false,
    });
  }

  // 5. Real Generated Three.js Scene Mesh & Triangle Integrity Inspection
  const scene = buildParametricBuildingScene(cfg);
  let meshCount = 0;
  let triangleCount = 0;
  let degenerateTriangleCount = 0;
  let nanVertexCount = 0;
  const box = new THREE.Box3();

  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    meshCount++;
    const geom = obj.geometry as THREE.BufferGeometry;
    const pos = geom.getAttribute('position');
    if (!pos) return;
    box.expandByObject(obj);

    for (let i = 0; i < pos.count; i++) {
      if (!Number.isFinite(pos.getX(i)) || !Number.isFinite(pos.getY(i)) || !Number.isFinite(pos.getZ(i))) {
        nanVertexCount++;
      }
    }

    const idx = geom.getIndex();
    const triTotal = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    triangleCount += triTotal;

    const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), cr = new THREE.Vector3();
    for (let t = 0; t < triTotal; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      if (i2 >= pos.count) continue;
      vA.fromBufferAttribute(pos, i0);
      vB.fromBufferAttribute(pos, i1);
      vC.fromBufferAttribute(pos, i2);
      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      cr.crossVectors(e1, e2);
      if (cr.lengthSq() < 1e-12) {
        degenerateTriangleCount++;
      }
    }
  });

  const sizeVec = new THREE.Vector3();
  if (!box.isEmpty()) box.getSize(sizeVec);
  const bboxMeters: [number, number, number] = [
    Number(sizeVec.x.toFixed(2)),
    Number(sizeVec.y.toFixed(2)),
    Number(sizeVec.z.toFixed(2)),
  ];

  if (nanVertexCount > 0 || meshCount === 0 || triangleCount === 0) {
    score = 0;
    checks.push({
      code: 'MESH_CORRUPTED',
      category: 'mesh_integrity',
      severity: 'error',
      title: '三维网格存在非法 NaN 顶点或空几何体（已阻断输出）',
      detail: `网格数 ${meshCount}，三角面 ${triangleCount}，非法 NaN 顶点 ${nanVertexCount}。`,
      autoFixable: true,
    });
  } else {
    checks.push({
      code: 'MESH_INTEGRITY_OK',
      category: 'mesh_integrity',
      severity: 'pass',
      title: '三维网格拓扑与顶点数值检验通过',
      detail: `实测生成 ${meshCount} 个语义构件网格、${triangleCount} 个有效三角面（0 个 NaN 顶点，退化面 ${degenerateTriangleCount}），三维包络 ${bboxMeters[0]} × ${bboxMeters[1]} × ${bboxMeters[2]} m。`,
      autoFixable: false,
    });
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const hasBlockingError = nanVertexCount > 0 || meshCount === 0 || visibleFloors.length === 0 || spanX > 800 || spanY > 800;
  const grade: ModelQualityReport['grade'] = hasBlockingError
    ? 'BLOCKED'
    : score >= 90
      ? 'A'
      : score >= 75
        ? 'B'
        : 'C';

  return {
    score,
    grade,
    passed: !hasBlockingError && score >= 75,
    metrics: {
      footprintAreaSqm,
      perimeterClosedRatio,
      danglingEndpointCount,
      validOpeningRatio,
      curvedWallCount,
      roadCount: cfg.siteEnabled ? (cfg.roads?.length ?? 0) : 0,
      plotCount: cfg.siteEnabled ? (cfg.plots?.length ?? 0) : 0,
      meshCount,
      triangleCount,
      degenerateTriangleCount,
      nanVertexCount,
      bboxMeters,
    },
    checks,
  };
}

/**
 * Deterministically repairs common geometric & LLM parameter defects (mm->m scale mismatch, open wall gaps,
 * out-of-range door/window openings, degenerate walls, extreme roof pitch/arc bulge).
 */
export function autoRepairParametricConfig(input: ParametricBuildingConfig): {
  config: ParametricBuildingConfig;
  fixesApplied: string[];
} {
  const cfg: ParametricBuildingConfig = JSON.parse(JSON.stringify(input)) as ParametricBuildingConfig;
  const fixes: string[] = [];

  // 1. Ensure at least 1 visible floor & normalize accidental millimeter heights
  if (cfg.floors.length === 0) {
    cfg.floors.push({
      id: 'F01',
      name: '1F 首层',
      heightM: 3.6,
      wallHeightM: 3.2,
      slabThicknessM: 0.22,
      wallThicknessM: 0.24,
      visible: true,
    });
    fixes.push('补充缺失默认首层参数');
  }
  if (!cfg.floors.some((f) => f.visible)) {
    cfg.floors[0].visible = true;
    fixes.push('自动启用首层可见性');
  }
  const finiteNum = (v: unknown, fallback: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };

  for (const f of cfg.floors) {
    if (!Number.isFinite(f.heightM) || !Number.isFinite(f.wallHeightM) || !Number.isFinite(f.wallThicknessM) || !Number.isFinite(f.slabThicknessM)) {
      fixes.push(`修复楼层 ${f.id} 非法 NaN 尺寸参数`);
    }
    f.heightM = finiteNum(f.heightM, 3.6);
    f.wallHeightM = finiteNum(f.wallHeightM, 3.2);
    f.wallThicknessM = finiteNum(f.wallThicknessM, 0.24);
    f.slabThicknessM = finiteNum(f.slabThicknessM, 0.22);

    if (f.heightM >= 100) {
      f.heightM = Number((f.heightM / 1000).toFixed(2));
      fixes.push(`将楼层 ${f.id} 毫米层高自动折算为 ${f.heightM} m`);
    }
    if (f.wallHeightM >= 100) f.wallHeightM = Number((f.wallHeightM / 1000).toFixed(2));
    if (f.wallThicknessM >= 10) f.wallThicknessM = Number((f.wallThicknessM / 1000).toFixed(3));
    if (f.slabThicknessM >= 10) f.slabThicknessM = Number((f.slabThicknessM / 1000).toFixed(3));

    f.heightM = Math.max(2.4, Math.min(12.0, f.heightM));
    f.slabThicknessM = Math.max(0.1, Math.min(0.6, f.slabThicknessM));
    f.wallThicknessM = Math.max(0.12, Math.min(0.8, f.wallThicknessM));
    f.wallHeightM = Math.max(2.0, Math.min(f.heightM - f.slabThicknessM, f.wallHeightM));
  }

  // 2. Normalize accidental millimeter wall coordinates
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const w of cfg.walls) {
    minX = Math.min(minX, w.x1, w.x2);
    maxX = Math.max(maxX, w.x1, w.x2);
    minY = Math.min(minY, w.y1, w.y2);
    maxY = Math.max(maxY, w.y1, w.y2);
  }
  if (Number.isFinite(minX) && (maxX - minX > 800 || maxY - minY > 800)) {
    for (const w of cfg.walls) {
      w.x1 = Number((w.x1 * 0.001).toFixed(3));
      w.y1 = Number((w.y1 * 0.001).toFixed(3));
      w.x2 = Number((w.x2 * 0.001).toFixed(3));
      w.y2 = Number((w.y2 * 0.001).toFixed(3));
    }
    fixes.push('检测到毫米级墙体坐标跨度，已自动缩放 0.001 折算为米制');
  }

  // 3. Remove degenerate zero-length / NaN walls & clamp extreme arc bulges
  const beforeWallCount = cfg.walls.length;
  cfg.walls = cfg.walls.filter(
    (w) =>
      Number.isFinite(w.x1) &&
      Number.isFinite(w.y1) &&
      Number.isFinite(w.x2) &&
      Number.isFinite(w.y2) &&
      Math.hypot(w.x2 - w.x1, w.y2 - w.y1) >= 0.05
  );
  if (cfg.walls.length < beforeWallCount) {
    fixes.push(`清理 ${beforeWallCount - cfg.walls.length} 条零长度退化墙段`);
  }
  for (const w of cfg.walls) {
    if (w.bulge !== undefined && !Number.isFinite(w.bulge)) {
      w.bulge = 0;
    } else if (w.bulge !== undefined && Math.abs(w.bulge) > 1.5) {
      w.bulge = Number((Math.sign(w.bulge) * 1.2).toFixed(3));
      fixes.push(`收敛墙段 ${w.id} 过大曲率 bulge 至 ${w.bulge}`);
    }
  }

  // 4. Snap small exterior wall endpoint gaps (<= 1.2m) on BOTH start (x1,y1) and end (x2,y2) vertices to close perimeter
  for (let i = 0; i < cfg.walls.length; i++) {
    const wA = cfg.walls[i];
    if (!wA.exterior) continue;
    for (const which of ['end', 'start'] as const) {
      const px = which === 'end' ? wA.x2 : wA.x1;
      const py = which === 'end' ? wA.y2 : wA.y1;
      const otherSelfX = which === 'end' ? wA.x1 : wA.x2;
      const otherSelfY = which === 'end' ? wA.y1 : wA.y2;

      const isConnected = cfg.walls.some(
        (wB, j) =>
          i !== j &&
          wB.exterior &&
          (Math.hypot(px - wB.x1, py - wB.y1) <= 0.15 || Math.hypot(px - wB.x2, py - wB.y2) <= 0.15)
      );
      if (isConnected) continue;

      let bestDist = 1.2;
      let snapTarget: { x: number; y: number } | null = null;
      for (let j = 0; j < cfg.walls.length; j++) {
        if (i === j || !cfg.walls[j].exterior) continue;
        const wB = cfg.walls[j];
        for (const cand of [
          { x: wB.x1, y: wB.y1 },
          { x: wB.x2, y: wB.y2 },
        ]) {
          // Never collapse wA onto a zero-length segment
          if (Math.hypot(cand.x - otherSelfX, cand.y - otherSelfY) < 0.1) continue;
          const d = Math.hypot(px - cand.x, py - cand.y);
          if (d > 0.15 && d <= bestDist) {
            bestDist = d;
            snapTarget = cand;
          }
        }
      }
      if (snapTarget) {
        if (which === 'end') {
          wA.x2 = snapTarget.x;
          wA.y2 = snapTarget.y;
        } else {
          wA.x1 = snapTarget.x;
          wA.y1 = snapTarget.y;
        }
        fixes.push(`自动吸附闭合外墙 ${wA.id} 悬空${which === 'start' ? '起' : '终'}点 (间隙 ${bestDist.toFixed(2)} m)`);
      }
    }
  }

  // 5. Clamp or drop out-of-bounds / colliding openings
  const minWallH = cfg.floors.filter((f) => f.visible).reduce((acc, f) => Math.min(acc, f.wallHeightM), 3.2);
  const repairedOpenings: ParametricOpeningSpec[] = [];
  const cursorByWall = new Map<string, number>();

  for (const op of [...cfg.openings].sort((a, b) => finiteNum(a.offsetM, 0) - finiteNum(b.offsetM, 0))) {
    const host = cfg.walls.find((w) => w.id === op.wallId);
    if (!host) {
      fixes.push(`移除宿主墙不存在的无效洞口 ${op.id}`);
      continue;
    }
    const rawOffset = finiteNum(op.offsetM, 0.5);
    const rawWidth = finiteNum(op.widthM, 1.2);
    const rawSill = finiteNum(op.sillM, op.kind === 'door' ? 0 : 0.9);
    const rawHeight = finiteNum(op.heightM, op.kind === 'door' ? 2.2 : 1.5);
    const wLen = wallEffectiveLengthM(host);
    const minCursor = cursorByWall.get(op.wallId) ?? 0.15;
    if (wLen - minCursor < 0.5) {
      fixes.push(`移除超出墙段 ${host.id} 剩余空间的碰撞洞口 ${op.id}`);
      continue;
    }
    const newOffset = Number(Math.max(minCursor, Math.min(rawOffset, wLen - 0.5)).toFixed(2));
    const newWidth = Number(Math.max(0.4, Math.min(rawWidth, wLen - newOffset - 0.15)).toFixed(2));
    const newSill = Number(Math.max(0, Math.min(rawSill, minWallH - 0.6)).toFixed(2));
    const newHeight = Number(Math.max(0.5, Math.min(rawHeight, minWallH - newSill - 0.05)).toFixed(2));
    if (
      !Number.isFinite(op.offsetM) ||
      !Number.isFinite(op.widthM) ||
      !Number.isFinite(op.heightM) ||
      Math.abs(newOffset - op.offsetM) > 0.01 ||
      Math.abs(newWidth - op.widthM) > 0.01 ||
      Math.abs(newHeight - op.heightM) > 0.01
    ) {
      fixes.push(`自动修正洞口 ${op.id} 几何边界以匹配墙段 ${host.id}`);
    }
    repairedOpenings.push({
      ...op,
      offsetM: newOffset,
      widthM: newWidth,
      sillM: newSill,
      heightM: newHeight,
    });
    cursorByWall.set(op.wallId, newOffset + newWidth + 0.15);
  }
  cfg.openings = repairedOpenings;

  // 6. Roof pitch clamp
  if (cfg.roofType && cfg.roofType !== 'flat') {
    const p = finiteNum(cfg.roofPitchDeg, 22);
    if (!Number.isFinite(cfg.roofPitchDeg) || p < 5 || p > 48) {
      cfg.roofPitchDeg = Math.max(8, Math.min(45, p));
      fixes.push(`调整斜屋顶坡角至安全区间 ${cfg.roofPitchDeg}°`);
    }
  }

  return { config: cfg, fixesApplied: fixes };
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
