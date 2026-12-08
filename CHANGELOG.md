# CHANGELOG.md — 版本变更记录

所有重要的架构演进、真实引擎能力落地与合规变更均记录于此。

## [0.3.0] - 2026-12-07（`develop` 分支深化演进）

### 新增（Added）
- **开源许可证正式落库与 GitHub 免费外挂 DWG 转换器沙箱体系（`LICENSE`, `ADR-004`, `scripts/converters/`）**：
  - 经项目所有者确认，正式采用 **`Apache-2.0`** 开源许可证（写入根目录 `LICENSE` 与 `package.json`），梳理并对接 `DomCR/ACadSharp`（MIT）、`monozukuri-ai/ezdwg`（MIT）、`LibreDWG/libredwg` CLI、`LibreCAD/libdxfrw` CLI 与 `ODAFileConverter` 5 套免费外挂转换方案。
  - 升级 `apps/api/internal/converter/dwg_bridge.go` 支持 `{input}`、`{output}`、`{input_dir}`、`{output_dir}`、`{input_name}`、`{input_stem}` 临时沙箱隔离转换、可执行文件探测与 `POST /api/v1/versions/{versionId}/convert-dwg` 按需触发端点。
- **纯 Go 洁净室 PDF 矢量工程图预处理器（`apps/api/internal/converter/pdf_vector.go`）**：
  - 零第三方依赖解析 ISO 32000-1 矢量 PDF（支持 `/FlateDecode`、PNG Predictor、`/ObjStm`、`/OCG` 原始 CAD 图层名还原、仿射变换矩阵栈、直线/矩形/三次贝塞尔曲线采样与 UTF-16BE 中文标注），自动输出标准 `AC1015` 派生 DXF 接入 M02/M04/M06/M07 全链路，支持 `1:N` 比例尺在线无损重标定，并诚实拦截扫描位图与加密 PDF。
- **M06 复杂参数化几何与三维生成质量质检引擎（`@cad-studio/geometry`）**：
  - 新增 DXF Bulge 圆弧精确采样与弧形龙骨玻璃幕墙（面板 + 竖挺 Mullion + 横梁 Transom）构建；
  - 新增洁净室三维 Sutherland-Hodgman 半空间布尔裁剪算法（`clipPolygonByPlane3D`），支持双坡（`gable`）、四坡（`hip`）、单坡（`shed`）斜屋顶与山墙精确布尔求交闭合；
  - 新增总平面车行道路（带尖角斜接限制 Miter-Limit Clamp 的中心线偏移放样 + 双侧抬高路缘石）与用地红线地块/广场/生态绿地多边形挤压建模；
  - 新增五维确定性三维生成质量评分器（`evaluateParametricModelQuality`）与一键自动几何修复器（`autoRepairParametricConfig`）。
- **M08 内/外网双模 OpenAI 兼容网关与五重确定性质量门禁（`apps/api/internal/ai/router.go`）**：
  - 支持内网私有化（Ollama / vLLM）与外网公有云（DeepSeek / 通义千问 DashScope / OpenAI）双模配置，具备服务端密钥脱敏、内网出境锁、云元数据 SSRF 拦截与在线连通性契约实测；
  - 落地“图纸真实 Schema 摘要锚定 + 五重质量门禁（工具白名单契约 → 虚构图层自动对齐 → 毫米/米物理量纲自动纠偏 → 三维闭合零 NaN 质检 → 沙箱无副作用试算预览与人工确认）+ `hybrid_auto` 异常自动降级”。

## [0.2.0-mvp] - 2026-12-07（`develop` 分支研发中）

### 新增（Added）
- **开源逆向研究与合规体系**：
  - 完成 MLightCAD（`8d591753`）、Online3DViewer（`d025663d`）、CAD-Lab（`f5bb93b1`）源码级结构分析、构建验证、功能复用矩阵与许可证风险排查（`docs/research/open-source-analysis.md`、`THIRD_PARTY_NOTICES.md`、`ADR-001`～`ADR-003`）。
  - 建立 `AGENTS.md`、`ARCHITECTURE.md`、`ROADMAP.md`、`TASKS.md` 与 `docs/contracts/core-object-model.md`（完整覆盖 19 个核心领域对象）。
- **正式全栈工程与后端服务（`apps/api`）**：
  - 基于 Go + 纯 Go SQLite（`modernc.org/sqlite`，原生兼容 AMD64 / ARM64）实现工程管理、文件资源与不可变版本存储（SHA-256 校验、只读源二进制）、DWG/DXF/IFC/STEP/GLB 文件头特征检测、处理任务、派生成果（`Artifact`）、工作区快照、系统配置、审计日志、工程级备份恢复与 `/api/v1/health` 健康检查。
  - 提供可选进程隔离 DWG 转换桥（`CAD_DWG_CONVERTER_CMD`），在不引入 GPL-3.0 代码污染的前提下支持私有化环境 DWG → 派生 DXF 无损原图加载。
- **统一 PC Web 专业工作台前端（`apps/web` + `packages/*`）**：
  - 延续 V1.0 设计基线视觉与交互（1920×1080 / 1440×900），重构为模块化 Vue 3 + TypeScript + Vite + Pinia 生产工程，保留八大主工作区（M01–M08）与全局命令面板/快捷键。
  - **M02 二维 CAD 工作台（`@cad-studio/cad-engine`）**：无头集成 MLightCAD MIT 内核，支持真实 DXF（及转换后 DWG）WebGL 渲染、真实图层搜索与显隐/隔离、缩放平移、框选与点选、真实图元/图块定义与实例/单多行文字/尺寸标注检查、捕捉与专业测量、非破坏性修正覆盖层及真实 CSV/JSON 导出。
  - **M03 三维模型工作台（`@cad-studio/model-engine`）**：集成 Online3DViewer 内核并前置注册 100% 本地离线 `LocalImporterOcct`（STEP/IGES/BREP）与 `EnhancedImporterIfc`（还原 IFC 空间层级树、`GlobalId`、`IfcClass` 及 `IfcPropertySet` BIM 属性集），支持 GLB/STEP/IFC/OBJ/STL 真实加载、构件树显隐隔离、显示模式（实体/线框/透明）、GPU 硬件实时剖切、爆炸视图、三维射线点对点测量及 CSV/JSON/GLB/STL/OBJ 导出。
  - **M04–M08 确定性数据打通（`@cad-studio/geometry`）**：基于真实解析出的 `DrawingSnapshot` / `ModelSnapshot` 提供确定性图块-文字关联提取、闭合空间面积计算、管线端点拓扑检查、双版本图纸实体对比、洁净室参数化多层建筑白模生成与真实二进制 GLB 导出、三维模型格式转换以及带参数预览/人工确认/审计日志的确定性工具调用与 MCP 工具目录端点。
- **部署与自动化测试**：
  - 新增多阶段生产级 `docker/Dockerfile` 与持久化 `compose.yaml`（支持自定义端口、`/data` 数据卷持久化、健康检查与纯离线内网运行）。
  - 新增合法真实 CAD/3D 测试样本集（`tests/fixtures/`）、Go API 集成测试与 Playwright 浏览器端到端验收测试。

## [0.1.0-baseline] - 2026-12-07（`design/v1.0-baseline` 基线保留）
- V1.0 产品设计规格基线（`design/CAD_Studio_V1.0_产品设计基线.md`）、页面登记表（`design/page-register.json`）、审查测试记录（`design/QA.md`）与单文件交互原型（`prototype/index.html`），完整归档保留。
