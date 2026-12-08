# THIRD_PARTY_NOTICES.md — 第三方依赖清单与开源许可证合规分析报告

> **重要声明**：经项目所有者书面确认，`cad-studio` 主仓库采用 **`Apache-2.0`** 宽松开源许可证（详见根目录 [`LICENSE`](./LICENSE)）。为严格保护 `Apache-2.0` 宽松许可边界，本仓库**不直接复制、内嵌或默认打包任何 GPL-3.0 / AGPL-3.0 强传染性组件**。

---

## 一、三大参考开源项目核查结论

| 项目 | 仓库地址 | 核查 Commit SHA | 许可证 | 核心复用策略与合规边界 |
|---|---|---|---|---|
| **MLightCAD** | `https://github.com/mlightcad/mlightcad` | `8d591753cc00766a11f01eb784d477d7c8a4e643` | 主仓 **MIT**（但可选 DWG 转换器为 **GPL-3.0**） | **仅引入 MIT/Apache-2.0/0BSD 核心包**（`@mlightcad/data-model` 内置 MIT DXF 解析器、`@mlightcad/three-renderer`、`@mlightcad/cad-simple-viewer`、`@mlightcad/cad-diff-viewer`、`@mlightcad/mtext-parser`、`@mlightcad/mtext-renderer`）。**默认严禁引入** `@mlightcad/libredwg-converter`、`@mlightcad/libredwg-web`、`@mlightcad/dxf-json` 等 GPL-3.0 组件。 |
| **Online3DViewer** | `https://github.com/kovacsv/Online3DViewer` | `d025663dcdd101527e87971d9ae2cf16f02949b4` | 主仓 **MIT** | 引入 `online-3d-viewer`（MIT）作为统一三维渲染、网格/装配树与格式导出内核；其外部格式解析器 `web-ifc` 为 **MPL-2.0**（文件级弱传染，原样使用不传染宿主）、`occt-import-js` 为 **LGPL-2.1**（独立动态 Worker + WASM 运行时加载，保留可替换性与许可证声明，不传染宿主）。 |
| **CAD-Lab** | `https://github.com/OceanWht/cad-lab` | `f5bb93b196c4b823f440cf3c72bfaf8b4b07ea13` | **GPL-3.0** | **零代码复制（Zero Code Copy）**。因该仓库直接打包 `libredwg-web.wasm` 并采用 GPL-3.0 许可（且公开仓库缺失 `scripts/` 与 `src/lib/view3d/materials/` 9 个上游文件导致默认无法独立构建），本项目仅借鉴其“局部米制平面中心坐标系、手动墙段闭合、逐层独立参数及语义结构导出”的设计思想，在 `packages/geometry` 中以洁净室（Clean-room）方式独立实现几何处理逻辑。 |

---

## 二、重点风险项专项核查（LibreDWG / DWG 解析 / CAD-Lab）

### 1. MLightCAD DWG 解析链路核查
- **源码级事实**：
  - `@mlightcad/cad-simple-viewer@1.8.3` 与 `@mlightcad/data-model@1.16.17` 均为 **MIT** 许可，`@mlightcad/data-model` 内置完整的 **MIT DXF 解析器**，默认**不依赖也不注册**任何 GPL DWG 转换器。
  - MLightCAD 生态存在两条 DWG 解析路径：
    1. **开源路径**：`@mlightcad/libredwg-converter`（`3.16.17`）与 `@mlightcad/libredwg-web`（`0.9.10`），底层封装 GNU LibreDWG WASM（~13 MB），许可证为 **GPL-3.0**。若直接将其打包进前端产物并对外分发，将触发 GPL-3.0 强传染条款。
    2. **商业闭源路径**：`@mlightcad/dwg-converter`（私有包，永久授权 $3,000 USD），不开源源码，需项目所有者单独采购授权后方可接入。
- **本项目合规架构决策（详见 `docs/decisions/ADR-002-cad-dwg-license-boundary.md`）**：
  - 本项目源码树与默认构建镜像**不包含任何 GPL-3.0 DWG 包或商业私有 SDK**。
  - 原生内置：
    1. 基于 MIT `@mlightcad/data-model` 的完整 **DXF（R12–2018+）浏览器端解析、WebGL 渲染与全量实体/图层/图块/文字/尺寸提取**；
    2. 洁净室实现的 **DWG 二进制文件头与版本检测器**（识别 `AC1009`～`AC1032` AutoCAD 版本、加密标记、文件大小与 SHA-256 不可变版本入库）；
    3. **进程隔离/可插拔 DWG 转换适配器槽位**（`DwgConverterAdapter`）：在私有化内网部署且管理员自行在宿主机或独立转换容器中配置外部转换命令（环境变量 `CAD_DWG_CONVERTER_CMD`，通过标准 CLI 文件输入输出转换生成派生 `.dxf` 资产，绝不静态或动态链接至本系统二进制）或项目所有者确认许可证策略后，可无缝打开任意 `.dwg` 图纸且始终保留原始 `.dwg` 文件不可变。

### 2. LGPL-2.1 与 MPL-2.0 三维解析 WASM 边界
- **`occt-import-js`（LGPL-2.1，封装 OpenCascade Technology LGPL-2.1）**：
  - 用于解析 `STEP (.stp/.step)`、`IGES (.igs/.iges)`、`BREP (.brp/.brep)` 工业三维 CAD 模型。
  - **合规方式**：不修改 `occt-import-js` 源码，不将其静态编译进业务主包，而是将其原始未修改的 `occt-import-js.js`、`occt-import-js-worker.js`、`occt-import-js.wasm` 作为独立静态文件部署在 `/libs/occt/` 目录，运行时通过独立 Web Worker 动态加载。终端用户可直接替换 `/libs/occt/` 下的库文件，完全符合 LGPL-2.1 动态加载与可替换性要求。
- **`web-ifc`（MPL-2.0）**：
  - 用于解析 `IFC (.ifc)` 建筑 BIM 模型与 `IfcPropertySet` / 空间层级属性。
  - **合规方式**：MPL-2.0 为文件级弱传染许可证。本项目以未修改的原样 npm 包与独立 `/libs/web-ifc/web-ifc.wasm` 形式调用，无需公开或传染宿主工程代码。

---

## 三、运行时直接依赖许可证台账

### 前端与引擎层（`apps/web`, `packages/*`）

| 包名 | 版本范围 | 许可证 | 用途 | 合规分类 |
|---|---|---|---|---|
| `vue` | `^3.5.x` | MIT | PC Web 工作台前端响应式框架 | 宽松（Permissive） |
| `pinia` | `^3.0.x` | MIT | 跨工作区统一状态管理 | 宽松（Permissive） |
| `three` | `^0.186.x` | MIT | 二维/三维底层 WebGL 渲染引擎 | 宽松（Permissive） |
| `lodash-es` | `^4.17.21` | MIT | MLightCAD peerDependency 工具函数 | 宽松（Permissive） |
| `@mlightcad/data-model` | `1.16.16` | MIT | CAD 数据库、图层/图块/实体模型及内置 DXF 解析器 | 宽松（Permissive） |
| `@mlightcad/three-renderer` | `1.8.3` | MIT | CAD 二维图元批量化与实例化 WebGL 渲染器 | 宽松（Permissive） |
| `@mlightcad/cad-simple-viewer` | `1.8.3` | MIT | CAD 文档会话、图层服务、实体服务、拾取与测量内核 | 宽松（Permissive） |
| `@mlightcad/mtext-parser` | `1.5.7` | MIT | CAD 多行文字（MTEXT）语法解析 | 宽松（Permissive） |
| `@mlightcad/mtext-renderer` | `0.13.13` | MIT | CAD SHX/TTF 文字排版与渲染 Worker | 宽松（Permissive） |
| `@mlightcad/emf-converter` | `^1.16.16` | Apache-2.0 | `@mlightcad/data-model` 传递依赖 | 宽松（Permissive） |
| `@velipso/polybool` | `^1.1.1` | 0BSD | 多边形布尔几何计算 | 宽松（Permissive） |
| `online-3d-viewer` | `0.18.0` | MIT | 多格式三维模型加载、场景树、拾取与导出引擎 | 宽松（Permissive） |
| `fflate` | `0.8.2` | MIT | ZIP/压缩流解压（3MF/压缩包模型） | 宽松（Permissive） |
| `web-ifc` | `0.0.68` | MPL-2.0 | IFC BIM 几何与属性集本地离线 WASM 解析 | 文件级弱传染（原样使用） |
| `occt-import-js` | `0.0.23` | LGPL-2.1 | STEP / IGES / BREP 独立 Web Worker 动态 WASM 解析 | 库级弱传染（独立动态加载） |
| `DejaVuSans.ttf` (`fonts-dejavu-core`) | `2.37` | Bitstream Vera / Arev Permissive | CAD 西文/符号离线构建时装载字体（替代 `cad-data` 未授权字体集） | 宽松（Permissive） |
| `DroidSansFallbackFull.ttf` (`fonts-droid-fallback`) | `6.0.1` | Apache-2.0 | CAD 中文 CJK 离线构建时装载字体（替代 `cad-data` 未授权字体集） | 宽松（Permissive） |

### 后端服务层（`apps/api`）

| 包名 | 版本范围 | 许可证 | 用途 | 合规分类 |
|---|---|---|---|---|
| Go Standard Library | `1.24+` | BSD-3-Clause | HTTP 服务、JSON、并发任务、文件系统与 SHA-256 | 宽松（Permissive） |
| `modernc.org/sqlite` | `v1.x` | BSD-3-Clause | 纯 Go 无 CGO 跨平台（AMD64/ARM64）SQLite 驱动 | 宽松（Permissive） |
| `github.com/google/uuid` | `v1.6.x` | BSD-3-Clause | 核心领域对象唯一 ID 生成 | 宽松（Permissive） |

---

## 四、明确拒绝/隔离的高风险组件清单

| 包名 / 项目 | 许可证 | 状态 | 处理措施 |
|---|---|---|---|
| `OceanWht/cad-lab` | GPL-3.0 | **禁止复制源码** | 仅记录架构与几何思路参考，洁净室重写本项目的参数化白模构建器 |
| `@mlightcad/libredwg-web` | GPL-3.0 | **默认不安装、不打包** | 通过可插拔 `DwgConverterAdapter` 隔离，需所有者确认许可证策略 |
| `@mlightcad/libredwg-converter` | GPL-3.0 | **默认不安装、不打包** | 同上 |
| `@mlightcad/dxf-json` | GPL-3.0 | **不使用** | 已使用 `@mlightcad/data-model` 内置 MIT DXF 解析器替代 |
| `@mlightcad/dwg-converter` | 商业专有 ($3,000) | **未采购不接入** | 保留 `AcDbDatabaseConverterManager` 标准扩展接口备选 |

---

## 五、可选进程隔离外挂免费 DWG 转换器核查清单（不打包进本仓库）

部署方可通过 `CAD_DWG_CONVERTER_CMD` 独立挂载以下任一 GitHub 开源/免费外部 CLI（详见 `docs/decisions/ADR-004-open-source-license-and-dwg-converters.md` 与 `scripts/converters/README.md`）：

| 外部项目 | GitHub 地址 | 许可证 | 与主项目（若选 Apache-2.0 / MIT）合规衔接方式 |
|---|---|---|---|
| `DomCR/ACadSharp` | `https://github.com/DomCR/ACadSharp` | **MIT** | 宽松开源，零传染风险；可自编译单文件 CLI 通过 `acadsharp-dwg2dxf {input} {output}` 调用 |
| `monozukuri-ai/ezdwg` + `mozman/ezdxf` | `https://github.com/monozukuri-ai/ezdwg` | **MIT** | 宽松开源，零传染风险；用户自行 `pip install ezdwg ezdxf` 后由 `scripts/converters/ezdwg_to_dxf.py` 调用 |
| `LibreDWG/libredwg` (`dwg2dxf`) | `https://github.com/LibreDWG/libredwg` | **GPL-3.0-or-later** | 本仓库**不打包、不分发**其源码或二进制；由终端用户在宿主机或独立转换容器自备，通过 OS 标准文件输入输出调用 |
| `LibreCAD/libdxfrw` (`dwg2dxf`) | `https://github.com/LibreCAD/libdxfrw` | **GPL-2.0-or-later** | 同上，独立操作系统子进程文件管道调用（与 FreeCAD 外挂模式一致） |
