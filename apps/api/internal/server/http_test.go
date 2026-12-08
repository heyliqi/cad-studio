package server_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/heyliqi/cad-studio/apps/api/internal/converter"
	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
	"github.com/heyliqi/cad-studio/apps/api/internal/seed"
	"github.com/heyliqi/cad-studio/apps/api/internal/server"
	"github.com/heyliqi/cad-studio/apps/api/internal/store"
)

func setupTestServer(t *testing.T, dwgCmd string) (*httptest.Server, *store.Store, string) {
	t.Helper()
	dataDir := t.TempDir()
	bridge := &converter.DwgBridge{CommandTemplate: dwgCmd}
	st, err := store.NewSQLiteStore(dataDir, bridge)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	fixturesDir := filepath.Clean("../../../../tests/fixtures")
	if err := seed.EnsureSeeded(context.Background(), st, fixturesDir); err != nil {
		t.Fatalf("EnsureSeeded: %v", err)
	}
	srv := server.NewServer(st, bridge, "")
	ts := httptest.NewServer(srv)
	t.Cleanup(func() {
		ts.Close()
		_ = st.Close()
	})
	return ts, st, dataDir
}

func uploadMultipart(t *testing.T, url, fieldFileName string, content []byte, extra map[string]string) (*http.Response, []byte) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range extra {
		_ = mw.WriteField(k, v)
	}
	fw, err := mw.CreateFormFile("file", fieldFileName)
	if err != nil {
		t.Fatalf("CreateFormFile: %v", err)
	}
	_, _ = fw.Write(content)
	_ = mw.Close()

	resp, err := http.Post(url, mw.FormDataContentType(), &buf)
	if err != nil {
		t.Fatalf("POST upload: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp, body
}

func TestHealthAndSeededImmutableFixtures(t *testing.T) {
	ts, _, _ := setupTestServer(t, "")

	resp, err := http.Get(ts.URL + "/api/v1/health")
	if err != nil {
		t.Fatalf("GET health: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	var h domain.SystemHealthStatus
	if err := json.NewDecoder(resp.Body).Decode(&h); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if !h.SQLiteReady || h.ProjectCount < 1 || h.ResourceCount < 6 {
		t.Fatalf("unexpected health counts: %+v", h)
	}

	// Verify seeded F1 DXF has V1 and V2 immutable versions with distinct SHA-256 hashes
	resResp, err := http.Get(ts.URL + "/api/v1/projects/PRJ-001/resources")
	if err != nil {
		t.Fatalf("GET resources: %v", err)
	}
	defer resResp.Body.Close()
	var payload struct {
		Resources []domain.Resource `json:"resources"`
	}
	_ = json.NewDecoder(resResp.Body).Decode(&payload)
	if len(payload.Resources) < 6 {
		t.Fatalf("expected >=6 seeded resources, got %d", len(payload.Resources))
	}
	f1 := payload.Resources[0]
	if f1.VersionCount != 2 || len(f1.Versions) != 2 {
		t.Fatalf("expected 2 versions on F1 resource, got %+v", f1)
	}
	if f1.Versions[0].SHA256 == f1.Versions[1].SHA256 {
		t.Fatalf("expected V1 and V2 to have distinct SHA-256 checksums")
	}
	if f1.Versions[0].CoordinateSystem.Unit != "mm" || !f1.Versions[0].CoordinateSystem.Calibrated {
		t.Fatalf("expected F1 DXF $INSUNITS=4 -> calibrated mm, got %+v", f1.Versions[0].CoordinateSystem)
	}
}

func TestImmutableVersioningDwgHeaderAndIsolatedConverter(t *testing.T) {
	// Write a clean mock external converter script in TempDir to test process-isolated DWG->DXF bridge
	scriptDir := t.TempDir()
	mockScript := filepath.Join(scriptDir, "mock_dwg2dxf.sh")
	dxfFixture, err := os.ReadFile("../../../../tests/fixtures/find-blocks.dxf")
	if err != nil {
		t.Fatalf("read find-blocks.dxf: %v", err)
	}
	fixtureCopy := filepath.Join(scriptDir, "out_template.dxf")
	_ = os.WriteFile(fixtureCopy, dxfFixture, 0o644)
	scriptBody := "#!/bin/sh\ncp " + fixtureCopy + " \"$2\"\n"
	if err := os.WriteFile(mockScript, []byte(scriptBody), 0o755); err != nil {
		t.Fatalf("write mock script: %v", err)
	}

	ts, _, _ := setupTestServer(t, mockScript+" {input} {output}")

	// Create a new project
	pBody := bytes.NewBufferString(`{"name":"测试政企内网项目","category":"园区与港口","description":"集成测试"}`)
	pResp, err := http.Post(ts.URL+"/api/v1/projects", "application/json", pBody)
	if err != nil || pResp.StatusCode != http.StatusCreated {
		t.Fatalf("create project failed: %v status=%d", err, pResp.StatusCode)
	}
	var prj domain.Project
	_ = json.NewDecoder(pResp.Body).Decode(&prj)
	pResp.Body.Close()

	// Upload V1 DWG (AC1032 AutoCAD 2018+)
	dwgV1 := append([]byte("AC1032"), make([]byte, 64)...)
	uResp, uRaw := uploadMultipart(t, ts.URL+"/api/v1/projects/"+prj.ID+"/resources/upload", "gate_plan.dwg", dwgV1, map[string]string{
		"versionLabel": "V1 原图",
	})
	if uResp.StatusCode != http.StatusCreated {
		t.Fatalf("upload dwg V1 failed: %d %s", uResp.StatusCode, string(uRaw))
	}
	var up1 struct {
		Resource domain.Resource        `json:"resource"`
		Version  domain.ResourceVersion `json:"version"`
	}
	_ = json.Unmarshal(uRaw, &up1)
	if up1.Version.DwgHeader == nil || up1.Version.DwgHeader.VersionCode != "AC1032" {
		t.Fatalf("expected AC1032 DWG header inspection, got %+v", up1.Version.DwgHeader)
	}
	if up1.Version.ParseStatus != "converted" || up1.Version.DerivedRenderURL == "" {
		t.Fatalf("expected process-isolated DWG->DXF conversion, got status=%s", up1.Version.ParseStatus)
	}

	// Upload V2 on same resource -> must NOT overwrite V1!
	dwgV2 := append([]byte("AC1027"), make([]byte, 96)...)
	uResp2, uRaw2 := uploadMultipart(t, ts.URL+"/api/v1/projects/"+prj.ID+"/resources/upload", "gate_plan_v2.dwg", dwgV2, map[string]string{
		"resourceId":   up1.Resource.ID,
		"versionLabel": "V2 变更",
	})
	if uResp2.StatusCode != http.StatusCreated {
		t.Fatalf("upload dwg V2 failed: %d %s", uResp2.StatusCode, string(uRaw2))
	}
	var up2 struct {
		Resource domain.Resource        `json:"resource"`
		Version  domain.ResourceVersion `json:"version"`
	}
	_ = json.Unmarshal(uRaw2, &up2)
	if up2.Version.VersionNo != 2 || up2.Version.SHA256 == up1.Version.SHA256 {
		t.Fatalf("expected immutable V2 distinct from V1")
	}

	// Verify V1 raw bytes are still 100% intact and untouched
	v1Stream, err := http.Get(ts.URL + up1.Version.DownloadURL)
	if err != nil {
		t.Fatalf("download V1 raw: %v", err)
	}
	v1Downloaded, _ := io.ReadAll(v1Stream.Body)
	v1Stream.Body.Close()
	if !bytes.Equal(v1Downloaded, dwgV1) {
		t.Fatalf("V1 raw binary mutated! immutability violated")
	}

	// Empty 0-byte upload must be rejected cleanly
	emptyResp, _ := uploadMultipart(t, ts.URL+"/api/v1/projects/"+prj.ID+"/resources/upload", "empty.dxf", []byte{}, nil)
	if emptyResp.StatusCode == http.StatusCreated {
		t.Fatalf("expected 0-byte upload to be rejected")
	}

	// Artifact creation, MCP read-only call + audit, and backup export
	artReq := bytes.NewBufferString(`{"name":"设备台账.csv","artifactKind":"business_ledger","format":"CSV","mimeType":"text/csv","reviewScope":"confirmed_only","recordCount":3,"contentText":"code,name\nCCTV-001,枪机\n"}`)
	artResp, err := http.Post(ts.URL+"/api/v1/projects/"+prj.ID+"/artifacts", "application/json", artReq)
	if err != nil || artResp.StatusCode != http.StatusCreated {
		t.Fatalf("create artifact failed: %v", err)
	}
	artResp.Body.Close()

	mcpReq := bytes.NewBufferString(`{"projectId":"` + prj.ID + `","tool":"list_project_artifacts","arguments":{"projectId":"` + prj.ID + `"}}`)
	mcpResp, err := http.Post(ts.URL+"/api/v1/mcp/call", "application/json", mcpReq)
	if err != nil || mcpResp.StatusCode != http.StatusOK {
		t.Fatalf("mcp call failed: %v", err)
	}
	mcpResp.Body.Close()

	zipResp, err := http.Get(ts.URL + "/api/v1/backup/archive.zip")
	if err != nil || zipResp.StatusCode != http.StatusOK {
		t.Fatalf("backup archive zip failed: %v", err)
	}
	zipBytes, _ := io.ReadAll(zipResp.Body)
	zipResp.Body.Close()
	if len(zipBytes) < 200 {
		t.Fatalf("expected non-trivial zip archive, got %d bytes", len(zipBytes))
	}
}

func TestVectorPdfPreprocessingRasterGuardAndScaleRecalibration(t *testing.T) {
	ts, _, _ := setupTestServer(t, "")

	pdfBytes, err := os.ReadFile("../../../../tests/fixtures/masterplan_site_v1.pdf")
	if err != nil {
		t.Fatalf("read masterplan_site_v1.pdf: %v", err)
	}

	// 1. Upload real vector engineering PDF at 1:100 scale
	uResp, uRaw := uploadMultipart(t, ts.URL+"/api/v1/projects/PRJ-001/resources/upload", "masterplan_site_v1.pdf", pdfBytes, map[string]string{
		"versionLabel": "V1 矢量工程PDF",
		"pdfScale":     "100",
	})
	if uResp.StatusCode != http.StatusCreated {
		t.Fatalf("upload vector PDF failed: %d %s", uResp.StatusCode, string(uRaw))
	}
	var uploaded struct {
		Resource domain.Resource        `json:"resource"`
		Version  domain.ResourceVersion `json:"version"`
	}
	_ = json.Unmarshal(uRaw, &uploaded)

	if uploaded.Resource.Kind != "drawing_2d" || uploaded.Version.Format != "PDF" {
		t.Fatalf("expected drawing_2d PDF resource, got kind=%s format=%s", uploaded.Resource.Kind, uploaded.Version.Format)
	}
	if uploaded.Version.ParseStatus != "converted" || uploaded.Version.DerivedRenderURL == "" {
		t.Fatalf("expected converted vector PDF with derivedRenderUrl, got status=%s", uploaded.Version.ParseStatus)
	}
	if uploaded.Version.PdfInfo == nil || !uploaded.Version.PdfInfo.IsVectorReady || uploaded.Version.PdfInfo.VectorPathCount < 5 || uploaded.Version.PdfInfo.TextCount < 3 {
		t.Fatalf("unexpected PdfInfo: %+v", uploaded.Version.PdfInfo)
	}

	// Verify derived DXF stream contains OCG CAD layers & decoded UTF-16BE Chinese labels
	dxfResp, err := http.Get(ts.URL + uploaded.Version.DerivedRenderURL)
	if err != nil || dxfResp.StatusCode != http.StatusOK {
		t.Fatalf("fetch derived DXF from PDF failed: %v", err)
	}
	dxfBody, _ := io.ReadAll(dxfResp.Body)
	dxfResp.Body.Close()
	dxfText := string(dxfBody)
	for _, token := range []string{"AC1015", "A-WALL", "A-CURTAIN", "A-ROAD", "A-PLOT", "科研综合楼", "南向弧形幕墙"} {
		if !strings.Contains(dxfText, token) {
			t.Fatalf("expected derived DXF from PDF to contain %q", token)
		}
	}

	// 2. Recalibrate scale to 1:200 and verify original immutable PDF bytes remain untouched
	reReq := bytes.NewBufferString(`{"drawingScale":200}`)
	reResp, err := http.Post(ts.URL+"/api/v1/versions/"+uploaded.Version.ID+"/pdf-preprocess", "application/json", reReq)
	if err != nil || reResp.StatusCode != http.StatusOK {
		t.Fatalf("pdf-preprocess recalibration failed: %v status=%d", err, reResp.StatusCode)
	}
	var updatedVer domain.ResourceVersion
	_ = json.NewDecoder(reResp.Body).Decode(&updatedVer)
	reResp.Body.Close()
	if updatedVer.PdfInfo == nil || updatedVer.PdfInfo.DrawingScale != 200 {
		t.Fatalf("expected drawingScale=200, got %+v", updatedVer.PdfInfo)
	}

	origResp, _ := http.Get(ts.URL + uploaded.Version.DownloadURL)
	origBytes, _ := io.ReadAll(origResp.Body)
	origResp.Body.Close()
	if !bytes.Equal(origBytes, pdfBytes) {
		t.Fatalf("original PDF bytes mutated during scale recalibration!")
	}

	// 3. Upload a raster-only scanned PDF (0 vector paths, 1 /Image object) -> must NOT fake vector geometry!
	rasterPdf := []byte("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 4 0 R >> >> >>\nendobj\n4 0 obj\n<< /Type /XObject /Subtype /Image /Width 10 /Height 10 >>\nstream\n0123456789\nendstream\nendobj\n%%EOF\n")
	rResp, rRaw := uploadMultipart(t, ts.URL+"/api/v1/projects/PRJ-001/resources/upload", "scanned_blueprint.pdf", rasterPdf, nil)
	if rResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected immutable ingestion of raster PDF with honest status, got %d %s", rResp.StatusCode, string(rRaw))
	}
	var rasterUp struct {
		Version domain.ResourceVersion `json:"version"`
	}
	_ = json.Unmarshal(rRaw, &rasterUp)
	if rasterUp.Version.ParseStatus != "raster_pdf_unsupported" || rasterUp.Version.DerivedRenderURL != "" {
		t.Fatalf("expected raster_pdf_unsupported with empty derivedRenderUrl, got %+v", rasterUp.Version)
	}

	// 4. Encrypted PDF must also be honestly flagged without fake geometry
	encPdf := []byte("%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n%%EOF\n")
	eResp, eRaw := uploadMultipart(t, ts.URL+"/api/v1/projects/PRJ-001/resources/upload", "encrypted.pdf", encPdf, nil)
	if eResp.StatusCode != http.StatusCreated {
		t.Fatalf("upload encrypted pdf failed: %d", eResp.StatusCode)
	}
	var encUp struct {
		Version domain.ResourceVersion `json:"version"`
	}
	_ = json.Unmarshal(eRaw, &encUp)
	if encUp.Version.PdfInfo == nil || !encUp.Version.PdfInfo.IsEncrypted || encUp.Version.ParseStatus != "raster_pdf_unsupported" {
		t.Fatalf("expected encrypted pdf flag, got %+v", encUp.Version)
	}

	// 5. Overlong UTF-8 Chinese /OCG layer name (>48 bytes) must truncate cleanly on rune boundary and remain valid UTF-8 DXF
	longLayerName := strings.Repeat("建筑外墙总平面红线图层", 6) // 66 Chinese runes (>190 UTF-8 bytes)
	longOcgPdf := []byte("%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Properties << /MC0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 44 >>\nstream\n/OC /MC0 BDC 10 10 m 120 10 l 120 80 l h S EMC\nendstream\nendobj\n5 0 obj\n<< /Type /OCG /Name (" + longLayerName + ") >>\nendobj\n%%EOF\n")
	infoLong, dxfLong, lErr := converter.InspectAndConvertVectorPDF(longOcgPdf, 100)
	if lErr != nil || infoLong == nil || !infoLong.IsVectorReady || !utf8.Valid(dxfLong) {
		t.Fatalf("expected valid UTF-8 DXF for overlong Chinese OCG layer name, err=%v validUTF8=%v", lErr, utf8.Valid(dxfLong))
	}
}

func TestDirectoryModeDwgConverterProfilesAndGroundedQualityGatedAiRouter(t *testing.T) {
	// 1. Test directory-mode external DWG converter ({input_dir} -> {output_dir}/{input_stem}.dxf like ODAFileConverter)
	scriptDir := t.TempDir()
	odaMock := filepath.Join(scriptDir, "mock_oda_dir_conv.sh")
	dxfFixture, _ := os.ReadFile("../../../../tests/fixtures/find-blocks.dxf")
	fixtureCopy := filepath.Join(scriptDir, "template.dxf")
	_ = os.WriteFile(fixtureCopy, dxfFixture, 0o644)
	// $1 = input_dir, $2 = output_dir, $3 = input_stem
	odaScript := "#!/bin/sh\ncp " + fixtureCopy + " \"$2/$3.dxf\"\n"
	if err := os.WriteFile(odaMock, []byte(odaScript), 0o755); err != nil {
		t.Fatalf("write mock oda script: %v", err)
	}

	ts, _, _ := setupTestServer(t, odaMock+" {input_dir} {output_dir} {input_stem}")

	profResp, err := http.Get(ts.URL + "/api/v1/converters/profiles")
	if err != nil || profResp.StatusCode != http.StatusOK {
		t.Fatalf("GET converter profiles failed: %v", err)
	}
	var profData struct {
		Configured  bool                         `json:"configured"`
		BinaryFound bool                         `json:"binaryFound"`
		Profiles    []domain.DwgConverterProfile `json:"profiles"`
	}
	_ = json.NewDecoder(profResp.Body).Decode(&profData)
	profResp.Body.Close()
	if !profData.Configured || !profData.BinaryFound || len(profData.Profiles) < 4 {
		t.Fatalf("expected configured+binaryFound converter profiles, got %+v", profData)
	}

	// Convert the seeded unconverted DWG on-demand via POST /api/v1/versions/{id}/convert-dwg
	// Note: during setupTestServer with odaMock configured, seeded DWG already converted; let's also re-trigger convert-dwg
	resResp, _ := http.Get(ts.URL + "/api/v1/projects/PRJ-001/resources")
	var resData struct {
		Resources []domain.Resource `json:"resources"`
	}
	_ = json.NewDecoder(resResp.Body).Decode(&resData)
	resResp.Body.Close()
	var dwgVerID string
	for _, r := range resData.Resources {
		if r.Format == "DWG" && len(r.Versions) > 0 {
			dwgVerID = r.Versions[0].ID
		}
	}
	if dwgVerID == "" {
		t.Fatalf("seeded DWG version not found")
	}
	convResp, err := http.Post(ts.URL+"/api/v1/versions/"+dwgVerID+"/convert-dwg", "application/json", bytes.NewBufferString(`{}`))
	if err != nil || convResp.StatusCode != http.StatusOK {
		t.Fatalf("on-demand convert-dwg failed: %v status=%d", err, convResp.StatusCode)
	}
	convResp.Body.Close()

	// 2. Mock OpenAI-compatible LLM Server testing grounded quality gates (layer hallucination + mm->m auto-fix + failure fallback)
	llmMode := "hallucinate_layer_and_mm"
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-test-secret-9876" {
			http.Error(w, `{"error":{"message":"invalid api key"}}`, http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch llmMode {
		case "probe":
			_, _ = w.Write([]byte(`{"model":"deepseek-chat","choices":[{"message":{"content":"{\"status\":\"ok\",\"structured\":true}"}}]}`))
		case "hallucinate_layer_and_mm":
			// Intentionally output non-existent layer "FAKE-CAMERA-LAYER" and millimeter height 3600 instead of 3.6m!
			_, _ = w.Write([]byte(`{"model":"qwen-coder-plus","choices":[{"message":{"content":"<think>analyzing</think>{\"intentSummary\":\"提取监控设备\",\"toolName\":\"run_deterministic_device_extraction\",\"params\":{\"layerPattern\":\"FAKE-CAMERA-LAYER\",\"blockPattern\":\"NON_EXISTENT_BLK\",\"labelRadiusM\":2500}}"}}]}`))
		case "parametric_mm":
			_, _ = w.Write([]byte(`{"model":"qwen-coder-plus","choices":[{"message":{"content":[{"type":"text","text":"{\"intentSummary\":\"构建5层双坡斜屋顶与弧形幕墙建筑\",\"toolName\":\"configure_and_export_parametric_glb\",\"params\":{\"floorCount\":5,\"floorHeightM\":3600,\"wallThicknessM\":240,\"roofType\":\"gable\",\"roofPitchDeg\":24,\"curvedArcBulge\":0.28,\"siteEnabled\":true}}"}]}}]}`))
		case "redirect_ssrf":
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
		case "server_down":
			http.Error(w, "upstream timeout", http.StatusGatewayTimeout)
		}
	}))
	defer mockLLM.Close()

	// SSRF protection must block cloud metadata IPs (169.254.169.254, Alibaba Cloud 100.100.100.200, unspecified 0.0.0.0)
	for _, blockedURL := range []string{
		"http://169.254.169.254/latest",
		"http://100.100.100.200/latest/meta-data",
		"http://0.0.0.0:11434/v1",
	} {
		ssrfReq, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/v1/ai/config", bytes.NewBufferString(`{"mode":"hybrid_auto","networkScope":"external","baseUrl":"`+blockedURL+`","model":"x"}`))
		ssrfResp, _ := http.DefaultClient.Do(ssrfReq)
		if ssrfResp.StatusCode == http.StatusOK {
			t.Fatalf("expected SSRF/unspecified endpoint %s to be blocked!", blockedURL)
		}
		ssrfResp.Body.Close()
	}

	// Intranet lock must block external public domain when networkScope == "intranet"
	lockReq, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/v1/ai/config", bytes.NewBufferString(`{"mode":"hybrid_auto","networkScope":"intranet","baseUrl":"https://api.deepseek.com/v1","model":"deepseek-chat"}`))
	lockResp, _ := http.DefaultClient.Do(lockReq)
	if lockResp.StatusCode == http.StatusOK {
		t.Fatalf("expected external domain to be rejected when networkScope is locked to intranet")
	}
	lockResp.Body.Close()

	// Save valid mock LLM config (loopback 127.0.0.1 is intranet) & verify API key masking
	cfgBody := `{"projectId":"PRJ-001","mode":"hybrid_auto","networkScope":"intranet","providerPreset":"vllm_intranet","baseUrl":"` + mockLLM.URL + `/v1","model":"qwen-coder-plus","apiKey":"sk-test-secret-9876","temperature":0.1,"timeoutSec":10,"minQualityScore":80}`
	putReq, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/v1/ai/config", bytes.NewBufferString(cfgBody))
	putResp, err := http.DefaultClient.Do(putReq)
	if err != nil || putResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT ai/config failed: %v", err)
	}
	var savedCfg domain.AiRouterConfig
	_ = json.NewDecoder(putResp.Body).Decode(&savedCfg)
	putResp.Body.Close()
	if savedCfg.APIKey != "" || !savedCfg.HasAPIKey || !strings.Contains(savedCfg.APIKeyMasked, "****") {
		t.Fatalf("expected APIKey to be masked in response, got %+v", savedCfg)
	}

	// Ensure /api/v1/backup/export AND /api/v1/backup/archive.zip never leak raw APIKey
	bkResp, _ := http.Get(ts.URL + "/api/v1/backup/export")
	bkRaw, _ := io.ReadAll(bkResp.Body)
	bkResp.Body.Close()
	if strings.Contains(string(bkRaw), "sk-test-secret-9876") {
		t.Fatalf("CRITICAL: raw APIKey leaked in catalog backup export!")
	}
	zipBkResp, _ := http.Get(ts.URL + "/api/v1/backup/archive.zip")
	zipBkRaw, _ := io.ReadAll(zipBkResp.Body)
	zipBkResp.Body.Close()
	zr, zErr := zip.NewReader(bytes.NewReader(zipBkRaw), int64(len(zipBkRaw)))
	if zErr != nil {
		t.Fatalf("open backup zip: %v", zErr)
	}
	for _, zf := range zr.File {
		rc, _ := zf.Open()
		content, _ := io.ReadAll(rc)
		rc.Close()
		if strings.Contains(string(content), "sk-test-secret-9876") {
			t.Fatalf("CRITICAL: raw APIKey leaked inside archive.zip entry %s!", zf.Name)
		}
	}

	// Probe connection
	llmMode = "probe"
	probeResp, err := http.Post(ts.URL+"/api/v1/ai/test", "application/json", bytes.NewBufferString(`{}`))
	if err != nil || probeResp.StatusCode != http.StatusOK {
		t.Fatalf("POST ai/test failed: %v", err)
	}
	var probeRes domain.AiConnectionProbeResult
	_ = json.NewDecoder(probeResp.Body).Decode(&probeRes)
	probeResp.Body.Close()
	if !probeRes.Reachable || !probeRes.StructuredJsonOk {
		t.Fatalf("expected reachable structuredJsonOk probe, got %+v", probeRes)
	}

	// Grounded plan test 1: LLM hallucinates "FAKE-CAMERA-LAYER" and radius 2500 (mm) -> Gate 2 & Gate 3 auto-fix to "E-CCTV" and 2.5m!
	llmMode = "hallucinate_layer_and_mm"
	planPayload := `{
		"projectId":"PRJ-001",
		"prompt":"提取当前图纸全部监控摄像头",
		"drawingDigest":{
			"resourceVersionId":"VER-1",
			"fileName":"campus_security_f1_v2.dxf",
			"fileType":"DXF",
			"unit":"mm",
			"calibrated":true,
			"spanMeters":[36.0,14.4],
			"entityCount":126,
			"layers":[{"name":"A-WALL","entityCount":18,"role":"wall"},{"name":"E-CCTV","entityCount":9,"role":"device"}],
			"blocks":[{"name":"CAM_BULLET","count":6,"tags":["TAG"]}],
			"hasMultiVersions":true
		}
	}`
	planResp, err := http.Post(ts.URL+"/api/v1/ai/plan", "application/json", bytes.NewBufferString(planPayload))
	if err != nil || planResp.StatusCode != http.StatusOK {
		t.Fatalf("POST ai/plan failed: %v", err)
	}
	var plan1 domain.AiPlanResponse
	_ = json.NewDecoder(planResp.Body).Decode(&plan1)
	planResp.Body.Close()
	if plan1.Source != "llm_grounded" || !plan1.RequiresConfirmation || !plan1.QualityPassed {
		t.Fatalf("unexpected plan1: %+v", plan1)
	}
	if plan1.ValidatedParams["layerPattern"] != "E-CCTV" {
		t.Fatalf("expected Gate 2 to auto-align hallucinated layer to real 'E-CCTV', got %v", plan1.ValidatedParams["layerPattern"])
	}
	if plan1.ValidatedParams["labelRadiusM"] != 2.5 {
		t.Fatalf("expected Gate 3 to auto-convert 2500mm radius to 2.5m, got %v", plan1.ValidatedParams["labelRadiusM"])
	}

	// Grounded plan test 2: Parametric 3D modeling with millimeter height 3600 & wall thickness 240 -> auto-converted to 3.6m & 0.24m!
	llmMode = "parametric_mm"
	p2Resp, _ := http.Post(ts.URL+"/api/v1/ai/plan", "application/json", bytes.NewBufferString(`{"projectId":"PRJ-001","prompt":"建一个5层双坡屋顶带弧形幕墙和总图道路的模型"}`))
	var plan2 domain.AiPlanResponse
	_ = json.NewDecoder(p2Resp.Body).Decode(&plan2)
	p2Resp.Body.Close()
	if plan2.ValidatedParams["floorHeightM"] != 3.6 || plan2.ValidatedParams["wallThicknessM"] != 0.24 || plan2.ValidatedParams["roofType"] != "gable" {
		t.Fatalf("expected millimeter dimensions auto-converted to 3.6m & 0.24m, got %+v", plan2.ValidatedParams)
	}

	// Grounded plan test 3: Upstream LLM down -> seamless deterministic_fallback in hybrid_auto mode!
	llmMode = "server_down"
	p3Resp, _ := http.Post(ts.URL+"/api/v1/ai/plan", "application/json", bytes.NewBufferString(`{"projectId":"PRJ-001","prompt":"建一个4层双坡25度斜屋顶带总图道路的三维模型"}`))
	var plan3 domain.AiPlanResponse
	_ = json.NewDecoder(p3Resp.Body).Decode(&plan3)
	p3Resp.Body.Close()
	if plan3.Source != "deterministic_fallback" || plan3.ToolName != "configure_and_export_parametric_glb" || plan3.ValidatedParams["roofType"] != "gable" {
		t.Fatalf("expected seamless deterministic_fallback on upstream outage, got %+v", plan3)
	}

	// Grounded plan test 4: HTTP 302 redirect to SSRF target 169.254.169.254 must be intercepted by CheckRedirect!
	llmMode = "redirect_ssrf"
	redirProbeResp, _ := http.Post(ts.URL+"/api/v1/ai/test", "application/json", bytes.NewBufferString(`{}`))
	var redirProbe domain.AiConnectionProbeResult
	_ = json.NewDecoder(redirProbeResp.Body).Decode(&redirProbe)
	redirProbeResp.Body.Close()
	if redirProbe.Reachable || !strings.Contains(redirProbe.Message, "安全策略拦截") {
		t.Fatalf("expected HTTP 302 redirect SSRF to 169.254.169.254 to be blocked, got %+v", redirProbe)
	}
}
