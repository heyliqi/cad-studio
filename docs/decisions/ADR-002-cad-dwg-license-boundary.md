# ADR-002：MLightCAD MIT 内核集成与 DWG / CAD-Lab GPL-3.0 合规隔离策略

- **状态**：已采纳（Accepted，商业/GPL DWG 选型保留项目所有者决策门禁）
- **日期**：2026-12-07

## 背景
经源码级核查（MLightCAD `8d591753`、CAD-Lab `f5bb93b1`）：
1. MLightCAD 核心库（`@mlightcad/data-model`、`@mlightcad/three-renderer`、`@mlightcad/cad-simple-viewer`、`@mlightcad/cad-diff-viewer`、`@mlightcad/mtext-parser`、`@mlightcad/mtext-renderer`）均为 **MIT** 许可证，其中 `@mlightcad/data-model` 内置了完整的 MIT DXF 解析器。
2. 但 MLightCAD 的开源 DWG 解析扩展包（`@mlightcad/libredwg-converter`、`@mlightcad/libredwg-web`）基于 GNU LibreDWG 编译，采用 **GPL-3.0** 许可证；其闭源替代包 `@mlightcad/dwg-converter` 为 $3,000 USD 商业专有授权。
3. CAD-Lab 整个仓库因内嵌 `libredwg-web.wasm` 采用 **GPL-3.0** 许可证，且公开仓库缺失 `scripts/` 与 9 个材质源码文件。
4. `cad-studio` 目前为未指定开源许可证的公开仓库，总控指令明确规定：“未经项目所有者确认，不得擅自为本项目选择许可证，也不得引入存在未解决合规风险的代码”。

## 决策
1. **默认仅集成 MLightCAD 的 MIT 许可组件包**：在 `packages/cad-engine` 中以无头模式（`simpleUi: false`）接入 `@mlightcad/cad-simple-viewer` + `@mlightcad/data-model` + `@mlightcad/three-renderer` + `@mlightcad/cad-diff-viewer`，原生支持真实 DXF 图纸的 WebGL 渲染、图层显隐、图元拾取、图块/文字/尺寸提取与版本对比。
2. **默认不安装、不打包任何 GPL-3.0 DWG 组件与商业私有包**：仓库 `package.json` 与默认 Docker 镜像保持 100% 无 GPL-3.0 污染。
3. **建立真实 DWG 版本检测与进程隔离可插拔转换架构**：
   - 前后端内置洁净室实现的 DWG 文件二进制头部校验器（精确识别 `AC1009` AutoCAD R11/R12 至 `AC1032` AutoCAD 2018+ 版本签名、加密状态及 SHA-256 不可变版本登记）；
   - 后端 `apps/api` 提供 `CAD_DWG_CONVERTER_CMD` 进程隔离外部转换桥（管理员在内网宿主机或独立转换侧车中自行提供合法转换 CLI 如 ODA File Converter 或系统级工具时，自动将不可变原始 `.dwg` 转换为派生 `.dxf` 供前端真实引擎渲染，不覆盖原文件，也不在代码层面链接 GPL 库）；
   - 若未配置外部 DWG 转换器，界面诚实展示检测到的真实 DWG 版本号、SHA-256 与合规说明，绝不使用假图形冒充解析结果。
4. **CAD-Lab 零代码复制**：严禁复制 CAD-Lab 任何源码；参数化建模几何逻辑在 `packages/geometry` 中基于 Three.js（MIT）与 `@velipso/polybool`（0BSD）完全洁净室独立编写。

## 影响与待业主决策项
- 当前仓库可在零合规风险下对外公开提交与分发。
- 后续若项目所有者决定：（A）将整个项目开源为 GPL-3.0，则可一键启用 `@mlightcad/libredwg-converter`；（B）保持闭源/宽松许可并采购 `@mlightcad/dwg-converter` 商业包，则可通过同一 `AcDbDatabaseConverterManager` 接口无缝替换；（C）私有化部署由客户环境提供独立进程转换器，则通过 `CAD_DWG_CONVERTER_CMD` 即刻生效。
