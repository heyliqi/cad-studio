package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/heyliqi/cad-studio/apps/api/internal/ai"
	"github.com/heyliqi/cad-studio/apps/api/internal/converter"
	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
	_ "modernc.org/sqlite"
)

var unsafeFilenameRe = regexp.MustCompile(`[^a-zA-Z0-9._\-\p{Han}]+`)

type Store struct {
	db        *sql.DB
	dataDir   string
	dwgBridge *converter.DwgBridge
}

func NewSQLiteStore(dataDir string, dwgBridge *converter.DwgBridge) (*Store, error) {
	for _, sub := range []string{"blobs", "derived", "artifacts", "backups"} {
		if err := os.MkdirAll(filepath.Join(dataDir, sub), 0o755); err != nil {
			return nil, fmt.Errorf("create data subdir %s: %w", sub, err)
		}
	}
	dbPath := filepath.Join(dataDir, "cad_studio.db")
	dsn := fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)", dbPath)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)
	s := &Store{
		db:        db,
		dataDir:   dataDir,
		dwgBridge: dwgBridge,
	}
	if err := s.initSchema(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) DataDir() string {
	return s.dataDir
}

func (s *Store) Ping() error {
	return s.db.Ping()
}

func nowISO() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func shortID(prefix string) string {
	raw := strings.ReplaceAll(uuid.NewString(), "-", "")
	return prefix + "-" + strings.ToUpper(raw[:10])
}

func sanitizeFilename(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == "/" {
		return "unnamed.bin"
	}
	cleaned := unsafeFilenameRe.ReplaceAllString(base, "_")
	if len(cleaned) > 180 {
		cleaned = cleaned[len(cleaned)-180:]
	}
	return cleaned
}

func (s *Store) initSchema() error {
	schema := `
CREATE TABLE IF NOT EXISTS projects (
	id TEXT PRIMARY KEY,
	code TEXT NOT NULL UNIQUE,
	name TEXT NOT NULL,
	category TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'active',
	sample INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resources (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	format TEXT NOT NULL,
	current_version_id TEXT NOT NULL DEFAULT '',
	version_count INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resource_versions (
	id TEXT PRIMARY KEY,
	resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	version_no INTEGER NOT NULL,
	version_label TEXT NOT NULL,
	file_name TEXT NOT NULL,
	format TEXT NOT NULL,
	byte_size INTEGER NOT NULL,
	sha256 TEXT NOT NULL,
	storage_path TEXT NOT NULL,
	derived_dxf_path TEXT NOT NULL DEFAULT '',
	coord_json TEXT NOT NULL,
	parse_status TEXT NOT NULL,
	dwg_header_json TEXT NOT NULL DEFAULT '',
	pdf_info_json TEXT NOT NULL DEFAULT '',
	metadata_json TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS extraction_templates (
	id TEXT PRIMARY KEY,
	code TEXT NOT NULL,
	name TEXT NOT NULL,
	industry TEXT NOT NULL,
	description TEXT NOT NULL,
	builtin INTEGER NOT NULL DEFAULT 0,
	rules_json TEXT NOT NULL,
	schema_fields_json TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS business_objects (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	resource_version_id TEXT NOT NULL REFERENCES resource_versions(id) ON DELETE CASCADE,
	template_id TEXT NOT NULL,
	rule_version TEXT NOT NULL,
	category TEXT NOT NULL,
	code TEXT NOT NULL,
	name TEXT NOT NULL,
	layer TEXT NOT NULL,
	level TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	review_state TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS processing_jobs (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	job_type TEXT NOT NULL,
	name TEXT NOT NULL,
	input_refs_json TEXT NOT NULL,
	params_json TEXT NOT NULL,
	status TEXT NOT NULL,
	progress INTEGER NOT NULL,
	output_artifact_ids_json TEXT NOT NULL,
	summary TEXT NOT NULL,
	error_message TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	job_id TEXT NOT NULL DEFAULT '',
	name TEXT NOT NULL,
	artifact_kind TEXT NOT NULL,
	format TEXT NOT NULL,
	mime_type TEXT NOT NULL,
	review_scope TEXT NOT NULL,
	record_count INTEGER NOT NULL,
	byte_size INTEGER NOT NULL,
	sha256 TEXT NOT NULL,
	storage_path TEXT NOT NULL,
	source_version_ids_json TEXT NOT NULL,
	rule_version TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_snapshots (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	active_workspace TEXT NOT NULL,
	active_resource_version_id TEXT NOT NULL DEFAULT '',
	active_model_version_id TEXT NOT NULL DEFAULT '',
	view_state_json TEXT NOT NULL,
	preferences_json TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
	key TEXT PRIMARY KEY,
	value_json TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_records (
	id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL,
	actor TEXT NOT NULL,
	tool_name TEXT NOT NULL,
	effect TEXT NOT NULL,
	status TEXT NOT NULL,
	resource_version_id TEXT NOT NULL DEFAULT '',
	input_json TEXT NOT NULL,
	output_summary TEXT NOT NULL,
	evidence_ids_json TEXT NOT NULL,
	created_at TEXT NOT NULL
);
`
	if _, err := s.db.Exec(schema); err != nil {
		return err
	}
	// Idempotent online migration for existing persistent SQLite volumes (/data/cad_studio.db)
	_, _ = s.db.Exec(`ALTER TABLE resource_versions ADD COLUMN pdf_info_json TEXT NOT NULL DEFAULT ''`)
	return nil
}

func (s *Store) Counts() (projects, resources, artifacts int) {
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM projects`).Scan(&projects)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM resources`).Scan(&resources)
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM artifacts`).Scan(&artifacts)
	return
}

// --- Projects ---

func (s *Store) ListProjects() ([]domain.Project, error) {
	rows, err := s.db.Query(`
		SELECT p.id, p.code, p.name, p.category, p.description, p.status, p.sample, p.created_at, p.updated_at,
		       (SELECT COUNT(*) FROM resources r WHERE r.project_id = p.id),
		       (SELECT COUNT(*) FROM artifacts a WHERE a.project_id = p.id)
		FROM projects p
		ORDER BY p.sample DESC, p.updated_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Project{}
	for rows.Next() {
		var p domain.Project
		var sampleInt int
		if err := rows.Scan(&p.ID, &p.Code, &p.Name, &p.Category, &p.Description, &p.Status, &sampleInt, &p.CreatedAt, &p.UpdatedAt, &p.ResourceCount, &p.ArtifactCount); err != nil {
			return nil, err
		}
		p.Sample = sampleInt != 0
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) GetProject(id string) (*domain.Project, error) {
	var p domain.Project
	var sampleInt int
	err := s.db.QueryRow(`
		SELECT p.id, p.code, p.name, p.category, p.description, p.status, p.sample, p.created_at, p.updated_at,
		       (SELECT COUNT(*) FROM resources r WHERE r.project_id = p.id),
		       (SELECT COUNT(*) FROM artifacts a WHERE a.project_id = p.id)
		FROM projects p WHERE p.id = ?
	`, id).Scan(&p.ID, &p.Code, &p.Name, &p.Category, &p.Description, &p.Status, &sampleInt, &p.CreatedAt, &p.UpdatedAt, &p.ResourceCount, &p.ArtifactCount)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	p.Sample = sampleInt != 0
	return &p, nil
}

func (s *Store) CreateProject(id, code, name, category, description string, sample bool) (*domain.Project, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, fmt.Errorf("工程名称不能为空")
	}
	if id == "" {
		id = shortID("PRJ")
	}
	if code == "" {
		code = id
	}
	if category == "" {
		category = "通用工程"
	}
	now := nowISO()
	sampleInt := 0
	if sample {
		sampleInt = 1
	}
	_, err := s.db.Exec(`
		INSERT INTO projects (id, code, name, category, description, status, sample, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)
	`, id, code, name, category, description, sampleInt, now, now)
	if err != nil {
		return nil, err
	}
	return s.GetProject(id)
}

func (s *Store) UpdateProject(id, name, category, description, status string) (*domain.Project, error) {
	cur, err := s.GetProject(id)
	if err != nil || cur == nil {
		return nil, fmt.Errorf("工程不存在")
	}
	if strings.TrimSpace(name) != "" {
		cur.Name = strings.TrimSpace(name)
	}
	if strings.TrimSpace(category) != "" {
		cur.Category = strings.TrimSpace(category)
	}
	if description != "" {
		cur.Description = description
	}
	if status == "active" || status == "archived" {
		if cur.Sample && status == "archived" {
			return nil, fmt.Errorf("内置示例工程不支持归档锁定")
		}
		cur.Status = status
	}
	now := nowISO()
	_, err = s.db.Exec(`
		UPDATE projects SET name = ?, category = ?, description = ?, status = ?, updated_at = ? WHERE id = ?
	`, cur.Name, cur.Category, cur.Description, cur.Status, now, id)
	if err != nil {
		return nil, err
	}
	return s.GetProject(id)
}

// --- Resources & Immutable Versions ---

func (s *Store) IngestResourceVersion(ctx context.Context, projectID, existingResourceID, displayName, versionLabel, origFilename string, reader io.Reader) (*domain.Resource, *domain.ResourceVersion, error) {
	return s.IngestResourceVersionWithScale(ctx, projectID, existingResourceID, displayName, versionLabel, origFilename, reader, 100.0)
}

func (s *Store) IngestResourceVersionWithScale(ctx context.Context, projectID, existingResourceID, displayName, versionLabel, origFilename string, reader io.Reader, pdfScale float64) (*domain.Resource, *domain.ResourceVersion, error) {
	proj, err := s.GetProject(projectID)
	if err != nil || proj == nil {
		return nil, nil, fmt.Errorf("目标工程不存在")
	}
	if proj.Status == "archived" {
		return nil, nil, fmt.Errorf("已归档工程禁止上传或修改文件版本")
	}

	safeName := sanitizeFilename(origFilename)
	ext := strings.TrimPrefix(strings.ToUpper(filepath.Ext(safeName)), ".")
	if ext == "" {
		ext = "BIN"
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = origFilename
	}

	var resID string
	var nextVerNo int
	if existingResourceID != "" {
		var curCount int
		err := s.db.QueryRow(`SELECT id, version_count FROM resources WHERE id = ? AND project_id = ?`, existingResourceID, projectID).Scan(&resID, &curCount)
		if err != nil {
			return nil, nil, fmt.Errorf("指定的资源不存在或不属于当前工程")
		}
		nextVerNo = curCount + 1
	} else {
		resID = shortID("RES")
		nextVerNo = 1
	}

	verID := shortID("VER")
	if strings.TrimSpace(versionLabel) == "" {
		versionLabel = fmt.Sprintf("V%d", nextVerNo)
	}

	relDir := filepath.Join("blobs", projectID, resID)
	absDir := filepath.Join(s.dataDir, relDir)
	if err := os.MkdirAll(absDir, 0o755); err != nil {
		return nil, nil, err
	}
	relPath := filepath.Join(relDir, fmt.Sprintf("%s_%s", verID, safeName))
	absPath := filepath.Join(s.dataDir, relPath)

	tmpFile, err := os.CreateTemp(absDir, "upload-*.tmp")
	if err != nil {
		return nil, nil, err
	}
	tmpPath := tmpFile.Name()
	defer func() {
		_ = os.Remove(tmpPath)
	}()

	hasher := sha256.New()
	headerSample := make([]byte, 0, 8192)
	buf := make([]byte, 32*1024)
	var totalBytes int64
	const maxUploadBytes = 256 * 1024 * 1024 // 256 MB safety boundary

	for {
		n, readErr := reader.Read(buf)
		if n > 0 {
			totalBytes += int64(n)
			if totalBytes > maxUploadBytes {
				_ = tmpFile.Close()
				return nil, nil, fmt.Errorf("文件大小超过 256 MB 安全上限")
			}
			if _, wErr := tmpFile.Write(buf[:n]); wErr != nil {
				_ = tmpFile.Close()
				return nil, nil, wErr
			}
			_, _ = hasher.Write(buf[:n])
			if len(headerSample) < 8192 {
				need := 8192 - len(headerSample)
				if n < need {
					need = n
				}
				headerSample = append(headerSample, buf[:need]...)
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			_ = tmpFile.Close()
			return nil, nil, readErr
		}
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return nil, nil, err
	}
	if err := tmpFile.Close(); err != nil {
		return nil, nil, err
	}
	if totalBytes == 0 {
		return nil, nil, fmt.Errorf("禁止上传空文件（0 字节）")
	}

	if err := os.Rename(tmpPath, absPath); err != nil {
		return nil, nil, err
	}
	// Enforce immutability at OS filesystem level (read-only 0444)
	_ = os.Chmod(absPath, 0o444)

	shaHex := hex.EncodeToString(hasher.Sum(nil))
	coordSpec := domain.DefaultCoordinateSpecForFile(ext, headerSample)
	parseStatus := "ready"
	var dwgHeader *domain.DwgHeaderInspection
	var pdfInfo *domain.PdfPreprocessInspection
	metaMap := map[string]any{}
	derivedRelPath := ""

	if ext == "DWG" {
		converterReady := s.dwgBridge != nil && s.dwgBridge.IsConfigured()
		dwgHeader = domain.InspectDwgHeader(headerSample, converterReady)
		if !dwgHeader.IsDwg {
			parseStatus = "failed"
		} else if converterReady {
			candRel := filepath.Join("derived", projectID, verID+".dxf")
			candAbs := filepath.Join(s.dataDir, candRel)
			if convErr := s.dwgBridge.ConvertToDerivedDxf(ctx, absPath, candAbs); convErr == nil {
				_ = os.Chmod(candAbs, 0o444)
				derivedRelPath = candRel
				parseStatus = "converted"
				if dxfHead, rErr := os.ReadFile(candAbs); rErr == nil {
					if len(dxfHead) > 8192 {
						dxfHead = dxfHead[:8192]
					}
					coordSpec = domain.DefaultCoordinateSpecForFile("DXF", dxfHead)
				}
			} else {
				parseStatus = "requires_converter"
				dwgHeader.ComplianceNote = fmt.Sprintf("外部转换器执行失败（%v），原始 DWG 已安全只读入库。", convErr)
			}
		} else {
			parseStatus = "requires_converter"
		}
	} else if ext == "PDF" {
		if pdfScale <= 0 {
			pdfScale = 100.0
		}
		rawPdf, rErr := os.ReadFile(absPath)
		if rErr != nil {
			parseStatus = "failed"
		} else {
			info, dxfBytes, pErr := converter.InspectAndConvertVectorPDF(rawPdf, pdfScale)
			pdfInfo = info
			if pErr != nil || info == nil || !info.IsPdf {
				parseStatus = "failed"
			} else if info.IsVectorReady && len(dxfBytes) > 0 {
				candRel := filepath.Join("derived", projectID, verID+".dxf")
				candAbs := filepath.Join(s.dataDir, candRel)
				if mkErr := os.MkdirAll(filepath.Dir(candAbs), 0o755); mkErr == nil {
					if wErr := os.WriteFile(candAbs, dxfBytes, 0o444); wErr == nil {
						derivedRelPath = candRel
						parseStatus = "converted"
						headSlice := dxfBytes
						if len(headSlice) > 8192 {
							headSlice = headSlice[:8192]
						}
						coordSpec = domain.DefaultCoordinateSpecForFile("DXF", headSlice)
						metaMap["pdfScale"] = info.DrawingScale
					}
				}
			} else {
				parseStatus = "raster_pdf_unsupported"
			}
		}
	}

	coordBytes, _ := json.Marshal(coordSpec)
	dwgBytes := []byte("")
	if dwgHeader != nil {
		dwgBytes, _ = json.Marshal(dwgHeader)
	}
	pdfBytes := []byte("")
	if pdfInfo != nil {
		pdfBytes, _ = json.Marshal(pdfInfo)
	}
	metaBytes, _ := json.Marshal(metaMap)
	now := nowISO()
	kind := domain.ClassifyResourceKind(ext)

	tx, err := s.db.Begin()
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback() }()

	if existingResourceID == "" {
		_, err = tx.Exec(`
			INSERT INTO resources (id, project_id, name, kind, format, current_version_id, version_count, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
		`, resID, projectID, displayName, kind, ext, verID, now, now)
		if err != nil {
			return nil, nil, err
		}
	} else {
		_, err = tx.Exec(`
			UPDATE resources SET current_version_id = ?, version_count = ?, format = ?, updated_at = ? WHERE id = ?
		`, verID, nextVerNo, ext, now, resID)
		if err != nil {
			return nil, nil, err
		}
	}

	_, err = tx.Exec(`
		INSERT INTO resource_versions (
			id, resource_id, project_id, version_no, version_label, file_name, format,
			byte_size, sha256, storage_path, derived_dxf_path, coord_json, parse_status,
			dwg_header_json, pdf_info_json, metadata_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, verID, resID, projectID, nextVerNo, versionLabel, origFilename, ext,
		totalBytes, shaHex, relPath, derivedRelPath, string(coordBytes), parseStatus,
		string(dwgBytes), string(pdfBytes), string(metaBytes), now)
	if err != nil {
		return nil, nil, err
	}

	_, _ = tx.Exec(`UPDATE projects SET updated_at = ? WHERE id = ?`, now, projectID)
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}

	res, err := s.GetResource(resID)
	if err != nil {
		return nil, nil, err
	}
	ver, err := s.GetVersion(verID)
	return res, ver, err
}

func (s *Store) hydrateVersion(v *domain.ResourceVersion, coordJSON, dwgJSON, pdfJSON, metaJSON string) {
	_ = json.Unmarshal([]byte(coordJSON), &v.CoordinateSystem)
	if dwgJSON != "" {
		var dh domain.DwgHeaderInspection
		if err := json.Unmarshal([]byte(dwgJSON), &dh); err == nil {
			v.DwgHeader = &dh
		}
	}
	if pdfJSON != "" {
		var pi domain.PdfPreprocessInspection
		if err := json.Unmarshal([]byte(pdfJSON), &pi); err == nil {
			v.PdfInfo = &pi
		}
	}
	if metaJSON != "" {
		_ = json.Unmarshal([]byte(metaJSON), &v.Metadata)
	}
	v.DownloadURL = "/api/v1/versions/" + v.ID + "/content"
	if v.DerivedDxfPath != "" {
		v.DerivedRenderURL = "/api/v1/versions/" + v.ID + "/render-content"
	}
}

func (s *Store) GetVersion(versionID string) (*domain.ResourceVersion, error) {
	var v domain.ResourceVersion
	var coordJSON, dwgJSON, pdfJSON, metaJSON string
	err := s.db.QueryRow(`
		SELECT id, resource_id, project_id, version_no, version_label, file_name, format,
		       byte_size, sha256, storage_path, derived_dxf_path, coord_json, parse_status,
		       dwg_header_json, pdf_info_json, metadata_json, created_at
		FROM resource_versions WHERE id = ?
	`, versionID).Scan(
		&v.ID, &v.ResourceID, &v.ProjectID, &v.VersionNo, &v.VersionLabel, &v.FileName, &v.Format,
		&v.ByteSize, &v.SHA256, &v.StoragePath, &v.DerivedDxfPath, &coordJSON, &v.ParseStatus,
		&dwgJSON, &pdfJSON, &metaJSON, &v.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	s.hydrateVersion(&v, coordJSON, dwgJSON, pdfJSON, metaJSON)
	return &v, nil
}

func (s *Store) ListVersionsForResource(resourceID string) ([]domain.ResourceVersion, error) {
	rows, err := s.db.Query(`
		SELECT id, resource_id, project_id, version_no, version_label, file_name, format,
		       byte_size, sha256, storage_path, derived_dxf_path, coord_json, parse_status,
		       dwg_header_json, pdf_info_json, metadata_json, created_at
		FROM resource_versions WHERE resource_id = ? ORDER BY version_no DESC
	`, resourceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ResourceVersion{}
	for rows.Next() {
		var v domain.ResourceVersion
		var coordJSON, dwgJSON, pdfJSON, metaJSON string
		if err := rows.Scan(
			&v.ID, &v.ResourceID, &v.ProjectID, &v.VersionNo, &v.VersionLabel, &v.FileName, &v.Format,
			&v.ByteSize, &v.SHA256, &v.StoragePath, &v.DerivedDxfPath, &coordJSON, &v.ParseStatus,
			&dwgJSON, &pdfJSON, &metaJSON, &v.CreatedAt,
		); err != nil {
			return nil, err
		}
		s.hydrateVersion(&v, coordJSON, dwgJSON, pdfJSON, metaJSON)
		out = append(out, v)
	}
	return out, rows.Err()
}

// ReprocessPdfVersion regenerates only the derived DXF cache for a vector PDF version at a new drawing scale (1:N),
// leaving the original immutable 0444 PDF blob completely untouched.
func (s *Store) ReprocessPdfVersion(versionID string, drawingScale float64) (*domain.ResourceVersion, error) {
	ver, err := s.GetVersion(versionID)
	if err != nil || ver == nil {
		return nil, fmt.Errorf("目标版本不存在")
	}
	if strings.ToUpper(ver.Format) != "PDF" {
		return nil, fmt.Errorf("该版本不是 PDF 工程图纸（当前格式：%s）", ver.Format)
	}
	if drawingScale <= 0 || drawingScale > 10000 {
		return nil, fmt.Errorf("比例尺分母须在 (0, 10000] 区间")
	}
	origAbs := filepath.Join(s.dataDir, ver.StoragePath)
	rawPdf, err := os.ReadFile(origAbs)
	if err != nil {
		return nil, fmt.Errorf("读取不可变原件失败: %w", err)
	}
	info, dxfBytes, pErr := converter.InspectAndConvertVectorPDF(rawPdf, drawingScale)
	if pErr != nil || info == nil || !info.IsVectorReady || len(dxfBytes) == 0 {
		msg := "该 PDF 不包含可转换的矢量几何路径"
		if info != nil && info.Note != "" {
			msg = info.Note
		}
		return nil, fmt.Errorf("%s", msg)
	}

	candRel := filepath.Join("derived", ver.ProjectID, ver.ID+".dxf")
	candAbs := filepath.Join(s.dataDir, candRel)
	if err := os.MkdirAll(filepath.Dir(candAbs), 0o755); err != nil {
		return nil, err
	}
	// Atomically replace derived cache file via sibling temp file (never touching blobs/ and never deleting candAbs before write succeeds)
	tmpFile, err := os.CreateTemp(filepath.Dir(candAbs), ".pdf-derived-*.dxf.tmp")
	if err != nil {
		return nil, err
	}
	tmpPath := tmpFile.Name()
	defer func() { _ = os.Remove(tmpPath) }()
	if _, err := tmpFile.Write(dxfBytes); err != nil {
		_ = tmpFile.Close()
		return nil, err
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return nil, err
	}
	if err := tmpFile.Close(); err != nil {
		return nil, err
	}
	_ = os.Chmod(tmpPath, 0o444)
	if err := os.Rename(tmpPath, candAbs); err != nil {
		return nil, err
	}

	headSlice := dxfBytes
	if len(headSlice) > 8192 {
		headSlice = headSlice[:8192]
	}
	coordSpec := domain.DefaultCoordinateSpecForFile("DXF", headSlice)
	coordBytes, _ := json.Marshal(coordSpec)
	pdfBytes, _ := json.Marshal(info)
	meta := ver.Metadata
	if meta == nil {
		meta = map[string]any{}
	}
	meta["pdfScale"] = info.DrawingScale
	metaBytes, _ := json.Marshal(meta)

	_, err = s.db.Exec(`
		UPDATE resource_versions
		SET derived_dxf_path = ?, coord_json = ?, parse_status = 'converted', pdf_info_json = ?, metadata_json = ?
		WHERE id = ?
	`, candRel, string(coordBytes), string(pdfBytes), string(metaBytes), ver.ID)
	if err != nil {
		return nil, err
	}
	return s.GetVersion(ver.ID)
}

// ConvertExistingDwgVersion invokes the process-isolated DwgBridge on an already-ingested immutable DWG version.
func (s *Store) ConvertExistingDwgVersion(ctx context.Context, versionID string) (*domain.ResourceVersion, error) {
	ver, err := s.GetVersion(versionID)
	if err != nil || ver == nil {
		return nil, fmt.Errorf("目标版本不存在")
	}
	if strings.ToUpper(ver.Format) != "DWG" {
		return nil, fmt.Errorf("该版本不是 DWG 文件")
	}
	if s.dwgBridge == nil || !s.dwgBridge.IsConfigured() {
		return nil, fmt.Errorf("后端尚未通过 CAD_DWG_CONVERTER_CMD 配置外部进程隔离 DWG 转换器")
	}
	origAbs := filepath.Join(s.dataDir, ver.StoragePath)
	candRel := filepath.Join("derived", ver.ProjectID, ver.ID+".dxf")
	candAbs := filepath.Join(s.dataDir, candRel)

	// ConvertToDerivedDxf runs inside an isolated temp sandbox and atomically renames into candAbs only on success,
	// preserving any previously converted derived DXF if re-conversion fails.
	if err := s.dwgBridge.ConvertToDerivedDxf(ctx, origAbs, candAbs); err != nil {
		return nil, err
	}
	_ = os.Chmod(candAbs, 0o444)

	headBytes, _ := os.ReadFile(candAbs)
	if len(headBytes) > 8192 {
		headBytes = headBytes[:8192]
	}
	coordSpec := domain.DefaultCoordinateSpecForFile("DXF", headBytes)
	coordBytes, _ := json.Marshal(coordSpec)

	origHead, _ := os.ReadFile(origAbs)
	if len(origHead) > 64 {
		origHead = origHead[:64]
	}
	dwgHeader := domain.InspectDwgHeader(origHead, true)
	dwgBytes, _ := json.Marshal(dwgHeader)

	_, err = s.db.Exec(`
		UPDATE resource_versions
		SET derived_dxf_path = ?, coord_json = ?, parse_status = 'converted', dwg_header_json = ?
		WHERE id = ?
	`, candRel, string(coordBytes), string(dwgBytes), ver.ID)
	if err != nil {
		return nil, err
	}
	return s.GetVersion(ver.ID)
}

func (s *Store) GetResource(resourceID string) (*domain.Resource, error) {
	var r domain.Resource
	err := s.db.QueryRow(`
		SELECT id, project_id, name, kind, format, current_version_id, version_count, created_at, updated_at
		FROM resources WHERE id = ?
	`, resourceID).Scan(&r.ID, &r.ProjectID, &r.Name, &r.Kind, &r.Format, &r.CurrentVersionID, &r.VersionCount, &r.CreatedAt, &r.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	vers, err := s.ListVersionsForResource(r.ID)
	if err != nil {
		return nil, err
	}
	r.Versions = vers
	return &r, nil
}

func (s *Store) ListResources(projectID string) ([]domain.Resource, error) {
	rows, err := s.db.Query(`
		SELECT id, project_id, name, kind, format, current_version_id, version_count, created_at, updated_at
		FROM resources WHERE project_id = ? ORDER BY created_at ASC
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Resource{}
	for rows.Next() {
		var r domain.Resource
		if err := rows.Scan(&r.ID, &r.ProjectID, &r.Name, &r.Kind, &r.Format, &r.CurrentVersionID, &r.VersionCount, &r.CreatedAt, &r.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	for i := range out {
		vers, err := s.ListVersionsForResource(out[i].ID)
		if err != nil {
			return nil, err
		}
		out[i].Versions = vers
	}
	return out, nil
}

func (s *Store) ActivateVersion(resourceID, versionID string) (*domain.Resource, error) {
	ver, err := s.GetVersion(versionID)
	if err != nil || ver == nil || ver.ResourceID != resourceID {
		return nil, fmt.Errorf("目标版本不存在或与资源不匹配")
	}
	_, err = s.db.Exec(`UPDATE resources SET current_version_id = ?, format = ?, updated_at = ? WHERE id = ?`,
		versionID, ver.Format, nowISO(), resourceID)
	if err != nil {
		return nil, err
	}
	return s.GetResource(resourceID)
}

func (s *Store) ResolveVersionFilePath(v *domain.ResourceVersion, preferDerived bool) string {
	if preferDerived && v.DerivedDxfPath != "" {
		return filepath.Join(s.dataDir, v.DerivedDxfPath)
	}
	return filepath.Join(s.dataDir, v.StoragePath)
}

// --- Artifacts & Jobs ---

func (s *Store) CreateArtifact(projectID, jobID, name, kind, format, mimeType, reviewScope, ruleVersion string, recordCount int, sourceVersionIDs []string, content []byte) (*domain.Artifact, error) {
	if projectID == "" {
		return nil, fmt.Errorf("缺少 projectId")
	}
	artID := shortID("ART")
	safeName := sanitizeFilename(name)
	relDir := filepath.Join("artifacts", projectID)
	if err := os.MkdirAll(filepath.Join(s.dataDir, relDir), 0o755); err != nil {
		return nil, err
	}
	relPath := filepath.Join(relDir, artID+"_"+safeName)
	absPath := filepath.Join(s.dataDir, relPath)
	if err := os.WriteFile(absPath, content, 0o644); err != nil {
		return nil, err
	}
	sum := sha256.Sum256(content)
	shaHex := hex.EncodeToString(sum[:])
	if sourceVersionIDs == nil {
		sourceVersionIDs = []string{}
	}
	srcJSON, _ := json.Marshal(sourceVersionIDs)
	now := nowISO()
	_, err := s.db.Exec(`
		INSERT INTO artifacts (
			id, project_id, job_id, name, artifact_kind, format, mime_type, review_scope,
			record_count, byte_size, sha256, storage_path, source_version_ids_json, rule_version, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, artID, projectID, jobID, name, kind, strings.ToUpper(format), mimeType, reviewScope,
		recordCount, int64(len(content)), shaHex, relPath, string(srcJSON), ruleVersion, now)
	if err != nil {
		return nil, err
	}
	if jobID != "" {
		var idsJSON string
		if qErr := s.db.QueryRow(`SELECT output_artifact_ids_json FROM processing_jobs WHERE id = ?`, jobID).Scan(&idsJSON); qErr == nil {
			var ids []string
			_ = json.Unmarshal([]byte(idsJSON), &ids)
			ids = append(ids, artID)
			b, _ := json.Marshal(ids)
			_, _ = s.db.Exec(`UPDATE processing_jobs SET output_artifact_ids_json = ?, updated_at = ? WHERE id = ?`, string(b), now, jobID)
		}
	}
	return s.GetArtifact(artID)
}

func (s *Store) GetArtifact(id string) (*domain.Artifact, error) {
	var a domain.Artifact
	var srcJSON string
	err := s.db.QueryRow(`
		SELECT id, project_id, job_id, name, artifact_kind, format, mime_type, review_scope,
		       record_count, byte_size, sha256, storage_path, source_version_ids_json, rule_version, created_at
		FROM artifacts WHERE id = ?
	`, id).Scan(
		&a.ID, &a.ProjectID, &a.JobID, &a.Name, &a.ArtifactKind, &a.Format, &a.MimeType, &a.ReviewScope,
		&a.RecordCount, &a.ByteSize, &a.SHA256, &a.StoragePath, &srcJSON, &a.RuleVersion, &a.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(srcJSON), &a.SourceVersionIDs)
	a.DownloadURL = "/api/v1/artifacts/" + a.ID + "/download"
	return &a, nil
}

func (s *Store) ListArtifacts(projectID string) ([]domain.Artifact, error) {
	rows, err := s.db.Query(`
		SELECT id, project_id, job_id, name, artifact_kind, format, mime_type, review_scope,
		       record_count, byte_size, sha256, storage_path, source_version_ids_json, rule_version, created_at
		FROM artifacts WHERE project_id = ? ORDER BY created_at DESC
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Artifact{}
	for rows.Next() {
		var a domain.Artifact
		var srcJSON string
		if err := rows.Scan(
			&a.ID, &a.ProjectID, &a.JobID, &a.Name, &a.ArtifactKind, &a.Format, &a.MimeType, &a.ReviewScope,
			&a.RecordCount, &a.ByteSize, &a.SHA256, &a.StoragePath, &srcJSON, &a.RuleVersion, &a.CreatedAt,
		); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(srcJSON), &a.SourceVersionIDs)
		a.DownloadURL = "/api/v1/artifacts/" + a.ID + "/download"
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) ResolveArtifactFilePath(a *domain.Artifact) string {
	return filepath.Join(s.dataDir, a.StoragePath)
}

func (s *Store) CreateJob(job domain.ProcessingJob) (*domain.ProcessingJob, error) {
	if job.ID == "" {
		job.ID = shortID("JOB")
	}
	if job.InputRefs == nil {
		job.InputRefs = []string{}
	}
	if job.Parameters == nil {
		job.Parameters = map[string]any{}
	}
	if job.OutputArtifactIDs == nil {
		job.OutputArtifactIDs = []string{}
	}
	if job.Status == "" {
		job.Status = "succeeded"
	}
	now := nowISO()
	job.CreatedAt = now
	job.UpdatedAt = now
	inJSON, _ := json.Marshal(job.InputRefs)
	paramJSON, _ := json.Marshal(job.Parameters)
	outJSON, _ := json.Marshal(job.OutputArtifactIDs)
	_, err := s.db.Exec(`
		INSERT INTO processing_jobs (
			id, project_id, job_type, name, input_refs_json, params_json,
			status, progress, output_artifact_ids_json, summary, error_message, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, job.ID, job.ProjectID, job.JobType, job.Name, string(inJSON), string(paramJSON),
		job.Status, job.Progress, string(outJSON), job.Summary, job.ErrorMessage, now, now)
	if err != nil {
		return nil, err
	}
	return &job, nil
}

func (s *Store) ListJobs(projectID string) ([]domain.ProcessingJob, error) {
	rows, err := s.db.Query(`
		SELECT id, project_id, job_type, name, input_refs_json, params_json,
		       status, progress, output_artifact_ids_json, summary, error_message, created_at, updated_at
		FROM processing_jobs WHERE project_id = ? ORDER BY created_at DESC
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ProcessingJob{}
	for rows.Next() {
		var j domain.ProcessingJob
		var inJ, paramJ, outJ string
		if err := rows.Scan(&j.ID, &j.ProjectID, &j.JobType, &j.Name, &inJ, &paramJ,
			&j.Status, &j.Progress, &outJ, &j.Summary, &j.ErrorMessage, &j.CreatedAt, &j.UpdatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(inJ), &j.InputRefs)
		_ = json.Unmarshal([]byte(paramJ), &j.Parameters)
		_ = json.Unmarshal([]byte(outJ), &j.OutputArtifactIDs)
		out = append(out, j)
	}
	return out, rows.Err()
}

// --- Templates & Business Objects ---

func (s *Store) UpsertTemplate(tpl domain.ExtractionTemplate) (*domain.ExtractionTemplate, error) {
	if tpl.ID == "" {
		tpl.ID = shortID("TPL")
	}
	if tpl.Code == "" {
		tpl.Code = tpl.ID
	}
	tpl.UpdatedAt = nowISO()
	rulesB, _ := json.Marshal(tpl.Rules)
	fieldsB, _ := json.Marshal(tpl.SchemaFields)
	bInt := 0
	if tpl.Builtin {
		bInt = 1
	}
	_, err := s.db.Exec(`
		INSERT INTO extraction_templates (id, code, name, industry, description, builtin, rules_json, schema_fields_json, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			industry = excluded.industry,
			description = excluded.description,
			rules_json = excluded.rules_json,
			schema_fields_json = excluded.schema_fields_json,
			updated_at = excluded.updated_at
	`, tpl.ID, tpl.Code, tpl.Name, tpl.Industry, tpl.Description, bInt, string(rulesB), string(fieldsB), tpl.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &tpl, nil
}

func (s *Store) ListTemplates() ([]domain.ExtractionTemplate, error) {
	rows, err := s.db.Query(`
		SELECT id, code, name, industry, description, builtin, rules_json, schema_fields_json, updated_at
		FROM extraction_templates ORDER BY builtin DESC, code ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.ExtractionTemplate{}
	for rows.Next() {
		var t domain.ExtractionTemplate
		var bInt int
		var rJ, fJ string
		if err := rows.Scan(&t.ID, &t.Code, &t.Name, &t.Industry, &t.Description, &bInt, &rJ, &fJ, &t.UpdatedAt); err != nil {
			return nil, err
		}
		t.Builtin = bInt != 0
		_ = json.Unmarshal([]byte(rJ), &t.Rules)
		_ = json.Unmarshal([]byte(fJ), &t.SchemaFields)
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) SaveBusinessObjects(versionID, category string, objs []domain.BusinessObject) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if category != "" {
		_, err = tx.Exec(`DELETE FROM business_objects WHERE resource_version_id = ? AND category = ?`, versionID, category)
	} else {
		_, err = tx.Exec(`DELETE FROM business_objects WHERE resource_version_id = ?`, versionID)
	}
	if err != nil {
		return err
	}
	now := nowISO()
	for _, o := range objs {
		if o.ID == "" {
			o.ID = shortID("BIZ")
		}
		o.ResourceVersionID = versionID
		o.UpdatedAt = now
		payload, _ := json.Marshal(o)
		_, err = tx.Exec(`
			INSERT INTO business_objects (id, project_id, resource_version_id, template_id, rule_version, category, code, name, layer, level, payload_json, review_state, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, o.ID, o.ProjectID, versionID, o.TemplateID, o.RuleVersion, o.Category, o.Code, o.Name, o.Layer, o.Level, string(payload), o.ReviewState, now)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) ListBusinessObjects(versionID string) ([]domain.BusinessObject, error) {
	rows, err := s.db.Query(`SELECT payload_json FROM business_objects WHERE resource_version_id = ? ORDER BY category ASC, id ASC`, versionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.BusinessObject{}
	for rows.Next() {
		var pJ string
		if err := rows.Scan(&pJ); err != nil {
			return nil, err
		}
		var o domain.BusinessObject
		if err := json.Unmarshal([]byte(pJ), &o); err == nil {
			out = append(out, o)
		}
	}
	return out, rows.Err()
}

// --- Snapshots, Settings & Audits ---

func (s *Store) CreateSnapshot(snap domain.WorkspaceSnapshot) (*domain.WorkspaceSnapshot, error) {
	if snap.ID == "" {
		snap.ID = shortID("WS")
	}
	snap.CreatedAt = nowISO()
	vB, _ := json.Marshal(snap.ViewState)
	pB, _ := json.Marshal(snap.Preferences)
	_, err := s.db.Exec(`
		INSERT INTO workspace_snapshots (id, project_id, name, active_workspace, active_resource_version_id, active_model_version_id, view_state_json, preferences_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, snap.ID, snap.ProjectID, snap.Name, snap.ActiveWorkspace, snap.ActiveResourceVersionID, snap.ActiveModelVersionID, string(vB), string(pB), snap.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &snap, nil
}

func (s *Store) ListSnapshots(projectID string) ([]domain.WorkspaceSnapshot, error) {
	rows, err := s.db.Query(`
		SELECT id, project_id, name, active_workspace, active_resource_version_id, active_model_version_id, view_state_json, preferences_json, created_at
		FROM workspace_snapshots WHERE project_id = ? ORDER BY created_at DESC
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.WorkspaceSnapshot{}
	for rows.Next() {
		var ws domain.WorkspaceSnapshot
		var vJ, pJ string
		if err := rows.Scan(&ws.ID, &ws.ProjectID, &ws.Name, &ws.ActiveWorkspace, &ws.ActiveResourceVersionID, &ws.ActiveModelVersionID, &vJ, &pJ, &ws.CreatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(vJ), &ws.ViewState)
		_ = json.Unmarshal([]byte(pJ), &ws.Preferences)
		out = append(out, ws)
	}
	return out, rows.Err()
}

func (s *Store) DeleteSnapshot(id string) error {
	_, err := s.db.Exec(`DELETE FROM workspace_snapshots WHERE id = ?`, id)
	return err
}

func (s *Store) GetSettings() (map[string]any, error) {
	rows, err := s.db.Query(`SELECT key, value_json FROM system_settings`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	res := map[string]any{}
	for rows.Next() {
		var k, vJ string
		if err := rows.Scan(&k, &vJ); err != nil {
			return nil, err
		}
		if k == "ai_router_secret" {
			// Never expose raw secret key in public settings or backup bundles
			continue
		}
		var val any
		if err := json.Unmarshal([]byte(vJ), &val); err == nil {
			res[k] = val
		}
	}
	return res, rows.Err()
}

func (s *Store) PutSettings(values map[string]any) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	now := nowISO()
	for k, v := range values {
		if k == "ai_router_secret" {
			continue
		}
		b, err := json.Marshal(v)
		if err != nil {
			continue
		}
		if _, err := tx.Exec(`
			INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
		`, k, string(b), now); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) GetAiRouterConfig() domain.AiRouterConfig {
	def := ai.DefaultConfigFromEnv()
	var raw string
	err := s.db.QueryRow(`SELECT value_json FROM system_settings WHERE key = 'ai_router_secret'`).Scan(&raw)
	if err != nil || raw == "" {
		return def
	}
	var saved domain.AiRouterConfig
	if err := json.Unmarshal([]byte(raw), &saved); err != nil {
		return def
	}
	if saved.Mode == "" {
		saved.Mode = def.Mode
	}
	saved.HasAPIKey = strings.TrimSpace(saved.APIKey) != ""
	saved.APIKeyMasked = ai.MaskAPIKey(saved.APIKey)
	return saved
}

func (s *Store) SaveAiRouterConfig(cfg domain.AiRouterConfig) error {
	b, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`
		INSERT INTO system_settings (key, value_json, updated_at) VALUES ('ai_router_secret', ?, ?)
		ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
	`, string(b), nowISO())
	return err
}

func (s *Store) AppendAudit(rec domain.AuditRecord) (*domain.AuditRecord, error) {
	if rec.ID == "" {
		rec.ID = shortID("RUN")
	}
	if rec.InputParams == nil {
		rec.InputParams = map[string]any{}
	}
	if rec.EvidenceIDs == nil {
		rec.EvidenceIDs = []string{}
	}
	rec.CreatedAt = nowISO()
	inB, _ := json.Marshal(rec.InputParams)
	evB, _ := json.Marshal(rec.EvidenceIDs)
	_, err := s.db.Exec(`
		INSERT INTO audit_records (id, project_id, actor, tool_name, effect, status, resource_version_id, input_json, output_summary, evidence_ids_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, rec.ID, rec.ProjectID, rec.Actor, rec.ToolName, rec.Effect, rec.Status, rec.ResourceVersionID, string(inB), rec.OutputSummary, string(evB), rec.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (s *Store) ListAudits(projectID string) ([]domain.AuditRecord, error) {
	rows, err := s.db.Query(`
		SELECT id, project_id, actor, tool_name, effect, status, resource_version_id, input_json, output_summary, evidence_ids_json, created_at
		FROM audit_records WHERE project_id = ? OR ? = '' ORDER BY created_at DESC LIMIT 200
	`, projectID, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.AuditRecord{}
	for rows.Next() {
		var r domain.AuditRecord
		var inJ, evJ string
		if err := rows.Scan(&r.ID, &r.ProjectID, &r.Actor, &r.ToolName, &r.Effect, &r.Status, &r.ResourceVersionID, &inJ, &r.OutputSummary, &evJ, &r.CreatedAt); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(inJ), &r.InputParams)
		_ = json.Unmarshal([]byte(evJ), &r.EvidenceIDs)
		out = append(out, r)
	}
	return out, rows.Err()
}
