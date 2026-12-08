# CAD Studio 功能实现状态分级矩阵

> **诚实工程分级标准**：严格区分以下六个阶段，绝不将原型模拟或待外部授权能力冒充为“正式可用”：
> 1. `仅设计` (`design_only`)
> 2. `原型模拟` (`prototype_mock`)
> 3. `技术验证通过` (`poc_verified`)
> 4. `真实功能实现` (`implemented`)
> 5. `测试通过` (`tested`)
> 6. `正式可用` (`production_ready`)

---

## M01 工程中心 (`manage`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| 工程创建 / 编辑 / 归档 / 切换 | `正式可用` (`production_ready`) | Go + SQLite `projects` 表持久化，Go 集成测试与 Playwright E2E 验证通过 |
| 真实文件上传与只读不可变存储 | `正式可用` (`production_ready`) | Multipart 流式入库、自动计算 SHA-256、落盘权限设为 `0444` 只读 |
| 文件多版本链 (V1 / V2) 与版本激活 | `正式可用` (`production_ready`) | `resource_versions` 表维护完整版本链，不覆盖旧版本，支持一键送入 M05 对比 |
| 任务中心与成果归档下载 | `正式可用` (`production_ready`) | `jobs` 与 `artifacts` 表持久化，支持携带校核范围 (`confirmed_only` / `all_candidates` / `raw`) 与 SHA-256 下载 |
| 工作区快照保存与恢复 | `测试通过` (`tested`) | `snapshots` 表保存激活工作区、图纸/模型版本与主题精度偏好 |
| 系统设置持久化 | `正式可用` (`production_ready`) | 主题、默认显示单位 (`mm`/`m`)、精度持久化于 SQLite `settings` 表 |
| 工程目录 JSON 备份恢复与全量 ZIP 归档 | `测试通过` (`tested`) | `/api/v1/backup/export`、`/api/v1/backup/restore` 与 `/api/v1/backup/archive.zip` 后端实现并通过单测 |
| 运行健康检查 (`/api/v1/health`) | `正式可用` (`production_ready`) | 实时探测 SQLite 连通性、CPU 架构、数据卷路径及 DWG 转换桥接状态，已接入 Docker `HEALTHCHECK` |

---

## M02 二维 CAD 工作台 (`view`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| DXF 真实解析与浏览器 WebGL 渲染 | `正式可用` (`production_ready`) | 基于 MLightCAD MIT 引擎 + 本地开源中英文字体 (`DejaVuSans` + `DroidSansFallbackFull`) + 本地 MTEXT Worker 离线渲染 |
| PDF 矢量工程图纸预处理、图层还原与比例标定 | `正式可用` (`production_ready`) | 纯 Go 洁净室解析原生矢量 PDF (`/FlateDecode`、`/ObjStm`、`/OCG` CAD 图层、贝塞尔曲线与 UTF-16BE 中文文本) 生成派生 DXF 渲染并支持 `1:N` 比例在线重标定；自动识别并诚实拦截扫描位图/加密 PDF |
| DWG 二进制版本头识别与 GitHub 免费外挂桥接 | `正式可用` (`production_ready`) | 洁净室识别 `AC1009`–`AC1032` 版本头；`DwgBridge` 支持单文件与 `{input_dir}`/`{output_dir}` 目录沙箱隔离，配套 `ACadSharp` (MIT)、`ezdwg` (MIT)、`LibreDWG` CLI、`libdxfrw` CLI 等免费外挂预设 |
| 真实图层列表、搜索、显隐与隔离 | `正式可用` (`production_ready`) | 从 `AcDbLayerTable` 提取真实颜色、线型与图元计数，驱动 WebGL 实时显隐与隔离 |
| 图元拾取、双向高亮与属性检视 | `正式可用` (`production_ready`) | 画布点击与底部数据表双向联动定位，展示句柄、包围盒、长度、面积与原始图层 |
| 图块定义浏览、实例定位与 ATTRIB 提取 | `正式可用` (`production_ready`) | 遍历 `AcDbBlockTable` 与 `attributeIterator()` 提取真实图块定义及实例属性键值对 |
| 文字 (`TEXT`/`MTEXT`) 与尺寸 (`DIMENSION`) 提取 | `正式可用` (`production_ready`) | 自动清洗 MTEXT 转义控制符，提取真实中文房间名、设备编号与尺寸标注测量值 |
| 多条件组合筛选与同类图元查找 | `测试通过` (`tested`) | 支持关键字 + 图层 + 图元类型 AND 组合过滤及一键筛选同类图元 |
| 对象捕捉与确定性工程测量 | `测试通过` (`tested`) | 基于真实图元顶点与包围盒捕捉，确定性计算距离、多边形面积、三点夹角与本地坐标 |
| 派生层闭合补线与审阅批注 | `测试通过` (`tested`) | 写入独立派生层 `CAD_CORRECTION` 并可联动 M06 空间建模，绝不修改原始图纸文件 |
| 真实图元 CSV (UTF-8 BOM) / JSON 导出 | `正式可用` (`production_ready`) | 导出真实解析数据并同步归档至服务端 `Artifact` |

---

## M03 三维模型工作台 (`3d`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| GLB / GLTF / OBJ / STL / PLY 查看 | `正式可用` (`production_ready`) | Online3DViewer + Three.js 本地 WebGL 渲染，零外部 CDN 请求 |
| STEP / IGES 工业 B-Rep 装配模型查看 | `正式可用` (`production_ready`) | `LocalImporterOcct` 在独立 Worker 中动态加载本地未修改 `occt-import-js.wasm` (LGPL-2.1 合规) 离线三角化渲染 |
| IFC BIM 模型与空间树/属性集完整解析 | `正式可用` (`production_ready`) | `EnhancedImporterIfc` 调用本地 `web-ifc.wasm` (MPL-2.0) 完整重建 `Project -> Site -> Building -> Storey -> Element` 树，保留 `GlobalId`、`IfcClass` 与 `IfcPropertySet` |
| 模型树搜索、构件显隐、隔离与射线拾取 | `正式可用` (`production_ready`) | 构件树复选框显隐、单构件隔离、三维表面点击拾取与表格双向联动 |
| 着色+边线 / 线框 / 半透 X-Ray / 视角预设 | `正式可用` (`production_ready`) | 实时材质切换及等轴/俯视/正视/侧视相机定位 |
| 硬件 GPU X/Y/Z 实时剖切与爆炸分解视图 | `测试通过` (`tested`) | 基于 `WebGLRenderer.clippingPlanes` 实现三轴平滑剖切与反向切换；支持装配/构件径向爆炸分解 |
| 三维表面射线点对点空间距离测量 | `测试通过` (`tested`) | 基于 `GetMeshIntersectionUnderMouse` 拾取模型表面真实三维点计算空间距离与 ΔX/ΔY/ΔZ |
| 二维平面与三维模型分屏联动对照 | `真实功能实现` (`implemented`) | 支持同屏联动工程内二维提取空间/点位按楼层检索三维构件 |
| 构件属性 CSV/JSON 与转换模型导出 | `正式可用` (`production_ready`) | 支持构件清单导出及当前模型一键导出为 GLB / Binary STL |

---

## M04 图纸解析工作台 (`industry`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| 行业解析规则模板与自定义字段映射 | `正式可用` (`production_ready`) | 内置安防、消防、建筑空间、机电管线、工程表格 5 套持久化模板，支持自定义规则参数与新增输出字段映射 |
| 设备图块提取与邻近文字编号关联 | `正式可用` (`production_ready`) | 确定性欧氏距离匹配半径内编号文本，记录 `SourceReference` 句柄证据与物理关联距离，自动拦截缺失编号与重复编号 |
| 闭合空间面积测算与未闭合边界拦截 | `正式可用` (`production_ready`) | 鞋带公式确定性计算闭合多段线面积与周长，自动关联内部房间名称文本，未闭合多段线强制标红告警 |
| 管线连通拓扑追踪与断点检测 | `测试通过` (`tested`) | 基于端点容差执行连通分量聚类并检测微小间隙疑似断点 |
| CAD 工程明细表提取 | `测试通过` (`tested`) | 基于表格图层文本空间行列聚类提取序号、名称、型号、数量、单位及单元格句柄证据链 |
| 多图纸批量解析与人工校核覆写持久化 | `正式可用` (`production_ready`) | 支持工程内全部 DXF 批量解析；人工确认/忽略/编号覆写持久化于 SQLite `business_objects` 表 |
| 已确认成果 vs 含待核警告候选分级导出 | `正式可用` (`production_ready`) | 严格区分 `confirmed_only` 与 `all_candidates` 校核范围，防止未核候选混同正式成果 |

---

## M05 图纸分析工作台 (`compare`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| V1 / V2 双版本真实 DXF 确定性差异对比 | `正式可用` (`production_ready`) | 无头解析双版本 `AcDbDatabase`，按几何容差识别新增、删除、位移修改与多段线闭合状态变更 |
| 视口空间差异标记叠加与点击定位 | `测试通过` (`tested`) | WebGL 图纸上方同步投影新增/修改/删除颜色标记，点击表格自动缩放定位至变更坐标 |
| 图纸几何质量检查与图层工程量统计 | `正式可用` (`production_ready`) | 自动检出重复重叠图元、未闭合空间多段线、零长度退化线段及未标定 `$INSUNITS` 告警，支持 CSV/JSON 报告归档 |

---

## M06 参数化空间建模工作台 (`build`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| CAD / 矢量 PDF 墙体提取与派生补线联动 | `正式可用` (`production_ready`) | 从真实 DXF 与矢量 PDF 提取建筑外墙、内隔墙、弧形幕墙、总图道路与地块轮廓，联动 M02 `CAD_CORRECTION` 补线 |
| 弧形玻璃幕墙与多楼层构件生成 | `正式可用` (`production_ready`) | 基于精确 DXF Bulge 圆弧采样生成弧形玻璃面板、竖向铝型材龙骨挺 (`Mullion`) 与横向横梁 (`Transom`) |
| 斜屋顶三维半空间布尔裁剪山墙 (`gable`/`hip`/`shed`) | `正式可用` (`production_ready`) | 洁净室实现 3D Sutherland-Hodgman 半空间布尔裁剪算法 (`clipPolygonByPlane3D`)，精确裁剪双坡/四坡/单坡屋面下方山墙并生成带挑檐坡屋面 |
| 总平面车行道路、路缘石与地块/绿地建模 | `正式可用` (`production_ready`) | 带尖角斜接限制的中心线偏移放样算法 (`buildPolylineRibbonPolygon2D`) 生成车行道、双侧路缘石及地块/广场/绿地多边形挤压网格 |
| 五维确定性三维质量评分与一键自动几何修复 | `正式可用` (`production_ready`) | `evaluateParametricModelQuality` 实测校验米制量纲、外墙闭合率、门窗碰撞、零 NaN 顶点与三角面完整性（`0-100分`），支持 `autoRepairParametricConfig` 一键修复 |
| 设备图块自动三维空间布置 | `测试通过` (`tested`) | 将二维提取的安防/消防图块按局部米制坐标自动布置至对应楼层安装标高 |
| 实时 WebGL 预览、二进制 GLB 导出与一键转 M03 | `正式可用` (`production_ready`) | 通过 Three.js `GLTFExporter` 输出标准二进制 `glTF 2.0 (.glb)`（经魔数 `0x46546C67` 校验），支持一键入库并在 M03 打开 |

---

## M07 格式转换工作台 (`convert`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| 三维多格式互转 (`IFC/STEP/IGES/OBJ/STL -> GLB/STL/OBJ/PLY`) | `正式可用` (`production_ready`) | 基于无头离线转换管线真实输出目标格式并记录 `ProcessingJob` + `Artifact` |
| 工程三维模型一键批量转标准 GLB | `测试通过` (`tested`) | 自动遍历工程内非 GLB 三维资源批量转换为二进制 GLB 归档 |
| 二维 DXF 转结构化 JSON / CSV | `正式可用` (`production_ready`) | 输出完整图层、图块与图元明细结构化数据，保留源局部工程坐标与单位声明 |

---

## M08 AI 与开放工具工作台 (`aiwork`)

| 子功能模块 | 当前状态等级 | 真实实现与测试验证说明 |
| --- | --- | --- |
| 内网私有化 + 外网公有云双模 OpenAI 兼容网关 | `正式可用` (`production_ready`) | 支持 Ollama / vLLM 内网及 DeepSeek / 通义千问 / OpenAI 外网兼容接口，服务端 API Key 脱敏存储、内网出境锁、SSRF 拦截与连通性契约实测 |
| 图纸真实 Schema 摘要锚定与五重生成质量门禁 | `正式可用` (`production_ready`) | 自动注入图纸真实图层/图块摘要；执行 Schema 白名单、虚构图层自动对齐、毫米/米量纲自动纠偏、三维几何零 NaN 质检与 `hybrid_auto` 异常自动降级 |
| 沙箱无副作用试算预览与强制人工执行确认 | `正式可用` (`production_ready`) | 所有写派生台账或导出 GLB 操作前先执行沙箱试算与三维质检评分，弹出五重质量门禁报告对话框，人工确认后方可执行 |
| MCP HTTP+JSON 只读确定性工具服务 | `正式可用` (`production_ready`) | 后端真实提供 `GET /api/v1/mcp/tools` 与 `POST /api/v1/mcp/call`，拒绝通过无人值守接口绕过写确认 |
| 确定性 Skill 自动化审查流水线与 SQLite 审计 | `正式可用` (`production_ready`) | 一键串联单位校验、设备提取、闭合空间审查与三维生成质量预检，全流程写入 SQLite `audit_records` 表 |
