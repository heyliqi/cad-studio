# TASKS.md — CAD Studio 研发任务清单与状态跟踪

状态分级严格遵循验收规范：`仅设计` | `原型模拟` | `技术验证通过` | `真实功能实现` | `测试通过` | `正式可用`。

## 第一阶段：技术基线与引擎验证（Phase 1）

- [x] **T1.1** 检查仓库结构、保留 `design/v1.0-baseline` 基线分支并创建 `develop` 研发分支 — `正式可用`
- [x] **T1.2** 完整通读 V1.0 产品设计基线、`page-register.json`、`QA.md` 并在无头 Chromium 实机运行验证 `prototype/index.html` 八大主工作区 — `测试通过`
- [x] **T1.3** 拉取 MLightCAD (`8d591753`)、Online3DViewer (`d025663d`)、CAD-Lab (`f5bb93b1`) 源码并完成源码级逆向分析与本地构建验证 — `技术验证通过`
- [x] **T1.4** 完成第三方许可证核查（LibreDWG / MLightCAD DWG 组件 / CAD-Lab GPL-3.0 / OCCT LGPL-2.1 / WebIFC MPL-2.0），编写 `THIRD_PARTY_NOTICES.md` 与 `ADR-002` — `正式可用`
- [x] **T1.5** 完成 Online3DViewer 与 MLightCAD 核心 MIT 组件本地构建、离线资产脚本 (`scripts/prepare-assets.mjs`) 与集成验证 — `正式可用`
- [x] **T1.6** 建立 19 对象统一领域数据契约（`docs/contracts/core-object-model.md`）及全套工程治理文档（`AGENTS.md`、`ARCHITECTURE.md`、`ROADMAP.md`、`CHANGELOG.md`、ADRs） — `正式可用`

## 第二阶段：真实可用的最小产品 MVP（Phase 2）

- [x] **T2.1** 初始化 `pnpm workspace` 前端工程与 Go + SQLite (`modernc.org/sqlite`, `CGO_ENABLED=0`) 后端工程 — `正式可用`
- [x] **T2.2** 实现 `@cad-studio/contracts` 19 个核心对象类型定义与 Go `internal/domain` / SQLite Schema 对齐 — `正式可用`
- [x] **T2.3** 实现 Go 后端 API（工程 CRUD、文件上传与不可变版本 `0444` SHA-256 存储、DWG 头部二进制探测、进程隔离 `CAD_DWG_CONVERTER_CMD` 转换桥、任务记录、成果归档、工作区快照、系统配置、审计记录、JSON/ZIP 工程备份与恢复、`/api/v1/health`） — `正式可用`
- [x] **T2.4** 实现统一 PC Web 工作台外壳（顶栏菜单、八大工作区 Ribbon、全局命令面板 `Ctrl+K`、快捷键 `Ctrl+O`/`Ctrl+S`/`Esc`、状态栏、1920×1080 与 1440×900 桌面适配） — `正式可用`
- [x] **T2.5** 实现 M01 工程中心真实前后端闭环（工程总览、工程管理、文件与版本上传/切换/下载、成果中心、任务中心、工作区快照、系统设置、扩展与合规矩阵、运行探测、备份与恢复） — `正式可用`
- [x] **T2.6** 实现 `@cad-studio/cad-engine` 与 M02 二维 CAD 工作台真实闭环（MLightCAD 无头 WebGL 视口、真实 DXF 离线渲染、本地开源 TTF 中英文字体与离线 MTEXT Worker、真实图层列表显隐/隔离、图元拾取联动、图块定义/实例/ATTRIB 提取、文字与尺寸提取、对象捕捉测量、派生层 `CAD_CORRECTION` 闭合补线与批注、真实 CSV/JSON 导出归档） — `正式可用`
- [x] **T2.7** 实现 `@cad-studio/model-engine` 与 M03 三维模型工作台真实闭环（Online3DViewer WebGL 视口、本地离线 `LocalImporterOcct` STEP/IGES 与 `EnhancedImporterIfc` IFC 空间树+BIM属性集增强导入、GLB/STEP/IFC/OBJ/STL 真实加载、构件树搜索与显隐/隔离、着色/边线/线框/半透控制、GPU 硬件 X/Y/Z 实时剖切、爆炸分解、三维射线点距测量、构件 CSV/JSON 与 GLB/STL 导出） — `正式可用`
- [x] **T2.8** 建立来源合法的真实工程测试样本库（`tests/fixtures/`：真实建筑/安防 V1/V2 DXF、MIT `find-blocks.dxf`、CAx-IF 工业 `as1_pe_203.stp`、MIT BIM `haus.ifc`、MIT `car.glb`、`solids.obj`、CC0 `utah_teapot.stl` 及洁净室 `AC1032` DWG 头部样本） — `正式可用`
- [x] **T2.9** 完成 Go 集成测试、Vitest 几何单元测试、Playwright 真实离线端到端验收测试及 Docker Compose 构建、启动、健康检查与容器重启数据持久化验证 — `正式可用`

## 第三～五阶段：基于真实引擎数据的增量业务工作区（Phase 3–5 首版确定性落地）

- [x] **T3.1** M04 图纸解析工作台：基于真实 `Drawing` 执行行业模板匹配、图块点位与半径内最近文字编号关联、闭合多段线空间面积计算、管线端点容差拓扑断点检测、工程表格提取、自定义字段映射、多图批量解析、人工校核持久化与分级成果导出 — `正式可用`
- [x] **T3.2** M05 图纸分析工作台：基于同一工程双版本真实 DXF 执行确定性新增/修改/删除差异对比、视口空间标记定位、重复图元/未闭合多段线/零长度线段质量检查与报告导出 — `正式可用`
- [x] **T4.1** M06 空间参数化建模工作台：基于洁净室 `@cad-studio/geometry` 从真实图纸墙层与派生补线生成多层墙体、楼板、门窗洞口、幕墙立面、屋顶底座与三维设备布置，实时 WebGL 预览并导出标准二进制 `glTF 2.0 (.glb)`（经 `0x46546C67` 魔数校验）与语义 JSON — `正式可用`
- [x] **T5.1** M07 格式转换工作台：基于离线无头引擎提供三维模型多格式转换（`IFC / STEP / IGES / OBJ / STL / GLB → GLB / STL / OBJ / PLY`）、工程批量转 GLB 及二维 DXF 结构化数据导出 — `正式可用`
- [x] **T5.2** M08 AI 与开放工具工作台：严格执行 AI 规划与确定性程序计算分离，支持写入/导出前强制参数预览与人工确认、确定性 Skill 流水线、后端 `/api/v1/mcp/tools` & `/api/v1/mcp/call` 接口及 SQLite 持久化执行审计 — `正式可用`

## 第六阶段：开源合规选型、复杂几何/矢量 PDF 深化与五重质量门禁 AI 网关（Phase 6）

- [x] **T6.1** 完成开源许可证对比评估（首选推荐 `Apache-2.0`，确认前严格不擅自写入根 `LICENSE`）与 GitHub 免费外挂 DWG 转换器方案核查（`DomCR/ACadSharp` MIT、`monozukuri-ai/ezdwg` MIT、`LibreDWG` CLI、`libdxfrw` CLI），增强 `DwgBridge` 支持 `{input_dir}`/`{output_dir}` 沙箱隔离与按需触发 — `正式可用`
- [x] **T6.2** 纯 Go 洁净室实现 PDF 矢量工程图纸预处理器（`pdf_vector.go`：支持 `/FlateDecode`、`/ObjStm`、`/OCG` CAD 图层还原、三次贝塞尔曲线、UTF-16BE 中文标注、`1:N` 比例尺在线重标定，诚实拦截扫描位图与加密 PDF）并打通 M02/M04/M06/M07 — `正式可用`
- [x] **T6.3** 深化 M06 复杂参数化几何与三维生成质量质检：支持 DXF Bulge 弧形墙体与弧形龙骨玻璃幕墙、三维 Sutherland-Hodgman 半空间布尔裁剪斜屋顶（双坡/四坡/单坡山墙精确求交）、总平面车行道路与路缘石/地块绿地建模，以及五维确定性三维质量评分（`evaluateParametricModelQuality`）与一键几何修复（`autoRepairParametricConfig`） — `正式可用`
- [x] **T6.4** 实现 M08 内网私有化 + 外网公有云双模 OpenAI 兼容大模型网关与五重确定性质量门禁（服务端密钥脱敏、内网出境锁与 SSRF 防护、连通性契约实测、图纸真实 Schema 摘要锚定、图层幻觉对齐、毫米/米量纲自动纠偏、三维闭合零 NaN 质检、沙箱无副作用试算预览与 `hybrid_auto` 异常自动降级） — `正式可用`

## 后续迭代待办（Backlog — 需项目所有者最终确认）

- [ ] **B1.1** 待项目所有者在推荐方案中拍板具体许可证名称（推荐 `Apache-2.0`）后，写入根目录 `LICENSE` 文件并发布首个开源 Tag
