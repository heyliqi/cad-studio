package store

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
)

type CatalogBackupBundle struct {
	Kind        string                         `json:"kind"`
	Version     int                            `json:"version"`
	CreatedAt   string                         `json:"createdAt"`
	Projects    []domain.Project               `json:"projects"`
	Resources   map[string][]domain.Resource   `json:"resources"`
	Templates   []domain.ExtractionTemplate    `json:"templates"`
	Snapshots   map[string][]domain.WorkspaceSnapshot `json:"snapshots"`
	Settings    map[string]any                 `json:"settings"`
}

func (s *Store) ExportCatalogBackup() (*CatalogBackupBundle, error) {
	projects, err := s.ListProjects()
	if err != nil {
		return nil, err
	}
	resMap := map[string][]domain.Resource{}
	snapMap := map[string][]domain.WorkspaceSnapshot{}
	for _, p := range projects {
		rs, rErr := s.ListResources(p.ID)
		if rErr == nil {
			resMap[p.ID] = rs
		}
		sn, sErr := s.ListSnapshots(p.ID)
		if sErr == nil {
			snapMap[p.ID] = sn
		}
	}
	tpls, _ := s.ListTemplates()
	settings, _ := s.GetSettings()
	return &CatalogBackupBundle{
		Kind:      "cad-studio-catalog-backup",
		Version:   2,
		CreatedAt: nowISO(),
		Projects:  projects,
		Resources: resMap,
		Templates: tpls,
		Snapshots: snapMap,
		Settings:  settings,
	}, nil
}

func (s *Store) ImportCatalogBackup(bundle *CatalogBackupBundle) error {
	if bundle == nil || bundle.Kind != "cad-studio-catalog-backup" {
		return fmt.Errorf("无效的备份格式标识")
	}
	if len(bundle.Projects) == 0 {
		return fmt.Errorf("备份中不包含任何工程记录")
	}
	if bundle.Settings != nil {
		if err := s.PutSettings(bundle.Settings); err != nil {
			return err
		}
	}
	for _, t := range bundle.Templates {
		_, _ = s.UpsertTemplate(t)
	}
	for _, p := range bundle.Projects {
		existing, _ := s.GetProject(p.ID)
		if existing == nil {
			_, _ = s.CreateProject(p.ID, p.Code, p.Name, p.Category, p.Description, p.Sample)
		} else {
			_, _ = s.UpdateProject(p.ID, p.Name, p.Category, p.Description, p.Status)
		}
		for _, snap := range bundle.Snapshots[p.ID] {
			_, _ = s.db.Exec(`DELETE FROM workspace_snapshots WHERE id = ?`, snap.ID)
			_, _ = s.CreateSnapshot(snap)
		}
	}
	return nil
}

// ExportFullArchiveZip writes a complete archive containing manifest.json + all raw immutable blobs + derived artifacts.
func (s *Store) ExportFullArchiveZip(w io.Writer) error {
	zw := zip.NewWriter(w)
	defer zw.Close()

	bundle, err := s.ExportCatalogBackup()
	if err != nil {
		return err
	}
	manifestBytes, err := json.MarshalIndent(bundle, "", "  ")
	if err != nil {
		return err
	}
	mf, err := zw.Create("manifest.json")
	if err != nil {
		return err
	}
	if _, err := io.Copy(mf, bytes.NewReader(manifestBytes)); err != nil {
		return err
	}

	for _, sub := range []string{"blobs", "artifacts"} {
		base := filepath.Join(s.dataDir, sub)
		_ = filepath.Walk(base, func(path string, info os.FileInfo, walkErr error) error {
			if walkErr != nil || info == nil || info.IsDir() {
				return nil
			}
			if strings.HasSuffix(info.Name(), ".tmp") {
				return nil
			}
			rel, relErr := filepath.Rel(s.dataDir, path)
			if relErr != nil {
				return nil
			}
			zf, cErr := zw.Create(filepath.ToSlash(rel))
			if cErr != nil {
				return cErr
			}
			src, oErr := os.Open(path)
			if oErr != nil {
				return nil
			}
			defer src.Close()
			_, _ = io.Copy(zf, src)
			return nil
		})
	}
	return nil
}
