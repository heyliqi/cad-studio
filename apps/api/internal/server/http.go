package server

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/heyliqi/cad-studio/apps/api/internal/converter"
	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
	"github.com/heyliqi/cad-studio/apps/api/internal/store"
)

type Server struct {
	store     *store.Store
	dwgBridge *converter.DwgBridge
	webDir    string
	startedAt time.Time
	mux       *http.ServeMux
}

func NewServer(st *store.Store, dwgBridge *converter.DwgBridge, webDir string) *Server {
	_ = mime.AddExtensionType(".wasm", "application/wasm")
	_ = mime.AddExtensionType(".dxf", "application/dxf")
	_ = mime.AddExtensionType(".ifc", "application/x-step")
	_ = mime.AddExtensionType(".stp", "application/step")
	_ = mime.AddExtensionType(".step", "application/step")
	_ = mime.AddExtensionType(".glb", "model/gltf-binary")

	s := &Server{
		store:     st,
		dwgBridge: dwgBridge,
		webDir:    webDir,
		startedAt: time.Now(),
		mux:       http.NewServeMux(),
	}
	s.registerRoutes()
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Security & CORS headers for local dev / Vite proxy
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.HasPrefix(r.URL.Path, "/api/") {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}
	s.mux.ServeHTTP(w, r)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /api/v1/health", s.handleHealth)

	// Projects
	s.mux.HandleFunc("GET /api/v1/projects", s.handleListProjects)
	s.mux.HandleFunc("POST /api/v1/projects", s.handleCreateProject)
	s.mux.HandleFunc("PATCH /api/v1/projects/{projectId}", s.handleUpdateProject)

	// Resources & Immutable Versions
	s.mux.HandleFunc("GET /api/v1/projects/{projectId}/resources", s.handleListResources)
	s.mux.HandleFunc("POST /api/v1/projects/{projectId}/resources/upload", s.handleUploadResource)
	s.mux.HandleFunc("POST /api/v1/resources/{resourceId}/activate/{versionId}", s.handleActivateVersion)
	s.mux.HandleFunc("GET /api/v1/versions/{versionId}", s.handleGetVersion)
	s.mux.HandleFunc("GET /api/v1/versions/{versionId}/content", s.handleStreamVersion(false))
	s.mux.HandleFunc("GET /api/v1/versions/{versionId}/render-content", s.handleStreamVersion(true))

	// Business Objects (derived & human-reviewed extraction results)
	s.mux.HandleFunc("GET /api/v1/versions/{versionId}/business-objects", s.handleListBusinessObjects)
	s.mux.HandleFunc("PUT /api/v1/versions/{versionId}/business-objects", s.handleSaveBusinessObjects)

	// Artifacts & Jobs
	s.mux.HandleFunc("GET /api/v1/projects/{projectId}/artifacts", s.handleListArtifacts)
	s.mux.HandleFunc("POST /api/v1/projects/{projectId}/artifacts", s.handleCreateArtifact)
	s.mux.HandleFunc("GET /api/v1/artifacts/{artifactId}/download", s.handleDownloadArtifact)
	s.mux.HandleFunc("GET /api/v1/projects/{projectId}/jobs", s.handleListJobs)
	s.mux.HandleFunc("POST /api/v1/projects/{projectId}/jobs", s.handleCreateJob)

	// Templates, Snapshots, Settings, Audits
	s.mux.HandleFunc("GET /api/v1/templates", s.handleListTemplates)
	s.mux.HandleFunc("POST /api/v1/templates", s.handleUpsertTemplate)
	s.mux.HandleFunc("GET /api/v1/projects/{projectId}/snapshots", s.handleListSnapshots)
	s.mux.HandleFunc("POST /api/v1/projects/{projectId}/snapshots", s.handleCreateSnapshot)
	s.mux.HandleFunc("DELETE /api/v1/snapshots/{snapshotId}", s.handleDeleteSnapshot)
	s.mux.HandleFunc("GET /api/v1/settings", s.handleGetSettings)
	s.mux.HandleFunc("PUT /api/v1/settings", s.handlePutSettings)
	s.mux.HandleFunc("GET /api/v1/projects/{projectId}/audits", s.handleListAudits)
	s.mux.HandleFunc("POST /api/v1/projects/{projectId}/audits", s.handleAppendAudit)

	// Backup & Restore
	s.mux.HandleFunc("GET /api/v1/backup/export", s.handleExportCatalogBackup)
	s.mux.HandleFunc("POST /api/v1/backup/restore", s.handleRestoreCatalogBackup)
	s.mux.HandleFunc("GET /api/v1/backup/archive.zip", s.handleExportFullZip)

	// Deterministic MCP Tool Catalog & Audited Read-Only Execution
	s.mux.HandleFunc("GET /api/v1/mcp/tools", s.handleMCPTools)
	s.mux.HandleFunc("POST /api/v1/mcp/call", s.handleMCPCall)

	// Static SPA & offline WASM / Font hosting
	s.mux.HandleFunc("/", s.handleStaticSPA)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	sqliteOK := s.store.Ping() == nil
	pCount, rCount, aCount := s.store.Counts()
	writeJSON(w, http.StatusOK, domain.SystemHealthStatus{
		Status:                 "ok",
		Product:                "CAD Studio",
		Version:                "0.2.0",
		Arch:                   runtime.GOARCH,
		OS:                     runtime.GOOS,
		SQLiteReady:            sqliteOK,
		DataDir:                s.store.DataDir(),
		DwgConverterConfigured: s.dwgBridge != nil && s.dwgBridge.IsConfigured(),
		ProjectCount:           pCount,
		ResourceCount:          rCount,
		ArtifactCount:          aCount,
		UptimeSeconds:          int64(time.Since(s.startedAt).Seconds()),
	})
}

func (s *Server) handleListProjects(w http.ResponseWriter, _ *http.Request) {
	list, err := s.store.ListProjects()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"projects": list})
}

func (s *Server) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code        string `json:"code"`
		Name        string `json:"name"`
		Category    string `json:"category"`
		Description string `json:"description"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "JSON 请求格式错误")
		return
	}
	p, err := s.store.CreateProject("", req.Code, req.Name, req.Category, req.Description, false)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("projectId")
	var req struct {
		Name        string `json:"name"`
		Category    string `json:"category"`
		Description string `json:"description"`
		Status      string `json:"status"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "JSON 请求格式错误")
		return
	}
	p, err := s.store.UpdateProject(id, req.Name, req.Category, req.Description, req.Status)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) handleListResources(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListResources(r.PathValue("projectId"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"resources": list})
}

func (s *Server) handleUploadResource(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("projectId")
	r.Body = http.MaxBytesReader(w, r.Body, 260*1024*1024)
	if err := r.ParseMultipartForm(32 * 1024 * 1024); err != nil {
		writeErr(w, http.StatusBadRequest, "无法解析上传表单或文件超出大小上限: "+err.Error())
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "缺少 file 文件字段")
		return
	}
	defer file.Close()

	resourceID := strings.TrimSpace(r.FormValue("resourceId"))
	displayName := strings.TrimSpace(r.FormValue("name"))
	versionLabel := strings.TrimSpace(r.FormValue("versionLabel"))

	res, ver, err := s.store.IngestResourceVersion(r.Context(), projectID, resourceID, displayName, versionLabel, header.Filename, file)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"resource": res,
		"version":  ver,
	})
}

func (s *Server) handleActivateVersion(w http.ResponseWriter, r *http.Request) {
	res, err := s.store.ActivateVersion(r.PathValue("resourceId"), r.PathValue("versionId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleGetVersion(w http.ResponseWriter, r *http.Request) {
	ver, err := s.store.GetVersion(r.PathValue("versionId"))
	if err != nil || ver == nil {
		writeErr(w, http.StatusNotFound, "文件版本不存在")
		return
	}
	writeJSON(w, http.StatusOK, ver)
}

func (s *Server) handleStreamVersion(preferDerived bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ver, err := s.store.GetVersion(r.PathValue("versionId"))
		if err != nil || ver == nil {
			writeErr(w, http.StatusNotFound, "文件版本不存在")
			return
		}
		absPath := s.store.ResolveVersionFilePath(ver, preferDerived)
		f, openErr := os.Open(absPath)
		if openErr != nil {
			writeErr(w, http.StatusNotFound, "底层存储文件缺失")
			return
		}
		defer f.Close()
		info, statErr := f.Stat()
		if statErr != nil {
			writeErr(w, http.StatusInternalServerError, statErr.Error())
			return
		}
		downloadName := ver.FileName
		if preferDerived && ver.DerivedDxfPath != "" {
			downloadName = strings.TrimSuffix(ver.FileName, filepath.Ext(ver.FileName)) + ".derived.dxf"
		}
		w.Header().Set("Content-Disposition", fmt.Sprintf("inline; filename=%q", downloadName))
		w.Header().Set("X-Immutable-SHA256", ver.SHA256)
		http.ServeContent(w, r, downloadName, info.ModTime(), f)
	}
}

func (s *Server) handleListBusinessObjects(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListBusinessObjects(r.PathValue("versionId"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"objects": list})
}

func (s *Server) handleSaveBusinessObjects(w http.ResponseWriter, r *http.Request) {
	versionID := r.PathValue("versionId")
	var req struct {
		Category string                  `json:"category"`
		Objects  []domain.BusinessObject `json:"objects"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON 请求")
		return
	}
	if err := s.store.SaveBusinessObjects(versionID, req.Category, req.Objects); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	list, _ := s.store.ListBusinessObjects(versionID)
	writeJSON(w, http.StatusOK, map[string]any{"objects": list})
}

func (s *Server) handleListArtifacts(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListArtifacts(r.PathValue("projectId"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"artifacts": list})
}

func (s *Server) handleCreateArtifact(w http.ResponseWriter, r *http.Request) {
	projectID := r.PathValue("projectId")
	var req struct {
		JobID            string   `json:"jobId"`
		Name             string   `json:"name"`
		ArtifactKind     string   `json:"artifactKind"`
		Format           string   `json:"format"`
		MimeType         string   `json:"mimeType"`
		ReviewScope      string   `json:"reviewScope"`
		RecordCount      int      `json:"recordCount"`
		SourceVersionIDs []string `json:"sourceVersionIds"`
		RuleVersion      string   `json:"ruleVersion"`
		ContentText      string   `json:"contentText"`
		ContentBase64    string   `json:"contentBase64"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 120*1024*1024)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON 请求: "+err.Error())
		return
	}
	var payload []byte
	if req.ContentBase64 != "" {
		dec, err := base64.StdEncoding.DecodeString(req.ContentBase64)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "无效的 base64 成果内容")
			return
		}
		payload = dec
	} else {
		payload = []byte(req.ContentText)
	}
	if len(payload) == 0 {
		writeErr(w, http.StatusBadRequest, "成果内容不能为空")
		return
	}
	if req.MimeType == "" {
		req.MimeType = "application/octet-stream"
	}
	if req.ReviewScope == "" {
		req.ReviewScope = "raw"
	}
	art, err := s.store.CreateArtifact(projectID, req.JobID, req.Name, req.ArtifactKind, req.Format, req.MimeType, req.ReviewScope, req.RuleVersion, req.RecordCount, req.SourceVersionIDs, payload)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, art)
}

func (s *Server) handleDownloadArtifact(w http.ResponseWriter, r *http.Request) {
	art, err := s.store.GetArtifact(r.PathValue("artifactId"))
	if err != nil || art == nil {
		writeErr(w, http.StatusNotFound, "成果不存在")
		return
	}
	absPath := s.store.ResolveArtifactFilePath(art)
	f, openErr := os.Open(absPath)
	if openErr != nil {
		writeErr(w, http.StatusNotFound, "成果存储文件不存在")
		return
	}
	defer f.Close()
	info, statErr := f.Stat()
	if statErr != nil {
		writeErr(w, http.StatusInternalServerError, statErr.Error())
		return
	}
	w.Header().Set("Content-Type", art.MimeType)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", art.Name))
	w.Header().Set("X-Artifact-SHA256", art.SHA256)
	http.ServeContent(w, r, art.Name, info.ModTime(), f)
}

func (s *Server) handleListJobs(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListJobs(r.PathValue("projectId"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": list})
}

func (s *Server) handleCreateJob(w http.ResponseWriter, r *http.Request) {
	var job domain.ProcessingJob
	if err := json.NewDecoder(r.Body).Decode(&job); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON")
		return
	}
	job.ProjectID = r.PathValue("projectId")
	created, err := s.store.CreateJob(job)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) handleListTemplates(w http.ResponseWriter, _ *http.Request) {
	list, err := s.store.ListTemplates()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"templates": list})
}

func (s *Server) handleUpsertTemplate(w http.ResponseWriter, r *http.Request) {
	var tpl domain.ExtractionTemplate
	if err := json.NewDecoder(r.Body).Decode(&tpl); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON")
		return
	}
	saved, err := s.store.UpsertTemplate(tpl)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleListSnapshots(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListSnapshots(r.PathValue("projectId"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": list})
}

func (s *Server) handleCreateSnapshot(w http.ResponseWriter, r *http.Request) {
	var snap domain.WorkspaceSnapshot
	if err := json.NewDecoder(r.Body).Decode(&snap); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON")
		return
	}
	snap.ProjectID = r.PathValue("projectId")
	saved, err := s.store.CreateSnapshot(snap)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (s *Server) handleDeleteSnapshot(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteSnapshot(r.PathValue("snapshotId")); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (s *Server) handleGetSettings(w http.ResponseWriter, _ *http.Request) {
	val, err := s.store.GetSettings()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, val)
}

func (s *Server) handlePutSettings(w http.ResponseWriter, r *http.Request) {
	var req map[string]any
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON")
		return
	}
	if err := s.store.PutSettings(req); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	val, _ := s.store.GetSettings()
	writeJSON(w, http.StatusOK, val)
}

func (s *Server) handleListAudits(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListAudits(r.PathValue("projectId"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"audits": list})
}

func (s *Server) handleAppendAudit(w http.ResponseWriter, r *http.Request) {
	var rec domain.AuditRecord
	if err := json.NewDecoder(r.Body).Decode(&rec); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON")
		return
	}
	rec.ProjectID = r.PathValue("projectId")
	saved, err := s.store.AppendAudit(rec)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (s *Server) handleExportCatalogBackup(w http.ResponseWriter, _ *http.Request) {
	bundle, err := s.store.ExportCatalogBackup()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="cad_studio_catalog_backup.json"`)
	writeJSON(w, http.StatusOK, bundle)
}

func (s *Server) handleRestoreCatalogBackup(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16*1024*1024)
	var bundle store.CatalogBackupBundle
	if err := json.NewDecoder(r.Body).Decode(&bundle); err != nil {
		writeErr(w, http.StatusBadRequest, "备份 JSON 解析失败: "+err.Error())
		return
	}
	if err := s.store.ImportCatalogBackup(&bundle); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"restored": true, "projectCount": len(bundle.Projects)})
}

func (s *Server) handleExportFullZip(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="cad_studio_full_archive.zip"`)
	if err := s.store.ExportFullArchiveZip(w); err != nil {
		// Headers may already be flushed if streaming started
		return
	}
}

func (s *Server) handleMCPTools(w http.ResponseWriter, _ *http.Request) {
	tools := []map[string]any{
		{
			"name":                 "list_projects",
			"description":          "列出当前 CAD Studio 实例中的全部工程目录与资源统计（只读确定性查询）",
			"effect":               "readonly",
			"requiresConfirmation": false,
			"inputSchema":          map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			"name":                 "list_project_resources",
			"description":          "列出指定工程下的全部图纸与三维模型资源及不可变版本哈希（只读确定性查询）",
			"effect":               "readonly",
			"requiresConfirmation": false,
			"inputSchema": map[string]any{
				"type":       "object",
				"required":   []string{"projectId"},
				"properties": map[string]any{"projectId": map[string]any{"type": "string"}},
			},
		},
		{
			"name":                 "query_persisted_ledger",
			"description":          "读取指定文件版本已持久化的提取业务对象及校核状态（只读确定性查询）",
			"effect":               "readonly",
			"requiresConfirmation": false,
			"inputSchema": map[string]any{
				"type":       "object",
				"required":   []string{"versionId"},
				"properties": map[string]any{"versionId": map[string]any{"type": "string"}},
			},
		},
		{
			"name":                 "list_project_artifacts",
			"description":          "列出指定工程已归档的结构化数据与三维成果清单（只读确定性查询）",
			"effect":               "readonly",
			"requiresConfirmation": false,
			"inputSchema": map[string]any{
				"type":       "object",
				"required":   []string{"projectId"},
				"properties": map[string]any{"projectId": map[string]any{"type": "string"}},
			},
		},
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"protocol":  "cad-studio-mcp-http/v1",
		"transport": "http-json",
		"tools":     tools,
	})
}

func (s *Server) handleMCPCall(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProjectID string         `json:"projectId"`
		ToolName  string         `json:"tool"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "无效 JSON")
		return
	}
	projectID := req.ProjectID
	if projectID == "" {
		if pid, ok := req.Arguments["projectId"].(string); ok {
			projectID = pid
		}
	}
	var result any
	var summary string
	var err error

	switch req.ToolName {
	case "list_projects":
		list, e := s.store.ListProjects()
		err = e
		result = list
		summary = fmt.Sprintf("查询到 %d 个工程目录", len(list))
	case "list_project_resources":
		pid, _ := req.Arguments["projectId"].(string)
		if pid == "" {
			pid = projectID
		}
		list, e := s.store.ListResources(pid)
		err = e
		result = list
		summary = fmt.Sprintf("查询到工程 %s 下 %d 项资源", pid, len(list))
	case "query_persisted_ledger":
		vid, _ := req.Arguments["versionId"].(string)
		list, e := s.store.ListBusinessObjects(vid)
		err = e
		result = list
		summary = fmt.Sprintf("查询到版本 %s 下 %d 条持久化业务对象", vid, len(list))
	case "list_project_artifacts":
		pid, _ := req.Arguments["projectId"].(string)
		if pid == "" {
			pid = projectID
		}
		list, e := s.store.ListArtifacts(pid)
		err = e
		result = list
		summary = fmt.Sprintf("查询到工程 %s 下 %d 份成果文件", pid, len(list))
	default:
		writeErr(w, http.StatusBadRequest, "未授权或不存在的 MCP 工具（写操作禁止通过无人值守接口绕过人工确认）: "+req.ToolName)
		return
	}

	if err != nil {
		_, _ = s.store.AppendAudit(domain.AuditRecord{
			ProjectID:     projectID,
			Actor:         "mcp_client",
			ToolName:      req.ToolName,
			Effect:        "readonly",
			Status:        "failed",
			InputParams:   req.Arguments,
			OutputSummary: err.Error(),
		})
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	audit, _ := s.store.AppendAudit(domain.AuditRecord{
		ProjectID:     projectID,
		Actor:         "mcp_client",
		ToolName:      req.ToolName,
		Effect:        "readonly",
		Status:        "confirmed_executed",
		InputParams:   req.Arguments,
		OutputSummary: summary,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"tool":    req.ToolName,
		"summary": summary,
		"auditId": audit.ID,
		"result":  result,
	})
}

func (s *Server) handleStaticSPA(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeErr(w, http.StatusNotFound, "API 路由不存在")
		return
	}
	if s.webDir == "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"service": "CAD Studio API",
			"status":  "running",
			"note":    "前端静态目录未配置，请通过 Vite 开发服务器或生产构建容器访问。",
		})
		return
	}
	cleanRel := filepath.Clean(strings.TrimPrefix(r.URL.Path, "/"))
	if strings.Contains(cleanRel, "..") {
		http.Error(w, "Invalid path", http.StatusBadRequest)
		return
	}
	full := filepath.Join(s.webDir, cleanRel)
	if info, err := os.Stat(full); err == nil && !info.IsDir() {
		http.ServeFile(w, r, full)
		return
	}
	indexFile := filepath.Join(s.webDir, "index.html")
	if _, err := os.Stat(indexFile); err == nil {
		f, openErr := os.Open(indexFile)
		if openErr == nil {
			defer f.Close()
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.Copy(w, f)
			return
		}
	}
	http.NotFound(w, r)
}
