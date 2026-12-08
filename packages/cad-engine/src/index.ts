/**
 * @cad-studio/cad-engine
 *
 * Unified 2D CAD Engine Adapter over MLightCAD MIT packages (@mlightcad/data-model,
 * @mlightcad/three-renderer, @mlightcad/cad-simple-viewer).
 *
 * Compliance boundary:
 * - Zero GPL-3.0 dependencies (@mlightcad/libredwg-converter / libredwg-web / dxf-json are NOT installed).
 * - Renders DXF natively via MIT MLightCAD WebGL engine + local offline TTF fonts & MTEXT worker.
 * - Extracts full typed Drawing snapshots (Layer[], CadEntity[], BlockDefinition[], BlockInstance[]).
 */

import type {
  BlockDefinition,
  BlockInstance,
  BoundingBox2D,
  CadEntity,
  CadPoint2D,
  Drawing,
  Layer,
  LayerSemanticRole,
} from '@cad-studio/contracts';
import { insUnitsToCoordinateSpec } from '@cad-studio/contracts';
import { distance2D, polygonArea2D, polylineLength2D } from '@cad-studio/geometry';
import { AcApDocManager, AcEdOpenMode, AcEdViewMode } from '@mlightcad/cad-simple-viewer';
import {
  AcDbDatabase,
  AcDbDatabaseConverterManager,
  AcDbFileType,
  AcGeBox2d,
} from '@mlightcad/data-model';
import { FontManager } from '@mlightcad/mtext-renderer';
import { AcTrMTextRenderer } from '@mlightcad/three-renderer';

export interface DrawingParseMeta {
  resourceId: string;
  resourceVersionId: string;
  fileName: string;
  fileType?: 'DXF' | 'DWG' | 'PDF';
  parseDurationMs?: number;
}

const ACI_PALETTE: Record<number, string> = {
  1: '#ff4d4f',
  2: '#fadb14',
  3: '#52c41a',
  4: '#36cfc9',
  5: '#4096ff',
  6: '#eb2f96',
  7: '#e6edf3',
  8: '#8c959f',
  9: '#b1bac4',
  30: '#fa8c16',
  40: '#ffc53d',
  50: '#bae637',
  90: '#73d13d',
  140: '#38bdf8',
  150: '#60a5fa',
  210: '#f472b6',
  250: '#6e7681',
  251: '#8b949e',
  252: '#b1bac4',
  253: '#c9d1d9',
  254: '#e6edf3',
};

function formatColorHex(colorObj: unknown, fallback = '#d0d7de'): string {
  if (!colorObj || typeof colorObj !== 'object') return fallback;
  const c = colorObj as {
    cssColor?: string;
    color?: number;
    rgb?: number;
    colorIndex?: number;
    toHexString?: () => string;
  };
  if (typeof c.cssColor === 'string' && c.cssColor.startsWith('#')) {
    return c.cssColor;
  }
  if (typeof c.toHexString === 'function') {
    const hex = c.toHexString();
    if (hex) return hex.startsWith('#') ? hex : `#${hex}`;
  }
  const numericRgb = typeof c.rgb === 'number' ? c.rgb : typeof c.color === 'number' && c.color > 255 ? c.color : undefined;
  if (typeof numericRgb === 'number' && numericRgb >= 0) {
    return `#${numericRgb.toString(16).padStart(6, '0')}`;
  }
  if (typeof c.colorIndex === 'number' && ACI_PALETTE[c.colorIndex]) {
    return ACI_PALETTE[c.colorIndex];
  }
  return fallback;
}

function inferSemanticRole(layerName: string): LayerSemanticRole {
  const u = layerName.toUpperCase();
  if (/WALL|STRU|COL/.test(u)) return 'wall';
  if (/DOOR/.test(u)) return 'door';
  if (/WIN|CURTAIN|GLAZ/.test(u)) return 'window';
  if (/SLAB|FLOOR/.test(u)) return 'slab';
  if (/ROOM|AREA|SPACE|ZONE/.test(u)) return 'room';
  if (/CCTV|CAM|FIRE|ACS|ACCESS|EQUIP|DEV|ELEC|SENSOR/.test(u)) return 'device';
  if (/PIPE|DUCT|CABLE|TRAY|CONDUIT|HVAC|WATER/.test(u)) return 'pipe';
  if (/TABLE|SCHED|TITLE|BORDER/.test(u)) return 'table';
  if (/DIM|AXIS|GRID/.test(u)) return 'dimension';
  if (/TEXT|ANNO|LABEL|NOTE/.test(u)) return 'text';
  return 'unassigned';
}

/**
 * Strips AutoCAD MTEXT formatting escape sequences (e.g. \A1;, {\fSimSun|...;文字}, \P)
 * into clean human-readable engineering text.
 */
export function stripCadMTextFormatting(raw: string): string {
  if (!raw) return '';
  let s = raw;
  s = s.replace(/\\P/g, '\n');
  s = s.replace(/\\~/g, ' ');
  s = s.replace(/\\[A-Za-z][^;]*;/g, '');
  s = s.replace(/\{|\}/g, '');
  s = s.replace(/%%[cC]/g, '⌀').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±');
  return s.trim();
}

function normalizeEntityType(entity: Record<string, unknown>): string {
  const dxfName = typeof entity.dxfTypeName === 'string' ? entity.dxfTypeName.trim().toUpperCase() : '';
  if (dxfName) return dxfName;
  const t = typeof entity.type === 'string' ? entity.type.trim() : 'UNKNOWN';
  const map: Record<string, string> = {
    BlockReference: 'INSERT',
    Polyline: 'LWPOLYLINE',
    Line: 'LINE',
    Circle: 'CIRCLE',
    Arc: 'ARC',
    Text: 'TEXT',
    MText: 'MTEXT',
    RotatedDimension: 'DIMENSION',
    AlignedDimension: 'DIMENSION',
    RadialDimension: 'DIMENSION',
    DiametricDimension: 'DIMENSION',
    Hatch: 'HATCH',
    Spline: 'SPLINE',
    Ellipse: 'ELLIPSE',
  };
  return map[t] ?? t.toUpperCase();
}

function safeEntityBBox(entity: Record<string, unknown>, fallbackPt: CadPoint2D): BoundingBox2D {
  try {
    const ext = entity.geometricExtents as
      | { minPoint?: { x?: number; y?: number }; maxPoint?: { x?: number; y?: number } }
      | undefined;
    const minX = Number(ext?.minPoint?.x);
    const minY = Number(ext?.minPoint?.y);
    const maxX = Number(ext?.maxPoint?.x);
    const maxY = Number(ext?.maxPoint?.y);
    if (
      Number.isFinite(minX) &&
      Number.isFinite(minY) &&
      Number.isFinite(maxX) &&
      Number.isFinite(maxY) &&
      Math.abs(minX) < 1e12 &&
      Math.abs(maxX) < 1e12
    ) {
      return {
        minX: Math.min(minX, maxX),
        minY: Math.min(minY, maxY),
        maxX: Math.max(minX, maxX),
        maxY: Math.max(minY, maxY),
      };
    }
  } catch {
    // Some non-graphical or empty entities throw on geometricExtents
  }
  return {
    minX: fallbackPt.x,
    minY: fallbackPt.y,
    maxX: fallbackPt.x,
    maxY: fallbackPt.y,
  };
}

/**
 * Extracts a deterministic, strongly-typed Drawing snapshot from a live MLightCAD AcDbDatabase.
 */
export function extractDrawingSnapshotFromDatabase(db: AcDbDatabase, meta: DrawingParseMeta): Drawing {
  const drawingId = `DRW-${meta.resourceVersionId}`;
  const insUnits = typeof db.insunits === 'number' ? db.insunits : 0;
  const coordinateSystem = insUnitsToCoordinateSpec(insUnits);
  const warnings: string[] = [];
  if (!coordinateSystem.calibrated) {
    warnings.push('图纸 $INSUNITS 为无量纲或未声明，已默认按本地工程坐标 1 单位 = 1 mm 展示并标记待校准。');
  }

  // 1. Layers
  const layerMap = new Map<string, Layer>();
  const layerIter = db.tables.layerTable.newIterator();
  for (const rec of layerIter) {
    const r = rec as unknown as Record<string, unknown>;
    const name = String(r.name ?? '0');
    const colorObj = r.color as { colorIndex?: number } | undefined;
    layerMap.set(name, {
      id: `LYR-${meta.resourceVersionId}-${name}`,
      drawingId,
      name,
      colorHex: formatColorHex(r.color, '#d0d7de'),
      aciColor: typeof colorObj?.colorIndex === 'number' ? colorObj.colorIndex : undefined,
      isOn: !Boolean(r.isOff),
      isFrozen: Boolean(r.isFrozen),
      isLocked: Boolean(r.isLocked),
      linetype: String(r.linetype ?? 'Continuous'),
      lineWeight: typeof r.lineWeight === 'number' ? r.lineWeight : undefined,
      entityCount: 0,
      semanticRole: inferSemanticRole(name),
    });
  }

  // 2. ModelSpace Entities & Block Instances
  const entities: CadEntity[] = [];
  const blockInstances: BlockInstance[] = [];
  const blockInstanceCounts = new Map<string, number>();

  let extMinX = Infinity;
  let extMinY = Infinity;
  let extMaxX = -Infinity;
  let extMaxY = -Infinity;
  let textCount = 0;
  let dimensionCount = 0;

  const msIter = db.tables.blockTable.modelSpace.newIterator();
  for (const rawEnt of msIter) {
    const e = rawEnt as unknown as Record<string, unknown>;
    const objectId = String(e.objectId ?? e.handle ?? `E${entities.length + 1}`);
    const handle = String(e.handle ?? objectId);
    const type = normalizeEntityType(e);
    const layerName = String(e.layer ?? '0');

    let layerEntry = layerMap.get(layerName);
    if (!layerEntry) {
      layerEntry = {
        id: `LYR-${meta.resourceVersionId}-${layerName}`,
        drawingId,
        name: layerName,
        colorHex: '#d0d7de',
        isOn: true,
        isFrozen: false,
        isLocked: false,
        linetype: 'Continuous',
        entityCount: 0,
        semanticRole: inferSemanticRole(layerName),
      };
      layerMap.set(layerName, layerEntry);
    }
    layerEntry.entityCount += 1;

    let position: CadPoint2D = { x: 0, y: 0 };
    let vertices: CadPoint2D[] | undefined;
    let closed: boolean | undefined;
    let lengthRaw: number | undefined;
    let areaRaw: number | undefined;
    let blockName: string | undefined;
    let rotationDeg: number | undefined;
    let scale: [number, number, number] | undefined;
    let text: string | undefined;
    let measurement: number | undefined;
    let attributes: Record<string, string> | undefined;
    let rawProperties: Record<string, string | number | boolean> | undefined;

    if (type === 'LINE') {
      const sp = e.startPoint as { x?: number; y?: number } | undefined;
      const ep = e.endPoint as { x?: number; y?: number } | undefined;
      const p1 = { x: Number(sp?.x ?? 0), y: Number(sp?.y ?? 0) };
      const p2 = { x: Number(ep?.x ?? 0), y: Number(ep?.y ?? 0) };
      vertices = [p1, p2];
      position = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      lengthRaw = distance2D(p1, p2);
    } else if (type === 'LWPOLYLINE' || type === 'POLYLINE') {
      const count = Number(e.numberOfVertices ?? 0);
      const getPt2d = e.getPoint2dAt as ((idx: number) => { x: number; y: number }) | undefined;
      const getPt3d = e.getPoint3dAt as ((idx: number) => { x: number; y: number }) | undefined;
      const getBulge = e.getBulgeAt as ((idx: number) => number) | undefined;
      const pts: CadPoint2D[] = [];
      const bulges: Record<string, string | number | boolean> = {};
      let hasBulge = false;
      for (let i = 0; i < count; i++) {
        const pt = typeof getPt2d === 'function' ? getPt2d.call(rawEnt, i) : typeof getPt3d === 'function' ? getPt3d.call(rawEnt, i) : null;
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          pts.push({ x: Number(pt.x), y: Number(pt.y) });
          if (typeof getBulge === 'function') {
            const bVal = Number(getBulge.call(rawEnt, i) ?? 0);
            if (Number.isFinite(bVal) && Math.abs(bVal) > 1e-4) {
              bulges[`bulge_${pts.length - 1}`] = Number(bVal.toFixed(6));
              hasBulge = true;
            }
          }
        }
      }
      if (hasBulge) {
        bulges.hasCurvedSegments = true;
        rawProperties = bulges;
      }
      vertices = pts;
      closed = Boolean(e.closed);
      if (pts.length > 0) {
        const sum = pts.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
        position = { x: sum.x / pts.length, y: sum.y / pts.length };
        lengthRaw = polylineLength2D(pts, closed);
        if (closed && pts.length >= 3) {
          const dbArea = Number(e.area);
          areaRaw = Number.isFinite(dbArea) && dbArea > 0 ? dbArea : polygonArea2D(pts);
        }
      }
    } else if (type === 'CIRCLE' || type === 'ARC') {
      const c = e.center as { x?: number; y?: number } | undefined;
      const r = Number(e.radius ?? 0);
      position = { x: Number(c?.x ?? 0), y: Number(c?.y ?? 0) };
      if (type === 'CIRCLE' && r > 0) {
        closed = true;
        lengthRaw = 2 * Math.PI * r;
        areaRaw = Math.PI * r * r;
        const circlePts: CadPoint2D[] = [];
        for (let k = 0; k < 16; k++) {
          const ang = (k / 16) * Math.PI * 2;
          circlePts.push({ x: position.x + r * Math.cos(ang), y: position.y + r * Math.sin(ang) });
        }
        vertices = circlePts;
        rawProperties = { radius: r };
      } else if (type === 'ARC' && r > 0) {
        const rawSa = Number(e.startAngle ?? 0);
        const rawEa = Number(e.endAngle ?? Math.PI * 2);
        const sa = Number.isFinite(rawSa) ? rawSa : 0;
        const ea = Number.isFinite(rawEa) ? rawEa : Math.PI * 2;
        const twoPi = Math.PI * 2;
        let sweep = (((ea - sa) % twoPi) + twoPi) % twoPi;
        if (sweep <= 1e-9) sweep = twoPi;
        lengthRaw = r * sweep;
        const steps = Math.max(8, Math.min(32, Math.ceil(sweep / (Math.PI / 16))));
        const arcPts: CadPoint2D[] = [];
        for (let k = 0; k <= steps; k++) {
          const ang = sa + (sweep * k) / steps;
          arcPts.push({
            x: position.x + r * Math.cos(ang),
            y: position.y + r * Math.sin(ang),
          });
        }
        vertices = arcPts;
        rawProperties = {
          radius: Number(r.toFixed(3)),
          startAngle: Number(sa.toFixed(6)),
          endAngle: Number(ea.toFixed(6)),
          bulge: Number(Math.tan(sweep / 4).toFixed(6)),
        };
      }
    } else if (type === 'INSERT') {
      const pos = e.position as { x?: number; y?: number } | undefined;
      position = { x: Number(pos?.x ?? 0), y: Number(pos?.y ?? 0) };
      blockName = String(e.blockName ?? e.name ?? 'UNNAMED_BLOCK');
      rotationDeg = Number((((Number(e.rotation ?? 0) * 180) / Math.PI) % 360).toFixed(2));
      const sf = e.scaleFactors as { x?: number; y?: number; z?: number } | undefined;
      scale = [Number(sf?.x ?? 1), Number(sf?.y ?? 1), Number(sf?.z ?? 1)];

      const attrs: Record<string, string> = {};
      const attrIterFn = e.attributeIterator as (() => Iterable<{ tag?: string; textString?: string }>) | undefined;
      if (typeof attrIterFn === 'function') {
        for (const attr of attrIterFn.call(rawEnt)) {
          const tag = String(attr.tag ?? '').trim();
          if (tag) {
            attrs[tag] = stripCadMTextFormatting(String(attr.textString ?? ''));
          }
        }
      }
      attributes = attrs;
      blockInstanceCounts.set(blockName, (blockInstanceCounts.get(blockName) ?? 0) + 1);
    } else if (type === 'TEXT' || type === 'MTEXT') {
      const pos = (e.position ?? e.location ?? e.alignmentPoint) as { x?: number; y?: number } | undefined;
      position = { x: Number(pos?.x ?? 0), y: Number(pos?.y ?? 0) };
      const rawTxt = String(e.textString ?? e.contents ?? e.text ?? '');
      text = stripCadMTextFormatting(rawTxt);
      rotationDeg = Number((((Number(e.rotation ?? 0) * 180) / Math.PI) % 360).toFixed(2));
      textCount += 1;
    } else if (type === 'DIMENSION') {
      const dp = (e.textPosition ?? e.dimLinePoint ?? e.definitionPoint) as { x?: number; y?: number } | undefined;
      position = { x: Number(dp?.x ?? 0), y: Number(dp?.y ?? 0) };
      const meas = Number(e.measurement);
      if (Number.isFinite(meas)) {
        measurement = Number(meas.toFixed(3));
      }
      const dimTxt = stripCadMTextFormatting(String(e.dimensionText ?? ''));
      text = dimTxt && dimTxt !== '<>' ? dimTxt : measurement !== undefined ? String(measurement) : '';
      dimensionCount += 1;
    } else {
      const pos = e.position as { x?: number; y?: number } | undefined;
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        position = { x: Number(pos.x), y: Number(pos.y) };
      }
    }

    const bbox = safeEntityBBox(e, position);
    if (
      position.x === 0 &&
      position.y === 0 &&
      (bbox.minX !== 0 || bbox.maxX !== 0 || bbox.minY !== 0 || bbox.maxY !== 0)
    ) {
      position = { x: (bbox.minX + bbox.maxX) / 2, y: (bbox.minY + bbox.maxY) / 2 };
    }

    extMinX = Math.min(extMinX, bbox.minX);
    extMinY = Math.min(extMinY, bbox.minY);
    extMaxX = Math.max(extMaxX, bbox.maxX);
    extMaxY = Math.max(extMaxY, bbox.maxY);

    const colorHex = formatColorHex(e.color, layerEntry.colorHex);
    const visible = layerEntry.isOn && !layerEntry.isFrozen && e.visibility !== false;

    const cadEnt: CadEntity = {
      id: objectId,
      drawingId,
      handle,
      type,
      layer: layerName,
      space: 'Model',
      colorHex,
      visible,
      bbox,
      position,
      vertices,
      closed,
      lengthRaw: lengthRaw !== undefined ? Number(lengthRaw.toFixed(3)) : undefined,
      areaRaw: areaRaw !== undefined ? Number(areaRaw.toFixed(3)) : undefined,
      blockName,
      rotationDeg,
      scale,
      text,
      measurement,
      attributes,
      rawProperties,
    };
    entities.push(cadEnt);

    if (type === 'INSERT' && blockName) {
      blockInstances.push({
        id: `BI-${meta.resourceVersionId}-${handle}`,
        drawingId,
        entityId: objectId,
        handle,
        blockName,
        layer: layerName,
        insertionPoint: position,
        rotationDeg: rotationDeg ?? 0,
        scale: scale ?? [1, 1, 1],
        attributes: attributes ?? {},
        bbox,
      });
    }
  }

  // 3. Block Definitions
  const blockDefinitions: BlockDefinition[] = [];
  const btIter = db.tables.blockTable.newIterator();
  for (const rawBtr of btIter) {
    const btr = rawBtr as unknown as {
      name?: string;
      origin?: { x?: number; y?: number };
      isLayout?: boolean;
      newIterator?: () => Iterable<Record<string, unknown>>;
    };
    const name = String(btr.name ?? '');
    if (!name || name.startsWith('*Model_Space') || name.startsWith('*Paper_Space')) {
      continue;
    }
    let entCount = 0;
    const attrTags = new Set<string>();
    const subLayers = new Set<string>();
    if (typeof btr.newIterator === 'function') {
      for (const sub of btr.newIterator()) {
        entCount += 1;
        if (sub.layer) subLayers.add(String(sub.layer));
        const subType = normalizeEntityType(sub);
        if (subType === 'ATTDEF' && sub.tag) {
          attrTags.add(String(sub.tag));
        }
      }
    }
    blockDefinitions.push({
      id: `BDEF-${meta.resourceVersionId}-${name}`,
      drawingId,
      name,
      isAnonymous: name.startsWith('*'),
      isLayout: Boolean(btr.isLayout),
      basePoint: {
        x: Number(btr.origin?.x ?? 0),
        y: Number(btr.origin?.y ?? 0),
      },
      entityCount: entCount,
      instanceCount: blockInstanceCounts.get(name) ?? 0,
      attributeTags: [...attrTags],
      layerNames: [...subLayers],
    });
  }

  const extents: BoundingBox2D = Number.isFinite(extMinX)
    ? { minX: extMinX, minY: extMinY, maxX: extMaxX, maxY: extMaxY }
    : { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };

  const layers = [...layerMap.values()].sort((a, b) => b.entityCount - a.entityCount || a.name.localeCompare(b.name));
  blockDefinitions.sort((a, b) => b.instanceCount - a.instanceCount || a.name.localeCompare(b.name));

  const dbRec = db as unknown as {
    version?: string | { name?: string; dxfVersion?: string; value?: string };
    acadver?: string;
  };
  const rawVer = dbRec.version ?? dbRec.acadver;
  const cadVersion =
    typeof rawVer === 'string'
      ? rawVer
      : typeof rawVer === 'object' && rawVer !== null
        ? String(rawVer.dxfVersion ?? rawVer.name ?? rawVer.value ?? 'AC1015')
        : 'AC1015';

  return {
    id: drawingId,
    resourceId: meta.resourceId,
    resourceVersionId: meta.resourceVersionId,
    fileName: meta.fileName,
    fileType: meta.fileType ?? 'DXF',
    cadVersion,
    insUnits,
    coordinateSystem,
    extents,
    layerCount: layers.length,
    entityCount: entities.length,
    blockDefinitionCount: blockDefinitions.length,
    blockInstanceCount: blockInstances.length,
    textCount,
    dimensionCount,
    layers,
    entities,
    blockDefinitions,
    blockInstances,
    warnings,
    parseDurationMs: meta.parseDurationMs ?? 0,
  };
}

/**
 * Headless DXF parser using MLightCAD's AcDbDatabase without touching the main WebGL viewport.
 * Ideal for M05 Drawing Version Comparison and M04 Multi-Drawing Batch Extraction.
 */
export async function parseDxfBufferHeadless(
  fileName: string,
  buffer: ArrayBuffer,
  meta: { resourceId: string; resourceVersionId: string; fileType?: 'DXF' | 'DWG' | 'PDF' }
): Promise<Drawing> {
  const started = performance.now();
  const dxfConverter = AcDbDatabaseConverterManager.instance.get(AcDbFileType.DXF);
  if (dxfConverter?.config) {
    // Run synchronously on main thread for headless secondary database reads to avoid worker URL collisions
    dxfConverter.config.useWorker = false;
  }
  const db = new AcDbDatabase();
  await db.read(buffer, { readOnly: true, minimumChunkSize: 2000 }, AcDbFileType.DXF);
  const parseDurationMs = Math.round(performance.now() - started);
  const inferredType =
    meta.fileType ??
    (/\.pdf$/i.test(fileName) ? 'PDF' : /\.dwg$/i.test(fileName) ? 'DWG' : 'DXF');
  return extractDrawingSnapshotFromDatabase(db, {
    resourceId: meta.resourceId,
    resourceVersionId: meta.resourceVersionId,
    fileName,
    fileType: inferredType,
    parseDurationMs,
  });
}

export interface CadViewportCallbacks {
  onCursorMove?: (worldPt: CadPoint2D) => void;
  onSelectionChange?: (selectedEntityIds: string[]) => void;
  onViewChanged?: () => void;
}

/**
 * Browser WebGL 2D CAD Viewport Controller wrapping MLightCAD AcApDocManager + AcTrView2d.
 */
export class CadViewportController {
  private container: HTMLElement;
  private callbacks: CadViewportCallbacks;
  private docManager: AcApDocManager | null = null;
  private unbinders: Array<() => void> = [];
  private destroyed = false;

  constructor(container: HTMLElement, callbacks: CadViewportCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
  }

  async init(theme: 'dark' | 'light' = 'dark'): Promise<void> {
    const existing = AcApDocManager.tryGetInstance();
    if (existing) {
      await existing.destroy();
    }
    if (this.destroyed) return;

    this.container.innerHTML = '';
    const origin = typeof window !== 'undefined' ? window.location.origin : '';

    const mgr = AcApDocManager.createInstance({
      container: this.container,
      autoResize: true,
      baseUrl: `${origin}/cad-data/`,
      simpleUi: false,
      notificationCenter: false,
      builtinOpenFileDialog: false,
      openFileProgressShowBrand: false,
      webworkerFileUrls: {
        mtextRender: `${origin}/workers/mtext-renderer-worker.js`,
      },
    });
    if (!mgr) {
      throw new Error('初始化二维 CAD 视口管理器失败');
    }

    const localFontsUrl = `${origin}/cad-data/fonts/`;
    FontManager.instance.baseUrl = localFontsUrl;
    void Promise.resolve(AcTrMTextRenderer.getInstance().setFontUrl(localFontsUrl)).catch(() => {
      // Expected if viewport is unmounted before worker pool font sync settles
    });

    if (typeof window !== 'undefined' && !(window as unknown as { __cadMtextTerminationGuard?: boolean }).__cadMtextTerminationGuard) {
      (window as unknown as { __cadMtextTerminationGuard?: boolean }).__cadMtextTerminationGuard = true;
      window.addEventListener('unhandledrejection', (ev) => {
        const msg = ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? '');
        if (msg === 'Renderer terminated') {
          ev.preventDefault();
        }
      });
    }

    this.docManager = mgr;
    this.setTheme(theme);

    const view = mgr.curView;
    const onMouseMove = (args: { x: number; y: number }) => {
      this.callbacks.onCursorMove?.({ x: args.x, y: args.y });
    };
    const onViewChanged = () => {
      this.callbacks.onViewChanged?.();
    };
    const onSelectionChanged = () => {
      const ids = mgr.curView.selectionSet.ids.map((id) => String(id));
      this.callbacks.onSelectionChange?.(ids);
    };

    view.events.mouseMove.addEventListener(onMouseMove);
    view.events.viewChanged.addEventListener(onViewChanged);
    view.events.viewResize.addEventListener(onViewChanged);
    view.selectionSet.events.selectionAdded.addEventListener(onSelectionChanged);
    view.selectionSet.events.selectionRemoved.addEventListener(onSelectionChanged);

    this.unbinders.push(
      () => view.events.mouseMove.removeEventListener(onMouseMove),
      () => view.events.viewChanged.removeEventListener(onViewChanged),
      () => view.events.viewResize.removeEventListener(onViewChanged),
      () => view.selectionSet.events.selectionAdded.removeEventListener(onSelectionChanged),
      () => view.selectionSet.events.selectionRemoved.removeEventListener(onSelectionChanged)
    );
  }

  async loadDxfBuffer(
    fileName: string,
    buffer: ArrayBuffer,
    meta: { resourceId: string; resourceVersionId: string; fileType?: 'DXF' | 'DWG' | 'PDF' },
    theme: 'dark' | 'light' = 'dark'
  ): Promise<Drawing> {
    if (!this.docManager) {
      await this.init(theme);
    }
    const mgr = this.docManager!;
    const started = performance.now();

    const dxfConverter = AcDbDatabaseConverterManager.instance.get(AcDbFileType.DXF);
    if (dxfConverter?.config) {
      dxfConverter.config.useWorker = false;
    }

    // Derived DXF buffers from converted DWG or vector-preprocessed PDF must carry .dxf extension for AcApDocManager routing
    const renderDocName = /\.dxf$/i.test(fileName) ? fileName : `${fileName}.derived.dxf`;
    const ok = await mgr.openDocument(renderDocName, buffer, {
      mode: AcEdOpenMode.Read,
      minimumChunkSize: 1500,
    });
    if (!ok) {
      throw new Error(`CAD 引擎解析图纸失败: ${fileName}`);
    }

    this.setTheme(theme);
    try {
      mgr.curView.zoomToFitDrawing();
    } catch {
      // Non-fatal if drawing is empty
    }

    const parseDurationMs = Math.round(performance.now() - started);
    const inferredType =
      meta.fileType ??
      (/\.pdf$/i.test(fileName) ? 'PDF' : /\.dwg$/i.test(fileName) ? 'DWG' : 'DXF');
    const snapshot = extractDrawingSnapshotFromDatabase(mgr.curDocument.database, {
      resourceId: meta.resourceId,
      resourceVersionId: meta.resourceVersionId,
      fileName,
      fileType: inferredType,
      parseDurationMs,
    });
    this.callbacks.onViewChanged?.();
    return snapshot;
  }

  setTheme(theme: 'dark' | 'light'): void {
    if (!this.docManager) return;
    this.docManager.curView.backgroundColor = theme === 'dark' ? 0x13202e : 0xf4f7fa;
  }

  setInteractionMode(mode: 'select' | 'pan'): void {
    if (!this.docManager) return;
    this.docManager.curView.mode = mode === 'pan' ? AcEdViewMode.PAN : AcEdViewMode.SELECTION;
  }

  zoomToFit(): void {
    if (!this.docManager) return;
    this.docManager.curView.zoomToFitDrawing();
    this.callbacks.onViewChanged?.();
  }

  zoomByFactor(factor: number): void {
    if (!this.docManager) return;
    const rect = this.container.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const pMin = this.screenToWorld({ x: 0, y: rect.height });
    const pMax = this.screenToWorld({ x: rect.width, y: 0 });
    const cx = (pMin.x + pMax.x) / 2;
    const cy = (pMin.y + pMax.y) / 2;
    const halfW = (Math.abs(pMax.x - pMin.x) / 2) / factor;
    const halfH = (Math.abs(pMax.y - pMin.y) / 2) / factor;
    if (halfW > 1e-6 && halfH > 1e-6) {
      this.docManager.curView.zoomTo(
        new AcGeBox2d({ x: cx - halfW, y: cy - halfH }, { x: cx + halfW, y: cy + halfH }),
        1.0
      );
      this.callbacks.onViewChanged?.();
    }
  }

  focusBBox(bbox: BoundingBox2D, margin = 1.6): void {
    if (!this.docManager) return;
    const spanX = Math.max(bbox.maxX - bbox.minX, 600);
    const spanY = Math.max(bbox.maxY - bbox.minY, 600);
    const cx = (bbox.minX + bbox.maxX) / 2;
    const cy = (bbox.minY + bbox.maxY) / 2;
    const box = new AcGeBox2d(
      { x: cx - spanX / 2, y: cy - spanY / 2 },
      { x: cx + spanX / 2, y: cy + spanY / 2 }
    );
    this.docManager.curView.zoomTo(box, margin);
    this.callbacks.onViewChanged?.();
  }

  setLayerVisible(layerName: string, visible: boolean): void {
    if (!this.docManager) return;
    this.docManager.curDocument.layerService.setLayerOn(layerName, visible, {
      switchCurrentLayer: true,
    });
  }

  isolateLayers(layerNames: string[]): void {
    if (!this.docManager) return;
    const keep = new Set(layerNames);
    const summaries = this.docManager.curDocument.layerService.getLayerSummaries();
    const toOn: string[] = [];
    const toOff: string[] = [];
    for (const s of summaries) {
      if (keep.has(s.name)) toOn.push(s.name);
      else toOff.push(s.name);
    }
    if (toOn.length) {
      this.docManager.curDocument.layerService.setLayersVisibility(toOn, true, { skipCurrentLayer: false });
    }
    if (toOff.length) {
      this.docManager.curDocument.layerService.setLayersVisibility(toOff, false, { skipCurrentLayer: false });
    }
  }

  showAllLayers(): void {
    if (!this.docManager) return;
    this.docManager.curDocument.layerService.setAllLayersOn();
  }

  selectEntityIds(ids: string[]): void {
    if (!this.docManager) return;
    const ss = this.docManager.curView.selectionSet;
    ss.clear();
    if (ids.length > 0) {
      ss.add(ids);
    }
  }

  clearSelection(): void {
    if (!this.docManager) return;
    this.docManager.curView.selectionSet.clear();
  }

  worldToScreen(pt: CadPoint2D): CadPoint2D {
    if (!this.docManager) return { x: 0, y: 0 };
    const res = this.docManager.curView.worldToScreen(pt);
    return { x: res.x, y: res.y };
  }

  screenToWorld(pt: CadPoint2D): CadPoint2D {
    if (!this.docManager) return { x: 0, y: 0 };
    const res = this.docManager.curView.screenToWorld(pt);
    return { x: res.x, y: res.y };
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    for (const fn of this.unbinders.splice(0)) {
      try {
        fn();
      } catch {
        // Ignore teardown listener errors
      }
    }
    if (this.docManager) {
      const mgr = this.docManager;
      this.docManager = null;
      try {
        await mgr.destroy();
      } catch {
        // Ignore singleton cleanup race
      }
    }
  }
}
