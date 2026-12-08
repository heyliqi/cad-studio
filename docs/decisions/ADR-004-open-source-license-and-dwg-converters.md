# ADR-004：项目开源许可证选型评估与 GitHub 免费外挂 DWG 转换器架构

- **状态**：已采纳（Accepted — 经项目所有者确认采用 `Apache-2.0` 并写入根目录 `LICENSE`）
- **日期**：2026-12-08

## 背景
项目所有者计划将 `cad-studio` 直接开源，并询问：
1. 采用何种开源许可证最为合适；
2. GitHub 上是否有免费的外挂 DWG 转换器方案可配合使用。

## 一、项目开源许可证选型对比与推荐

经对当前全仓依赖（MIT 的 Vue/Pinia/Three/MLightCAD Core/Online3DViewer、BSD-3-Clause 的 Go 标准库与 `modernc.org/sqlite`、0BSD 的 `@velipso/polybool`、原样未修改的 MPL-2.0 `web-ifc.wasm`、独立动态 Worker 可替换的 LGPL-2.1 `occt-import-js.wasm`）逐一核查，全仓当前具备 **100% 宽松许可证兼容性**。

| 候选许可证 | 推荐等级 | 核心优势 | 注意事项与适用场景 |
| --- | --- | --- | --- |
| **Apache-2.0** | **首选推荐** | 1. **政企与产业生态友好**：数字孪生厂商、设计院、政企集成商可放心部署与二次开发，有利于社区快速壮大。<br>2. **内置明确专利授权与反诉保护条款（Patent Grant & Retaliation）**，比纯 MIT 更适合 CAD/BIM 几何算法类工业软件。<br>3. 自带商标保护声明。 | 主仓库代码与官方默认镜像不可静态链接或直接打包 GPL-3.0 库；DWG 转换通过 `CAD_DWG_CONVERTER_CMD` 外挂 MIT 工具或用户自备独立 CLI 进程即可保持 100% 纯净。 |
| **MPL-2.0** | 次选推荐（文件级弱开源回馈） | 修改本仓库现有源码文件的衍生者必须继续开源该修改文件，但允许将本项目与企业自有系统组合分发；同样具备专利条款。 | 适合希望防止竞争对手直接闭源魔改核心工作台文件、又不想阻碍下游系统集成的场景。 |
| **GPL-3.0-or-later** | 仅强传染场景备选 | 可直接在浏览器前端内置打包 `@mlightcad/libredwg-web`（GPL-3.0 WASM），无需外部 CLI 即可纯前端打开 DWG。 | 任何基于本项目二次开发并对外分发软件副本的下游企业均须按 GPL-3.0 开放全部源码，会显著降低政企/商业集成商采用意愿。 |

> **决策结论**：项目所有者已于 2026-12-08 确认采用 **`Apache-2.0`** 作为本仓库正式开源许可证，根目录 `LICENSE` 已正式落库。

## 二、GitHub 免费外挂 DWG 转换器方案与 `DwgBridge` 增强

为支持各类 GitHub 免费开源转换器开箱挂载，`apps/api/internal/converter/dwg_bridge.go` 已增强支持 `{input}`、`{output}`、`{input_dir}`、`{output_dir}`、`{input_name}`、`{input_stem}` 临时沙箱隔离转换及按需触发端点 `POST /api/v1/versions/{versionId}/convert-dwg`：

1. **MIT 宽松许可免费方案（零 GPL 顾虑，最契合 Apache-2.0 主仓）**：
   - **`DomCR/ACadSharp`**（GitHub `https://github.com/DomCR/ACadSharp`，**MIT License**）：纯 .NET C# 洁净室实现的 DWG (`AC1014`–`AC1032`) / DXF 读写库，封装 20 行 Console 即可发布为 Linux/Windows 单文件二进制 `acadsharp-dwg2dxf {input} {output}`。
   - **`monozukuri-ai/ezdwg`**（GitHub `https://github.com/monozukuri-ai/ezdwg`，**MIT License**）：Rust 核心 DWG 读取器 + Python 绑定，可结合 MIT `ezdxf` 通过脚本 `scripts/converters/ezdwg_to_dxf.py` 进程调用。
2. **成熟 C/C++ CLI 独立进程外挂方案（由部署方在宿主机或 Sidecar 自行安装）**：
   - **`LibreDWG/libredwg`**（GitHub `https://github.com/LibreDWG/libredwg`，GPL-3.0-or-later）：`dwg2dxf -y --as r2018 -o {output} {input}`。
   - **`LibreCAD/libdxfrw`**（GitHub `https://github.com/LibreCAD/libdxfrw`，GPL-2.0-or-later，FreeCAD 同款外挂）：`dwg2dxf {input} -o {output} -y`。
3. **高兼容免费独立目录转换工具**：
   - **`ODA File Converter`**：`ODAFileConverter {input_dir} {output_dir} ACAD2018 DXF 0 1 {input_name}`。
