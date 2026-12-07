import { describe, expect, it } from 'vitest';
import {
  angleBetweenThreePointsDeg,
  compareDrawings,
  distance2D,
  exportParametricBuildingGlb,
  extractBusinessObjectsFromDrawing,
  extractParametricConfigFromDrawing,
  polygonArea2D,
} from '../index';
import type { Drawing, ExtractionTemplate } from '@cad-studio/contracts';
import { insUnitsToCoordinateSpec } from '@cad-studio/contracts';

const mockTemplate: ExtractionTemplate = {
  id: 'T-01',
  code: 'T-01',
  name: '智慧安防',
  industry: '建筑与安防',
  description: '测试模板',
  builtin: true,
  updatedAt: '2026-12-07T00:00:00Z',
  rules: [
    {
      id: 'R-1',
      version: '1.0',
      name: '摄像头规则',
      targetCategory: 'device',
      layerPattern: 'E-CCTV',
      entityTypes: ['INSERT'],
      blockPattern: 'CAM',
      labelRadiusM: 2.0,
      endpointToleranceM: 0.2,
      enabled: true,
    },
  ],
  schemaFields: [
    { key: 'code', label: '编号', sourceAttr: 'code', required: true },
    { key: 'name', label: '名称', sourceAttr: 'name', required: true },
  ],
};

function makeSampleDrawing(verId: string, camX: number): Drawing {
  return {
    id: `DRW-${verId}`,
    resourceId: 'RES-1',
    resourceVersionId: verId,
    fileName: '一层安防.dxf',
    fileType: 'DXF',
    cadVersion: 'AC1015',
    insUnits: 4,
    coordinateSystem: insUnitsToCoordinateSpec(4),
    extents: { minX: 0, minY: 0, maxX: 10000, maxY: 6000 },
    layerCount: 3,
    entityCount: 3,
    blockDefinitionCount: 1,
    blockInstanceCount: 1,
    textCount: 1,
    dimensionCount: 0,
    layers: [
      { id: 'L1', drawingId: 'D', name: 'A-WALL', colorHex: '#ffffff', isOn: true, isFrozen: false, isLocked: false, linetype: 'CONTINUOUS', entityCount: 1 },
      { id: 'L2', drawingId: 'D', name: 'E-CCTV', colorHex: '#00ff00', isOn: true, isFrozen: false, isLocked: false, linetype: 'CONTINUOUS', entityCount: 1 },
      { id: 'L3', drawingId: 'D', name: 'A-TEXT', colorHex: '#ffff00', isOn: true, isFrozen: false, isLocked: false, linetype: 'CONTINUOUS', entityCount: 1 },
    ],
    entities: [
      {
        id: 'E-WALL',
        drawingId: 'D',
        handle: '101',
        type: 'LWPOLYLINE',
        layer: 'A-WALL',
        space: 'Model',
        colorHex: '#ffffff',
        visible: true,
        bbox: { minX: 0, minY: 0, maxX: 10000, maxY: 6000 },
        position: { x: 5000, y: 3000 },
        vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 6000 }, { x: 0, y: 6000 }],
        closed: true,
      },
      {
        id: 'E-CAM',
        drawingId: 'D',
        handle: '102',
        type: 'INSERT',
        layer: 'E-CCTV',
        space: 'Model',
        colorHex: '#00ff00',
        visible: true,
        bbox: { minX: camX - 100, minY: 1900, maxX: camX + 100, maxY: 2100 },
        position: { x: camX, y: 2000 },
        blockName: 'CAM_BULLET',
        attributes: { TAG: 'CCTV-001' },
      },
      {
        id: 'E-TXT',
        drawingId: 'D',
        handle: '103',
        type: 'TEXT',
        layer: 'A-TEXT',
        space: 'Model',
        colorHex: '#ffff00',
        visible: true,
        bbox: { minX: camX + 200, minY: 2200, maxX: camX + 600, maxY: 2400 },
        position: { x: camX + 200, y: 2200 },
        text: 'CCTV-001',
      },
    ],
    blockDefinitions: [
      { id: 'B1', drawingId: 'D', name: 'CAM_BULLET', isAnonymous: false, isLayout: false, basePoint: { x: 0, y: 0 }, entityCount: 3, instanceCount: 1, attributeTags: ['TAG'], layerNames: ['0'] },
    ],
    blockInstances: [
      {
        id: 'BI-1',
        drawingId: 'D',
        entityId: 'E-CAM',
        handle: '102',
        blockName: 'CAM_BULLET',
        layer: 'E-CCTV',
        insertionPoint: { x: camX, y: 2000 },
        rotationDeg: 0,
        scale: [1, 1, 1],
        attributes: { TAG: 'CCTV-001' },
        bbox: { minX: camX - 100, minY: 1900, maxX: camX + 100, maxY: 2100 },
      },
    ],
    warnings: [],
    parseDurationMs: 5,
  };
}

describe('@cad-studio/geometry deterministic calculations', () => {
  it('calculates exact distance, area, and angle', () => {
    expect(distance2D({ x: 0, y: 0 }, { x: 3000, y: 4000 })).toBe(5000);
    expect(polygonArea2D([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6 }, { x: 0, y: 6 }])).toBe(60);
    expect(Math.round(angleBetweenThreePointsDeg({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 }))).toBe(90);
  });

  it('extracts device with nearby text label provenance and compares V1 vs V2 shifts', () => {
    const d1 = makeSampleDrawing('V1', 2000);
    const d2 = makeSampleDrawing('V2', 3200);
    const objs = extractBusinessObjectsFromDrawing(d1, 'PRJ-001', mockTemplate, 'device');
    expect(objs).toHaveLength(1);
    expect(objs[0].code).toBe('CCTV-001');
    expect(objs[0].sources).toHaveLength(2);

    const diff = compareDrawings('PRJ-001', d1, d2, 20);
    expect(diff.summary.modifiedCount).toBeGreaterThanOrEqual(1);
  });

  it('generates valid binary GLB header (glTF magic 0x46546C67)', async () => {
    // Minimal FileReader polyfill for Node environment when GLTFExporter encodes buffer blobs
    if (typeof globalThis.FileReader === 'undefined') {
      class NodeFileReader {
        result: ArrayBuffer | null = null;
        onloadend: (() => void) | null = null;
        readAsArrayBuffer(blob: Blob) {
          blob.arrayBuffer().then((ab) => {
            this.result = ab;
            this.onloadend?.();
          });
        }
      }
      (globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader;
    }
    const cfg = extractParametricConfigFromDrawing(makeSampleDrawing('V1', 2000));
    const glb = await exportParametricBuildingGlb(cfg);
    expect(glb.byteLength).toBeGreaterThan(200);
    const magic = new DataView(glb).getUint32(0, true);
    expect(magic).toBe(0x46546c67); // 'glTF'
  });
});
