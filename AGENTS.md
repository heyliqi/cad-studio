# AGENTS.md — CAD Studio AI 研发协作与工程规范

本文档定义 CAD Studio 项目的 AI 协作研发准则、架构红线、合规边界与质量门禁。所有参与本仓库开发的工程师与 AI Agent 必须严格遵守。

## 1. 产品定位与非目标

- **独立产品**：CAD Studio 是面向工程技术、工程管理、数字孪生及政企数字化行业的智能 CAD 图纸查看、解析、分析、数据提取及三维资产生产工作台，与 TwinBase 无任何代码或运行时依赖。
- **核心链路**：`工程文件（不可变版本） → 二维/三维真实引擎查看与检查 → 确定性规则解析/分析 → 业务对象与空间对象 → 人工校核 → 结构化数据/三维模型成果 → 可追溯导出或开放调用`。
- **非目标**：不替代 AutoCAD、Revit 等重型创作软件；不退化为普通 SaaS 后台管理表单；不使用虚假静态数据或模拟 SVG 冒充真实解析引擎能力。

## 2. 六大核心架构红线

1. **禁止机械拼接开源项目**
   - 必须通过统一产品外壳（`apps/web`）、引擎适配层（`packages/cad-engine`、`packages/model-engine`）、统一数据契约（`packages/contracts`）与工程资源后端（`apps/api`）提供一致的 PC Web 专业工作台体验（1920×1080 基准，兼容 1440×900）。
2. **原始工程文件不可变（Immutability）**
   - 上传的 DWG、DXF、IFC、STEP、GLB 等原始二进制文件按 `Project → Resource → ResourceVersion` 不可变存储并校验 SHA-256。
   - 轻量编辑（补线、批注）、规则提取、人工校核、参数化建模与格式转换一律生成派生记录、新版本或独立 `Artifact`，严禁静默覆盖原始工程文件。
3. **统一核心对象模型与异构几何解耦**
   - 二维图元（`CadEntity`）、三维节点（`ModelNode`）与业务对象（`BusinessObject` / `SpatialObject`）保留各自原生几何表达，不强行压缩为单一几何结构，统一通过 `SourceReference`（文件版本 ID + 原始 Handle/ExpressID + 坐标系与单位元数据）建立双向可追溯映射。
   - 未经可靠地理配准的局部工程坐标，必须明确标识 `coordinateSystem: "local"` 与原始单位（如 `mm`、`m`），严禁伪造为 `WGS84`。
4. **AI 与确定性计算严格分离**
   - 坐标、长度、面积、体积、数量统计、连通拓扑及三维几何生成必须由确定性程序执行。
   - AI 仅负责意图理解、规则草案生成、受控工具调用与结果解释；所有写操作及成果输出必须经过参数预览、人工确认与执行审计（`AuditRecord`）。
5. **严格的开源许可证与合规门禁**
   - 本仓库经项目所有者确认正式采用 **`Apache-2.0`** 开源许可证（根目录 `LICENSE`）；为保持 `Apache-2.0` 纯净合规边界，**严禁引入 GPL-3.0 / AGPL-3.0 强传染性代码或默认打包依赖**（包括严禁直接复制 `CAD-Lab` GPL-3.0 源码、严禁默认内置打包 `@mlightcad/libredwg-converter` / `@mlightcad/libredwg-web` GPL-3.0 组件）。
   - 所有新增第三方依赖必须同步登记至 `THIRD_PARTY_NOTICES.md`。
6. **诚实的状态分级与真实测试**
   - 所有功能在 `TASKS.md` 与 `docs/progress/feature-status-matrix.md` 中必须严格区分：`仅设计`、`原型模拟`、`技术验证通过`、`真实功能实现`、`测试通过`、`正式可用`。
   - 必须使用合法可公开分发的真实 DXF/DWG/GLB/STEP/IFC 等工程样本执行测试，未经实测严禁宣称“测试通过”。

## 3. 分支与仓库管理规范

- **`design/v1.0-baseline` 分支及 `design/`、`prototype/` 目录**：作为 V1.0 产品设计基线与交互原型档案完整保留，不做破坏性修改。
- **`develop` 分支**：日常主研发分支，按可验证的功能单元原子提交，确保每次提交均可成功通过类型检查与构建。
- **目录职责**：
  - `apps/web`：Vue 3 + TypeScript + Vite + Pinia 专业 PC Web 工作台前端
  - `apps/api`：Go + SQLite 工程/资源/版本/任务/成果/配置/备份/审计与静态资源服务
  - `packages/contracts`：前后端对齐的核心领域对象模型与 API 类型契约
  - `packages/cad-engine`：基于 MLightCAD MIT 内核的二维 CAD 引擎适配层与确定性提取器
  - `packages/model-engine`：基于 Online3DViewer MIT 内核 + 本地离线 `web-ifc`（MPL-2.0）/ `occt-import-js`（LGPL-2.1 动态 Worker）的三维引擎适配层
  - `packages/geometry`：洁净室（Clean-room）确定性二维几何、空间闭合、测量、管线拓扑与参数化白模构建算法
  - `docs/`：架构（`architecture`）、开源调研（`research`）、数据契约（`contracts`）、技术决策（`decisions`）、进度与验收报告（`progress`）
  - `tests/`：合法真实工程测试样本（`fixtures`）、后端与接口集成测试（`integration`）、Playwright 真实浏览器端到端验收测试（`e2e`）

## 4. 构建、测试与部署验证清单

每次交付重要功能里程碑前必须执行：

1. 前端类型检查与生产构建：`pnpm --filter @cad-studio/web typecheck && pnpm --filter @cad-studio/web build`
2. 后端编译与单元/集成测试：`cd apps/api && go test ./... && go build ./...`
3. 真实样本端到端测试：运行 Playwright 测试验证真实 CAD 图纸与真实三维模型加载、图层/节点解析、选择拾取与 CSV/JSON 成果导出。
4. 离线与内网兼容性检查：确认字体、WASM 与 Web Worker 均由本地服务提供，无强依赖公网 CDN 的运行时阻塞。
5. Docker Compose 部署验证：`docker compose up -d --build`，验证 `/api/v1/health` 健康检查、文件上传、容器重启后数据卷持久化。
