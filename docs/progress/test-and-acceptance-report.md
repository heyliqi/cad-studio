# CAD Studio 首版生产工程测试与验收报告

## 一、验收概览

- **研发分支**：`develop`（基线分支 `design/v1.0-baseline` 及 `design/`、`prototype/` 原始文件 100% 无损保留）
- **产品版本**：`v0.2.0`（从 V1.0 静态单文件交互原型升级为模块化全栈生产工程）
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

### 1. 确定性几何与参数化二进制 GLB 单元测试 (`@cad-studio/geometry`)
- **执行命令**：`pnpm test:unit` (`vitest run`)
- **测试结果**：**3 / 3 通过**
  - 验证二维欧氏距离、闭合多边形鞋带面积、三点夹角及对象捕捉精度；
  - 验证设备图块与邻近文字编号欧氏关联、`SourceReference` 句柄证据链生成及 V1 vs V2 位移/新增/删除对比；
  - 验证参数化多楼层建筑导出的二进制 `.glb` 头部魔数严格等于 `0x46546C67` (`glTF` 2.0 标准二进制容器)。

### 2. Go + 纯 Go SQLite 后端集成测试 (`apps/api`)
- **执行命令**：`go -C apps/api test -v ./...`
- **多架构交叉编译验证**：
  - `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build ./...` — **通过**
  - `CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build ./...` — **通过**
- **测试结果**：**2 / 2 测试套件全部通过**
  - 验证 `/api/v1/health`、工程创建、真实 DXF V1/V2 多版本上传与只读权限 (`0444`) 不可变 SHA-256 落盘、DWG `AC1032` 二进制文件头识别、成果归档下载、工作区快照、系统设置持久化、JSON 目录备份恢复、全量 ZIP 归档及 `/api/v1/mcp/tools` & `/api/v1/mcp/call` 审计闭环。

### 3. 全仓 TypeScript 类型检查与生产前端构建
- **执行命令**：`pnpm typecheck && pnpm build:web`
- **验证结果**：`contracts`、`geometry`、`cad-engine`、`model-engine`、`web` 五个工作区包 **0 类型错误**；Vite 生产构建成功拆分为 `vendor-vue`、`engine-cad`、`engine-model`、`index` 独立分包并完成本地离线资产装载。

### 4. Playwright 无头 Chromium 全链路真实文件与离线验收测试 (`tests/e2e/cad-studio.spec.ts`)
- **执行命令**：`pnpm test:e2e`
- **测试结果**：**1 / 1 全链路综合验收用例通过（耗时 9.3s）**
- **覆盖的真实业务闭环**：
  1. **M02 二维真实引擎**：真实加载并 WebGL 渲染 `campus_security_f1_v2.dxf`（12 图层、126 图元、5 图块定义、22 图块实例、51 文字、7 尺寸标注），验证图层列表、图块列表、中文房间文字（`安防控制室`）组合检索及真实 CSV 成果导出入库；
  2. **真实多格式文件上传**：通过前端上传对话框上传 `sample_header_ac1032.dwg`（准确展示 `AC1032` AutoCAD 2018+ 版本头及合规提示）与 MIT `find-blocks.dxf`（实时 WebGL 渲染）；
  3. **M03 三维与 BIM 离线引擎**：
     - 离线加载 `haus.ifc`（通过本地 `/libs/web-ifc/web-ifc.wasm` 重建空间树并检视真实 `IfcPropertySet` 属性，开启 Y 轴 GPU 实时剖切）；
     - 离线加载工业装配 `as1_pe_203.stp`（通过独立 Worker 动态加载 `/libs/occt/occt-import-js.wasm` 完成 B-Rep 三角化渲染）；
     - 离线加载 `car.glb`；
  4. **M04 图纸规则解析与人工校核**：运行确定性提取规则识别 `CCTV-001`..`CCTV-009` 摄像机台账与句柄证据，执行批量人工确认并导出 `confirmed_only` CSV 台账；
  5. **M05 双版本差异对比与质量检查**：执行 V1 vs V2 真实 DXF 对比，检出设备位移/新增/删除及未闭合空间多段线质量问题；
  6. **M06 参数化空间建模**：从二维墙体实时构建多层三维建筑，导出并从后端下载 `.glb` 成果文件，字节级断言头部魔数为 `glTF`；
  7. **M07 格式转换**：执行无头三维模型格式转换并自动归档；
  8. **M08 AI 确认门禁与 MCP 服务**：验证写操作强制弹出参数预览与人工确认对话框，调用真实 `/api/v1/mcp/call` 返回审计 ID 与工程资源列表；
  9. **桌面分辨率与纯离线红线断言**：
     - 在 `1920×1080` 与 `1440×900` 分辨率下验证新建工程与零横向滚动溢出（`scrollWidth <= clientWidth`）；
     - 网络请求拦截断言 **外部 CDN 请求数 = `0`**（`externalUrls == []`）；
     - 页面异常监听断言 **未捕获 JS 错误数 = `0`**（`pageErrors == []`）。

### 5. Docker Compose 生产构建、健康检查与重启持久化验证
- **执行命令**：`docker compose up -d --build`（及自定义端口 `CAD_STUDIO_PORT=18280` 验证）
- **实测结果**：**全部通过**
  - 三阶段镜像（`node:24-bookworm-slim` -> `golang:bookworm` `CGO_ENABLED=0` -> `alpine:3.21`）一次构建成功；
  - 容器启动后 `docker inspect --format='{{.State.Health.Status}}' cad-studio` 实测达到 **`healthy`**，`/api/v1/health` 返回 `{"status":"ok","sqliteReady":true,"dataDir":"/data"}`；
  - 实测创建工程 `PRJ-DOCKER-01` 并上传真实模型 `solids.obj`（`SHA-256: 35cb3a23bb19bd3c7c5d027a3960de1e29d8618fc0ef6ab33fb1901639b86201`）；
  - 执行 `docker compose restart` 重启容器后，再次请求 `/api/v1/versions/{id}` 与 `/api/v1/versions/{id}/content` 校验下载字节流，重启前后 SHA-256 完全一致，确认 `/data` 数据卷与 SQLite WAL 持久化可靠。

---

## 四、已知边界、待决策事项与下一阶段建议

1. **DWG 许可证与商业转换器决策（需项目所有者确认）**：
   - 因开源 `LibreDWG` 为 **GPL-3.0** 强传染许可证，且当前公开仓库尚未确定最终许可证，本工程严格遵守合规指令，未内置 GPL DWG WASM，也未擅自创建根 `LICENSE` 文件。
   - 当前已完整支持原生 MIT `DXF` 渲染、洁净室 `DWG` 版本头检测及进程隔离 `CAD_DWG_CONVERTER_CMD` 外部命令行转换桥。待项目所有者确认许可证策略后，可无缝挂载外部授权转换器（如 ODA File Converter 容器卷）或商业 DWG 组件。
2. **复杂异形建筑参数化深化**：
   - 当前 M06 支持任意多段线外墙/内隔墙拉伸、矩形门窗开洞、多层标准层与设备点位三维映射；后续迭代可进一步支持弧形幕墙、斜屋顶布尔裁剪与 PDF 矢量图纸预处理。
3. **私有化大模型意图路由对接**：
   - 当前 M08 已建立完整的确定性工具目录、强制参数预览确认对话框、HTTP MCP 协议端点与 SQLite 审计表；后续可在后端配置可选的内网 OpenAI 兼容 LLM 端点以扩展自然语言泛化意图解析能力（保持确定性计算层不变）。
