/**
 * @cad-studio/model-engine
 *
 * Unified 3D / BIM Model Engine Adapter over Online3DViewer (MIT) + Three.js (MIT)
 * + WebIFC (MPL-2.0, local WASM) + occt-import-js (LGPL-2.1, unmodified dynamic Worker/WASM).
 *
 * Key engineering upgrades over stock Online3DViewer:
 * 1. 100% offline intranet operation: zero external requests to cdn.jsdelivr.net.
 * 2. EnhancedImporterIfc preserves full IFC spatial hierarchy (Project -> Site -> Building -> Storey -> Element),
 *    GlobalId, IfcClass (IfcWall, IfcSlab, IfcWindow, IfcDoor...), and IfcPropertySet / Quantity sets.
 * 3. Hardware GPU clipping planes (X/Y/Z), assembly/storey explode view, 3D surface raycast point-to-point
 *    measurement, display styles (shaded+edges / shaded / wireframe / x-ray), and real GLB/STL/OBJ/PLY export.
 */

import type {
  BoundingBox3D,
  CoordinateSystemSpec,
  Model,
  ModelNode,
  ModelPropertyGroup,
  ModelPropertyItem,
} from '@cad-studio/contracts';
import * as OV from 'online-3d-viewer';
import * as THREE from 'three';
import * as WebIFC from 'web-ifc';

let cachedOcctWorkerBlobUrl: string | null = null;

async function createOfflineOcctWorker(): Promise<Worker> {
  if (cachedOcctWorkerBlobUrl) {
    return new Worker(cachedOcctWorkerBlobUrl);
  }
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const baseUrl = `${origin}/libs/occt/`;
  const resp = await fetch(`${baseUrl}occt-import-js-worker.js`);
  if (!resp.ok) {
    throw new Error(`无法加载本地 OCCT Worker (${resp.status})`);
  }
  let workerScript = await resp.text();
  workerScript = workerScript.replace('occt-import-js.js', `${baseUrl}occt-import-js.js`);
  workerScript = workerScript.replace('return path', `return '${baseUrl}occt-import-js.wasm'`);
  const blob = new Blob([workerScript], { type: 'text/javascript' });
  cachedOcctWorkerBlobUrl = URL.createObjectURL(blob);
  return new Worker(cachedOcctWorkerBlobUrl);
}

/**
 * Offline STEP / IGES / BREP Importer loading unmodified occt-import-js Worker & WASM from /libs/occt/.
 */
class LocalImporterOcct extends OV.ImporterBase {
  private worker: Worker | null = null;

  constructor() {
    super();
  }

  override CanImportExtension(extension: string): boolean {
    return ['stp', 'step', 'igs', 'iges', 'brp', 'brep'].includes(extension.toLowerCase());
  }

  override GetUpDirection(): number {
    return OV.Direction.Y;
  }

  override ClearContent(): void {
    if (this.worker !== null) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  override ResetContent(): void {
    this.worker = null;
  }

  override ImportContent(fileContent: ArrayBuffer, onFinish: () => void): void {
    const ext = String((this as unknown as { extension: string }).extension ?? '').toLowerCase();
    const ovModel = (this as unknown as { model: any }).model;

    createOfflineOcctWorker()
      .then((worker) => {
        this.worker = worker;
        worker.addEventListener('message', (ev) => {
          this.importOcctJson(ev.data, ovModel, onFinish);
        });
        worker.addEventListener('error', () => {
          (this as unknown as { SetError: (msg: string) => void }).SetError('本地 OCCT STEP/IGES 解析器加载失败');
          onFinish();
        });

        let format = 'step';
        if (ext === 'igs' || ext === 'iges') format = 'iges';
        else if (ext === 'brp' || ext === 'brep') format = 'brep';

        if (format === 'step' || format === 'iges') {
          ovModel.SetUnit(OV.Unit.Millimeter);
        }

        worker.postMessage({
          format,
          buffer: new Uint8Array(fileContent),
          params: {
            linearUnit: 'millimeter',
            linearDeflectionType: 'bounding_box_ratio',
            linearDeflection: 0.0015,
            angularDeflection: 0.5,
          },
        });
      })
      .catch(() => {
        (this as unknown as { SetError: (msg: string) => void }).SetError('无法初始化本地 OCCT Worker');
        onFinish();
      });
  }

  private importOcctJson(resultContent: any, ovModel: any, onFinish: () => void): void {
    if (!resultContent || !resultContent.success) {
      (this as unknown as { SetError: (msg: string) => void }).SetError('STEP/IGES B-Rep 几何三角化失败');
      onFinish();
      return;
    }
    const colorToMaterial = new OV.ColorToMaterialConverter(ovModel);
    const rootNode = ovModel.GetRootNode();
    this.importOcctNode(resultContent, resultContent.root, rootNode, ovModel, colorToMaterial);
    onFinish();
  }

  private importOcctNode(resultContent: any, occtNode: any, parentNode: any, ovModel: any, colorToMaterial: any): void {
    for (const nodeMeshIdx of occtNode.meshes ?? []) {
      const occtMesh = resultContent.meshes[nodeMeshIdx];
      let materialIndex: number | null = null;
      if (occtMesh.color) {
        const c = OV.RGBColorFromFloatComponents(occtMesh.color[0], occtMesh.color[1], occtMesh.color[2]);
        materialIndex = colorToMaterial.GetMaterialIndex(c.r, c.g, c.b, null);
      }
      const mesh = OV.ConvertThreeGeometryToMesh(occtMesh, materialIndex, null);
      if (occtMesh.name) {
        mesh.SetName(occtMesh.name);
      }
      if (Array.isArray(occtMesh.brep_faces)) {
        for (const bf of occtMesh.brep_faces) {
          if (!bf.color) continue;
          const fc = OV.RGBColorFromFloatComponents(bf.color[0], bf.color[1], bf.color[2]);
          const fMat = colorToMaterial.GetMaterialIndex(fc.r, fc.g, fc.b, null);
          for (let i = bf.first; i <= bf.last; i++) {
            mesh.GetTriangle(i).SetMaterial(fMat);
          }
        }
      }
      const meshIndex = ovModel.AddMesh(mesh);
      parentNode.AddMeshIndex(meshIndex);
    }

    for (const childOcct of occtNode.children ?? []) {
      const childNode = new OV.Node();
      childNode.SetName(childOcct.name || 'Part');
      parentNode.AddChildNode(childNode);
      this.importOcctNode(resultContent, childOcct, childNode, ovModel, colorToMaterial);
    }
  }
}

export interface IfcNodeMetadata {
  expressId: number;
  globalId: string;
  ifcClass: string;
  name: string;
  nodeType: ModelNode['nodeType'];
  storeyName: string;
}

const IFC_TYPE_LABELS: Record<number, { ifcClass: string; nodeType: ModelNode['nodeType'] }> = {
  [WebIFC.IFCPROJECT]: { ifcClass: 'IfcProject', nodeType: 'root' },
  [WebIFC.IFCSITE]: { ifcClass: 'IfcSite', nodeType: 'site' },
  [WebIFC.IFCBUILDING]: { ifcClass: 'IfcBuilding', nodeType: 'building' },
  [WebIFC.IFCBUILDINGSTOREY]: { ifcClass: 'IfcBuildingStorey', nodeType: 'storey' },
  [WebIFC.IFCSPACE]: { ifcClass: 'IfcSpace', nodeType: 'space' },
  [WebIFC.IFCWALL]: { ifcClass: 'IfcWall', nodeType: 'element' },
  [WebIFC.IFCWALLSTANDARDCASE]: { ifcClass: 'IfcWallStandardCase', nodeType: 'element' },
  [WebIFC.IFCSLAB]: { ifcClass: 'IfcSlab', nodeType: 'element' },
  [WebIFC.IFCDOOR]: { ifcClass: 'IfcDoor', nodeType: 'element' },
  [WebIFC.IFCWINDOW]: { ifcClass: 'IfcWindow', nodeType: 'element' },
  [WebIFC.IFCCOLUMN]: { ifcClass: 'IfcColumn', nodeType: 'element' },
  [WebIFC.IFCBEAM]: { ifcClass: 'IfcBeam', nodeType: 'element' },
  [WebIFC.IFCSTAIR]: { ifcClass: 'IfcStair', nodeType: 'element' },
  [WebIFC.IFCSTAIRFLIGHT]: { ifcClass: 'IfcStairFlight', nodeType: 'element' },
  [WebIFC.IFCRAILING]: { ifcClass: 'IfcRailing', nodeType: 'element' },
  [WebIFC.IFCROOF]: { ifcClass: 'IfcRoof', nodeType: 'element' },
  [WebIFC.IFCCURTAINWALL]: { ifcClass: 'IfcCurtainWall', nodeType: 'element' },
  [WebIFC.IFCFURNISHINGELEMENT]: { ifcClass: 'IfcFurnishingElement', nodeType: 'element' },
  [WebIFC.IFCBUILDINGELEMENTPROXY]: { ifcClass: 'IfcBuildingElementProxy', nodeType: 'element' },
  [WebIFC.IFCMEMBER]: { ifcClass: 'IfcMember', nodeType: 'element' },
  [WebIFC.IFCPLATE]: { ifcClass: 'IfcPlate', nodeType: 'element' },
  [WebIFC.IFCFOOTING]: { ifcClass: 'IfcFooting', nodeType: 'element' },
  [WebIFC.IFCCOVERING]: { ifcClass: 'IfcCovering', nodeType: 'element' },
};

function decodeIfcText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let s = typeof raw === 'object' && 'value' in (raw as Record<string, unknown>)
    ? String((raw as { value: unknown }).value ?? '')
    : String(raw);
  // Decode STEP \X2\XXXX\X0\ UTF-16BE hex escape sequences used in IFC STEP files
  s = s.replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, hex: string) => {
    let out = '';
    for (let i = 0; i + 3 < hex.length; i += 4) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    }
    return out;
  });
  return s.trim();
}

/**
 * Offline BIM IFC Importer preserving full spatial hierarchy, GlobalId, IfcClass, and PropertySets.
 */
class EnhancedImporterIfc extends OV.ImporterBase {
  private ifcApi: WebIFC.IfcAPI | null = null;
  public lastNodeMetaByOvNodeId = new Map<number, IfcNodeMetadata>();

  constructor() {
    super();
  }

  override CanImportExtension(extension: string): boolean {
    return extension.toLowerCase() === 'ifc';
  }

  override GetUpDirection(): number {
    return OV.Direction.Y;
  }

  override ClearContent(): void {
    // Keep initialized WASM instance cached across loads
  }

  override ResetContent(): void {
    this.lastNodeMetaByOvNodeId = new Map();
  }

  override ImportContent(fileContent: ArrayBuffer, onFinish: () => void): void {
    const run = async () => {
      if (!this.ifcApi) {
        const api = new WebIFC.IfcAPI();
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        api.SetWasmPath(`${origin}/libs/web-ifc/`, true);
        await api.Init();
        this.ifcApi = api;
      }
      this.importIfcModel(fileContent);
      onFinish();
    };
    run().catch((err) => {
      (this as unknown as { SetError: (m: string) => void }).SetError(
        `本地 WebIFC 解析失败: ${err instanceof Error ? err.message : String(err)}`
      );
      onFinish();
    });
  }

  private importIfcModel(fileContent: ArrayBuffer): void {
    const ifc = this.ifcApi!;
    const ovModel = (this as unknown as { model: any }).model;
    ovModel.SetUnit(OV.Unit.Meter);
    const colorToMaterial = new OV.ColorToMaterialConverter(ovModel);

    const modelID = ifc.OpenModel(new Uint8Array(fileContent), {
      COORDINATE_TO_ORIGIN: true,
    });

    try {
      const expressIdToMeshIndex = new Map<number, number>();
      const expressIdToMesh = new Map<number, any>();

      // 1. Load all triangulated IFC meshes
      const ifcMeshes = ifc.LoadAllGeometry(modelID);
      for (let mIdx = 0; mIdx < ifcMeshes.size(); mIdx++) {
        const ifcMesh = ifcMeshes.get(mIdx);
        if (ifcMesh.geometries.size() === 0) continue;

        const mesh = new OV.Mesh();
        let vertexOffset = 0;
        const geoms = ifcMesh.geometries;
        for (let gIdx = 0; gIdx < geoms.size(); gIdx++) {
          const g = geoms.get(gIdx);
          const gData = ifc.GetGeometry(modelID, g.geometryExpressID);
          const verts = ifc.GetVertexArray(gData.GetVertexData(), gData.GetVertexDataSize());
          const indices = ifc.GetIndexArray(gData.GetIndexData(), gData.GetIndexDataSize());
          gData.delete();

          const color = OV.RGBColorFromFloatComponents(g.color.x, g.color.y, g.color.z);
          const alpha = g.color.w < 0.999 ? Math.round(g.color.w * 255) : null;
          const matIdx = colorToMaterial.GetMaterialIndex(color.r, color.g, color.b, alpha);

          const matrix = new OV.Matrix(Array.from(g.flatTransformation));
          const transform = new OV.Transformation(matrix);

          for (let i = 0; i < verts.length; i += 6) {
            const transformed = transform.TransformCoord3D(new OV.Coord3D(verts[i], verts[i + 1], verts[i + 2]));
            mesh.AddVertex(transformed);
          }
          for (let i = 0; i < indices.length; i += 3) {
            const tri = new OV.Triangle(
              vertexOffset + indices[i],
              vertexOffset + indices[i + 1],
              vertexOffset + indices[i + 2]
            );
            tri.SetMaterial(matIdx);
            mesh.AddTriangle(tri);
          }
          vertexOffset += verts.length / 6;
        }

        const meshIndex = ovModel.AddMesh(mesh);
        expressIdToMeshIndex.set(ifcMesh.expressID, meshIndex);
        expressIdToMesh.set(ifcMesh.expressID, mesh);
      }

      // 2. Collect spatial aggregation & containment links
      const childrenByParent = new Map<number, number[]>();
      const pushChild = (pId: number, cId: number) => {
        const arr = childrenByParent.get(pId) ?? [];
        arr.push(cId);
        childrenByParent.set(pId, arr);
      };

      const aggIds = ifc.GetLineIDsWithType(modelID, WebIFC.IFCRELAGGREGATES);
      for (let i = 0; i < aggIds.size(); i++) {
        const rel = ifc.GetLine(modelID, aggIds.get(i));
        const pId = rel?.RelatingObject?.value;
        if (typeof pId === 'number' && Array.isArray(rel?.RelatedObjects)) {
          for (const childRef of rel.RelatedObjects) {
            if (typeof childRef?.value === 'number') pushChild(pId, childRef.value);
          }
        }
      }

      const spatialIds = ifc.GetLineIDsWithType(modelID, WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE);
      for (let i = 0; i < spatialIds.size(); i++) {
        const rel = ifc.GetLine(modelID, spatialIds.get(i));
        const pId = rel?.RelatingStructure?.value;
        if (typeof pId === 'number' && Array.isArray(rel?.RelatedElements)) {
          for (const elemRef of rel.RelatedElements) {
            if (typeof elemRef?.value === 'number') pushChild(pId, elemRef.value);
          }
        }
      }

      // 3. Collect PropertySets & ElementQuantities by expressID
      const psetsByExpressId = new Map<number, OV.PropertyGroup[]>();
      const relPropIds = ifc.GetLineIDsWithType(modelID, WebIFC.IFCRELDEFINESBYPROPERTIES);
      for (let i = 0; i < relPropIds.size(); i++) {
        const rel = ifc.GetLine(modelID, relPropIds.get(i));
        const psetRef = rel?.RelatingPropertyDefinition?.value;
        if (typeof psetRef !== 'number' || !Array.isArray(rel?.RelatedObjects)) continue;

        let pset: any;
        try {
          pset = ifc.GetLine(modelID, psetRef, true);
        } catch {
          continue;
        }
        if (!pset) continue;

        const groupName = decodeIfcText(pset.Name) || 'IfcPropertySet';
        const group = new OV.PropertyGroup(groupName);
        let propAdded = 0;

        if (Array.isArray(pset.HasProperties)) {
          for (const prop of pset.HasProperties) {
            const pName = decodeIfcText(prop?.Name);
            const rawVal = prop?.NominalValue?.value;
            if (!pName || rawVal === undefined || rawVal === null) continue;
            if (typeof rawVal === 'boolean') {
              group.AddProperty(new OV.Property(OV.PropertyType.Boolean, pName, rawVal));
            } else if (typeof rawVal === 'number') {
              group.AddProperty(
                new OV.Property(Number.isInteger(rawVal) ? OV.PropertyType.Integer : OV.PropertyType.Number, pName, rawVal)
              );
            } else {
              group.AddProperty(new OV.Property(OV.PropertyType.Text, pName, decodeIfcText(rawVal)));
            }
            propAdded++;
          }
        } else if (Array.isArray(pset.Quantities)) {
          for (const q of pset.Quantities) {
            const qName = decodeIfcText(q?.Name);
            const qVal =
              q?.LengthValue?.value ??
              q?.AreaValue?.value ??
              q?.VolumeValue?.value ??
              q?.CountValue?.value ??
              q?.WeightValue?.value;
            if (!qName || typeof qVal !== 'number') continue;
            group.AddProperty(new OV.Property(OV.PropertyType.Number, qName, Number(qVal)));
            propAdded++;
          }
        }

        if (propAdded > 0) {
          for (const objRef of rel.RelatedObjects) {
            const targetId = objRef?.value;
            if (typeof targetId === 'number') {
              const list = psetsByExpressId.get(targetId) ?? [];
              list.push(group);
              psetsByExpressId.set(targetId, list);
            }
          }
        }
      }

      // 4. Build hierarchical OV.Node tree from IfcProject roots
      const placedMeshes = new Set<number>();
      const rootNode = ovModel.GetRootNode();

      const describeEntity = (expressId: number, currentStorey: string): IfcNodeMetadata => {
        let line: any = null;
        try {
          line = ifc.GetLine(modelID, expressId, false);
        } catch {
          // Fallback if line cannot be read
        }
        const typeCode = Number(line?.type ?? 0);
        const typeInfo = IFC_TYPE_LABELS[typeCode] ?? {
          ifcClass: typeof ifc.GetNameFromTypeCode === 'function' ? ifc.GetNameFromTypeCode(typeCode) || 'IfcElement' : 'IfcElement',
          nodeType: 'element' as const,
        };
        const globalId = decodeIfcText(line?.GlobalId) || `IFC-${expressId}`;
        const rawName = decodeIfcText(line?.Name) || decodeIfcText(line?.LongName) || decodeIfcText(line?.ObjectType);
        const displayName = rawName ? `${rawName}` : `${typeInfo.ifcClass} #${expressId}`;
        const storeyName = typeInfo.nodeType === 'storey' ? displayName : currentStorey;

        const mesh = expressIdToMesh.get(expressId);
        if (mesh) {
          mesh.SetName(displayName);
          const idGroup = new OV.PropertyGroup('IFC Identity');
          idGroup.AddProperty(new OV.Property(OV.PropertyType.Text, 'IfcClass', typeInfo.ifcClass));
          idGroup.AddProperty(new OV.Property(OV.PropertyType.Text, 'GlobalId', globalId));
          idGroup.AddProperty(new OV.Property(OV.PropertyType.Integer, 'ExpressID', expressId));
          idGroup.AddProperty(new OV.Property(OV.PropertyType.Text, 'Name', displayName));
          if (storeyName) {
            idGroup.AddProperty(new OV.Property(OV.PropertyType.Text, 'Storey', storeyName));
          }
          const tag = decodeIfcText(line?.Tag);
          if (tag) {
            idGroup.AddProperty(new OV.Property(OV.PropertyType.Text, 'Tag', tag));
          }
          mesh.AddPropertyGroup(idGroup);
          for (const pg of psetsByExpressId.get(expressId) ?? []) {
            mesh.AddPropertyGroup(pg);
          }
        }

        return {
          expressId,
          globalId,
          ifcClass: typeInfo.ifcClass,
          name: displayName,
          nodeType: typeInfo.nodeType,
          storeyName,
        };
      };

      const visited = new Set<number>();
      const buildTree = (expressId: number, parentOvNode: any, currentStorey: string) => {
        if (visited.has(expressId)) return;
        visited.add(expressId);

        const info = describeEntity(expressId, currentStorey);
        const childExpressIds = childrenByParent.get(expressId) ?? [];
        const hasMesh = expressIdToMeshIndex.has(expressId);
        if (!hasMesh && childExpressIds.length === 0) {
          return;
        }

        const ovNode = new OV.Node();
        ovNode.SetName(info.name);
        parentOvNode.AddChildNode(ovNode);
        this.lastNodeMetaByOvNodeId.set(ovNode.GetId(), info);

        if (hasMesh) {
          ovNode.AddMeshIndex(expressIdToMeshIndex.get(expressId)!);
          placedMeshes.add(expressId);
        }

        for (const cId of childExpressIds) {
          buildTree(cId, ovNode, info.storeyName);
        }
      };

      const projectIds = ifc.GetLineIDsWithType(modelID, WebIFC.IFCPROJECT);
      for (let i = 0; i < projectIds.size(); i++) {
        buildTree(projectIds.get(i), rootNode, '');
      }

      // Attach any geometric elements that were not linked to spatial containment
      const unplacedIds: number[] = [];
      for (const [expId] of expressIdToMeshIndex) {
        if (!placedMeshes.has(expId)) unplacedIds.push(expId);
      }
      if (unplacedIds.length > 0) {
        const fallbackParent = projectIds.size() > 0 ? (() => {
          const n = new OV.Node();
          n.SetName('未归属空间构件');
          rootNode.AddChildNode(n);
          return n;
        })() : rootNode;

        for (const expId of unplacedIds) {
          const info = describeEntity(expId, '未归属楼层');
          const ovNode = new OV.Node();
          ovNode.SetName(info.name);
          fallbackParent.AddChildNode(ovNode);
          ovNode.AddMeshIndex(expressIdToMeshIndex.get(expId)!);
          this.lastNodeMetaByOvNodeId.set(ovNode.GetId(), info);
        }
      }
    } finally {
      ifc.CloseModel(modelID);
    }
  }
}

export interface Measure3DResult {
  id: string;
  pointA: [number, number, number];
  pointB: [number, number, number];
  distance: number;
  delta: [number, number, number];
  unit: string;
}

export interface ModelViewportCallbacks {
  onNodePicked?: (nodeId: string | null, hitPoint?: [number, number, number]) => void;
  onMeasureCompleted?: (result: Measure3DResult) => void;
}

function ovUnitToSpec(ovUnit: number, format: string): CoordinateSystemSpec {
  const fmt = format.toUpperCase();
  if (ovUnit === OV.Unit.Millimeter || fmt === 'STEP' || fmt === 'STP' || fmt === 'IGES' || fmt === 'IGS') {
    return {
      kind: 'local',
      unit: 'mm',
      unitToMeterScale: 0.001,
      calibrated: true,
      origin: [0, 0, 0],
      upAxis: 'Y',
    };
  }
  if (ovUnit === OV.Unit.Centimeter) {
    return {
      kind: 'local',
      unit: 'cm',
      unitToMeterScale: 0.01,
      calibrated: true,
      origin: [0, 0, 0],
      upAxis: 'Y',
    };
  }
  if (ovUnit === OV.Unit.Meter || fmt === 'IFC' || fmt === 'GLB' || fmt === 'GLTF') {
    return {
      kind: 'local',
      unit: 'm',
      unitToMeterScale: 1.0,
      calibrated: true,
      origin: [0, 0, 0],
      upAxis: 'Y',
    };
  }
  return {
    kind: 'local',
    unit: 'unitless',
    unitToMeterScale: 1.0,
    calibrated: false,
    origin: [0, 0, 0],
    upAxis: 'Y',
  };
}

/**
 * Browser WebGL 3D & BIM Viewport Controller wrapping Online3DViewer + Local OCCT + Enhanced WebIFC.
 */
export class ModelViewportController {
  private container: HTMLElement;
  private callbacks: ModelViewportCallbacks;
  private canvas: HTMLCanvasElement | null = null;
  private viewer: any = null;
  private modelLoader: any = null;
  private ifcImporter: EnhancedImporterIfc | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private currentOvModel: any = null;
  private currentMainObject: THREE.Object3D | null = null;
  private currentSnapshot: Model | null = null;
  private ovNodeIdToModelNodeId = new Map<number, string>();
  private modelNodeIdToOvNodeIds = new Map<string, Set<number>>();
  private originalMeshPositions = new Map<string, THREE.Vector3>();

  private interactionTool: 'pick' | 'measure_distance' = 'pick';
  private pendingMeasureStart: [number, number, number] | null = null;

  constructor(container: HTMLElement, callbacks: ModelViewportCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
  }

  init(theme: 'dark' | 'light' = 'dark'): void {
    if (this.viewer) return;
    this.container.innerHTML = '';
    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    const rect = this.container.getBoundingClientRect();
    canvas.width = Math.max(320, Math.floor(rect.width || 800));
    canvas.height = Math.max(240, Math.floor(rect.height || 520));
    this.container.appendChild(canvas);
    this.canvas = canvas;

    const viewer = new OV.Viewer();
    viewer.Init(canvas);
    viewer.SetEdgeSettings(new OV.EdgeSettings(true, new OV.RGBColor(36, 52, 71), 25));
    this.viewer = viewer;
    this.setTheme(theme);

    const loader = new OV.ThreeModelLoader();
    const importer = loader.GetImporter() as unknown as { importers: any[] };
    const localOcct = new LocalImporterOcct();
    const enhancedIfc = new EnhancedImporterIfc();
    this.ifcImporter = enhancedIfc;
    // Prepend offline enhanced importers before stock CDN-bound ImporterIfc / ImporterOcct
    importer.importers.unshift(localOcct, enhancedIfc);
    this.modelLoader = loader;

    viewer.SetMouseClickHandler((button: number, mouseCoords: any) => {
      if (button !== 1) return;
      this.handleCanvasClick(mouseCoords);
    });

    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.container);
  }

  resize(): void {
    if (!this.viewer || !this.canvas) return;
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
    this.viewer.Resize(w, h);
  }

  setTheme(theme: 'dark' | 'light'): void {
    if (!this.viewer) return;
    const bg = theme === 'dark' ? new OV.RGBAColor(19, 32, 46, 255) : new OV.RGBAColor(243, 246, 250, 255);
    this.viewer.SetBackgroundColor(bg);
  }

  async loadModelBuffer(
    fileName: string,
    buffer: ArrayBuffer,
    meta: { resourceId: string; resourceVersionId: string; format?: string },
    theme: 'dark' | 'light' = 'dark',
    companionFiles: Array<{ name: string; buffer: ArrayBuffer }> = []
  ): Promise<Model> {
    if (!this.viewer) {
      this.init(theme);
    }
    this.setTheme(theme);
    const started = performance.now();
    const ext = (meta.format ?? fileName.split('.').pop() ?? 'GLB').toUpperCase();

    const files: File[] = [new File([buffer], fileName)];
    for (const cf of companionFiles) {
      files.push(new File([cf.buffer], cf.name));
    }
    const inputFiles = OV.InputFilesFromFileObjects(files);
    const settings = new OV.ImportSettings();
    settings.defaultColor = new OV.RGBColor(186, 202, 218);

    return new Promise<Model>((resolve, reject) => {
      this.modelLoader.LoadModel(inputFiles, settings, {
        onLoadStart: () => {
          this.viewer.Clear();
          this.originalMeshPositions.clear();
          this.pendingMeasureStart = null;
        },
        onFileListProgress: () => {},
        onFileLoadProgress: () => {},
        onImportStart: () => {},
        onVisualizationStart: () => {},
        onTextureLoaded: () => {
          this.viewer?.Render();
        },
        onModelFinished: (importResult: any, threeObject: THREE.Object3D) => {
          this.currentOvModel = importResult.model;
          this.currentMainObject = threeObject;
          this.viewer.SetMainObject(threeObject);

          const upDir = importResult.upVector ?? OV.Direction.Y;
          this.viewer.SetUpVector(upDir, false);
          this.fitToWindow(false);

          // Record original mesh positions for explode slider
          threeObject.traverse((obj: any) => {
            if (obj.isMesh || obj.isLineSegments) {
              this.originalMeshPositions.set(obj.uuid, obj.position.clone());
            }
          });

          const parseDurationMs = Math.round(performance.now() - started);
          const snapshot = this.extractModelSnapshot(importResult.model, {
            resourceId: meta.resourceId,
            resourceVersionId: meta.resourceVersionId,
            fileName,
            format: ext,
            parseDurationMs,
          });
          this.currentSnapshot = snapshot;
          resolve(snapshot);
        },
        onLoadError: (importError: any) => {
          reject(new Error(importError?.message || `三维模型解析失败: ${fileName}`));
        },
      });
    });
  }

  private extractModelSnapshot(
    ovModel: any,
    meta: { resourceId: string; resourceVersionId: string; fileName: string; format: string; parseDurationMs: number }
  ): Model {
    const modelId = `MDL-${meta.resourceVersionId}`;
    const coordinateSystem = ovUnitToSpec(ovModel.GetUnit(), meta.format);
    const warnings: string[] = [];
    if (!coordinateSystem.calibrated) {
      warnings.push('该模型格式未内置物理量纲，默认按局部无量纲 1:1 比例显示。');
    }

    const materials: Model['materials'] = [];
    const matCount = ovModel.MaterialCount();
    for (let i = 0; i < matCount; i++) {
      const m = ovModel.GetMaterial(i);
      const hex = m?.color ? `#${OV.RGBColorToHexString(m.color)}` : '#b0bec5';
      materials.push({
        index: i,
        name: m?.name || `Material_${i}`,
        colorHex: hex,
        opacity: typeof m?.opacity === 'number' ? Number(m.opacity.toFixed(2)) : 1,
      });
    }

    // Precompute per-mesh geometry stats & bounding box
    const meshStats = new Map<
      number,
      {
        name: string;
        vertexCount: number;
        triangleCount: number;
        materialNames: string[];
        bbox: BoundingBox3D | null;
        propertyGroups: ModelPropertyGroup[];
      }
    >();

    const totalMeshCount = ovModel.MeshCount();
    for (let mIdx = 0; mIdx < totalMeshCount; mIdx++) {
      const mesh = ovModel.GetMesh(mIdx);
      const vCount = mesh.VertexCount();
      const tCount = mesh.TriangleCount();
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let v = 0; v < vCount; v++) {
        const pt = mesh.GetVertex(v);
        minX = Math.min(minX, pt.x);
        minY = Math.min(minY, pt.y);
        minZ = Math.min(minZ, pt.z);
        maxX = Math.max(maxX, pt.x);
        maxY = Math.max(maxY, pt.y);
        maxZ = Math.max(maxZ, pt.z);
      }

      const usedMatIndices = new Set<number>();
      for (let t = 0; t < Math.min(tCount, 5000); t++) {
        const matI = mesh.GetTriangle(t)?.mat;
        if (typeof matI === 'number' && matI >= 0) usedMatIndices.add(matI);
      }
      const matNames = [...usedMatIndices].map((idx) => materials[idx]?.name ?? `Mat_${idx}`);

      const propGroups = this.convertOvPropertyGroups(mesh);
      meshStats.set(mIdx, {
        name: mesh.GetName() || `Mesh_${mIdx + 1}`,
        vertexCount: vCount,
        triangleCount: tCount,
        materialNames: matNames,
        bbox: Number.isFinite(minX)
          ? {
              minX: Number(minX.toFixed(4)),
              minY: Number(minY.toFixed(4)),
              minZ: Number(minZ.toFixed(4)),
              maxX: Number(maxX.toFixed(4)),
              maxY: Number(maxY.toFixed(4)),
              maxZ: Number(maxZ.toFixed(4)),
            }
          : null,
        propertyGroups: propGroups,
      });
    }

    this.ovNodeIdToModelNodeId.clear();
    this.modelNodeIdToOvNodeIds.clear();
    const nodes: ModelNode[] = [];
    let hasBimProperties = false;

    const ifcMetaMap = meta.format === 'IFC' ? this.ifcImporter?.lastNodeMetaByOvNodeId : undefined;

    const unionBBox = (a: BoundingBox3D | null, b: BoundingBox3D | null): BoundingBox3D | null => {
      if (!a) return b ? { ...b } : null;
      if (!b) return { ...a };
      return {
        minX: Math.min(a.minX, b.minX),
        minY: Math.min(a.minY, b.minY),
        minZ: Math.min(a.minZ, b.minZ),
        maxX: Math.max(a.maxX, b.maxX),
        maxY: Math.max(a.maxY, b.maxY),
        maxZ: Math.max(a.maxZ, b.maxZ),
      };
    };

    const visitOvNode = (
      ovNode: any,
      parentModelNodeId: string | null,
      inheritedGroupLabel: string
    ): { modelNodeId: string; descendantOvIds: Set<number>; bbox: BoundingBox3D | null; verts: number; tris: number } => {
      const ovId: number = ovNode.GetId();
      const modelNodeId = parentModelNodeId === null ? `ND-ROOT-${meta.resourceVersionId}` : `ND-${ovId}`;
      const ifcMeta = ifcMetaMap?.get(ovId);

      const directMeshIndices: number[] = [...(ovNode.GetMeshIndices?.() ?? [])];
      const childOvNodes: any[] = [...(ovNode.GetChildNodes?.() ?? [])];

      let rawName = ovNode.GetName?.() || '';
      if (!rawName) {
        if (parentModelNodeId === null) rawName = meta.fileName;
        else if (directMeshIndices.length === 1) rawName = meshStats.get(directMeshIndices[0])?.name || `构件 #${ovId}`;
        else rawName = `装配节点 #${ovId}`;
      }

      let nodeType: ModelNode['nodeType'] =
        parentModelNodeId === null
          ? 'root'
          : ifcMeta?.nodeType ?? (childOvNodes.length > 0 ? 'assembly' : directMeshIndices.length > 0 ? 'element' : 'mesh');

      const groupLabel =
        ifcMeta?.storeyName ||
        (nodeType === 'storey' || nodeType === 'assembly' ? rawName : inheritedGroupLabel || '默认装配组');

      let aggVerts = 0;
      let aggTris = 0;
      let aggBBox: BoundingBox3D | null = null;
      const matNameSet = new Set<string>();
      const propGroups: ModelPropertyGroup[] = [...this.convertOvPropertyGroups(ovNode)];

      for (const mIdx of directMeshIndices) {
        const ms = meshStats.get(mIdx);
        if (!ms) continue;
        aggVerts += ms.vertexCount;
        aggTris += ms.triangleCount;
        aggBBox = unionBBox(aggBBox, ms.bbox);
        ms.materialNames.forEach((n) => matNameSet.add(n));
        for (const pg of ms.propertyGroups) {
          propGroups.push(pg);
        }
      }

      if (propGroups.length > 0) {
        hasBimProperties = true;
      }

      const descendantOvIds = new Set<number>([ovId]);
      if (directMeshIndices.length > 0) {
        this.ovNodeIdToModelNodeId.set(ovId, modelNodeId);
      }

      const nodeRecord: ModelNode = {
        id: modelNodeId,
        modelId,
        parentId: parentModelNodeId,
        name: rawName,
        nodeType,
        externalId: ifcMeta?.globalId,
        expressId: ifcMeta?.expressId,
        ifcClass: ifcMeta?.ifcClass,
        groupLabel,
        materialNames: [...matNameSet],
        meshIndices: directMeshIndices,
        vertexCount: aggVerts,
        triangleCount: aggTris,
        bbox: aggBBox,
        propertyGroups: propGroups,
        visible: true,
        childIds: [],
      };
      nodes.push(nodeRecord);

      // If this root/assembly node ALSO holds multiple direct meshes alongside or without children (e.g. STL/OBJ/GLB flat meshes),
      // expose virtual mesh leaf nodes when root has >1 direct mesh and 0 child nodes so every mesh can still be inspected!
      if (parentModelNodeId === null && childOvNodes.length === 0 && directMeshIndices.length >= 1) {
        for (const mIdx of directMeshIndices) {
          const ms = meshStats.get(mIdx)!;
          const leafId = `ND-MESH-${mIdx}`;
          nodeRecord.childIds.push(leafId);
          nodes.push({
            id: leafId,
            modelId,
            parentId: modelNodeId,
            name: ms.name,
            nodeType: 'mesh',
            groupLabel: meta.fileName,
            materialNames: ms.materialNames,
            meshIndices: [mIdx],
            vertexCount: ms.vertexCount,
            triangleCount: ms.triangleCount,
            bbox: ms.bbox,
            propertyGroups: ms.propertyGroups,
            visible: true,
            childIds: [],
          });
          this.modelNodeIdToOvNodeIds.set(leafId, new Set([-(mIdx + 1000)]));
        }
      }

      for (const childOv of childOvNodes) {
        const childRes = visitOvNode(childOv, modelNodeId, groupLabel);
        nodeRecord.childIds.push(childRes.modelNodeId);
        childRes.descendantOvIds.forEach((id) => descendantOvIds.add(id));
        aggVerts += childRes.verts;
        aggTris += childRes.tris;
        aggBBox = unionBBox(aggBBox, childRes.bbox);
      }

      nodeRecord.vertexCount = aggVerts;
      nodeRecord.triangleCount = aggTris;
      nodeRecord.bbox = aggBBox;
      this.modelNodeIdToOvNodeIds.set(modelNodeId, descendantOvIds);

      return { modelNodeId, descendantOvIds, bbox: aggBBox, verts: aggVerts, tris: aggTris };
    };

    const rootRes = visitOvNode(ovModel.GetRootNode(), null, '');
    const overallBBox: BoundingBox3D = rootRes.bbox ?? {
      minX: 0,
      minY: 0,
      minZ: 0,
      maxX: 0,
      maxY: 0,
      maxZ: 0,
    };

    return {
      id: modelId,
      resourceId: meta.resourceId,
      resourceVersionId: meta.resourceVersionId,
      fileName: meta.fileName,
      format: meta.format,
      coordinateSystem,
      bbox: overallBBox,
      rootNodeId: rootRes.modelNodeId,
      nodeCount: nodes.length,
      meshCount: totalMeshCount,
      vertexCount: ovModel.VertexCount(),
      triangleCount: ovModel.TriangleCount(),
      materialCount: matCount,
      hasBimProperties,
      nodes,
      materials,
      warnings,
      parseDurationMs: meta.parseDurationMs,
    };
  }

  private convertOvPropertyGroups(owner: any): ModelPropertyGroup[] {
    const count = typeof owner?.PropertyGroupCount === 'function' ? owner.PropertyGroupCount() : 0;
    const groups: ModelPropertyGroup[] = [];
    for (let i = 0; i < count; i++) {
      const pg = owner.GetPropertyGroup(i);
      const pCount = pg.PropertyCount();
      const items: ModelPropertyItem[] = [];
      for (let j = 0; j < pCount; j++) {
        const p = pg.GetProperty(j);
        let type: ModelPropertyItem['type'] = 'text';
        if (p.type === OV.PropertyType.Number) type = 'number';
        else if (p.type === OV.PropertyType.Integer) type = 'integer';
        else if (p.type === OV.PropertyType.Boolean) type = 'boolean';
        items.push({
          name: String(p.name),
          value:
            typeof p.value === 'boolean' || typeof p.value === 'number'
              ? p.value
              : OV.PropertyToString(p),
          type,
        });
      }
      if (items.length > 0) {
        groups.push({ name: pg.name || `属性组 ${i + 1}`, properties: items });
      }
    }
    return groups;
  }

  private matchesUserDataToNodeIds(userData: any, allowedModelNodeIds: Set<string>): boolean {
    const inst = userData?.originalMeshInstance;
    if (!inst?.id) return true;
    const ovNodeId: number = inst.id.nodeId;
    const meshIndex: number = inst.id.meshIndex;
    const mappedLeaf = this.ovNodeIdToModelNodeId.get(ovNodeId);
    if (mappedLeaf && allowedModelNodeIds.has(mappedLeaf)) return true;
    if (allowedModelNodeIds.has(`ND-MESH-${meshIndex}`)) return true;
    for (const allowedId of allowedModelNodeIds) {
      const set = this.modelNodeIdToOvNodeIds.get(allowedId);
      if (set && (set.has(ovNodeId) || set.has(-(meshIndex + 1000)))) {
        return true;
      }
    }
    return false;
  }

  setVisibleNodes(visibleModelNodeIds: Set<string>): void {
    if (!this.viewer) return;
    this.viewer.SetMeshesVisibility((userData: any) => this.matchesUserDataToNodeIds(userData, visibleModelNodeIds));
  }

  showAllNodes(): void {
    if (!this.viewer) return;
    this.viewer.SetMeshesVisibility(() => true);
  }

  highlightNode(nodeId: string | null): void {
    if (!this.viewer) return;
    if (!nodeId) {
      this.viewer.SetMeshesHighlight(new OV.RGBColor(56, 189, 248), () => false);
      return;
    }
    const target = new Set([nodeId]);
    this.viewer.SetMeshesHighlight(new OV.RGBColor(56, 189, 248), (userData: any) =>
      this.matchesUserDataToNodeIds(userData, target)
    );
  }

  focusNode(nodeId: string): void {
    if (!this.viewer) return;
    const target = new Set([nodeId]);
    const sphere = this.viewer.GetBoundingSphere((userData: any) =>
      this.matchesUserDataToNodeIds(userData, target)
    );
    if (sphere) {
      this.viewer.FitSphereToWindow(sphere, true);
    }
  }

  fitToWindow(animate = true): void {
    if (!this.viewer) return;
    const sphere = this.viewer.GetBoundingSphere(() => true);
    if (sphere) {
      this.viewer.AdjustClippingPlanesToSphere(sphere);
      this.viewer.FitSphereToWindow(sphere, animate);
    }
  }

  setCameraPreset(preset: 'iso' | 'top' | 'front' | 'right'): void {
    if (!this.viewer) return;
    const sphere = this.viewer.GetBoundingSphere(() => true);
    if (!sphere) return;
    const c = sphere.center;
    const dist = Math.max(sphere.radius * 2.5, 1.0);
    let eye: any;
    let up = new OV.Coord3D(0, 1, 0);
    if (preset === 'top') {
      eye = new OV.Coord3D(c.x, c.y + dist, c.z + 1e-4);
      up = new OV.Coord3D(0, 0, -1);
    } else if (preset === 'front') {
      eye = new OV.Coord3D(c.x, c.y, c.z + dist);
    } else if (preset === 'right') {
      eye = new OV.Coord3D(c.x + dist, c.y, c.z);
    } else {
      eye = new OV.Coord3D(c.x - dist * 0.65, c.y + dist * 0.6, c.z + dist * 0.85);
    }
    const cam = new OV.Camera(eye, new OV.Coord3D(c.x, c.y, c.z), up, 45.0);
    this.viewer.SetCamera(cam);
    this.viewer.FitSphereToWindow(sphere, false);
  }

  setDisplayStyle(style: 'shaded_edges' | 'shaded' | 'wireframe' | 'xray'): void {
    if (!this.viewer || !this.currentMainObject) return;
    const showEdges = style === 'shaded_edges';
    this.viewer.SetEdgeSettings(new OV.EdgeSettings(showEdges, new OV.RGBColor(36, 52, 71), 25));

    this.currentMainObject.traverse((obj: any) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        if (mat.userData.__origOpacity === undefined) {
          mat.userData.__origOpacity = mat.opacity ?? 1;
          mat.userData.__origTransparent = Boolean(mat.transparent);
        }
        mat.wireframe = style === 'wireframe';
        if (style === 'xray') {
          mat.transparent = true;
          mat.opacity = 0.35;
          mat.depthWrite = false;
        } else {
          mat.transparent = mat.userData.__origTransparent;
          mat.opacity = mat.userData.__origOpacity;
          mat.depthWrite = !mat.transparent;
        }
        mat.needsUpdate = true;
      }
    });
    this.viewer.Render();
  }

  setSectionPlane(axis: 'none' | 'x' | 'y' | 'z', ratio = 0.5, inverted = false): void {
    if (!this.viewer?.renderer || !this.currentSnapshot) return;
    const renderer = this.viewer.renderer as THREE.WebGLRenderer;
    if (axis === 'none') {
      renderer.localClippingEnabled = false;
      renderer.clippingPlanes = [];
      this.viewer.Render();
      return;
    }

    const box = this.viewer.GetBoundingBox(() => true) ?? {
      min: this.currentSnapshot.bbox,
      max: {
        x: this.currentSnapshot.bbox.maxX,
        y: this.currentSnapshot.bbox.maxY,
        z: this.currentSnapshot.bbox.maxZ,
      },
    };
    const minVal = axis === 'x' ? (box.min.x ?? box.min.minX) : axis === 'y' ? (box.min.y ?? box.min.minY) : (box.min.z ?? box.min.minZ);
    const maxVal = axis === 'x' ? (box.max.x ?? box.max.maxX) : axis === 'y' ? (box.max.y ?? box.max.maxY) : (box.max.z ?? box.max.maxZ);
    const cutCoord = minVal + (maxVal - minVal) * Math.max(0, Math.min(1, ratio));
    const sign = inverted ? 1 : -1;
    const normal =
      axis === 'x'
        ? new THREE.Vector3(sign, 0, 0)
        : axis === 'y'
          ? new THREE.Vector3(0, sign, 0)
          : new THREE.Vector3(0, 0, sign);
    const plane = new THREE.Plane(normal, -sign * cutCoord);

    renderer.localClippingEnabled = true;
    renderer.clippingPlanes = [plane];
    this.viewer.Render();
  }

  setExplodeFactor(factor: number): void {
    if (!this.viewer || !this.currentMainObject) return;
    const sphere = this.viewer.GetBoundingSphere(() => true);
    if (!sphere) return;
    const center = new THREE.Vector3(sphere.center.x, sphere.center.y, sphere.center.z);
    const clamped = Math.max(0, Math.min(1, factor));

    this.currentMainObject.traverse((obj: any) => {
      if (!obj.isMesh && !obj.isLineSegments) return;
      const orig = this.originalMeshPositions.get(obj.uuid);
      if (!orig) return;
      if (clamped < 1e-4) {
        obj.position.copy(orig);
        return;
      }
      obj.geometry?.computeBoundingBox?.();
      const bb = obj.geometry?.boundingBox as THREE.Box3 | null;
      if (!bb) return;
      const meshCenter = new THREE.Vector3();
      bb.getCenter(meshCenter);
      const dir = meshCenter.sub(center);
      obj.position.copy(orig).addScaledVector(dir, clamped * 0.85);
    });
    this.viewer.Render();
  }

  setInteractionTool(tool: 'pick' | 'measure_distance'): void {
    this.interactionTool = tool;
    this.pendingMeasureStart = null;
    if (tool === 'pick') {
      this.viewer?.ClearExtra();
    }
  }

  clearMeasurements(): void {
    this.pendingMeasureStart = null;
    this.viewer?.ClearExtra();
  }

  private handleCanvasClick(mouseCoords: any): void {
    if (!this.viewer || !this.currentSnapshot) return;
    const hit = this.viewer.GetMeshIntersectionUnderMouse(OV.IntersectionMode.MeshAndLine, mouseCoords);
    if (!hit) {
      if (this.interactionTool === 'pick') {
        this.highlightNode(null);
        this.callbacks.onNodePicked?.(null);
      }
      return;
    }

    const pt: [number, number, number] = [
      Number(hit.point.x.toFixed(4)),
      Number(hit.point.y.toFixed(4)),
      Number(hit.point.z.toFixed(4)),
    ];

    if (this.interactionTool === 'measure_distance') {
      if (!this.pendingMeasureStart) {
        this.pendingMeasureStart = pt;
        this.renderMeasureMarker(pt, null);
      } else {
        const a = this.pendingMeasureStart;
        const b = pt;
        this.pendingMeasureStart = null;
        this.renderMeasureMarker(a, b);
        const dx = Number((b[0] - a[0]).toFixed(4));
        const dy = Number((b[1] - a[1]).toFixed(4));
        const dz = Number((b[2] - a[2]).toFixed(4));
        const dist = Number(Math.hypot(dx, dy, dz).toFixed(4));
        this.callbacks.onMeasureCompleted?.({
          id: `M3D-${Date.now().toString(36).toUpperCase()}`,
          pointA: a,
          pointB: b,
          distance: dist,
          delta: [dx, dy, dz],
          unit: this.currentSnapshot.coordinateSystem.unit === 'unitless' ? 'u' : this.currentSnapshot.coordinateSystem.unit,
        });
      }
      return;
    }

    const inst = hit.object?.userData?.originalMeshInstance;
    const ovNodeId: number | undefined = inst?.id?.nodeId;
    const meshIndex: number | undefined = inst?.id?.meshIndex;
    let pickedNodeId: string | null = null;
    if (ovNodeId !== undefined && this.ovNodeIdToModelNodeId.has(ovNodeId)) {
      pickedNodeId = this.ovNodeIdToModelNodeId.get(ovNodeId)!;
    } else if (meshIndex !== undefined && this.modelNodeIdToOvNodeIds.has(`ND-MESH-${meshIndex}`)) {
      pickedNodeId = `ND-MESH-${meshIndex}`;
    }
    if (pickedNodeId && pickedNodeId === this.currentSnapshot.rootNodeId && meshIndex !== undefined) {
      const leafCandidate = `ND-MESH-${meshIndex}`;
      if (this.currentSnapshot.nodes.some((n) => n.id === leafCandidate)) {
        pickedNodeId = leafCandidate;
      }
    }

    this.highlightNode(pickedNodeId);
    this.callbacks.onNodePicked?.(pickedNodeId, pt);
  }

  private renderMeasureMarker(a: [number, number, number], b: [number, number, number] | null): void {
    if (!this.viewer) return;
    this.viewer.ClearExtra();
    const sphere = this.viewer.GetBoundingSphere(() => true);
    const dotRadius = Math.max((sphere?.radius ?? 1) * 0.012, 0.01);
    const group = new THREE.Group();
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false });
    const dotA = new THREE.Mesh(new THREE.SphereGeometry(dotRadius, 12, 12), dotMat);
    dotA.position.set(a[0], a[1], a[2]);
    group.add(dotA);

    if (b) {
      const dotB = new THREE.Mesh(new THREE.SphereGeometry(dotRadius, 12, 12), dotMat);
      dotB.position.set(b[0], b[1], b[2]);
      group.add(dotB);

      const lineGeom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(a[0], a[1], a[2]),
        new THREE.Vector3(b[0], b[1], b[2]),
      ]);
      const lineMat = new THREE.LineBasicMaterial({ color: 0xfacc15, depthTest: false });
      group.add(new THREE.Line(lineGeom, lineMat));
    }
    this.viewer.AddExtraObject(group);
  }

  /**
   * Exports the currently loaded 3D model into GLB, Binary STL, OBJ, or PLY via Online3DViewer Exporter.
   */
  async exportCurrentModel(
    targetFormat: 'glb' | 'stl' | 'obj' | 'ply',
    baseName = 'model'
  ): Promise<{ fileName: string; content: ArrayBuffer | string; mimeType: string }> {
    if (!this.currentOvModel) {
      throw new Error('当前未加载可导出的三维模型');
    }
    const exporter = new OV.Exporter();
    const settings = new OV.ExporterSettings({});

    const specMap: Record<
      'glb' | 'stl' | 'obj' | 'ply',
      { format: number; ext: string; mime: string }
    > = {
      glb: { format: OV.FileFormat.Binary, ext: 'glb', mime: 'model/gltf-binary' },
      stl: { format: OV.FileFormat.Binary, ext: 'stl', mime: 'model/stl' },
      obj: { format: OV.FileFormat.Text, ext: 'obj', mime: 'text/plain' },
      ply: { format: OV.FileFormat.Binary, ext: 'ply', mime: 'application/octet-stream' },
    };
    const spec = specMap[targetFormat];
    const cleanBase = baseName.replace(/\.[^.]+$/, '');

    return new Promise((resolve, reject) => {
      exporter.Export(this.currentOvModel, settings, spec.format, spec.ext, {
        onSuccess: (files: Array<{ GetName: () => string; GetBufferContent: () => ArrayBuffer; GetTextContent: () => string }>) => {
          const primary = files.find((f) => f.GetName().toLowerCase().endsWith(`.${spec.ext}`)) ?? files[0];
          if (!primary) {
            reject(new Error('模型转换未输出文件'));
            return;
          }
          const content = spec.format === OV.FileFormat.Binary ? primary.GetBufferContent() : primary.GetTextContent();
          resolve({
            fileName: `${cleanBase}.${spec.ext}`,
            content,
            mimeType: spec.mime,
          });
        },
        onError: () => {
          reject(new Error(`导出 ${targetFormat.toUpperCase()} 失败`));
        },
      });
    });
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.modelLoader) {
      try {
        this.modelLoader.Destroy();
      } catch {
        // Ignore teardown
      }
      this.modelLoader = null;
    }
    if (this.viewer) {
      try {
        this.viewer.Clear();
        this.viewer.renderer?.dispose?.();
      } catch {
        // Ignore WebGL context release errors
      }
      this.viewer = null;
    }
    this.canvas = null;
    this.currentOvModel = null;
    this.currentMainObject = null;
  }
}

/**
 * Headless 3D/BIM model converter (STEP / IGES / IFC / OBJ / STL / GLB -> GLB / STL / OBJ / PLY)
 * without requiring an active WebGL canvas. Powers M07 Format Conversion Workbench.
 */
export async function convertModelBufferHeadless(
  sourceFileName: string,
  sourceBuffer: ArrayBuffer,
  targetFormat: 'glb' | 'stl' | 'obj' | 'ply'
): Promise<{ fileName: string; content: ArrayBuffer | string; mimeType: string; meshCount: number; triangleCount: number }> {
  const importer = new OV.Importer();
  const impInternal = importer as unknown as { importers: any[] };
  impInternal.importers.unshift(new LocalImporterOcct(), new EnhancedImporterIfc());

  const inputFiles = OV.InputFilesFromFileObjects([new File([sourceBuffer], sourceFileName)]);
  const importSettings = new OV.ImportSettings();
  importSettings.defaultColor = new OV.RGBColor(186, 202, 218);

  const ovModel: any = await new Promise((resolve, reject) => {
    importer.ImportFiles(inputFiles, importSettings, {
      onLoadStart: () => {},
      onFileListProgress: () => {},
      onFileLoadProgress: () => {},
      onImportStart: () => {},
      onSelectMainFile: (_names: string[], selectFile: (idx: number) => void) => selectFile(0),
      onImportSuccess: (importResult: any) => resolve(importResult.model),
      onImportError: (err: any) => reject(new Error(err?.message || `解析源模型失败: ${sourceFileName}`)),
    });
  });

  const exporter = new OV.Exporter();
  const exportSettings = new OV.ExporterSettings({});
  const specMap: Record<
    'glb' | 'stl' | 'obj' | 'ply',
    { format: number; ext: string; mime: string }
  > = {
    glb: { format: OV.FileFormat.Binary, ext: 'glb', mime: 'model/gltf-binary' },
    stl: { format: OV.FileFormat.Binary, ext: 'stl', mime: 'model/stl' },
    obj: { format: OV.FileFormat.Text, ext: 'obj', mime: 'text/plain' },
    ply: { format: OV.FileFormat.Binary, ext: 'ply', mime: 'application/octet-stream' },
  };
  const spec = specMap[targetFormat];
  const cleanBase = sourceFileName.replace(/\.[^.]+$/, '');

  return new Promise((resolve, reject) => {
    exporter.Export(ovModel, exportSettings, spec.format, spec.ext, {
      onSuccess: (files: Array<{ GetName: () => string; GetBufferContent: () => ArrayBuffer; GetTextContent: () => string }>) => {
        const primary = files.find((f) => f.GetName().toLowerCase().endsWith(`.${spec.ext}`)) ?? files[0];
        if (!primary) {
          reject(new Error('模型转换未生成输出数据'));
          return;
        }
        const content = spec.format === OV.FileFormat.Binary ? primary.GetBufferContent() : primary.GetTextContent();
        resolve({
          fileName: `${cleanBase}_converted.${spec.ext}`,
          content,
          mimeType: spec.mime,
          meshCount: ovModel.MeshCount(),
          triangleCount: ovModel.TriangleCount(),
        });
      },
      onError: () => reject(new Error(`转换导出 ${targetFormat.toUpperCase()} 失败`)),
    });
  });
}
