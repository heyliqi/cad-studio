package server_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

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
