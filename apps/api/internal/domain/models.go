package domain

import (
	"bytes"
	"strings"
)

type CoordinateSystemSpec struct {
	Kind             string     `json:"kind"` // local | projected | geographic
	CRSCode          string     `json:"crsCode,omitempty"`
	Unit             string     `json:"unit"` // mm | cm | m | inch | ft | unitless | unknown
	UnitToMeterScale float64    `json:"unitToMeterScale"`
	Calibrated       bool       `json:"calibrated"`
	Origin           [3]float64 `json:"origin"`
	UpAxis           string     `json:"upAxis"` // Y | Z
}

type DwgHeaderInspection struct {
	IsDwg               bool   `json:"isDwg"`
	VersionCode         string `json:"versionCode"`
	ReleaseName         string `json:"releaseName"`
	IsEncrypted         bool   `json:"isEncrypted"`
	DerivedDxfVersionID string `json:"derivedDxfVersionId,omitempty"`
	ConverterAvailable  bool   `json:"converterAvailable"`
	ComplianceNote      string `json:"complianceNote"`
}

type PdfPreprocessInspection struct {
	IsPdf           bool     `json:"isPdf"`
	PdfVersion      string   `json:"pdfVersion"`
	PageCount       int      `json:"pageCount"`
	IsEncrypted     bool     `json:"isEncrypted"`
	IsVectorReady   bool     `json:"isVectorReady"`
	VectorPathCount int      `json:"vectorPathCount"`
	TextCount       int      `json:"textCount"`
	ImageCount      int      `json:"imageCount"`
	DetectedLayers  []string `json:"detectedLayers"`
	PageWidthMm     float64  `json:"pageWidthMm"`
	PageHeightMm    float64  `json:"pageHeightMm"`
	DrawingScale    float64  `json:"drawingScale"`
	Note            string   `json:"note"`
}

type DwgConverterProfile struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	RepoURL         string `json:"repoUrl"`
	License         string `json:"license"`
	IsolationMode   string `json:"isolationMode"`
	CommandTemplate string `json:"commandTemplate"`
	Notes           string `json:"notes"`
}

type Project struct {
	ID            string `json:"id"`
	Code          string `json:"code"`
	Name          string `json:"name"`
	Category      string `json:"category"`
	Description   string `json:"description"`
	Status        string `json:"status"` // active | archived
	ResourceCount int    `json:"resourceCount"`
	ArtifactCount int    `json:"artifactCount"`
	Sample        bool   `json:"sample"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type Resource struct {
	ID               string            `json:"id"`
	ProjectID        string            `json:"projectId"`
	Name             string            `json:"name"`
	Kind             string            `json:"kind"` // drawing_2d | model_3d | document
	Format           string            `json:"format"`
	CurrentVersionID string            `json:"currentVersionId"`
	VersionCount     int               `json:"versionCount"`
	Versions         []ResourceVersion `json:"versions,omitempty"`
	CreatedAt        string            `json:"createdAt"`
	UpdatedAt        string            `json:"updatedAt"`
}

type ResourceVersion struct {
	ID               string                 `json:"id"`
	ResourceID       string                 `json:"resourceId"`
	ProjectID        string                 `json:"projectId"`
	VersionNo        int                    `json:"versionNo"`
	VersionLabel     string                 `json:"versionLabel"`
	FileName         string                 `json:"fileName"`
	Format           string                 `json:"format"`
	ByteSize         int64                  `json:"byteSize"`
	SHA256           string                 `json:"sha256"`
	StoragePath      string                 `json:"-"`
	DerivedDxfPath   string                 `json:"-"`
	DownloadURL      string                 `json:"downloadUrl"`
	DerivedRenderURL string                 `json:"derivedRenderUrl,omitempty"`
	CoordinateSystem CoordinateSystemSpec   `json:"coordinateSystem"`
	ParseStatus      string                   `json:"parseStatus"` // ready | converted | requires_converter | raster_pdf_unsupported | failed
	DwgHeader        *DwgHeaderInspection     `json:"dwgHeader,omitempty"`
	PdfInfo          *PdfPreprocessInspection `json:"pdfInfo,omitempty"`
	Metadata         map[string]any           `json:"metadata,omitempty"`
	CreatedAt        string                   `json:"createdAt"`
}

type SourceReference struct {
	ResourceID        string  `json:"resourceId"`
	ResourceVersionID string  `json:"resourceVersionId"`
	FileName          string  `json:"fileName,omitempty"`
	SourceKind        string  `json:"sourceKind"`
	SourceObjectID    string  `json:"sourceObjectId"`
	RawHandle         string  `json:"rawHandle,omitempty"`
	LayerOrGroup      string  `json:"layerOrGroup,omitempty"`
	RelationRole      string  `json:"relationRole"`
	DistanceM         float64 `json:"distanceM,omitempty"`
	Confidence        string  `json:"confidence"`
}

type BusinessObject struct {
	ID                string            `json:"id"`
	ProjectID         string            `json:"projectId"`
	ResourceVersionID string            `json:"resourceVersionId"`
	TemplateID        string            `json:"templateId"`
	RuleVersion       string            `json:"ruleVersion"`
	Category          string            `json:"category"` // device | space | pipe | table_row
	Code              string            `json:"code"`
	Name              string            `json:"name"`
	Layer             string            `json:"layer"`
	Level             string            `json:"level"`
	PositionLocal     map[string]float64 `json:"positionLocal,omitempty"`
	Attributes        map[string]any    `json:"attributes"`
	ReviewState       string            `json:"reviewState"` // pending | confirmed | ignored
	Issues            []string          `json:"issues"`
	ManualOverrides   map[string]any    `json:"manualOverrides,omitempty"`
	Sources           []SourceReference `json:"sources"`
	UpdatedAt         string            `json:"updatedAt"`
}

type FieldMappingSpec struct {
	Key        string `json:"key"`
	Label      string `json:"label"`
	SourceAttr string `json:"sourceAttr"`
	Required   bool   `json:"required"`
}

type ExtractionRule struct {
	ID                 string   `json:"id"`
	Version            string   `json:"version"`
	Name               string   `json:"name"`
	TargetCategory     string   `json:"targetCategory"`
	LayerPattern       string   `json:"layerPattern"`
	EntityTypes        []string `json:"entityTypes"`
	BlockPattern       string   `json:"blockPattern"`
	LabelRadiusM       float64  `json:"labelRadiusM"`
	EndpointToleranceM float64  `json:"endpointToleranceM"`
	Enabled            bool     `json:"enabled"`
}

type ExtractionTemplate struct {
	ID           string             `json:"id"`
	Code         string             `json:"code"`
	Name         string             `json:"name"`
	Industry     string             `json:"industry"`
	Description  string             `json:"description"`
	Builtin      bool               `json:"builtin"`
	Rules        []ExtractionRule   `json:"rules"`
	SchemaFields []FieldMappingSpec `json:"schemaFields"`
	UpdatedAt    string             `json:"updatedAt"`
}

type ProcessingJob struct {
	ID                string         `json:"id"`
	ProjectID         string         `json:"projectId"`
	JobType           string         `json:"jobType"`
	Name              string         `json:"name"`
	InputRefs         []string       `json:"inputRefs"`
	Parameters        map[string]any `json:"parameters"`
	Status            string         `json:"status"` // queued | running | succeeded | failed
	Progress          int            `json:"progress"`
	OutputArtifactIDs []string       `json:"outputArtifactIds"`
	Summary           string         `json:"summary"`
	ErrorMessage      string         `json:"errorMessage,omitempty"`
	CreatedAt         string         `json:"createdAt"`
	UpdatedAt         string         `json:"updatedAt"`
}

type Artifact struct {
	ID               string   `json:"id"`
	ProjectID        string   `json:"projectId"`
	JobID            string   `json:"jobId,omitempty"`
	Name             string   `json:"name"`
	ArtifactKind     string   `json:"artifactKind"`
	Format           string   `json:"format"`
	MimeType         string   `json:"mimeType"`
	ReviewScope      string   `json:"reviewScope"`
	RecordCount      int      `json:"recordCount"`
	ByteSize         int64    `json:"byteSize"`
	SHA256           string   `json:"sha256"`
	StoragePath      string   `json:"-"`
	DownloadURL      string   `json:"downloadUrl"`
	SourceVersionIDs []string `json:"sourceVersionIds"`
	RuleVersion      string   `json:"ruleVersion,omitempty"`
	CreatedAt        string   `json:"createdAt"`
}

type WorkspaceSnapshot struct {
	ID                      string         `json:"id"`
	ProjectID               string         `json:"projectId"`
	Name                    string         `json:"name"`
	ActiveWorkspace         string         `json:"activeWorkspace"`
	ActiveResourceVersionID string         `json:"activeResourceVersionId,omitempty"`
	ActiveModelVersionID    string         `json:"activeModelVersionId,omitempty"`
	ViewState               map[string]any `json:"viewState"`
	Preferences             map[string]any `json:"preferences"`
	CreatedAt               string         `json:"createdAt"`
}

type AuditRecord struct {
	ID                string         `json:"id"`
	ProjectID         string         `json:"projectId"`
	Actor             string         `json:"actor"`
	ToolName          string         `json:"toolName"`
	Effect            string         `json:"effect"`
	Status            string         `json:"status"`
	ResourceVersionID string         `json:"resourceVersionId,omitempty"`
	InputParams       map[string]any `json:"inputParams"`
	OutputSummary     string         `json:"outputSummary"`
	EvidenceIDs       []string       `json:"evidenceIds"`
	CreatedAt         string         `json:"createdAt"`
}

type SystemHealthStatus struct {
	Status                  string `json:"status"`
	Product                 string `json:"product"`
	Version                 string `json:"version"`
	Arch                    string `json:"arch"`
	OS                      string `json:"os"`
	SQLiteReady             bool   `json:"sqliteReady"`
	DataDir                 string `json:"dataDir"`
	DwgConverterConfigured  bool   `json:"dwgConverterConfigured"`
	DwgConverterBinaryFound bool   `json:"dwgConverterBinaryFound"`
	PdfVectorParserReady    bool   `json:"pdfVectorParserReady"`
	AiRouterMode            string `json:"aiRouterMode"`
	AiLlmConfigured         bool   `json:"aiLlmConfigured"`
	AiNetworkScope          string `json:"aiNetworkScope"`
	ProjectCount            int    `json:"projectCount"`
	ResourceCount           int    `json:"resourceCount"`
	ArtifactCount           int    `json:"artifactCount"`
	UptimeSeconds           int64  `json:"uptimeSeconds"`
}

type AiRouterConfig struct {
	Mode            string  `json:"mode"`           // deterministic_only | hybrid_auto | llm_strict
	NetworkScope    string  `json:"networkScope"`   // intranet | external
	ProviderPreset  string  `json:"providerPreset"` // ollama_local | vllm_intranet | deepseek | qwen_dashscope | openai | custom_openai
	BaseURL         string  `json:"baseUrl"`
	Model           string  `json:"model"`
	APIKey          string  `json:"apiKey,omitempty"`
	APIKeyMasked    string  `json:"apiKeyMasked,omitempty"`
	HasAPIKey       bool    `json:"hasApiKey"`
	Temperature     float64 `json:"temperature"`
	TimeoutSec      int     `json:"timeoutSec"`
	MinQualityScore int     `json:"minQualityScore"`
}

type AiConnectionProbeResult struct {
	Reachable        bool   `json:"reachable"`
	NetworkScope     string `json:"networkScope"`
	LatencyMs        int64  `json:"latencyMs"`
	StructuredJsonOk bool   `json:"structuredJsonOk"`
	ModelEcho        string `json:"modelEcho"`
	Message          string `json:"message"`
}

type AiDrawingLayerBrief struct {
	Name        string `json:"name"`
	EntityCount int    `json:"entityCount"`
	Role        string `json:"role"`
}

type AiDrawingBlockBrief struct {
	Name  string   `json:"name"`
	Count int      `json:"count"`
	Tags  []string `json:"tags"`
}

type AiDrawingContextDigest struct {
	ResourceVersionID string                `json:"resourceVersionId"`
	FileName          string                `json:"fileName"`
	FileType          string                `json:"fileType"`
	Unit              string                `json:"unit"`
	Calibrated        bool                  `json:"calibrated"`
	SpanMeters        [2]float64            `json:"spanMeters"`
	EntityCount       int                   `json:"entityCount"`
	Layers            []AiDrawingLayerBrief `json:"layers"`
	Blocks            []AiDrawingBlockBrief `json:"blocks"`
	SampleTexts       []string              `json:"sampleTexts"`
	HasMultiVersions  bool                  `json:"hasMultiVersions"`
}

type AiQualityGateItem struct {
	Gate   string `json:"gate"`   // schema | grounding | unit_bounds | geometry_closure | dry_run
	Label  string `json:"label"`
	Status string `json:"status"` // pass | auto_fixed | warn | fail
	Detail string `json:"detail"`
}

type AiPlanResponse struct {
	Source               string              `json:"source"`       // llm_grounded | deterministic_fallback | deterministic_local
	NetworkScope         string              `json:"networkScope"` // offline | intranet | external
	ModelUsed            string              `json:"modelUsed"`
	LatencyMs            int64               `json:"latencyMs"`
	IntentSummary        string              `json:"intentSummary"`
	ReasoningNote        string              `json:"reasoningNote"`
	ToolName             string              `json:"toolName"`
	Effect               string              `json:"effect"` // readonly | write_derived | export_file
	RequiresConfirmation bool                `json:"requiresConfirmation"`
	ValidatedParams      map[string]any      `json:"validatedParams"`
	QualityScore         int                 `json:"qualityScore"`
	QualityPassed        bool                `json:"qualityPassed"`
	QualityGates         []AiQualityGateItem `json:"qualityGates"`
	FallbackReason       string              `json:"fallbackReason,omitempty"`
}

func ClassifyResourceKind(format string) string {
	switch strings.ToUpper(format) {
	case "DXF", "DWG", "PDF":
		return "drawing_2d"
	case "IFC", "STEP", "STP", "IGES", "IGS", "BREP", "BRP", "GLB", "GLTF", "OBJ", "STL", "PLY", "FBX", "3DM", "3DS", "OFF", "BIM":
		return "model_3d"
	default:
		return "document"
	}
}

func DefaultCoordinateSpecForFile(format string, headerSample []byte) CoordinateSystemSpec {
	upper := strings.ToUpper(format)
	switch upper {
	case "DXF":
		unit, scale, cal := detectDxfInsUnits(headerSample)
		return CoordinateSystemSpec{
			Kind:             "local",
			Unit:             unit,
			UnitToMeterScale: scale,
			Calibrated:       cal,
			Origin:           [3]float64{0, 0, 0},
			UpAxis:           "Z",
		}
	case "STEP", "STP", "IGES", "IGS":
		return CoordinateSystemSpec{
			Kind:             "local",
			Unit:             "mm",
			UnitToMeterScale: 0.001,
			Calibrated:       true,
			Origin:           [3]float64{0, 0, 0},
			UpAxis:           "Y",
		}
	case "IFC", "GLB", "GLTF":
		return CoordinateSystemSpec{
			Kind:             "local",
			Unit:             "m",
			UnitToMeterScale: 1.0,
			Calibrated:       true,
			Origin:           [3]float64{0, 0, 0},
			UpAxis:           "Y",
		}
	default:
		return CoordinateSystemSpec{
			Kind:             "local",
			Unit:             "unknown",
			UnitToMeterScale: 1.0,
			Calibrated:       false,
			Origin:           [3]float64{0, 0, 0},
			UpAxis:           "Z",
		}
	}
}

func detectDxfInsUnits(sample []byte) (string, float64, bool) {
	lines := strings.Split(strings.ReplaceAll(string(sample), "\r\n", "\n"), "\n")
	for i := 0; i+2 < len(lines); i++ {
		if strings.TrimSpace(lines[i]) == "$INSUNITS" && strings.TrimSpace(lines[i+1]) == "70" {
			code := strings.TrimSpace(lines[i+2])
			switch code {
			case "1":
				return "inch", 0.0254, true
			case "2":
				return "ft", 0.3048, true
			case "4":
				return "mm", 0.001, true
			case "5":
				return "cm", 0.01, true
			case "6":
				return "m", 1.0, true
			default:
				return "unitless", 0.001, false
			}
		}
	}
	return "unitless", 0.001, false
}

// InspectDwgHeader performs clean-room inspection of the 6-byte AutoCAD DWG version magic.
func InspectDwgHeader(sample []byte, converterAvailable bool) *DwgHeaderInspection {
	if len(sample) < 6 {
		return &DwgHeaderInspection{
			IsDwg:              false,
			VersionCode:        "INVALID",
			ReleaseName:        "无效 DWG 文件（字节不足）",
			ConverterAvailable: converterAvailable,
			ComplianceNote:     "文件长度小于 DWG 最小文件头长度。",
		}
	}
	magic := string(bytes.TrimSpace(sample[:6]))
	versions := map[string]string{
		"AC1009": "AutoCAD R11 / R12",
		"AC1012": "AutoCAD R13",
		"AC1014": "AutoCAD R14",
		"AC1015": "AutoCAD 2000 / 2000i / 2002",
		"AC1018": "AutoCAD 2004 / 2005 / 2006",
		"AC1021": "AutoCAD 2007 / 2008 / 2009",
		"AC1024": "AutoCAD 2010 / 2011 / 2012",
		"AC1027": "AutoCAD 2013 / 2014 / 2015 / 2016 / 2017",
		"AC1032": "AutoCAD 2018 / 2019 / 2020 / 2021 / 2024+",
	}
	if strings.HasPrefix(magic, "AC10") {
		rel, ok := versions[magic]
		if !ok {
			rel = "AutoCAD DWG (" + magic + ")"
		}
		note := "已识别真实 DWG 版本头并完成不可变入库。本仓库采用 Apache-2.0 宽松开源许可证，为避免开源 LibreDWG (GPL-3.0) 强传染风险，默认未内置 GPL DWG WASM；可通过环境变量 CAD_DWG_CONVERTER_CMD 配置进程隔离免费转换器或上传配套 DXF 直接渲染。"
		if converterAvailable {
			note = "已通过进程隔离外部转换器生成派生 DXF 供前端真实引擎渲染，原始 DWG 文件保持只读不可变。"
		}
		return &DwgHeaderInspection{
			IsDwg:              true,
			VersionCode:        magic,
			ReleaseName:        rel,
			ConverterAvailable: converterAvailable,
			ComplianceNote:     note,
		}
	}
	return &DwgHeaderInspection{
		IsDwg:              false,
		VersionCode:        "NON_DWG",
		ReleaseName:        "非标准 DWG AC10xx 签名",
		ConverterAvailable: converterAvailable,
		ComplianceNote:     "文件头部不是标准 AutoCAD DWG 二进制签名。",
	}
}
