package seed

import (
	"context"
	"os"
	"path/filepath"

	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
	"github.com/heyliqi/cad-studio/apps/api/internal/store"
)

func EnsureSeeded(ctx context.Context, st *store.Store, fixturesDir string) error {
	defaultFields := []domain.FieldMappingSpec{
		{Key: "code", Label: "对象编号", SourceAttr: "code", Required: true},
		{Key: "name", Label: "对象名称", SourceAttr: "name", Required: true},
		{Key: "layer", Label: "来源图层", SourceAttr: "layer", Required: false},
		{Key: "level", Label: "所属楼层", SourceAttr: "level", Required: false},
		{Key: "x_m", Label: "局部坐标 X (m)", SourceAttr: "x_m", Required: false},
		{Key: "y_m", Label: "局部坐标 Y (m)", SourceAttr: "y_m", Required: false},
	}

	templates, err := st.ListTemplates()
	if err == nil && len(templates) == 0 {
		builtinTemplates := []domain.ExtractionTemplate{
			{
				ID: "T-01", Code: "T-01", Name: "智慧安防设备提取", Industry: "建筑与安防",
				Description: "匹配 E-CCTV 图层摄像头图块，自动关联半径 2.0m 内最近编号文字并核查重复/缺失编号。",
				Builtin:     true,
				Rules: []domain.ExtractionRule{
					{ID: "R-CCTV", Version: "1.0", Name: "安防摄像机提取", TargetCategory: "device", LayerPattern: "E-CCTV", EntityTypes: []string{"INSERT"}, BlockPattern: "CAM", LabelRadiusM: 2.0, EndpointToleranceM: 0.2, Enabled: true},
				},
				SchemaFields: defaultFields,
			},
			{
				ID: "T-02", Code: "T-02", Name: "通用建筑空间提取", Industry: "通用建筑",
				Description: "提取 A-ROOM 图层闭合多段线轮廓，计算局部米制房间面积并关联房间名称与编号。",
				Builtin:     true,
				Rules: []domain.ExtractionRule{
					{ID: "R-ROOM", Version: "1.0", Name: "房间闭合轮廓提取", TargetCategory: "space", LayerPattern: "A-ROOM", EntityTypes: []string{"LWPOLYLINE"}, BlockPattern: "", LabelRadiusM: 4.0, EndpointToleranceM: 0.2, Enabled: true},
				},
				SchemaFields: defaultFields,
			},
			{
				ID: "T-03", Code: "T-03", Name: "智慧消防与门禁设施", Industry: "消防与安防",
				Description: "提取 E-FIRE 与 E-ACCESS 图层消火栓、门禁读卡器图块及属性标签。",
				Builtin:     true,
				Rules: []domain.ExtractionRule{
					{ID: "R-FIRE", Version: "1.0", Name: "消防与门禁点位提取", TargetCategory: "device", LayerPattern: "E-FIRE,E-ACCESS", EntityTypes: []string{"INSERT"}, BlockPattern: "", LabelRadiusM: 2.0, EndpointToleranceM: 0.2, Enabled: true},
				},
				SchemaFields: defaultFields,
			},
			{
				ID: "T-05", Code: "T-05", Name: "机电管网拓扑核查", Industry: "工业与机电",
				Description: "提取 M-PIPE 图层管段线段，计算中心线长度并按端点容差检测疑似未接通断点。",
				Builtin:     true,
				Rules: []domain.ExtractionRule{
					{ID: "R-PIPE", Version: "1.0", Name: "给水管段与断点检测", TargetCategory: "pipe", LayerPattern: "M-PIPE", EntityTypes: []string{"LINE", "LWPOLYLINE"}, BlockPattern: "", LabelRadiusM: 1.5, EndpointToleranceM: 0.2, Enabled: true},
				},
				SchemaFields: defaultFields,
			},
			{
				ID: "T-07", Code: "T-07", Name: "工程图纸表格解析", Industry: "通用工程",
				Description: "基于 A-TABLE 图层线框网格自动还原设备材料清单行列结构。",
				Builtin:     true,
				Rules: []domain.ExtractionRule{
					{ID: "R-TABLE", Version: "1.0", Name: "线框工程表格提取", TargetCategory: "table_row", LayerPattern: "A-TABLE", EntityTypes: []string{"LINE", "TEXT"}, BlockPattern: "", LabelRadiusM: 1.0, EndpointToleranceM: 0.1, Enabled: true},
				},
				SchemaFields: defaultFields,
			},
		}
		for _, t := range builtinTemplates {
			_, _ = st.UpsertTemplate(t)
		}
	}

	projects, err := st.ListProjects()
	if err != nil || len(projects) > 0 {
		return err
	}

	settings, _ := st.GetSettings()
	if len(settings) == 0 {
		_ = st.PutSettings(map[string]any{
			"preferences": map[string]any{
				"theme":     "dark",
				"unit":      "mm",
				"precision": 2,
				"showGrid":  true,
				"startPage": "home",
			},
			"extensions": map[string]any{
				"mlightcad":      true,
				"online3dviewer": true,
				"geometry_clean": true,
				"industry_rules": true,
				"mcp_tools":      true,
			},
			"aiConfig": map[string]any{
				"provider":    "local_deterministic",
				"model":       "deterministic-planner-v1",
				"endpoint":    "",
				"temperature": 0.1,
				"timeoutSec":  60,
			},
		})
	}

	prj, err := st.CreateProject(
		"PRJ-001",
		"PRJ-001",
		"智慧园区建筑与安防工程",
		"建筑与安防",
		"预置真实多版本 DXF 工程图纸、真实 IFC 建筑 BIM 模型、真实 STEP 机械装配体及 GLB/STL 模型，所有文件均采用不可变版本存储。",
		true,
	)
	if err != nil || fixturesDir == "" {
		return err
	}

	ingestFixture := func(existingResID, displayName, verLabel, fileName string) string {
		full := filepath.Join(fixturesDir, fileName)
		f, openErr := os.Open(full)
		if openErr != nil {
			return ""
		}
		defer f.Close()
		res, _, ingErr := st.IngestResourceVersion(ctx, prj.ID, existingResID, displayName, verLabel, fileName, f)
		if ingErr != nil || res == nil {
			return ""
		}
		return res.ID
	}

	// Seed F1 drawing with V1 and V2 versions on the SAME Resource for real version history & diffing!
	f1ResID := ingestFixture("", "一层安防与机电平面图.dxf", "V1 初始施工图", "campus_security_f1_v1.dxf")
	if f1ResID != "" {
		_ = ingestFixture(f1ResID, "一层安防与机电平面图.dxf", "V2 变更修订版", "campus_security_f1_v2.dxf")
	}
	_ = ingestFixture("", "二层安防与机电平面图.dxf", "V1 标准层图纸", "office_f2_mep.dxf")
	_ = ingestFixture("", "住宅建筑模型 (haus.ifc)", "V1 IFC2X3 BIM模型", "haus.ifc")
	_ = ingestFixture("", "机械支架装配体 (as1_pe_203.stp)", "V1 STEP AP203装配", "as1_pe_203.stp")
	_ = ingestFixture("", "园区巡检车辆模型 (car.glb)", "V1 GLB三维资产", "car.glb")
	_ = ingestFixture("", "工业基准网格 (utah_teapot.stl)", "V1 STL网格", "utah_teapot.stl")
	_ = ingestFixture("", "AutoCAD 2018 文件头校验样本.dwg", "V1 DWG头部样本", "sample_header_ac1032.dwg")
	_ = ingestFixture("", "园区总图与弧形幕墙综合楼.pdf", "V1 1:100矢量PDF", "masterplan_site_v1.pdf")

	return nil
}
