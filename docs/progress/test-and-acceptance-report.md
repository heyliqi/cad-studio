# CAD Studio 首版生产工程测试与验收报告

## 一、验收概览

- **研发分支**：`develop`（基线分支 `design/v1.0-baseline` 及 `design/`、`prototype/` 原始文件 100% 无损保留）
- **产品版本**：`v0.3.0`（在 `v0.2.0` 全栈生产工程基础上深化 PDF 矢量图纸解析、弧形幕墙/斜屋顶布尔裁剪/总平面道路地块建模、GitHub 免费外挂 DWG 转换器沙箱桥接与内/外网双模大模型五重质量门禁）
- **核心验证目标**：真实 CAD/BIM 引擎集成、19 对象统一领域契约、原始文件只读不可变、确定性计算与 AI 分离、100% 离线无外部 CDN 运行、第三方许可证合规隔离、Docker Compose 一键部署与重启持久化。

---

## 二、开源项目源码研究与构建实测记录

| 开源项目 | 实测 Commit SHA | 本地构建验证结果 | 许可证与本工程复用方式 |
| --- | --- | --- | --- |
| **MLightCAD** | `8d591753cc00766a11f01eb784d477d7c8a4e643` | `@mlightcad/three-renderer` 与 `@mlightcad/cad-simple-viewer` 源码构建通过 | **仅集成 MIT 核心包**（`data-model` 内置 DXF 解析 + WebGL 视口 + MTEXT Worker）；**严禁引入 GPL-3.0 的 `@mlightcad/libredwg-*`** |
| **Online3DViewer** | `d025663dcdd101527e87971d9ae2cf16f02949b4` | `build_engine` / `build_engine_module` 构建通过 | 集成 MIT 核心引擎，并自主开发前置注册 `LocalImporterOcct` 与 `EnhancedImporterIfc` 解决原生 CDN 依赖及 IFC 空间树/属性丢失缺陷 |
| **CAD-Lab** | `f5bb93b196c4b823f440cf3c72bfaf8b4b07ea13` | 实证发现公开仓库缺失 `scripts/sync-material-kit.mjs` 及 9 个材质源码文件导致构建失败 | **GPL-3.0 — 零代码复制**；仅参考其白箱参数化建模阶段划分，在 `@cad-studio/geometry` 洁净室自主实现多楼层参数化建模与二进制 GLB 导出 |

---

## 三、自动化测试与真实工程样本验证结果

### 1. 确定性几何、斜屋顶布尔裁剪、总图道路与三维质量门禁单元测试 (`@cad-studio/geometry`)
- **执行命令**：`pnpm test:unit` (`vitest run`)
- **测试结果**：**8 / 8 通过**
  - 验证二维欧氏距离、闭合多边形鞋带面积、三点夹角及对象捕捉精度；
  - 验证设备图块与邻近文字编号欧氏关联、`SourceReference` 句柄证据链生成及 V1 vs V2 位移/新增/删除对比；
  - 验证 DXF Bulge 圆弧精确采样（逆时针、顺时针、零曲率及退化点边界）；
  - 验证三维 Sutherland-Hodgman 半空间布尔裁剪算法（`clipPolygonByPlane3D`）将山墙精确裁剪为屋顶下方闭合三角形；
  - 验证弧形龙骨玻璃幕墙、双坡/四坡/单坡斜屋顶布尔裁剪（含屋脊与屋檐世界坐标高程几何正确性断言）与总平面车行道路/地块导出的二进制 `.glb` 头部魔数严格等于 `0x46546C67` 且 NaN 顶点数为 `0`；
  - 验证五维三维模型质量门禁（`evaluateParametricModelQuality`）与确定性自动修复器（`autoRepairParametricConfig`）准确检出并修复 `3600mm` 量纲错误、起终点 `(x1,y1)`/`(x2,y2)` 外墙未闭合间隙、非法 `NaN` 尺寸及越界窗户至 `Grade A`（100 分）；
  - 验证 `LINE` 线段构成的建筑外轮廓与闭合核心筒内墙（`exterior` vs 内隔墙）的准确分类与闭合质检。

### 2. Go + 纯 Go SQLite 后端集成测试 (`apps/api`)
- **执行命令**：`cd apps/api && go test -v ./...`
- **多架构交叉编译验证**：
  - `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build ./...` — **通过**
  - `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build ./...` — **通过**
- **测试结果**：**5 / 5 测试套件全部通过（`go -C apps/api test -count=1 -v ./...`）**
  - `TestHealthAndSeededImmutableFixtures`：健康检查、多版本不可变 SHA-256 与 `$INSUNITS` 标定校验；
  - `TestImmutableVersioningDwgHeaderAndIsolatedConverter`：DWG `AC1032` 头部识别、进程隔离转换、V1/V2 原文件零篡改、0 字节上传拦截与全量 ZIP 备份；
  - `TestVectorPdfPreprocessingRasterGuardAndScaleRecalibration`：真实矢量工程图 `masterplan_site_v1.pdf` 上传、`/FlateDecode` 与 `/OCG` CAD 图层（`A-WALL`/`A-CURTAIN`/`A-ROAD`/`A-PLOT`）及 UTF-16BE 中文（`科研综合楼`/`南向弧形幕墙`）提取、`1:100 -> 1:200` 在线无损比例重标定、超长中文 `/OCG` 图层名 UTF-8 字符边界安全截断校验，以及扫描位图 PDF 与加密 PDF 的诚实拦截（零伪造坐标）；
  - `TestDirectoryModeDwgConverterProfilesAndGroundedQualityGatedAiRouter`：目录沙箱型（`{input_dir}`/`{output_dir}`）外挂 DWG 转换器测试、多云元数据（`169.254.169.254` / 阿里云 `100.100.100.200` / `0.0.0.0`）及 HTTP 302 重定向 SSRF 拦截、内网出境锁校验、API Key 落库及 JSON/ZIP 全量备份包脱敏校验、模拟 OpenAI 兼容服务端幻觉图层（`FAKE-CAMERA-LAYER` -> 自动对齐 `E-CCTV`）与毫米量纲错误（`3600` -> 自动折算 `3.6m`）门禁纠偏，以及上游超时 504 场景下 `hybrid_auto` 零中断自动回退本地确定性引擎；
  - `TestPdfToUnicodeKidsOrderPngPredictorDwgAtomicAndAiEdgeGates`：覆盖 `/Catalog -> /Pages -> /Kids` 乱序对象号页面树解析、PNG `/Predictor 15` Filter 3 (`Average`) & Filter 4 (`Paeth`) 压缩 `/ObjStm` 还原、子集化 2-byte `/ToUnicode` CMap (`beginbfchar`/`beginbfrange`) 中文还原、带空格引号路径只读沙箱 DWG 转换与重复转换失败不破坏既有派生 DXF 原子保护、套接字层 `ValidateResolvedIP` DNS Rebinding / IPv4-mapped IPv6 SSRF 防护、前置散文含 `{...}` + Markdown 代码块 JSON 提取、OpenAI 原生 `tool_calls` 兼容、无 `/v1` 根地址自动补全及 `MinQualityScore` 阈值阻断/降级。

### 3. 全仓 TypeScript 类型检查与生产前端构建
- **执行命令**：`pnpm typecheck && pnpm build:web`
- **验证结果**：`contracts`、`geometry`、`cad-engine`、`model-engine`、`web` 五个工作区包 **0 类型错误**；Vite 生产构建成功拆分为 `vendor-vue`、`engine-cad`、`engine-model`、`index` 独立分包并完成本地离线资产装载。

### 4. Playwright 无头 Chromium 全链路真实文件与离线验收测试 (`tests/e2e/cad-studio.spec.ts`)
- **执行命令**：`pnpm test:e2e`
- **测试结果**：**2 / 2 全链路综合验收套件通过（总耗时 14.8s）**
- **覆盖的真实业务闭环**：
  1. **M02 二维真实引擎与矢量 PDF 渲染**：真实加载并 WebGL 渲染 `campus_security_f1_v2.dxf`（12 图层、126 图元、5 图块定义、22 图块实例、51 文字、7 尺寸标注），验证图层列表、图块列表、中文房间文字（`安防控制室`）组合检索及真实 CSV 成果导出入库；上传真实矢量工程图 `masterplan_site_v1.pdf`，验证 `矢量 PDF 1:100` WebGL 渲染与中文文字（`科研综合楼`、`南向弧形幕墙`）提取；
  2. **真实多格式文件上传**：通过前端上传对话框上传 `sample_header_ac1032.dwg`（准确展示 `AC1032` AutoCAD 2018+ 版本头及合规提示）与 MIT `find-blocks.dxf`（实时 WebGL 渲染）；
  3. **M03 三维与 BIM 离线引擎**：
     - 离线加载 `haus.ifc`（通过本地 `/libs/web-ifc/web-ifc.wasm` 重建空间树并检视真实 `IfcPropertySet` 属性，开启 Y 轴 GPU 实时剖切）；
     - 离线加载工业装配 `as1_pe_203.stp`（通过独立 Worker 动态加载 `/libs/occt/occt-import-js.wasm` 完成 B-Rep 三角化渲染）；
     - 离线加载 `car.glb`；
  4. **M04 图纸规则解析与人工校核**：运行确定性提取规则识别 `CCTV-001`..`CCTV-009` 摄像机台账与句柄证据，执行批量人工确认并导出 `confirmed_only` CSV 台账；
  5. **M05 双版本差异对比与质量检查**：执行 V1 vs V2 真实 DXF 对比，检出设备位移/新增/删除及未闭合空间多段线质量问题；
  6. **M06 复杂参数化空间建模与三维质检**：从二维墙体与矢量总图构建含**弧形玻璃幕墙（`bulge=0.28`）**、**双坡斜屋顶三维半空间布尔裁剪山墙（`gable`）**与**总平面车行道路/地块**的三维建筑，实测三维质量评分通过，导出并从后端下载 `.glb` 成果文件，字节级断言头部魔数为 `glTF`；
  7. **M07 格式转换**：执行无头三维模型格式转换并自动归档；
  8. **M08 双模 AI 网关、五重质量门禁与 MCP 服务**：验证内/外网双模网关策略面板、构建 5 层斜屋顶+弧形幕墙+总图道路 GLB 指令强制弹出含 `Gate 4` 三维几何质量门禁评分的参数预览与人工确认对话框，确认后完成二进制 GLB 归档；调用真实 `/api/v1/mcp/call` 返回审计 ID 与工程资源列表；
  9. **M01 开源许可证推荐、外挂转换器目录与桌面离线红线断言**：
     - 验证 M01 引擎与合规面板展示 `Apache-2.0（首选推荐）` 与 `ACadSharp` 等 GitHub 免费外挂转换器方案；
     - 在 `1920×1080` 与 `1440×900` 分辨率下验证新建工程与零横向滚动溢出（`scrollWidth <= clientWidth`）；
     - 网络请求拦截断言 **外部 CDN 请求数 = `0`**（`externalUrls == []`）；
     - 页面异常监听断言 **未捕获 JS 错误数 = `0`**（`pageErrors == []`）。

### 5. Docker Compose 生产构建、健康检查与重启持久化验证
- **执行命令**：`CAD_STUDIO_PORT=18280 docker compose up -d --build`
- **实测结果**：**全部通过**
  - 三阶段镜像（`node:24-bookworm-slim` -> `golang:bookworm` `CGO_ENABLED=0` -> `alpine:3.21`，内置 `/app/scripts/converters/` 外挂桥接脚本）一次构建成功；
  - 容器启动后 `docker inspect --format='{{.State.Health.Status}}' cad-studio` 实测达到 **`healthy`**，`/api/v1/health` 返回 `{"status":"ok","version":"0.3.0","sqliteReady":true,"pdfVectorParserReady":true,"aiRouterMode":"hybrid_auto","dataDir":"/data"}`；
  - 实测上传真实矢量工程 PDF `masterplan_site_v1.pdf`（`SHA-256: 918db8a9ab43ec4fb69d235df36521c51c13ae75d86d2996239657197f87611c`），并请求 `/api/v1/ai/plan` 通过五重质量门禁校验；
  - 执行 `docker compose restart` 重启容器达到 `healthy` 后，再次请求 `/api/v1/versions/{id}/content` 与 `/render-content`，重启前后原文件 SHA-256 完全一致且派生 DXF 中文工程文本（`科研综合楼`）完整保留，确认 `/data` 数据卷与 SQLite WAL 持久化可靠。

---

## 四、已知边界与唯一待业主拍板事项

1. **项目根目录 `LICENSE` 文件最终写入确认**：
   - 已在 `docs/decisions/ADR-004-open-source-license-and-dwg-converters.md` 及 M01「引擎与合规」面板完成完整选型对比（**首选推荐 `Apache-2.0`**，备选 `MPL-2.0` / `GPL-3.0-or-later`）及 5 套 GitHub 免费外挂 DWG 转换器方案（含 MIT 许可的 `DomCR/ACadSharp`、`monozukuri-ai/ezdwg` 及进程隔离的 `LibreDWG` / `libdxfrw`）。待项目所有者明确确认许可证名称后即可写入根 `LICENSE` 文件。
2. **PDF 矢量预处理适用范围边界**：
   - 纯 Go 矢量 PDF 预处理器针对原生 CAD 导出的矢量 PDF（含路径、Bezier 曲线、`/OCG` 图层与文本流）工作；对于纸质蓝图扫描生成的纯栅格位图 PDF 或带密码加密的 PDF，系统诚实识别并标记 `raster_pdf_unsupported`，不做不可靠的光栅矢量化猜测。
