# 三大开源项目源码级逆向调研、构建验证与功能复用报告

**调研日期**：2026-12-07  
**调研方法**：实际拉取源码 + 依赖/许可证逐包核查 + 本地实机编译构建 + 核心模块源码审计（非仅阅读 README）

---

## 一、源码基线与实机构建验证汇总

| 项目 | GitHub 仓库 | 实测 Commit SHA | 主许可证 | 本地构建实测结果 |
|---|---|---|---|---|
| **MLightCAD** | `https://github.com/mlightcad/mlightcad` | `8d591753cc00766a11f01eb784d477d7c8a4e643` | **MIT**（可选 DWG 转换器为 **GPL-3.0**） | **通过**：`pnpm --filter @mlightcad/three-renderer build`（产物 `590 KB`）与 `pnpm --filter @mlightcad/cad-simple-viewer build`（主包 + `mtext-renderer-worker.js` `1.4 MB`）在 Node v24.22.3 下编译通过 |
| **Online3DViewer** | `https://github.com/kovacsv/Online3DViewer` | `d025663dcdd101527e87971d9ae2cf16f02949b4` | **MIT**（动态外部库含 LGPL-2.1 / MPL-2.0） | **通过**：`npm run build_engine` 与 `npm run build_engine_module` 构建通过，产出 `o3dv.min.js` (`1.1 MB`)、`o3dv.module.js` (`444 KB`)、`o3dv.module.d.ts` (`60 KB`) |
| **CAD-Lab** | `https://github.com/OceanWht/cad-lab` | `f5bb93b196c4b823f440cf3c72bfaf8b4b07ea13` | **GPL-3.0** | **失败（符合预期并定位根因）**：公开仓缺失 `scripts/sync-material-kit.mjs` 及 `src/lib/view3d/materials/` 下 9 个上游 webmap 拷贝文件，直接构建报 `MODULE_NOT_FOUND` |

---

## 二、MLightCAD 深度剖析（`8d591753`）

### 1. 分层架构与核心数据模型
MLightCAD 是基于 TypeScript + Three.js + Web Worker 的纯浏览器二维 CAD 内核，包层次严格单向依赖：
- **`@mlightcad/data-model` (`1.16.17`, MIT)**：
  - 核心类 `AcDbDatabase`，下辖符号表 `tables.layerTable`（`AcDbLayerTableRecord`）、`tables.blockTable`（`AcDbBlockTableRecord` 与 `modelSpace`）、`tables.dimStyleTable`、`tables.linetypeTable`、`tables.textStyleTable`。
  - **内置 MIT 许可的 DXF 解析器**：直接将 R12–2018+ DXF 解析进 `AcDbDatabase`，支持 `LINE`、`LWPOLYLINE`、`POLYLINE`、`CIRCLE`、`ARC`、`ELLIPSE`、`SPLINE`、`INSERT`（`AcDbBlockReference` + `AcDbAttribute`）、`TEXT`、`MTEXT`、`DIMENSION`、`HATCH`、`LEADER` 等工程实体，保留原始十六进制 `handle` / `objectId`、精确二维包围盒 `geometricExtents` 与系统变量（如 `$INSUNITS`）。
- **`@mlightcad/three-renderer` (`1.8.3`, MIT) & `@mlightcad/mtext-renderer` (`0.13.13`, MIT)**：
  - 采用自定义 ShaderMaterial（虚线/线型/图案填充）、同材质几何批处理（Geometry Batching）与图块实例化渲染（InstancedMesh），支持数万级图元 60 FPS 缩放平移；
  - `mtext-renderer-worker.js` 在独立 Web Worker 中排版多行文字与 SHX/Mesh 字体。
- **`@mlightcad/cad-simple-viewer` (`1.8.3`, MIT)**：
  - `AcApDocManager.createInstance(options)` 支持传入 `simpleUi: false, notificationCenter: false, builtinOpenFileDialog: false, autoResize: true`，**完全剥离其自带 UI 外壳**，仅将纯净的 WebGL 2D 视口（`AcTrView2d`）挂载至宿主容器。
  - 内置 `AcApLayerService`（开关、冻结、锁定、单层隔离、`LAYISO`/`LAYUNISO` 快照恢复）、`AcApEntityService`（按 ID 查询、变换、属性读取）、空间索引（RBush 框选与拾取）、测量与批注会话，以及插件总线 `AcApPluginManager`。
- **衍生与 AI / MCP 能力**：
  - `@mlightcad/cad-diff-viewer`（MIT）：提供 `acapCompareDrawings` 与双视口/叠加图纸差异比对；
  - `@mlightcad/cad-script-core` / `cad-agent-core` / `cad-mcp-server`（MIT）：采用 Acorn AST 校验的沙箱 `cad.*` 脚本执行器与 MCP Server。

### 2. 关键发现与离线/许可证陷阱
1. **DWG 解析的 GPL-3.0 传染边界**：
   - `@mlightcad/cad-simple-viewer` 本身**不包含**任何 GPL 代码；但开源 DWG 解析器 `@mlightcad/libredwg-converter` / `@mlightcad/libredwg-web` 封装 GNU LibreDWG WASM（~13 MB），许可证为 **GPL-3.0**。作者另提供闭源商业包 `@mlightcad/dwg-converter`（$3,000 永久授权）。
   - **架构对策**：默认仅打包 MIT 内核（原生解析真实 DXF），不引入 `@mlightcad/libredwg-*`；同时实现洁净室 DWG 二进制版本头检测器（识别 `AC1009`–`AC1032`）与进程隔离外部转换桥 `CAD_DWG_CONVERTER_CMD`（生成派生 `.dxf`，原 `.dwg` 只读保留）。
2. **默认公网字体 CDN 依赖**：
   - `AcApDocManager.ts` 第 205 行硬编码 `DEFAULT_BASE_URL = 'https://cdn.jsdelivr.net/gh/mlightcad/cad-data@main'` 拉取 `fonts.json` 与 SHX 字体。
   - **架构对策**：初始化时必须显式传入本地同源 `baseUrl: '/cad-data'` 并内置基础 SHX 字体与 `mtext-renderer-worker.js`，确保离线/政企内网正常渲染文字。

---

## 三、Online3DViewer 深度剖析（`d025663d`）

### 1. 引擎结构与真实格式能力
Online3DViewer 分为 `source/engine`（纯渲染与导入导出 SDK，打包为 npm `online-3d-viewer`）与 `source/website`（3dviewer.net 站点 UI）：
- **真实导入能力**：
  - 纯 JS 内置（MIT）：`GLTF / GLB`、`OBJ (+MTL)`、`STL`、`PLY`、`OFF`、`3DS`、`BIM`、`FBX / DAE / WRL / 3MF / AMF`（复用 Three.js Loader + `fflate` 解压）。
  - 外部 WASM 按需加载：`STEP / STP / IGES / IGS / BREP`（通过 `occt-import-js` Web Worker，**LGPL-2.1**，默认单位 `mm` 并保留装配层级 `Node` 与 `brep_faces` 面颜色）；`IFC`（通过 `web-ifc`，**MPL-2.0**）；`3DM`（`rhino3dm`，MIT）；Draco 压缩网格（`draco3d`，Apache-2.0）。
- **真实导出/转换能力（`OV.Exporter`）**：
  - 支持将已加载的 `OV.Model`（含 STEP / IFC 解析后的三角网与材质）真实导出为 **`GLB / GLTF`、`OBJ (+MTL)`、`STL`、`PLY`、`OFF`、`BIM`**！这可直接赋能 M03 模型输出与 M07 三维格式转换工作台。
- **渲染、拾取与内存机制**：
  - `OV.Viewer` 封装 `THREE.WebGLRenderer`，支持正交/透视相机切换、边线增强（`EdgeSettings`）、网格可见性过滤（`SetMeshesVisibility`）、选中材质高亮（`SetMeshesHighlight`）、射线拾取（`GetMeshIntersectionUnderMouse`）以及销毁时的 `RevokeObjectUrl` 与 `renderer.dispose()`。

### 2. 源码审计发现的两大核心缺陷及修复方案
1. **缺陷一：v0.18.0 硬编码 `cdn.jsdelivr.net` 加载外部 WASM**
   - `source/engine/import/importerutils.js` 第 115、136–142 行写死从 `https://cdn.jsdelivr.net/npm/occt-import-js@0.0.22/dist/` 与 `web-ifc@0.0.68` 加载脚本和 WASM，导致内网离线环境无法打开 STEP 和 IFC。
   - **修复方案**：不篡改第三方包文件，利用 `ThreeModelLoader.GetImporter().importers.unshift(...)` 前置注册本项目的 `LocalImporterOcct` 与 `EnhancedImporterIfc`，全部从本地 `/libs/occt/` 与 `/libs/web-ifc/` 加载静态 WASM 与独立 Worker。
2. **缺陷二：原生 `ImporterIfc` 丢失 BIM 空间树与构件类名/GlobalId**
   - `source/engine/import/importerifc.js` 第 82、120 行将所有几何体统一命名为 `Mesh <expressID>` 并平铺挂载到 `rootNode`，且仅读取 `IFCPROPERTYSINGLEVALUE`，丢失了楼层结构（`IfcBuildingStorey`）、`GlobalId`、IFC 类型（如 `IfcWall`、`IfcSlab`、`IfcDoor`、`IfcWindow`）及构件原始名称。
   - **修复方案**：在 `EnhancedImporterIfc` 中基于本地 `web-ifc`（MPL-2.0）递归解析 `IFCRELAGGREGATES` 与 `IFCRELCONTAINEDINSPATIALSTRUCTURE` 建立完整 `Project → Site → Building → Storey → Element` 节点树，并将 `GlobalId`、`IfcClass`、`Name`、`Tag`、`IfcPropertySet` 与 `IfcElementQuantity` 完整写入节点 `PropertyGroup` 与 CAD Studio 的 `ModelNode` 契约。

---

## 四、CAD-Lab 深度剖析（`f5bb93b1`）

### 1. 核心架构与几何算法价值
- **中间表示（IR）**：将图纸统一转换为图纸原始单位折线/带洞填充环（圆弧与 bulge 在解析期离散化），渲染与建模时乘以 `unitScale` 转为局部米制坐标（以建筑平面中心为局部原点，明确拒绝伪造经纬度）。
- **墙体与闭合设计思想**：
  - 顶点网格哈希 + 并查集容差焊接（`weldVertices`）→ 度数为 2 连续成链、度数 ≥ 3 断链 → Miter 偏移生成墙带环；
  - **严格遵循图纸证据**：墙厚按“双线配对实测 → 图层名/人工标注 → 同层已解墙段 → 相连墙段”推导，不静默捏造全局默认墙厚；外墙未闭合时不自动用包围盒糊弄，而是要求用户在平面视图手绘补线墙段闭合。
- **双通道导出契约**：一条通道用 Three.js `GLTFExporter` 导出带材质贴图与构件层级名的 `.glb`；另一条通道导出局部米制语义化结构 JSON/GeoJSON（记录楼层标高、层高、板厚、外轮廓与外观参数）。

### 2. 公开仓构建缺陷与 GPL-3.0 隔离结论
1. **公开仓库构建断裂根因**：
   - `package.json` 的 `build` 脚本前置调用 `node scripts/sync-material-kit.mjs --check`，但公开仓库未提交 `scripts/` 目录；
   - `src/lib/facade/facadeTexture.ts`、`src/lib/roof/roofBuilder.ts`、`src/cad-lab/viewport/FloorModelView.ts` 静态引用了 `src/lib/view3d/materials/` 下 9 个材质与噪声文件（来自作者上游私有/主仓 `webmap`），公开仓库中整个 `src/lib/view3d/` 目录缺失。
2. **GPL-3.0 强约束**：
   - 该仓库将 `@mlightcad/libredwg-web`（GPL-3.0）打包入库并整体声明为 **GPL-3.0**。
   - **本项目执行准则**：**严禁复制 CAD-Lab 任何一行代码**。在 `packages/geometry` 中基于我方统一契约 `@cad-studio/contracts` 与 Three.js `GLTFExporter`（MIT）以洁净室（Clean-room）方式独立实现局部米制墙段提取、手动补线闭合、多层墙板门窗参数化网格构建与真实 `.glb` 二进制导出。

---

## 五、八大工作区功能复用与自研矩阵

| 工作区 | 复用开源内核能力 | CAD Studio 适配/增强层 (`packages/*`) | CAD Studio 自研业务层 (`apps/*`) |
|---|---|---|---|
| **M01 工程中心** | 无（开源项目均无工程/版本后端） | DWG/DXF/IFC/STEP/GLB 文件头与单位探测器 | Go + SQLite 工程、不可变文件版本、任务、成果、快照、设置、备份恢复全栈闭环 |
| **M02 二维查看** | MLightCAD MIT 内核（DXF 解析、WebGL 批处理渲染、图层/实体服务、空间索引） | 无头视口封装、离线字体托管、全量实体/图块/文字/尺寸快照提取、DWG 版本头校验与转换桥 | V1.0 风格 Ribbon、图层搜索/显隐/隔离树、图块浏览器、联动实体表、捕捉测量、非破坏性补线/批注与 CSV/JSON 导出 |
| **M03 三维查看** | Online3DViewer MIT 内核 + `occt-import-js` (LGPL-2.1) + `web-ifc` (MPL-2.0) | 全离线 `LocalImporterOcct`、保留空间树与属性集的 `EnhancedImporterIfc`、GPU 硬件剖切面、三维射线测量、爆炸偏移控制 | 构件树搜索/按类型或楼层分组/显隐隔离、实体/线框/透明切换、剖切面板、BIM 属性查看器与 CSV/JSON/模型导出 |
| **M04 图纸解析** | MLightCAD 提供的真实 `AcDbDatabase` 图元/图块/文字底层数据 | `@cad-studio/geometry` 确定性图块过滤、半径最近邻编号关联、闭合多段线面积计算、管线端点容差断点分析 | 行业模板中心、规则配置、自定义字段映射、批量提取、人工校核状态机与已确认台账导出 |
| **M05 图纸分析** | MLightCAD 双版本解析能力 / `@mlightcad/cad-diff-viewer` 思想 | 确定性双版本图元（Handle + 几何位置容差）新增/删除/修改比对器、重复图元检测、未闭合与零长度质量检查 | 版本对比叠加视图、差异分类筛选与校核、质量检查定位与工程量汇总报告导出 |
| **M06 空间建模** | Three.js `GLTFExporter` (MIT) + Online3DViewer 预览校验（**不复制 CAD-Lab 代码**） | 洁净室参数化建筑网格生成器（比例校准、墙层映射、缺口检测与补线闭合、多层墙/板/门窗开洞、立面/屋顶/底座、点位构件布置、真实 `.glb` 生成） | 七步式空间建模工作流、二维/三维分屏联动预览、结构预检与真实 GLB + 语义 JSON 成果入库 |
| **M07 格式转换** | Online3DViewer `OV.Exporter` (GLB/STL/OBJ/PLY) + MLightCAD 数据提取 | 跨格式转换执行器、单位与精度校验、转换质量摘要（顶点数/三角面数/属性保留提示） | 转换任务创建、执行队列、成果校验及一键在 M03 打开验证或归档至成果中心 |
| **M08 AI 与开放工具** | MLightCAD 确定性脚本/MCP 思想 | 7 个基于真实 `DrawingSnapshot` / `ModelSnapshot` 的确定性计算工具函数与 JSON Schema 校验 | 图纸上下文问答计划预览、写操作人工确认弹窗、工具调试台、Skill 编排、Go 后端 MCP HTTP 端点与持久化执行审计日志 |
