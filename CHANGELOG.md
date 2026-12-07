# CHANGELOG.md — 版本变更记录

所有重要的架构演进、真实引擎能力落地与合规变更均记录于此。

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
