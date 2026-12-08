# ADR-005：PDF 矢量工程图洁净室预处理与内/外网大模型五重质量门禁架构

- **状态**：已采纳并实现验证（Accepted & Implemented）
- **日期**：2026-12-07

## 背景
1. 工程现场除 DXF/DWG 外，大量总平面图、建筑平面图以 CAD 导出的 **矢量 PDF** 形式流转，同时夹杂无矢量路径的扫描位图 PDF；此外 M06 参数化空间建模需覆盖**弧形玻璃幕墙、斜屋顶布尔裁剪山墙与总平面道路/地块**等真实园区与建筑形态。
2. 在 M08 接入内网私有化及外网公有云 OpenAI 兼容大模型时，若仅做简单的文本转 JSON 调用，极易出现“盲猜不存在的图层名、混淆毫米与米制量纲（如将 3.6m 输出为 3600m）、生成悬空未闭合或洞口越界的残次三维模型”等“有功能但不好用”的通病。

## 决策

### 1. 纯 Go 洁净室 PDF 矢量预处理器（`apps/api/internal/converter/pdf_vector.go`）
- **零第三方依赖 / 零 GPL 风险**：完全基于 Go 标准库（`compress/zlib`、`compress/flate`、`unicode/utf16`）解析 ISO 32000-1 PDF `/Catalog -> /Pages -> /Kids` 页面树继承结构、间接对象、`/ObjStm` 压缩对象流、`/FlateDecode`（含 PNG Predictor 0–4 全量行滤波器还原）、`/OCG` 可选内容组（还原 `A-WALL`、`A-CURTAIN`、`A-ROAD`、`A-PLOT` 等原始 CAD 图层）、仿射变换矩阵栈 `cm`、直线/矩形/三次贝塞尔曲线路径，以及 UTF-16BE 与子集化 CIDFont/TrueType `/ToUnicode` CMap（`beginbfchar`/`beginbfrange`）中文工程标注，输出标准 `AC1015` 派生 DXF，原始 PDF 保持 `0444` 只读不可变。
- **诚实拦截扫描件与加密件**：当检测到 `/Encrypt` 或 `vectorPathCount == 0`（扫描位图 PDF）时，标记为 `raster_pdf_unsupported` 并在界面如实提示，绝不伪造矢量坐标；支持 `1:N` 工程比例尺在线无损重标定（`POST /api/v1/versions/{versionId}/pdf-preprocess`）。

### 2. M06 复杂几何深化与三维生成质量门禁（`packages/geometry`）
- **弧形幕墙**：基于精确 DXF Bulge 圆弧采样生成弧形玻璃面板、竖向铝型材龙骨挺（Mullion）与横向横梁（Transom）。
- **斜屋顶半空间布尔裁剪**：洁净室实现三维 Sutherland-Hodgman 半空间多边形布尔裁剪算法（`clipPolygonByPlane3D`），将双坡（`gable`）、四坡（`hip`）、单坡（`shed`）屋面下方的外墙延伸体与屋顶斜面精确布尔求交生成闭合山墙网格。
- **总平面道路与地块**：实现带尖角斜接限制（Miter-Limit Clamp）的中心线偏移放样算法（`buildPolylineRibbonPolygon2D`），生成车行道沥青路面、双侧抬高路缘石及地块/广场/绿地闭合挤压体。

### 3. 内/外网双模 LLM 路由与五重确定性质量门禁（`apps/api/internal/ai/router.go` + `@cad-studio/geometry`）
1. **双网域安全隔离与密钥脱敏**：支持 `intranet`（内网锁死 + URL/重定向与底层套接字 `DialContext` 解析 IP 二次校验拦截 DNS Rebinding 及多云元数据 `169.254.169.254`/`100.100.100.200`/`fd00:ec2::254` SSRF）与 `external`（服务端安全代理 DeepSeek / 通义千问 / OpenAI 等公网兼容接口，API Key 落库脱敏，前端与备份包零明文暴露）。
2. **图纸真实 Schema 摘要锚定（Context Digest Grounding）**：请求前自动提取当前激活图纸的真实图层、图块定义、属性标签与米制跨度喂给模型，从源头消除盲猜。
3. **五重确定性质量门禁（5-Stage Quality Gate）**：
   - **Gate 1（Schema 与工具白名单契约）**：剥离 `<think>` 推理块，强校验受控确定性工具名与 JSON 结构；
   - **Gate 2（图层/图块真实性对齐）**：核验模型输出的 `layerPattern`/`blockPattern` 是否存在于当前图纸，若模型幻觉出虚构图层名则自动按语义角色对齐至真实图层并记录 `auto_fixed`；
   - **Gate 3（工程物理量纲与边界纠偏）**：自动识别并折算毫米/米混淆（如 `3600 -> 3.6m`、`240 -> 0.24m`），收敛异常坡角与搜索半径；
   - **Gate 4（三维几何闭合、洞口碰撞与网格零 NaN 质检）**：调用 `autoRepairParametricConfig` 与 `evaluateParametricModelQuality` 对生成的三维场景执行闭合率、洞口边界、退化面与 NaN 顶点实测评分（`0-100 分` / `A/B/C/BLOCKED`）；
   - **Gate 5（沙箱无副作用试算预览 + 人工确认 + 异常自动降级）**：写/导出前先展示沙箱命中条数或三维质检评分卡，经人工确认后方可执行并记入 SQLite `audit_records`；在 `hybrid_auto` 模式下若外网超时或模型输出违规，零中断自动回退至本地确定性规划器。
