/**
 * @cad-studio/contracts
 * Unified Core Object Model & Cross-Module Data Contracts for CAD Studio.
 * Covers all 19 core domain entities + provenance (SourceReference), units, coordinates, and audit records.
 */

export type WorkspaceId =
  | 'manage'    // M01 工程中心
  | 'view'      // M02 二维查看
  | '3d'        // M03 三维查看
  | 'industry'  // M04 图纸解析
  | 'compare'   // M05 图纸分析
  | 'build'     // M06 空间建模
  | 'convert'   // M07 格式转换
  | 'aiwork';   // M08 AI 与开放工具

export type ImplementationStage =
  | 'design_only'       // 仅设计
  | 'prototype_mock'    // 原型模拟
  | 'poc_verified'      // 技术验证通过
  | 'implemented'       // 真实功能实现
  | 'tested'            // 测试通过
  | 'production_ready'; // 正式可用

export type EngineeringUnit = 'mm' | 'cm' | 'm' | 'inch' | 'ft' | 'unitless' | 'unknown';

export interface CoordinateSystemSpec {
  kind: 'local' | 'projected' | 'geographic';
  crsCode?: string;
  unit: EngineeringUnit;
  unitToMeterScale: number;
  calibrated: boolean;
  origin: [number, number, number];
  upAxis: 'Y' | 'Z';
}

export interface BoundingBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BoundingBox3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

// 01. Project: 工程
export interface Project {
  id: string;
  code: string;
  name: string;
  category: string;
  description: string;
  status: 'active' | 'archived';
  resourceCount?: number;
  artifactCount?: number;
  createdAt: string;
  updatedAt: string;
}

// 02. Resource: 文件资源
export type ResourceKind = 'drawing_2d' | 'model_3d' | 'document';

export interface Resource {
  id: string;
  projectId: string;
  name: string;
  kind: ResourceKind;
  format: string; // DXF, DWG, IFC, STEP, STP, IGES, GLB, GLTF, OBJ, STL, PLY, FBX
  currentVersionId: string;
  versionCount: number;
  versions?: ResourceVersion[];
  createdAt: string;
  updatedAt: string;
}

// DWG clean-room binary header inspection result
export interface DwgHeaderInspection {
  isDwg: boolean;
  versionCode: string;     // e.g. AC1015, AC1018, AC1021, AC1024, AC1027, AC1032
  releaseName: string;     // e.g. AutoCAD 2018+
  isEncrypted: boolean;
  derivedDxfVersionId?: string;
  converterAvailable: boolean;
  complianceNote: string;
}

// PDF clean-room vector engineering drawing preprocessing inspection result
export interface PdfPreprocessInspection {
  isPdf: boolean;
  pdfVersion: string;
  pageCount: number;
  isEncrypted: boolean;
  isVectorReady: boolean;
  vectorPathCount: number;
  textCount: number;
  imageCount: number;
  detectedLayers: string[];
  pageWidthMm: number;
  pageHeightMm: number;
  drawingScale: number; // e.g. 100 means 1:100 architectural scale
  note: string;
}

// External process-isolated DWG converter profile catalog item
export interface DwgConverterProfile {
  id: string;
  name: string;
  repoUrl: string;
  license: string;
  isolationMode: string;
  commandTemplate: string;
  notes: string;
}

// 03. ResourceVersion: 不可变文件版本
export interface ResourceVersion {
  id: string;
  resourceId: string;
  projectId: string;
  versionNo: number;
  versionLabel: string;
  fileName: string;
  format: string;
  byteSize: number;
  sha256: string;
  storagePath?: string;
  downloadUrl?: string;
  derivedRenderUrl?: string; // Populated when process-isolated DWG converter or vector PDF preprocessor produced a derived DXF
  coordinateSystem: CoordinateSystemSpec;
  parseStatus: 'ready' | 'converted' | 'requires_converter' | 'raster_pdf_unsupported' | 'failed';
  dwgHeader?: DwgHeaderInspection;
  pdfInfo?: PdfPreprocessInspection;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

// 18. SourceReference: 统一来源关联（异构几何与业务对象之间的追溯证据链）
export interface SourceReference {
  resourceId: string;
  resourceVersionId: string;
  fileName?: string;
  sourceKind: 'cad_entity' | 'cad_block' | 'cad_text' | 'model_node' | 'table_cell' | 'manual';
  sourceObjectId: string;
  rawHandle?: string;
  layerOrGroup?: string;
  relationRole: 'primary' | 'label_evidence' | 'boundary' | 'host_wall' | 'derived';
  distanceM?: number;
  confidence: 'deterministic' | 'rule_candidate' | 'manual';
}

// 05. Layer: CAD 图层
export type LayerSemanticRole =
  | 'unassigned'
  | 'wall'
  | 'door'
  | 'window'
  | 'slab'
  | 'room'
  | 'device'
  | 'pipe'
  | 'text'
  | 'dimension'
  | 'table'
  | 'ignore';

export interface Layer {
  id: string;
  drawingId: string;
  name: string;
  colorHex: string;
  aciColor?: number;
  isOn: boolean;
  isFrozen: boolean;
  isLocked: boolean;
  linetype: string;
  lineWeight?: number;
  entityCount: number;
  semanticRole?: LayerSemanticRole;
}

// 06. CadEntity: CAD 实体
export interface CadPoint2D {
  x: number;
  y: number;
}

export interface CadEntity {
  id: string;
  drawingId: string;
  handle: string;
  type: string; // LINE, LWPOLYLINE, POLYLINE, CIRCLE, ARC, INSERT, TEXT, MTEXT, DIMENSION, HATCH, ELLIPSE, SPLINE...
  layer: string;
  space: 'Model' | 'Paper';
  colorHex: string;
  visible: boolean;
  bbox: BoundingBox2D;
  position: CadPoint2D;
  vertices?: CadPoint2D[];
  closed?: boolean;
  lengthRaw?: number;
  areaRaw?: number;
  blockName?: string;
  rotationDeg?: number;
  scale?: [number, number, number];
  text?: string;
  measurement?: number;
  attributes?: Record<string, string>;
  rawProperties?: Record<string, string | number | boolean>;
}

// 07. BlockDefinition: 图块定义
export interface BlockDefinition {
  id: string;
  drawingId: string;
  name: string;
  isAnonymous: boolean;
  isLayout: boolean;
  basePoint: CadPoint2D;
  entityCount: number;
  instanceCount: number;
  attributeTags: string[];
  layerNames: string[];
}

// 08. BlockInstance: 图块实例
export interface BlockInstance {
  id: string;
  drawingId: string;
  entityId: string;
  handle: string;
  blockName: string;
  layer: string;
  insertionPoint: CadPoint2D;
  rotationDeg: number;
  scale: [number, number, number];
  attributes: Record<string, string>;
  bbox: BoundingBox2D;
}

// 04. Drawing: 二维图纸解析快照
export interface Drawing {
  id: string;
  resourceId: string;
  resourceVersionId: string;
  fileName: string;
  fileType: 'DXF' | 'DWG' | 'PDF';
  cadVersion: string;
  insUnits: number;
  coordinateSystem: CoordinateSystemSpec;
  extents: BoundingBox2D;
  layerCount: number;
  entityCount: number;
  blockDefinitionCount: number;
  blockInstanceCount: number;
  textCount: number;
  dimensionCount: number;
  layers: Layer[];
  entities: CadEntity[];
  blockDefinitions: BlockDefinition[];
  blockInstances: BlockInstance[];
  warnings: string[];
  parseDurationMs: number;
}

// 10. ModelNode: 三维模型节点
export interface ModelPropertyItem {
  name: string;
  value: string | number | boolean;
  type: 'text' | 'number' | 'integer' | 'boolean';
  unit?: string;
}

export interface ModelPropertyGroup {
  name: string;
  properties: ModelPropertyItem[];
}

export interface ModelNode {
  id: string;
  modelId: string;
  parentId: string | null;
  name: string;
  nodeType: 'root' | 'site' | 'building' | 'storey' | 'assembly' | 'element' | 'space' | 'mesh';
  externalId?: string; // e.g., IFC GlobalId or STEP Product Name
  expressId?: number;
  ifcClass?: string;   // e.g., IfcWall, IfcSlab, IfcWindow, IfcDoor, IfcColumn, IfcSpace
  groupLabel: string;  // Storey or parent assembly name for table filtering
  materialNames: string[];
  meshIndices: number[];
  vertexCount: number;
  triangleCount: number;
  bbox: BoundingBox3D | null;
  propertyGroups: ModelPropertyGroup[];
  visible: boolean;
  childIds: string[];
  sources?: SourceReference[];
}

// 09. Model: 三维模型解析快照
export interface Model {
  id: string;
  resourceId: string;
  resourceVersionId: string;
  fileName: string;
  format: string;
  coordinateSystem: CoordinateSystemSpec;
  bbox: BoundingBox3D;
  rootNodeId: string;
  nodeCount: number;
  meshCount: number;
  vertexCount: number;
  triangleCount: number;
  materialCount: number;
  hasBimProperties: boolean;
  nodes: ModelNode[];
  materials: Array<{ index: number; name: string; colorHex: string; opacity: number }>;
  warnings: string[];
  parseDurationMs: number;
}

// 11. SpatialObject: 空间对象
export type ReviewState = 'pending' | 'confirmed' | 'ignored';

export interface SpatialObject {
  id: string;
  projectId: string;
  objectKind: 'building' | 'floor' | 'room' | 'zone' | 'pipe_network';
  code: string;
  name: string;
  level: string;
  closed: boolean;
  areaSqm: number | null;
  perimeterM: number | null;
  elevationM: number;
  heightM: number;
  polygonLocal: CadPoint2D[];
  reviewState: ReviewState;
  issues: string[];
  sources: SourceReference[];
}

// 12. BusinessObject: 业务对象（设备台账、空间、管段、工程表格行）
export type ExtractionCategory = 'device' | 'space' | 'pipe' | 'table_row';

export interface BusinessObject {
  id: string;
  projectId: string;
  resourceVersionId: string;
  templateId: string;
  ruleVersion: string;
  category: ExtractionCategory;
  code: string;
  name: string;
  layer: string;
  level: string;
  positionLocal: CadPoint2D | null;
  attributes: Record<string, string | number | boolean | null>;
  reviewState: ReviewState;
  issues: string[];
  manualOverrides?: Record<string, string | number | boolean>;
  sources: SourceReference[];
  updatedAt: string;
}

// 13. ExtractionRule: 提取规则
export interface FieldMappingSpec {
  key: string;
  label: string;
  sourceAttr: string;
  required: boolean;
}

export interface ExtractionRule {
  id: string;
  version: string;
  name: string;
  targetCategory: ExtractionCategory;
  layerPattern: string;       // '*' or comma-separated / substring match, e.g. 'E-CCTV'
  entityTypes: string[];      // e.g. ['INSERT'], ['LWPOLYLINE'], ['LINE', 'LWPOLYLINE']
  blockPattern: string;       // e.g. 'CAM' or ''
  labelRadiusM: number;       // Max radius in meters to associate nearby TEXT/MTEXT code
  endpointToleranceM: number; // Pipe endpoint connectivity tolerance in meters
  enabled: boolean;
}

// 14. ExtractionTemplate: 行业解析模板
export interface ExtractionTemplate {
  id: string;
  code: string;
  name: string;
  industry: string;
  description: string;
  builtin: boolean;
  rules: ExtractionRule[];
  schemaFields: FieldMappingSpec[];
  updatedAt: string;
}

// 15. AnalysisTask: 图纸分析与版本对比任务
export interface DrawingDiffItem {
  id: string;
  changeType: 'added' | 'deleted' | 'modified';
  entityType: string;
  layer: string;
  handleBase?: string;
  handleCompare?: string;
  label: string;
  positionLocal: CadPoint2D;
  detail: string;
  reviewState: ReviewState;
}

export interface QualityIssueItem {
  id: string;
  checkKind: 'duplicate_entity' | 'unclosed_polyline' | 'zero_length' | 'missing_code' | 'unit_uncalibrated';
  severity: 'warning' | 'error' | 'info';
  layer: string;
  entityHandle?: string;
  positionLocal?: CadPoint2D;
  description: string;
}

export interface AnalysisTask {
  id: string;
  projectId: string;
  analysisType: 'version_diff' | 'quality_check' | 'quantity_stats';
  baseVersionId: string;
  compareVersionId?: string;
  toleranceMm: number;
  status: 'succeeded' | 'failed';
  summary: {
    addedCount: number;
    deletedCount: number;
    modifiedCount: number;
    unchangedCount: number;
    qualityIssueCount: number;
  };
  diffItems: DrawingDiffItem[];
  qualityIssues: QualityIssueItem[];
  createdAt: string;
}

// 16. ProcessingJob: 处理与转换任务
export interface ProcessingJob {
  id: string;
  projectId: string;
  jobType: 'parse_cad' | 'parse_model' | 'extract_ledger' | 'compare_drawings' | 'build_3d' | 'convert_format' | 'backup';
  name: string;
  inputRefs: string[];
  parameters: Record<string, unknown>;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  progress: number;
  outputArtifactIds: string[];
  summary: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

// 17. Artifact: 可追溯成果
export type ArtifactKind =
  | 'entity_export'
  | 'business_ledger'
  | 'cad_correction'
  | 'diff_report'
  | 'model_attributes'
  | 'parametric_glb'
  | 'parametric_config'
  | 'converted_model';

export interface Artifact {
  id: string;
  projectId: string;
  jobId?: string;
  name: string;
  artifactKind: ArtifactKind;
  format: string; // CSV, JSON, GLB, STL, OBJ, PLY, DXF
  mimeType: string;
  reviewScope: 'confirmed_only' | 'all_candidates' | 'raw';
  recordCount: number;
  byteSize: number;
  sha256: string;
  downloadUrl?: string;
  sourceVersionIds: string[];
  ruleVersion?: string;
  createdAt: string;
}

// 19. WorkspaceSnapshot: 工作区快照
export interface WorkspaceSnapshot {
  id: string;
  projectId: string;
  name: string;
  activeWorkspace: WorkspaceId;
  activeResourceVersionId?: string;
  activeModelVersionId?: string;
  viewState: Record<string, unknown>;
  preferences: {
    theme: 'dark' | 'light';
    unit: 'mm' | 'm';
    precision: number;
    showGrid: boolean;
  };
  createdAt: string;
}

// AI & Deterministic Tool Execution Audit Record
export interface AuditRecord {
  id: string;
  projectId: string;
  actor: 'user' | 'ai_planner' | 'mcp_client' | 'workflow';
  toolName: string;
  effect: 'readonly' | 'write_derived' | 'export_file' | 'config';
  status: 'planned' | 'confirmed_executed' | 'cancelled' | 'failed';
  resourceVersionId?: string;
  inputParams: Record<string, unknown>;
  outputSummary: string;
  evidenceIds: string[];
  createdAt: string;
}

// Lightweight derived 2D measurement & non-destructive correction records
export interface CadMeasurementRecord {
  id: string;
  kind: 'distance' | 'area' | 'angle' | 'coordinate';
  points: CadPoint2D[];
  valueFormatted: string;
  numericValue: number;
  unit: string;
  createdAt: string;
}

export interface CadCorrectionRecord {
  id: string;
  kind: 'patch_line' | 'annotation';
  layer: 'CAD_CORRECTION';
  points: CadPoint2D[];
  text?: string;
  createdAt: string;
}

// Backend Health & Runtime Capabilities
export interface SystemHealthStatus {
  status: 'ok';
  product: 'CAD Studio';
  version: string;
  arch: string;
  os: string;
  sqliteReady: boolean;
  dataDir: string;
  dwgConverterConfigured: boolean;
  dwgConverterBinaryFound?: boolean;
  pdfVectorParserReady?: boolean;
  aiRouterMode?: 'deterministic_only' | 'hybrid_auto' | 'llm_strict';
  aiLlmConfigured?: boolean;
  aiNetworkScope?: 'offline' | 'intranet' | 'external';
  projectCount: number;
  resourceCount: number;
  artifactCount: number;
  uptimeSeconds: number;
}

// Deterministic 3D Parametric Model Quality Gate Report
export interface ModelQualityCheckItem {
  code: string;
  category: 'scale_unit' | 'wall_closure' | 'opening_bounds' | 'roof_curtain' | 'mesh_integrity' | 'site_road';
  severity: 'pass' | 'warning' | 'error';
  title: string;
  detail: string;
  autoFixable: boolean;
}

export interface ModelQualityReport {
  score: number; // 0..100
  grade: 'A' | 'B' | 'C' | 'BLOCKED';
  passed: boolean;
  metrics: {
    footprintAreaSqm: number;
    perimeterClosedRatio: number;
    danglingEndpointCount: number;
    validOpeningRatio: number;
    curvedWallCount: number;
    roadCount: number;
    plotCount: number;
    meshCount: number;
    triangleCount: number;
    degenerateTriangleCount: number;
    nanVertexCount: number;
    bboxMeters: [number, number, number];
  };
  checks: ModelQualityCheckItem[];
}

// Optional Intranet / External OpenAI-Compatible AI Router & 5-Gate Quality Contracts
export type AiRoutingMode = 'deterministic_only' | 'hybrid_auto' | 'llm_strict';

export interface AiRouterConfig {
  mode: AiRoutingMode;
  networkScope: 'intranet' | 'external';
  providerPreset: 'ollama_local' | 'vllm_intranet' | 'deepseek' | 'qwen_dashscope' | 'openai' | 'custom_openai';
  baseUrl: string;
  model: string;
  apiKey?: string;       // Only sent on PUT when updating
  apiKeyMasked?: string; // Returned on GET (never exposes plaintext secret)
  hasApiKey: boolean;
  temperature: number;
  timeoutSec: number;
  minQualityScore: number;
}

export interface AiConnectionProbeResult {
  reachable: boolean;
  networkScope: 'offline' | 'intranet' | 'external';
  latencyMs: number;
  structuredJsonOk: boolean;
  modelEcho: string;
  message: string;
}

export interface AiDrawingContextDigest {
  resourceVersionId: string;
  fileName: string;
  fileType: string;
  unit: string;
  calibrated: boolean;
  spanMeters: [number, number];
  entityCount: number;
  layers: Array<{ name: string; entityCount: number; role: string }>;
  blocks: Array<{ name: string; count: number; tags: string[] }>;
  sampleTexts: string[];
  hasMultiVersions: boolean;
}

export interface AiQualityGateItem {
  gate: 'schema' | 'grounding' | 'unit_bounds' | 'geometry_closure' | 'dry_run';
  label: string;
  status: 'pass' | 'auto_fixed' | 'warn' | 'fail';
  detail: string;
}

export type DeterministicAiToolName =
  | 'inspect_drawing_statistics'
  | 'run_deterministic_device_extraction'
  | 'run_deterministic_space_extraction'
  | 'compare_drawings_readonly'
  | 'configure_and_export_parametric_glb';

export interface AiPlanResponse {
  source: 'llm_grounded' | 'deterministic_fallback' | 'deterministic_local';
  networkScope: 'offline' | 'intranet' | 'external';
  modelUsed: string;
  latencyMs: number;
  intentSummary: string;
  reasoningNote: string;
  toolName: DeterministicAiToolName;
  effect: 'readonly' | 'write_derived' | 'export_file';
  requiresConfirmation: boolean;
  validatedParams: Record<string, unknown>;
  qualityScore: number;
  qualityPassed: boolean;
  qualityGates: AiQualityGateItem[];
  fallbackReason?: string;
}

/**
 * Maps AutoCAD $INSUNITS integer code to CoordinateSystemSpec.
 * Never fabricates WGS84: always marks coordinate system as 'local'.
 */
export function insUnitsToCoordinateSpec(insUnits: number): CoordinateSystemSpec {
  const table: Record<number, { unit: EngineeringUnit; scale: number; calibrated: boolean }> = {
    0: { unit: 'unitless', scale: 0.001, calibrated: false }, // Unspecified CAD drawing units (commonly mm in CN engineering, flagged uncalibrated)
    1: { unit: 'inch', scale: 0.0254, calibrated: true },
    2: { unit: 'ft', scale: 0.3048, calibrated: true },
    4: { unit: 'mm', scale: 0.001, calibrated: true },
    5: { unit: 'cm', scale: 0.01, calibrated: true },
    6: { unit: 'm', scale: 1.0, calibrated: true },
  };
  const entry = table[insUnits] ?? { unit: 'unknown', scale: 1.0, calibrated: false };
  return {
    kind: 'local',
    unit: entry.unit,
    unitToMeterScale: entry.scale,
    calibrated: entry.calibrated,
    origin: [0, 0, 0],
    upAxis: 'Z',
  };
}

/**
 * Clean-room DWG binary magic/version inspector (zero GPL code).
 * Inspects the first 12 bytes of a file buffer to determine exact AutoCAD DWG version.
 */
export function inspectDwgHeaderBytes(bytes: Uint8Array, converterAvailable = false): DwgHeaderInspection {
  if (bytes.length < 6) {
    return {
      isDwg: false,
      versionCode: 'INVALID',
      releaseName: '非有效 DWG 文件（字节不足）',
      isEncrypted: false,
      converterAvailable,
      complianceNote: '文件长度小于 DWG 最小头部长度。',
    };
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  const versionMap: Record<string, string> = {
    AC1009: 'AutoCAD R11 / R12',
    AC1012: 'AutoCAD R13',
    AC1014: 'AutoCAD R14',
    AC1015: 'AutoCAD 2000 / 2000i / 2002',
    AC1018: 'AutoCAD 2004 / 2005 / 2006',
    AC1021: 'AutoCAD 2007 / 2008 / 2009',
    AC1024: 'AutoCAD 2010 / 2011 / 2012',
    AC1027: 'AutoCAD 2013 / 2014 / 2015 / 2016 / 2017',
    AC1032: 'AutoCAD 2018 / 2019 / 2020 / 2021 / 2022 / 2023 / 2024+',
  };
  if (magic === 'AC1006' || magic.startsWith('AC10')) {
    const releaseName = versionMap[magic] ?? `AutoCAD DWG (${magic})`;
    return {
      isDwg: true,
      versionCode: magic,
      releaseName,
      isEncrypted: magic === 'AC1021' || (bytes.length > 7 && bytes[7] !== 0 && magic >= 'AC1018' && false),
      converterAvailable,
      complianceNote: converterAvailable
        ? '已配置进程隔离外部 DWG 转换器，自动生成派生 DXF 进行渲染，原始 DWG 保持只读不可变。'
        : '已识别真实 DWG 二进制版本头并完成不可变入库。本仓库采用 Apache-2.0 宽松开源许可证，为避免 LibreDWG (GPL-3.0) 强传染风险，默认构建未内置 GPL DWG WASM；可通过配置进程隔离转换命令 CAD_DWG_CONVERTER_CMD 或上传配套 DXF 直接渲染。',
    };
  }
  return {
    isDwg: false,
    versionCode: 'NON_DWG',
    releaseName: '未匹配 DWG AC10xx 头部签名',
    isEncrypted: false,
    converterAvailable,
    complianceNote: '文件头部不是标准 AutoCAD DWG 二进制签名。',
  };
}
