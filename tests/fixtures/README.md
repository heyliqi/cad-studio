# CAD Studio 真实工程测试样本库说明（`tests/fixtures/`）

本目录存放用于单元、集成与端到端真实引擎验收的工程图纸与三维模型测试样本。所有文件均具备清晰、合法、允许公开分发的授权来源，绝不包含商业受限（如 CC-BY-NC）或来源不明的图纸文件。

| 文件名 | 格式 | 领域 / 内容 | 来源与版权声明 | 许可证 |
|---|---|---|---|---|
| `campus_security_f1_v1.dxf` | AutoCAD DXF (`AC1015`, UTF-8, `$INSUNITS=4` mm) | 建筑平面（墙/门/窗/闭合与未闭合房间）、安防监控图块（`CAM_BULLET`/`CAM_DOME` 含 `ATTRIB` 及重复/缺失编号测试点）、消防箱、机电给水管网（含 350mm 断点测试点）、线性尺寸标注与设备材料表 | 本仓库 `generate_engineering_dxf.py` 洁净室原创生成 | 与本仓库一致（自有原创） |
| `campus_security_f1_v2.dxf` | AutoCAD DXF (`AC1015`, UTF-8, `$INSUNITS=4` mm) | `campus_security_f1` 修订版 V2（含点位平移、点位新增/删除、新增隔断墙与房间闭合修正，用于双版本真实对比验收） | 本仓库 `generate_engineering_dxf.py` 洁净室原创生成 | 与本仓库一致（自有原创） |
| `office_f2_mep.dxf` | AutoCAD DXF (`AC1015`, UTF-8, `$INSUNITS=4` mm) | 办公楼二层（F02）安防与机电平面图（用于跨图纸批量提取与多楼层工作流测试） | 本仓库 `generate_engineering_dxf.py` 洁净室原创生成 | 与本仓库一致（自有原创） |
| `find-blocks.dxf` | AutoCAD DXF (`AC1015`) | 含多布局（Model/Paper Space）、图块定义、单行与多行文字、关闭图层的上游标准测试图纸 | `mlightcad/mlightcad` (`8d591753`) `packages/cad-editor-demo/e2e/fixtures/find-blocks.dxf` | **MIT License** |
| `sample_header_ac1032.dwg` | AutoCAD DWG 头部校验样本 (`AC1032`) | 128 字节洁净室合成二进制头部样本，用于测试 DWG 版本签名识别、不可变 SHA-256 入库、合规门禁提示及进程隔离外部转换桥 | 本仓库 `generate_engineering_dxf.py` 合成 | 与本仓库一致（自有原创） |
| `masterplan_site_v1.pdf` | ISO 32000-1 矢量工程图 PDF (`%PDF-1.5`, FlateDecode, `/OCG` CAD图层) | 1:100 园区总平面与科研综合楼矢量图纸（含 `A-WALL`、`A-CURTAIN` 三次贝塞尔弧形幕墙、`A-ROAD` 园区道路、`A-PLOT`/`A-GREEN` 地块绿地及 UTF-16BE 中文标注） | 本仓库 `generate_engineering_pdf.py` 洁净室原创生成 | 与本仓库一致（自有原创） |
| `haus.ifc` | IFC (`IFC2X3`) | 真实多层住宅建筑 BIM 模型（含 `IfcProject`/`IfcSite`/`IfcBuilding`/`IfcBuildingStorey`、`IfcWallStandardCase`、`IfcSlab`、`IfcWindow`、`IfcDoor`、`IfcRoof` 及原始 `IfcPropertySet`） | `IFCjs/test-ifc-files` / `kovacsv/Online3DViewer` (`d025663d`), Copyright (c) 2021 Antonio González Viegas | **MIT License** |
| `as1_pe_203.stp` | STEP (`AP203`) | 工业机械多零件标准装配体模型（板件、L 型支架子装配、螺栓、螺母、连杆） | CAx-IF / NIST STEP Interoperability Library (`mbx-if.org`) via `kovacsv/Online3DViewer` | **Public Benchmark / Permissive** |
| `car.glb` | glTF Binary (`.glb`) | 多材质三维车辆网格模型 | `kovacsv/Online3DViewer` (`d025663d`), Copyright (c) 2023 Viktor Kovacs | **MIT License** |
| `solids.obj` + `solids.mtl` | Wavefront OBJ + MTL | 多材质几何实体模型 | `kovacsv/Online3DViewer` (`d025663d`), Copyright (c) 2023 Viktor Kovacs | **MIT License** |
| `utah_teapot.stl` | Binary STL | 工业三维网格基准模型（Utah Teapot） | Wikimedia Commons via `kovacsv/Online3DViewer` | **CC0 1.0 Public Domain** |
