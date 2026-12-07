# CAD Studio 统一核心对象模型与数据契约

本文档定义 CAD Studio 跨模块共享的 19 个核心领域对象及辅助审计/快照契约，对应 TypeScript 包 `@cad-studio/contracts`（`packages/contracts`）与 Go 后端模型（`apps/api/internal/domain`）。

## 1. 设计原则

1. **不可变源数据**：`ResourceVersion` 一经创建即只读绑定二进制文件的 SHA-256 校验值与存储路径；任何编辑、修正、识别与建模均产出独立派生数据或新版本。
2. **显式单位与坐标系**：所有几何相关对象必须显式携带 `UnitSpec` 与 `CoordinateSpec`。无可靠地理配准时必须标记为 `local` 局部工程坐标系，禁止伪造成 `WGS84`。
3. **异构几何解耦 + 统一来源映射**：
   - 二维 CAD 实体（`CadEntity`）使用二维包围盒、顶点/圆弧参数与原生 DXF/DWG Handle；
   - 三维模型节点（`ModelNode`）使用三维变换矩阵、网格统计、包围盒与 ExpressID/NodeId；
   - 业务与空间对象（`BusinessObject`、`SpatialObject`）通过 `SourceReference[]` 多对多关联到具体 `ResourceVersion` 下的原始图元或三维构件，且主键使用系统生成的稳定 `id`，不以可能重复或缺失的图纸设备编号充当主键。

## 2. 坐标与单位基础结构

```typescript
export type EngineeringUnit = 'mm' | 'cm' | 'm' | 'inch' | 'ft' | 'unitless' | 'unknown';

export interface CoordinateSystemSpec {
  kind: 'local' | 'projected' | 'geographic';
  crsCode?: string;            // 仅在可靠配准时填写，如 EPSG:4547；局部坐标为空
  unit: EngineeringUnit;       // 原始声明单位
  unitToMeterScale: number;    // 1 原始单位对应的米数（未知时为 1，calibrated=false）
  calibrated: boolean;         // 是否经过 $INSUNITS 或人工比例校准
  origin: [number, number, number];
  upAxis: 'Y' | 'Z';
}
```

## 3. 十九个核心对象定义

| 序号 | 对象名称 | 持久化位置 | 核心职责 | 关键字段 |
|---|---|---|---|---|
| 01 | `Project` | SQLite `projects` | 工程目录与隔离边界 | `id`, `code`, `name`, `category`, `description`, `status` (`active` \| `archived`), `createdAt`, `updatedAt` |
| 02 | `Resource` | SQLite `resources` | 工程内的逻辑文件资源 | `id`, `projectId`, `name`, `kind` (`drawing_2d` \| `model_3d` \| `document`), `format`, `currentVersionId`, `versionCount`, `createdAt`, `updatedAt` |
| 03 | `ResourceVersion` | SQLite `resource_versions` + 数据卷只读文件 | 不可变的原始工程文件版本 | `id`, `resourceId`, `projectId`, `versionNo`, `versionLabel`, `fileName`, `format`, `byteSize`, `sha256`, `storagePath`, `coordinateSystem`, `parseStatus`, `metadata`, `createdAt` |
| 04 | `Drawing` | 引擎内存 + SQLite 解析快照 | 二维图纸整体元数据与统计 | `id`, `resourceVersionId`, `fileType` (`DXF` \| `DWG`), `cadVersion`, `insUnits`, `coordinateSystem`, `extents`, `layerCount`, `entityCount`, `blockCount`, `textCount`, `dimensionCount`, `warnings` |
| 05 | `Layer` | `Drawing` 子集合 | CAD 图层属性与显隐状态 | `id`, `drawingId`, `name`, `colorHex`, `aciColor`, `isOn`, `isFrozen`, `isLocked`, `linetype`, `lineWeight`, `entityCount`, `semanticRole` |
| 06 | `CadEntity` | `Drawing` 子集合 | 原始二维 CAD 图元 | `id`, `drawingId`, `handle`, `type` (`LINE` \| `LWPOLYLINE` \| `CIRCLE` \| `ARC` \| `INSERT` \| `TEXT` \| `MTEXT` \| `DIMENSION` \| `HATCH` ...), `layer`, `space`, `colorHex`, `bbox`, `position`, `blockName`, `text`, `measurement`, `attributes`, `rawProperties` |
| 07 | `BlockDefinition` | `Drawing` 子集合 | CAD 图块定义（BlockTableRecord） | `id`, `drawingId`, `name`, `isAnonymous`, `isLayout`, `basePoint`, `entityCount`, `instanceCount`, `attributeTags`, `layerNames` |
| 08 | `BlockInstance` | `Drawing` 子集合 | CAD 图块引用实例（INSERT） | `id`, `drawingId`, `entityId`, `handle`, `blockName`, `layer`, `insertionPoint`, `rotationDeg`, `scale`, `attributes` (`Record<string, string>`), `bbox` |
| 09 | `Model` | 引擎内存 + SQLite 解析快照 | 三维模型整体元数据与几何统计 | `id`, `resourceVersionId`, `format` (`GLB` \| `GLTF` \| `STEP` \| `IGES` \| `IFC` \| `OBJ` \| `STL` \| `PLY` \| `FBX`), `coordinateSystem`, `bbox`, `nodeCount`, `meshCount`, `vertexCount`, `triangleCount`, `materialCount`, `hasBimProperties`, `warnings` |
| 10 | `ModelNode` | `Model` 树结构 | 三维装配/BIM 树节点 | `id`, `modelId`, `parentId`, `name`, `nodeType` (`root` \| `storey` \| `assembly` \| `element` \| `space` \| `mesh`), `externalId` (如 IFC `GlobalId` / `expressID`), `ifcClass`, `materialNames`, `meshIndices`, `bbox`, `propertyGroups`, `visible`, `childIds` |
| 11 | `SpatialObject` | SQLite `spatial_objects` / 派生快照 | 建筑楼层、闭合房间区域、场地分区 | `id`, `projectId`, `objectKind` (`building` \| `floor` \| `room` \| `zone` \| `pipe_network`), `code`, `name`, `level`, `closed`, `areaSqm`, `elevationM`, `heightM`, `polygonLocal`, `reviewState`, `issues`, `sources` (`SourceReference[]`) |
| 12 | `BusinessObject` | SQLite `business_objects` | 提取出的设备点位、管段、表格行等业务实体 | `id`, `projectId`, `templateId`, `ruleVersion`, `category` (`device` \| `space` \| `pipe` \| `table_row`), `code`, `name`, `attributes`, `positionLocal`, `reviewState` (`pending` \| `confirmed` \| `ignored`), `issues`, `manualOverrides`, `sources` (`SourceReference[]`), `updatedAt` |
| 13 | `ExtractionRule` | SQLite `extraction_rules` | 单类对象的确定性提取与关联规则 | `id`, `version`, `name`, `targetCategory`, `layerPattern`, `entityTypes`, `blockPattern`, `labelRadiusM`, `endpointToleranceM`, `fieldMappings`, `enabled` |
| 14 | `ExtractionTemplate` | SQLite `extraction_templates` | 行业解析模板（聚合多条规则与目标字段模型） | `id`, `code`, `name`, `industry`, `description`, `builtin`, `rules` (`ExtractionRule[]`), `schemaFields`, `updatedAt` |
| 15 | `AnalysisTask` | SQLite `analysis_tasks` | 图纸对比、重复图元、几何质量与工程统计任务 | `id`, `projectId`, `analysisType` (`version_diff` \| `duplicate_check` \| `quality_check` \| `quantity_stats`), `baseVersionId`, `compareVersionId`, `parameters`, `status`, `summary`, `diffItems`, `createdAt`, `completedAt` |
| 16 | `ProcessingJob` | SQLite `processing_jobs` | 异步/同步处理与格式转换任务 | `id`, `projectId`, `jobType` (`parse_cad` \| `parse_model` \| `batch_extract` \| `build_3d` \| `convert_format` \| `backup`), `inputRefs`, `parameters`, `status` (`queued` \| `running` \| `succeeded` \| `failed`), `progress`, `outputArtifactIds`, `errorMessage`, `createdAt`, `updatedAt` |
| 17 | `Artifact` | SQLite `artifacts` + 数据卷成果文件 | 可追溯的结构化导出文件、修正层或三维成果 | `id`, `projectId`, `jobId`, `name`, `artifactKind` (`entity_export` \| `business_ledger` \| `cad_correction` \| `diff_report` \| `parametric_glb` \| `parametric_config` \| `converted_model`), `format`, `reviewScope` (`confirmed_only` \| `all_candidates` \| `raw`), `recordCount`, `byteSize`, `sha256`, `storagePath`, `sourceVersionIds`, `ruleVersion`, `createdAt` |
| 18 | `SourceReference` | 内嵌值对象 & 关联索引 | 业务/空间/三维对象回溯原始文件的统一证据链 | `resourceId`, `resourceVersionId`, `sourceKind` (`cad_entity` \| `cad_block` \| `cad_text` \| `model_node` \| `table_cell`), `sourceObjectId`, `rawHandle`, `layerOrGroup`, `relationRole` (`primary` \| `label_evidence` \| `boundary` \| `host_wall`), `distanceM`, `confidence` (`deterministic` \| `rule_candidate` \| `manual`) |
| 19 | `WorkspaceSnapshot` | SQLite `workspace_snapshots` | 工作区入口、活动资源版本与视图状态快照 | `id`, `projectId`, `name`, `activeWorkspace`, `activeResourceVersionId`, `activeModelVersionId`, `viewState`, `preferences`, `createdAt` |

## 4. 成果校核与导出状态机

```mermaid
stateDiagram-v2
    [*] --> 待提取
    待提取 --> 待校核: 执行确定性提取规则 (绑定 ruleVersion)
    待校核 --> 已确认: 无异常且人工确认 / 批量确认无异常项
    待校核 --> 有异常: 缺失编号 / 重复编号 / 未闭合 / 断点
    有异常 --> 待校核: 人工修正派生字段 (保留原图不变)
    待校核 --> 已忽略: 人工标记忽略
    有异常 --> 已忽略: 人工标记忽略
    已确认 --> 规则已过期: 规则或模板参数变更
    规则已过期 --> 待校核: 人工确认影响清单后重新提取
    已确认 --> 可默认导出: reviewScope = confirmed_only
```

- **默认导出门禁**：默认仅导出 `reviewState === 'confirmed'` 且 `issues.length === 0` 的记录。
- **全量候选导出门禁**：若用户选择导出含未确认或异常项的全量候选数据，前端与后端必须显式在 `Artifact.reviewScope` 中标记 `all_candidates` 并附带审阅警示元数据。
