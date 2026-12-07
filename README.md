# CAD Studio — 智能 CAD 图纸查看、解析、分析与三维资产生产工作台

**CAD Studio** 是一款完全独立的桌面端 PC Web + Docker 工程软件工作台（与 TwinBase 零依赖），面向工程技术、工程管理、数字孪生及政企数字化场景，解决既有二维 CAD 工程图纸与三维/BIM 模型的**查看、结构理解、台账提取、版本对比、参数化空间建模及多格式转换再利用**问题。

> **产品边界声明**：本项目不以替代 AutoCAD、Revit 等重型三维/二维正向设计创作软件为目标；所有上传的原始工程文件均严格执行**只读不可变（SHA-256 校验）**治理，测量、补线、提取与建模均作为可追溯派生数据与成果输出。

---

## 一、八大主工作区能力总览

| 模块编码 | 主工作区 | 核心已实现能力 |
| --- | --- | --- |
| **M01** | **工程中心** (`manage`) | 工程 CRUD 与归档、多版本不可变文件入库（SHA-256）、DWG 二进制版本头识别、任务中心、成果下载、工作区快照、系统设置持久化、JSON/ZIP 全量备份恢复、`/api/v1/health` 运行监测 |
| **M02** | **二维 CAD 工作台** (`view`) | 基于 MLightCAD (MIT) 真实解析与 WebGL 渲染 DXF 图纸；真实图层显隐/隔离、图元拾取与双向联动、图块定义/ATTRIB 属性提取、文字与尺寸提取、组合筛选、对象捕捉测量（距离/面积/角度/坐标）、派生层 `CAD_CORRECTION` 闭合补线与批注、CSV/JSON 导出 |
| **M03** | **三维模型工作台** (`3d`) | 基于 Online3DViewer + 本地离线 WebIFC WASM + 本地离线 OCCT WASM 查看 `IFC`、`STEP/STP`、`IGES`、`GLB/GLTF`、`OBJ`、`STL`、`PLY`；完整保留 IFC 空间楼层树、`GlobalId`、`IfcClass` 与 `IfcPropertySet`；着色/边线/线框/半透、GPU X/Y/Z 实时剖切、爆炸分解、三维射线拾取点距测量、二三维联动、构件 CSV/JSON 与 GLB/STL 导出 |
| **M04** | **图纸解析工作台** (`industry`) | 确定性规则引擎提取设备点位、邻近文字编号关联（含物理距离证据）、闭合空间面积测算（自动拦截未闭合多段线）、管线连通拓扑与断点检测、工程明细表提取、自定义字段映射、多图纸批量处理、人工校核覆写持久化、仅导出已确认成果 vs 含待核警告候选表 |
| **M05** | **图纸分析工作台** (`compare`) | 双版本（V1 vs V2）真实 DXF 确定性几何对比（新增/位移修改/闭合变更/删除）、视口空间差异标记定位、几何质量检查（重复图元/未闭合区域/零长度退化线段/单位标定检查）及差异报告导出 |
| **M06** | **空间建模工作台** (`build`) | 白箱参数化建模（洁净室实现，零 GPL 代码）：读取真实 CAD 墙体与派生闭合补线、多楼层层高与板厚配置、门窗洞口与幕墙立面、设备图块自动三维布置、实时 WebGL 预览并导出标准二进制 `glTF 2.0 (.glb)` 及语义参数 JSON，支持一键入库至 M03 打开 |
| **M07** | **格式转换工作台** (`convert`) | 三维模型离线转换（`IFC / STEP / IGES / OBJ / STL / GLB -> GLB / Binary STL / OBJ / PLY`）、二维 DXF 结构化图元/图层 JSON 与 CSV 转换、工程批量转 GLB 归档及坐标单位诚实追溯 |
| **M08** | **AI 与开放工具** (`aiwork`) | 严格执行“AI 意图规划与确定性程序计算分离”；写入派生台账或导出成果前强制弹出**参数预览与人工确认对话框**；内置 HTTP+JSON MCP 只读服务（`/api/v1/mcp/tools`、`/api/v1/mcp/call`）、确定性 Skill 流水线及 SQLite 全量执行审计日志 |

---

## 二、仓库结构与设计基线保留

原始 V1.0 产品原型与设计基线完整保留在 `design/v1.0-baseline` 分支及 `design/`、`prototype/`、`docker/Dockerfile.prototype` 目录中，未做任何破坏性修改。

```text
cad-studio/
  apps/
    api/                  # Go + 纯 Go SQLite (modernc.org/sqlite, CGO_ENABLED=0) 持久化与文件治理后端
    web/                  # Vue 3 + TypeScript + Vite + Pinia 桌面级八大工作区前端应用
  packages/
    contracts/            # 19 个统一核心领域对象模型、单位映射与洁净室 DWG 头部二进制检测器
    geometry/             # 洁净室确定性二维测量/捕捉、M04 规则提取、M05 差异对比、M06 参数化 GLB 构建器
    cad-engine/           # MLightCAD (MIT) 二维 WebGL 视口控制器与无头 DXF 数据库快照提取器
    model-engine/         # Online3DViewer + 本地离线 OCCT Worker + 增强型离线 WebIFC BIM 空间树引擎
  scripts/
    prepare-assets.mjs    # 自动装载离线 Worker、未修改 WASM 与开源 CAD 中英文字体 (Apache-2.0 / Vera)
  docs/
    contracts/            # 核心对象契约规范
    decisions/            # ADR-001 ~ ADR-003 架构决策记录
    progress/             # 功能状态分级矩阵与全链路验收测试报告
    research/             # MLightCAD / Online3DViewer / CAD-Lab 源码逆向研究与复用报告
  design/                 # V1.0 产品设计基线文档（完整保留）
  prototype/              # V1.0 单文件交互原型（完整保留）
  tests/
    fixtures/             # 真实可合法分发测试样本 (DXF V1/V2, DWG Header, IFC, STEP, GLB, OBJ, STL)
    e2e/                  # Playwright 真实引擎离线全链路验收测试套件
  docker/
    Dockerfile            # 多阶段 AMD64/ARM64 生产镜像构建文件
    Dockerfile.prototype  # 保留的 V1.0 原型静态预览构建文件
  compose.yaml            # Docker Compose 一键部署与持久化卷编排
```

---

## 三、许可证治理与离线内网运行边界

1. **尚未选定根仓库开源许可证**：在项目所有者正式确认产品开源/商业许可策略前，仓库未擅自添加根 `LICENSE` 文件；完整第三方依赖与字体清单见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。
2. **DWG 合规隔离策略**：
   - `MLightCAD` 核心渲染与 DXF 解析包为 **MIT**，已直接集成。
   - 开源 `LibreDWG` 相关包（`@mlightcad/libredwg-converter` / `libredwg-web`）为 **GPL-3.0 强传染许可**，默认构建**绝不打包或静态/动态链接任何 GPL 代码**。
   - 上传 `.dwg` 文件时，系统通过洁净室二进制头部检测器准确识别 `AC1009`–`AC1032` 版本并不可变入库；如需自动转换 `.dwg -> .dxf` 渲染，可通过环境变量 `CAD_DWG_CONVERTER_CMD` 配置进程隔离的外部授权命令行转换器（如 ODA File Converter 等），转换产物写入独立派生路径，原始 `.dwg` 保持只读。
3. **CAD-Lab (GPL-3.0) 边界**：仅研究其白箱参数化建模阶段划分思想，**零代码复制**；`@cad-studio/geometry` 内的多楼层参数化建筑与 `GLB` 导出器均为基于 Three.js (MIT) 的洁净室自主实现。
4. **100% 政企内网离线运行**：所有 Web Worker、WASM（`web-ifc.wasm` MPL-2.0、`occt-import-js.wasm` LGPL-2.1 独立 Worker 动态加载）与开源中英文 TTF 字体均由本地服务端同源托管，运行时**零外部 CDN 请求**，且二维/三维均在浏览器 WebGL 完成渲染，**服务器无需配备 GPU**。

---

## 四、Docker Compose 一键部署（Linux / NAS / 离线内网）

### 1. 标准启动

```bash
docker compose up -d --build
```

默认监听 `http://127.0.0.1:18080`（健康检查端点：`http://127.0.0.1:18080/api/v1/health`）。

### 2. 自定义端口、局域网/NAS 访问与外部 DWG 转换器

支持通过环境变量或 `.env` 文件配置（建议在内网反向代理或访问控制下开放局域网监听）：

```bash
CAD_STUDIO_BIND=0.0.0.0 CAD_STUDIO_PORT=18080 docker compose up -d --build
```

- **数据与配置持久化**：所有 SQLite 数据库（WAL 模式）、不可变工程原件（`0444` 权限）、生成成果及系统设置均持久化在宿主机 `./data` 卷（容器内 `/data`），容器重启或升级后数据完整保留。
- **AMD64 / ARM64 多架构支持**：后端采用纯 Go 静态编译（`CGO_ENABLED=0`，无 CGO SQLite 依赖），支持在 `linux/amd64` 服务器与 `linux/arm64` 国产化主机或 ARM NAS 上直接构建运行。
- **启动保留的 V1.0 静态原型（可选）**：
  ```bash
  docker compose --profile prototype up -d
  ```

---

## 五、本地全栈研发与自动化测试

### 环境要求
- Node.js `>= 22`、`pnpm >= 10`（当前锁文件基于 `pnpm 12`）
- Go `>= 1.24`

### 常用研发命令

```bash
# 1. 安装前端与引擎工作区依赖
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm install

# 2. 装载本地离线 Worker、WASM 与开源 CAD 字体资源
pnpm prepare:assets

# 3. 运行确定性几何与参数化 GLB 单元测试 (Vitest)
pnpm test:unit

# 4. 运行 Go 后端不可变存储、版本管理、成果归档与 MCP 集成测试
go -C apps/api test -v ./...

# 5. 全仓 TypeScript / Vue 严格类型检查与生产前端构建
pnpm typecheck
pnpm build:web

# 6. 运行真实文件 (DXF/DWG/IFC/STEP/GLB) + 零外部 CDN Playwright 端到端验收测试
pnpm test:e2e
```
