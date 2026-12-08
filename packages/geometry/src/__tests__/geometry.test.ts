import { describe, expect, it } from 'vitest';
import {
  angleBetweenThreePointsDeg,
  autoRepairParametricConfig,
  buildParametricBuildingScene,
  buildPolylineRibbonPolygon2D,
  clipPolygonByPlane3D,
  compareDrawings,
  distance2D,
  evaluateParametricModelQuality,
  exportParametricBuildingGlb,
  extractBusinessObjectsFromDrawing,
  extractParametricConfigFromDrawing,
  polygonArea2D,
  sampleBulgeArc2D,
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

  it('samples circular arc bulge (CCW, CW, zero) accurately on unit circle', () => {
    // Quarter circle CCW from (10, 0) to (0, 10): theta = pi/2, bulge = tan(pi/8) = sqrt(2) - 1
    const bulgeCCW = Math.SQRT2 - 1;
    const ptsCCW = sampleBulgeArc2D({ x: 10, y: 0 }, { x: 0, y: 10 }, bulgeCCW, 0.5);
    expect(ptsCCW.length).toBeGreaterThan(10);
    for (const p of ptsCCW) {
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(10, 3);
    }

    // Quarter circle CW from (0, 10) to (10, 0): bulge = -(sqrt(2) - 1)
    const ptsCW = sampleBulgeArc2D({ x: 0, y: 10 }, { x: 10, y: 0 }, -bulgeCCW, 0.5);
    for (const p of ptsCW) {
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(10, 3);
    }

    // Zero bulge & degenerate identical endpoints
    expect(sampleBulgeArc2D({ x: 0, y: 0 }, { x: 5, y: 0 }, 0)).toHaveLength(2);
    expect(sampleBulgeArc2D({ x: 3, y: 3 }, { x: 3, y: 3 }, 0.5)).toHaveLength(1);
  });

  it('performs 3D Sutherland-Hodgman half-space boolean clipping for sloped gable walls', () => {
    // Wall quad at x=10 spanning z in [-6, 6], y in [10, 20]
    const quad = [
      { x: 10, y: 10, z: -6 },
      { x: 10, y: 10, z: 6 },
      { x: 10, y: 20, z: 6 },
      { x: 10, y: 20, z: -6 },
    ];
    // Clip by two symmetric roof planes rising at 45 deg (tan = 1) from eave y=10 at z=-6 and z=6 to ridge y=16 at z=0
    // North half: y - z <= 16 -> n=(0,1,-1), d=-16
    // South half: y + z <= 16 -> n=(0,1,1), d=-16
    const half1 = clipPolygonByPlane3D(quad, { x: 0, y: 1, z: -1 }, -16);
    const gableTriangle = clipPolygonByPlane3D(half1, { x: 0, y: 1, z: 1 }, -16);
    expect(gableTriangle).toHaveLength(3);
    const maxY = Math.max(...gableTriangle.map((v) => v.y));
    expect(maxY).toBeCloseTo(16, 4);

    // Completely outside plane -> empty polygon
    const empty = clipPolygonByPlane3D(quad, { x: 0, y: 1, z: 0 }, -5); // y <= 5
    expect(empty).toHaveLength(0);
  });

  it('builds curved curtain walls, boolean-clipped gable/hip/shed roofs, and masterplan roads/plots into valid GLB', async () => {
    const cfg = extractParametricConfigFromDrawing(null);
    // Curve south wall into a curved glass curtain wall
    cfg.walls[0].bulge = 0.28;
    cfg.walls[0].isCurtain = true;
    cfg.roofType = 'gable';
    cfg.roofPitchDeg = 24;
    cfg.siteEnabled = true;

    const scene = buildParametricBuildingScene(cfg);
    const names: string[] = [];
    scene.traverse((o) => {
      if (o.name) names.push(o.name);
    });
    expect(names.some((n) => n.includes('CurtainGlass'))).toBe(true);
    expect(names.some((n) => n.includes('Mullion'))).toBe(true);
    expect(names.some((n) => n.includes('GableWall_Clipped'))).toBe(true);
    expect(names.some((n) => n.includes('Road_RD-01_Carriageway'))).toBe(true);
    expect(names.some((n) => n.includes('Plot_PLT-01'))).toBe(true);

    const quality = evaluateParametricModelQuality(cfg);
    expect(quality.passed).toBe(true);
    expect(quality.grade).toBe('A');
    expect(quality.metrics.nanVertexCount).toBe(0);
    expect(quality.metrics.curvedWallCount).toBe(1);
    expect(quality.metrics.roadCount).toBeGreaterThanOrEqual(1);
    expect(quality.metrics.plotCount).toBeGreaterThanOrEqual(2);

    const glb = await exportParametricBuildingGlb(cfg);
    expect(new DataView(glb).getUint32(0, true)).toBe(0x46546c67);

    // Also verify hip and shed roof modes produce 0 NaN vertices, and verify real world-space roof deck ridge/eave elevations!
    // Check gable roof world-space Y geometry: ridge (z ≈ 0) MUST be higher than north/south eaves (Λ gable, not inverted V!)
    {
      cfg.roofType = 'gable';
      cfg.roofPitchDeg = 24;
      const gableScene = buildParametricBuildingScene(cfg);
      gableScene.updateMatrixWorld(true);
      const northDeck = gableScene.getObjectByName('Roof_GableSlope_North') as import('three').Mesh | undefined;
      const southDeck = gableScene.getObjectByName('Roof_GableSlope_South') as import('three').Mesh | undefined;
      const ridgeCap = gableScene.getObjectByName('Roof_RidgeCap') as import('three').Mesh | undefined;
      expect(northDeck).toBeDefined();
      expect(southDeck).toBeDefined();
      expect(ridgeCap).toBeDefined();
      const ridgeZ = ridgeCap!.position.z;
      const sampleWorldYAtZ = (mesh: import('three').Mesh) => {
        const pos = mesh.geometry.getAttribute('position');
        let ridgeMaxY = -Infinity;
        let eaveMinY = Infinity;
        for (let i = 0; i < pos.count; i++) {
          const v = mesh.localToWorld(
            mesh.position.clone().set(pos.getX(i), pos.getY(i), pos.getZ(i))
          );
          if (Math.abs(v.z - ridgeZ) < 0.25) ridgeMaxY = Math.max(ridgeMaxY, v.y);
          if (Math.abs(v.z - ridgeZ) > 8.0) eaveMinY = Math.min(eaveMinY, v.y);
        }
        return { ridgeMaxY, eaveMinY };
      };
      const nElev = sampleWorldYAtZ(northDeck!);
      const sElev = sampleWorldYAtZ(southDeck!);
      expect(nElev.ridgeMaxY).toBeGreaterThan(nElev.eaveMinY + 2.5);
      expect(sElev.ridgeMaxY).toBeGreaterThan(sElev.eaveMinY + 2.5);
    }

    // Check shed roof world-space Y geometry: north high eave (z < -6) MUST be higher than south low eave (z > +6)
    {
      cfg.roofType = 'shed';
      cfg.roofPitchDeg = 20;
      const shedScene = buildParametricBuildingScene(cfg);
      shedScene.updateMatrixWorld(true);
      const shedDeck = shedScene.getObjectByName('Roof_ShedSlope') as import('three').Mesh | undefined;
      expect(shedDeck).toBeDefined();
      const pos = shedDeck!.geometry.getAttribute('position');
      let northHighY = -Infinity;
      let southLowY = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const v = shedDeck!.localToWorld(
          shedDeck!.position.clone().set(pos.getX(i), pos.getY(i), pos.getZ(i))
        );
        if (v.z < -6) northHighY = Math.max(northHighY, v.y);
        if (v.z > 6) southLowY = Math.min(southLowY, v.y);
      }
      expect(northHighY).toBeGreaterThan(southLowY + 4.0);
    }

    for (const rt of ['hip', 'shed'] as const) {
      cfg.roofType = rt;
      const q = evaluateParametricModelQuality(cfg);
      expect(q.metrics.nanVertexCount).toBe(0);
      expect(q.passed).toBe(true);
    }

    // Road ribbon edge cases (empty / 1 point / sharp turn miter clamp)
    expect(buildPolylineRibbonPolygon2D([], 3)).toEqual([]);
    expect(buildPolylineRibbonPolygon2D([{ x: 0, y: 0 }], 3)).toEqual([]);
    const sharpRoad = buildPolylineRibbonPolygon2D(
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 2, y: 1 }],
      3
    );
    expect(sharpRoad).toHaveLength(6);
    expect(polygonArea2D(sharpRoad)).toBeGreaterThan(10);
  });

  it('detects LLM/manual millimeter scale errors, open wall gaps, and out-of-bounds openings and auto-repairs them to Grade A', () => {
    const broken = extractParametricConfigFromDrawing(null);
    // Simulate typical LLM failures: 3600mm floor height, 0.45m open corner gap, window overflowing wall length
    broken.floors[0].heightM = 3600;
    broken.walls[0].x2 = 17.55; // Leaves 0.45m gap before W02 at (18, -7.2)
    broken.openings.push({
      id: 'BAD-WIN',
      kind: 'window',
      wallId: 'W02',
      offsetM: 13.5,
      widthM: 4.0, // Overflows 14.4m wall
      heightM: 4.5, // Overflows 3.2m wallHeight
      sillM: 0.9,
    });

    const beforeReport = evaluateParametricModelQuality(broken);
    expect(beforeReport.passed).toBe(false);
    expect(beforeReport.score).toBeLessThan(75);

    const { config: fixed, fixesApplied } = autoRepairParametricConfig(broken);
    expect(fixesApplied.length).toBeGreaterThanOrEqual(3);
    const afterReport = evaluateParametricModelQuality(fixed);
    expect(afterReport.passed).toBe(true);
    expect(afterReport.grade).toBe('A');
    expect(afterReport.metrics.danglingEndpointCount).toBe(0);
    expect(afterReport.metrics.validOpeningRatio).toBe(1);

    // Also test dangling start-point (x1, y1) corner gap where both (x2, y2) end vertices are already connected, plus NaN height
    const startGapCfg = extractParametricConfigFromDrawing(null);
    startGapCfg.walls[0] = { id: 'W01', name: 'S', x1: -17.55, y1: -7.2, x2: 18, y2: -7.2, exterior: true, bulge: 0 };
    startGapCfg.walls[1] = { id: 'W02', name: 'E', x1: 18, y1: -7.2, x2: 18, y2: 7.2, exterior: true, bulge: 0 };
    startGapCfg.walls[2] = { id: 'W03', name: 'N', x1: 18, y1: 7.2, x2: -18, y2: 7.2, exterior: true, bulge: 0 };
    startGapCfg.walls[3] = { id: 'W04', name: 'W', x1: -18, y1: -7.2, x2: -18, y2: 7.2, exterior: true, bulge: 0 };
    startGapCfg.floors[1].heightM = Number.NaN;
    const { config: startFixed } = autoRepairParametricConfig(startGapCfg);
    const startAfter = evaluateParametricModelQuality(startFixed);
    expect(startAfter.metrics.danglingEndpointCount).toBe(0);
    expect(startAfter.metrics.nanVertexCount).toBe(0);
    expect(startAfter.grade).toBe('A');
  });

  it('classifies LINE-based outer perimeter walls as exterior and inner core polylines as interior', () => {
    const lineDrw = makeSampleDrawing('V-LINES', 2000);
    lineDrw.entities = [
      { id: 'L1', drawingId: 'D', handle: '201', type: 'LINE', layer: 'A-WALL', space: 'Model', colorHex: '#fff', visible: true, bbox: { minX: 0, minY: 0, maxX: 10000, maxY: 0 }, position: { x: 5000, y: 0 }, vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }] },
      { id: 'L2', drawingId: 'D', handle: '202', type: 'LINE', layer: 'A-WALL', space: 'Model', colorHex: '#fff', visible: true, bbox: { minX: 10000, minY: 0, maxX: 10000, maxY: 6000 }, position: { x: 10000, y: 3000 }, vertices: [{ x: 10000, y: 0 }, { x: 10000, y: 6000 }] },
      { id: 'L3', drawingId: 'D', handle: '203', type: 'LINE', layer: 'A-WALL', space: 'Model', colorHex: '#fff', visible: true, bbox: { minX: 0, minY: 6000, maxX: 10000, maxY: 6000 }, position: { x: 5000, y: 6000 }, vertices: [{ x: 10000, y: 6000 }, { x: 0, y: 6000 }] },
      { id: 'L4', drawingId: 'D', handle: '204', type: 'LINE', layer: 'A-WALL', space: 'Model', colorHex: '#fff', visible: true, bbox: { minX: 0, minY: 0, maxX: 0, maxY: 6000 }, position: { x: 0, y: 3000 }, vertices: [{ x: 0, y: 6000 }, { x: 0, y: 0 }] },
      { id: 'L5', drawingId: 'D', handle: '205', type: 'LINE', layer: 'A-WALL', space: 'Model', colorHex: '#fff', visible: true, bbox: { minX: 5000, minY: 0, maxX: 5000, maxY: 6000 }, position: { x: 5000, y: 3000 }, vertices: [{ x: 5000, y: 1000 }, { x: 5000, y: 5000 }] },
    ];
    const lineCfg = extractParametricConfigFromDrawing(lineDrw);
    expect(lineCfg.walls.filter((w) => w.exterior)).toHaveLength(4);
    expect(lineCfg.walls.filter((w) => !w.exterior)).toHaveLength(1);
    const qLine = evaluateParametricModelQuality(lineCfg);
    expect(qLine.metrics.danglingEndpointCount).toBe(0);
    expect(qLine.grade).toBe('A');
  });
});
