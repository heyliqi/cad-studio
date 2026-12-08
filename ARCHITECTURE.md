# ARCHITECTURE.md — CAD Studio 总体技术架构

## 1. 架构目标与设计哲学

CAD Studio 采用**“统一专业工作台外壳 + 双内核引擎适配层 + 确定性几何/提取计算层 + 轻量高可靠 Go/SQLite 工程后端”**的整体架构：

1. **浏览器端无 GPU 服务器依赖渲染**：二维 CAD（WebGL 批处理 + Web Worker）与三维模型（Three.js + 本地 WASM Worker）全部在桌面浏览器端完成解析与渲染，服务端无需配备显卡，天然适配 Linux 服务器、政企私有化虚拟机及双架构（AMD64 / ARM64）NAS 部署。
2. **彻底消除公网 CDN 运行时依赖**：针对开源引擎默认硬编码 `cdn.jsdelivr.net` 加载 WASM/字体的缺陷，通过引擎适配层将 `mtext-renderer-worker`、SHX 基础字体、`web-ifc.wasm` 与 `occt-import-js.wasm` 全部本地化静态托管，支持纯离线/政企内网环境直接运行。
3. **单一产品体验**：严禁暴露 MLightCAD 或 Online3DViewer 各自的原生 Demo 工具栏，统一由 CAD Studio V1.0 设计基线的 **顶栏 + 八大主工作区 Ribbon + 左侧资源/图层/构件树 + 中部深色专业视口 + 底部可联动数据表 + 右侧属性检查器 + 底部状态栏** 驱动。

## 2. 系统分层架构图

```mermaid
flowchart TD
    subgraph Browser["PC 桌面浏览器 (1920x1080 / 1440x900)"]
        UI["apps/web: 统一 PC Web 专业工作台外壳 (Vue 3 + Pinia)"]
        subgraph Workspaces["八大主工作区"]
            M01["M01 工程中心"]
            M02["M02 二维 CAD 工作台"]
            M03["M03 三维模型工作台"]
            M04["M04 图纸解析工作台"]
            M05["M05 图纸分析工作台"]
            M06["M06 空间参数化建模"]
            M07["M07 格式转换工作台"]
            M08["M08 AI 与开放工具"]
        end
        UI --> Workspaces

        subgraph Adapters["引擎适配与确定性计算层 (packages/*)"]
            CAD["@cad-studio/cad-engine\nMLightCAD 无头内核适配 + 图元/图块/文字/尺寸提取"]
            MOD["@cad-studio/model-engine\nOnline3DViewer 适配 + 离线 OCCT/WebIFC BIM 增强 + 硬件剖切"]
            GEO["@cad-studio/geometry\n洁净室确定性测量/规则提取/版本对比/参数化建筑与 GLB 生成"]
            CON["@cad-studio/contracts\n19 个核心领域对象与来源引用 (SourceReference) 契约"]
        end

        M02 & M04 & M05 --> CAD
        M03 & M06 & M07 --> MOD
        M04 & M05 & M06 & M08 --> GEO
        CAD & MOD & GEO --> CON
    end

    subgraph Server["Docker 单容器 / Compose 后端服务 (apps/api - Go)"]
        API["REST API & MCP 工具端点 (/api/v1/*)"]
        AI_GW["内/外网双模 OpenAI 兼容网关\n图纸 Schema 锚定 + 五重质量门禁"]
        PDF_PRE["纯 Go 洁净室矢量 PDF 预处理器\n(/OCG 图层还原 + 1:N 比例重标定)"]
        STATIC["内置前端静态资源与离线 WASM / SHX 字体托管"]
        SVC["工程 / 不可变资源版本 / 派生成果 / 任务 / 备份恢复 / 审计服务"]
        DWG_BRIDGE["可选进程隔离 DWG 转换沙箱桥 (CAD_DWG_CONVERTER_CMD)"]
        DB[("SQLite 持久化数据库\n(纯 Go modernc.org/sqlite)")]
        VOL[("本地持久化数据卷 /data\nblobs/ (只读源文件) | artifacts/ | backups/")]
    end

    UI <-->|"HTTP / JSON / 二进制流"| API
    CAD & MOD <-->|"本地同源加载"| STATIC
    API --> SVC
    API --> AI_GW
    SVC --> PDF_PRE
    SVC --> DB
    SVC --> VOL
    SVC -.->|"按需调用外部 CLI"| DWG_BRIDGE
```

## 3. Monorepo 工程目录结构

```text
cad-studio/
  apps/
    web/                    # Vue 3 + TypeScript + Vite + Pinia 专业工作台前端
    api/                    # Go + SQLite 工程资源、不可变版本、成果、任务、备份与审计后端
  packages/
    contracts/              # 19 个核心领域对象、API 请求响应与 SourceReference 类型契约
    cad-engine/             # MLightCAD MIT 无头视图封装、真实图层/实体/图块/文字/尺寸提取与 DWG 文件头检查
    model-engine/           # Online3DViewer 封装、离线 STEP(OCCT)/IFC(WebIFC) 增强导入器、硬件剖切、测量与转换导出
    geometry/               # 洁净室确定性算法：设备-文字半径关联、闭合空间计算、管线断点拓扑、图纸对比、参数化建模与 GLB 输出
  docs/
    architecture/           # 架构补充说明
    research/               # 三大开源项目源码级逆向调研与构建验证报告
    contracts/              # 统一核心对象模型与成果生命周期契约
    decisions/              # ADR 架构与合规决策记录
    progress/               # 功能实现状态矩阵与实测验收报告
  design/                   # V1.0 产品设计基线（完整保留）
  prototype/                # V1.0 单文件交互原型（完整保留）
  tests/
    fixtures/               # 来源合法、允许分发的真实 DXF / DWG头 / GLB / STEP / IFC / OBJ / STL 工程测试样本
    integration/            # Go API 与持久化集成测试
    e2e/                    # Playwright 真实浏览器端到端验收测试
  docker/
    Dockerfile              # 多阶段生产构建（Node 构建前端 + Go 编译单二进制，支持 AMD64/ARM64）
    Dockerfile.prototype    # 原始原型静态镜像保留参考
  compose.yaml              # 一键生产级 Docker Compose 部署配置（含持久化数据卷与健康检查）
```

## 4. 关键工程机制

### 4.1 不可变文件存储与内容寻址
- 上传任意工程文件时，Go 后端计算 `SHA-256` 摘要，二进制流写入 `/data/blobs/<project_id>/<resource_id>/<version_id>_<filename>` 并设为只读权限（`0444`），SQLite `resource_versions` 表记录完整校验信息、CAD/3D 格式头特征及声明单位。
- 再次上传同名或修订图纸时，调用新增版本接口生成 `V2`、`V3` 记录，永不覆盖历史二进制文件。

### 4.2 真实二维引擎与确定性数据链路
- `packages/cad-engine` 使用 `AcApDocManager.createInstance({ simpleUi: false, notificationCenter: false, builtinOpenFileDialog: false, autoResize: true })` 将 MLightCAD WebGL 视口嵌入 CAD Studio 中部画布。
- 图纸加载完成后，直接遍历 `AcDbDatabase` 的 `tables.layerTable`、`tables.blockTable` 与 `modelSpace`：
  - 提取真实图层（名称、ACI/RGB 颜色、开关/冻结/锁定状态、真实图元计数）；
  - 提取真实实体（原始 `handle`、类型、`AcGeBox2d` 精确包围盒、所属图层、空间）；
  - 提取真实图块定义（`AcDbBlockTableRecord`）及图块引用实例（`AcDbBlockReference` 插入点、旋转角、缩放比例、`AcDbAttribute` 属性键值对）；
  - 提取真实单行/多行文字（`AcDbText` / `AcDbMText` 内容、坐标、高度）与尺寸标注（`AcDbDimension` 测量值与覆盖文字）。
- 提取出的结构化 `DrawingSnapshot` 不仅驱动 M02 二维检查、联动高亮、框选、测量、轻量修正与 CSV/JSON 导出，还直接作为 M04 图纸解析、M05 图纸分析、M06 参数化建模与 M08 AI 确定性工具调用的**同源真实数据输入**！

### 4.3 真实三维引擎与离线 BIM/CAD 增强
- `packages/model-engine` 封装 `OV.Viewer`、`OV.ThreeModelLoader` 与 `OV.Exporter`：
  - 注册本地离线 `LocalImporterOcct`（从同源 `/libs/occt/` 加载 `occt-import-js` Worker 与 WASM），解析真实 `STEP / IGES / BREP` 工业装配树与 B-Rep 曲面颜色；
  - 注册本地离线 `EnhancedImporterIfc`（从同源 `/libs/web-ifc/` 加载 `web-ifc.wasm`），在生成网格的同时提取 `IfcProject → IfcSite → IfcBuilding → IfcBuildingStorey → IfcElement` 真实建筑空间树、`GlobalId`、IFC 实体类名（如 `IfcWall`、`IfcSlab`、`IfcWindow`）及 `IfcPropertySet` / `IfcElementQuantity` 原始 BIM 属性集；
  - 原生支持 `GLB / GLTF / OBJ / STL / PLY / FBX / BIM / OFF` 导入，以及基于 `OV.Exporter` 的真实三维格式互转输出（如 `STEP / IFC / OBJ → GLB / STL / OBJ / PLY`）；
  - 利用 `THREE.WebGLRenderer.clippingPlanes` 实现 GPU 级实时任意轴向（X/Y/Z）三维剖切，利用射线拾取（Raycasting）实现表面两点三维真实距离与法向夹角测量，利用节点局部偏移实现真实装配/楼层爆炸视图。

### 4.4 矢量工程 PDF 洁净室预处理与内/外网大模型五重质量门禁
- **纯 Go 矢量 PDF 预处理器（`apps/api/internal/converter/pdf_vector.go`）**：零第三方依赖解析 ISO 32000-1 矢量 PDF（`/FlateDecode`、PNG Predictor、`/ObjStm`、`/OCG` CAD 图层名还原、仿射变换矩阵栈 `cm`、三次贝塞尔曲线与 UTF-16BE 中文标注）输出标准 `AC1015` 派生 DXF，支持 `1:N` 比例尺在线重标定，并诚实拦截扫描位图与加密 PDF。
- **M06 复杂参数化几何与五维三维质量评分（`packages/geometry`）**：洁净室实现 DXF Bulge 圆弧幕墙（玻璃面板 + 竖挺 Mullion + 横梁 Transom）、3D Sutherland-Hodgman 半空间布尔裁剪斜屋顶（`gable` / `hip` / `shed`）、带尖角斜接限制的总平面车行道路与地块挤压，以及 `evaluateParametricModelQuality`（`0-100 分` / `A/B/C/BLOCKED`）与 `autoRepairParametricConfig`。
- **双模 OpenAI 兼容网关与五重确定性门禁（`apps/api/internal/ai/router.go`）**：支持 `intranet`（内网锁死 + 云元数据与 HTTP 重定向 SSRF 硬件级拦截）与 `external`（服务端代理 DeepSeek / 通义千问 / OpenAI，API Key 落库与全量 ZIP/JSON 备份全链路脱敏）；请求前自动注入当前图纸真实图层/图块 Schema 摘要，响应后依次执行工具白名单校验、虚构图层语义对齐、毫米/米物理量纲自动纠偏、三维几何零 NaN 质检与沙箱试算人工确认，`hybrid_auto` 模式下外部异常零中断回退本地确定性规划器。

### 4.5 部署、可观测性与政企内网适配
- **纯 Go SQLite（`modernc.org/sqlite`）**：零 CGO 依赖，原生支持 `linux/amd64` 与 `linux/arm64`（国产 ARM 服务器、群晖/威联通/绿联 ARM64/x86 NAS、Mac Apple Silicon Docker）交叉编译。
- **单端口统一交付**：Go 服务同时提供 `/api/v1/*` 接口与前端构建产物静态托管（支持 SPA 路由与 `.wasm` 正确 MIME 类型），默认监听 `8080`，`compose.yaml` 通过环境变量 `CAD_STUDIO_PORT`（默认 `18080`）映射宿主机端口，挂载持久化卷 `./data:/data`，内置 `/api/v1/health` 健康检查及全工程 ZIP/JSON 归档备份与恢复能力。
