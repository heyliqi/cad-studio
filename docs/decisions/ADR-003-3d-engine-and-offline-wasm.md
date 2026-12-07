# ADR-003：Online3DViewer 内核适配、全离线 WASM 托管与 IFC BIM 属性增强

- **状态**：已采纳（Accepted）
- **日期**：2026-12-07

## 背景
经对 `Online3DViewer`（Commit `d025663d`, v0.18.0）源码逆向分析发现两项关键工程缺陷：
1. **公网 CDN 硬编码阻塞内网部署**：`source/engine/import/importerutils.js` 硬编码从 `https://cdn.jsdelivr.net/npm/...` 加载 `occt-import-js`（STEP/IGES/BREP）、`web-ifc`（IFC）、`rhino3dm` 与 `draco3d`。在政企内网或离线 Docker 环境中将直接导致 STEP/IFC 加载失败。
2. **IFC 建筑层级与构件元信息丢失**：内置 `ImporterIfc` 将所有 IFC 构件扁平化挂载到根节点并命名为 `Mesh <expressID>`，丢失了 `IfcProject → IfcSite → IfcBuilding → IfcBuildingStorey` 空间层级树、`GlobalId`、具体 IFC 类名（如 `IfcWall`、`IfcSlab`、`IfcWindow`）与构件原始名称。

## 决策
1. **前置注册自定义离线导入器**：利用 `OV.ThreeModelLoader.GetImporter().importers` 的顺序匹配机制，在 `packages/model-engine` 中前置注册 `LocalImporterOcct` 与 `EnhancedImporterIfc`，无需篡改 `online-3d-viewer` 第三方包源码。
2. **WASM 本地静态化与许可证隔离**：
   - 构建阶段将未修改的 `occt-import-js`（LGPL-2.1）Worker 与 WASM 复制到 `/public/libs/occt/`，运行时动态创建独立 Web Worker 加载，满足 LGPL-2.1 可替换性要求且 100% 离线可用；
   - 将 `web-ifc`（MPL-2.0）的 `web-ifc.wasm` 复制到 `/public/libs/web-ifc/`，通过 `ifcApi.SetWasmPath('/libs/web-ifc/', true)` 实现 100% 离线加载。
3. **IFC 空间层级与 BIM 属性完整还原**：在 `EnhancedImporterIfc` 中解析 `IFCRELAGGREGATES` 与 `IFCRELCONTAINEDINSPATIALSTRUCTURE` 构建真实楼层与构件树，保留每个节点的 `GlobalId`、`IfcClass`（如 `IfcWallStandardCase`、`IfcSlab`）、构件 `Name`/`ObjectType`/`Tag` 以及 `IFCRELDEFINESBYPROPERTIES` 下的全部 `IfcPropertySet` 与 `IfcElementQuantity`。
4. **GPU 硬件剖切与真实三维测量**：在 `OV.Viewer` 底层 `THREE.WebGLRenderer` 上启用 `localClippingEnabled = true` 实现实时 X/Y/Z 硬件截面剖切，并基于网格射线求交（Raycasting）实现表面点对点真实三维距离与面法向夹角测量。
