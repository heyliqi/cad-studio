package converter

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
)

// DwgBridge invokes an administrator-supplied external CLI tool via OS process execution
// (configured by CAD_DWG_CONVERTER_CMD, supporting {input}, {output}, {input_dir}, {output_dir}, {input_name}, {input_stem}).
// It never statically or dynamically links GPL libraries into CAD Studio, and never mutates the immutable source DWG.
type DwgBridge struct {
	CommandTemplate string
}

func NewDwgBridgeFromEnv() *DwgBridge {
	return &DwgBridge{
		CommandTemplate: strings.TrimSpace(os.Getenv("CAD_DWG_CONVERTER_CMD")),
	}
}

func (b *DwgBridge) IsConfigured() bool {
	return b != nil && strings.TrimSpace(b.CommandTemplate) != ""
}

func splitCommandTemplate(raw string) []string {
	var tokens []string
	var cur strings.Builder
	var quote byte
	inTok := false
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if quote != 0 {
			if ch == quote {
				quote = 0
			} else if ch == '\\' && quote == '"' && i+1 < len(raw) && (raw[i+1] == '"' || raw[i+1] == '\\') {
				i++
				cur.WriteByte(raw[i])
			} else {
				cur.WriteByte(ch)
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
			inTok = true
			continue
		}
		if ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' {
			if inTok {
				tokens = append(tokens, cur.String())
				cur.Reset()
				inTok = false
			}
			continue
		}
		cur.WriteByte(ch)
		inTok = true
	}
	if inTok {
		tokens = append(tokens, cur.String())
	}
	return tokens
}

func (b *DwgBridge) ProbeBinary() bool {
	if !b.IsConfigured() {
		return false
	}
	tokens := splitCommandTemplate(b.CommandTemplate)
	if len(tokens) == 0 {
		return false
	}
	_, err := exec.LookPath(tokens[0])
	return err == nil
}

func (b *DwgBridge) ConvertToDerivedDxf(parentCtx context.Context, inputDwgPath, outputDxfPath string) error {
	if !b.IsConfigured() {
		return fmt.Errorf("external DWG converter is not configured")
	}
	if err := os.MkdirAll(filepath.Dir(outputDxfPath), 0o755); err != nil {
		return err
	}
	tokens := splitCommandTemplate(b.CommandTemplate)
	if len(tokens) == 0 {
		return fmt.Errorf("empty converter command")
	}

	// Always stage an isolated workspace so external converters never receive live immutable blobs/ paths
	// and never leave partial/corrupted files at outputDxfPath if conversion fails or times out.
	workRoot, err := os.MkdirTemp("", "cad-dwg-bridge-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(workRoot) }()

	inDir := filepath.Join(workRoot, "in")
	outDir := filepath.Join(workRoot, "out")
	if err := os.MkdirAll(inDir, 0o755); err != nil {
		return err
	}
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return err
	}

	inputName := filepath.Base(inputDwgPath)
	if !strings.HasSuffix(strings.ToLower(inputName), ".dwg") {
		inputName += ".dwg"
	}
	inputStem := strings.TrimSuffix(inputName, filepath.Ext(inputName))
	stagedInput := filepath.Join(inDir, inputName)
	if err := copyFileToPath(inputDwgPath, stagedInput, 0o444); err != nil {
		return fmt.Errorf("stage input dwg: %w", err)
	}
	stagedOutput := filepath.Join(outDir, inputStem+".dxf")

	replacer := strings.NewReplacer(
		"{input}", stagedInput,
		"{output}", stagedOutput,
		"{input_dir}", inDir,
		"{output_dir}", outDir,
		"{input_name}", inputName,
		"{input_stem}", inputStem,
	)

	replacedInput := strings.Contains(b.CommandTemplate, "{input}") || strings.Contains(b.CommandTemplate, "{input_dir}")
	replacedOutput := strings.Contains(b.CommandTemplate, "{output}") || strings.Contains(b.CommandTemplate, "{output_dir}")

	args := make([]string, 0, len(tokens)+2)
	for i := 1; i < len(tokens); i++ {
		args = append(args, replacer.Replace(tokens[i]))
	}
	if !replacedInput {
		args = append(args, stagedInput)
	}
	if !replacedOutput {
		args = append(args, stagedOutput)
	}

	ctx, cancel := context.WithTimeout(parentCtx, 90*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, tokens[0], args...)
	cmd.Dir = outDir
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("external dwg converter failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}

	// 1. Check stagedOutput first
	if info, statErr := os.Stat(stagedOutput); statErr == nil && info.Size() > 0 {
		return atomicInstallDerivedFile(stagedOutput, outputDxfPath)
	}

	// 2. Otherwise locate generated .dxf inside outDir or inDir (for directory-mode tools like ODAFileConverter or dwg2dxf default cwd output)
	for _, searchDir := range []string{outDir, inDir} {
		entries, readErr := os.ReadDir(searchDir)
		if readErr != nil {
			continue
		}
		for _, ent := range entries {
			if ent.IsDir() || !strings.HasSuffix(strings.ToLower(ent.Name()), ".dxf") {
				continue
			}
			cand := filepath.Join(searchDir, ent.Name())
			if info, sErr := os.Stat(cand); sErr == nil && info.Size() > 0 {
				return atomicInstallDerivedFile(cand, outputDxfPath)
			}
		}
	}

	return fmt.Errorf("external dwg converter produced no output DXF file")
}

func copyFileToPath(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	_ = os.Remove(dst)
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Chmod(dst, perm)
}

func atomicInstallDerivedFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	tmpFile, err := os.CreateTemp(filepath.Dir(dst), ".derived-*.dxf.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	defer func() { _ = os.Remove(tmpPath) }()

	in, err := os.Open(src)
	if err != nil {
		_ = tmpFile.Close()
		return err
	}
	defer in.Close()

	if _, err := io.Copy(tmpFile, in); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	_ = os.Chmod(tmpPath, 0o444)
	return os.Rename(tmpPath, dst)
}

// ListSupportedConverterProfiles returns verified GitHub open-source & free external CLI DWG->DXF converter options.
func ListSupportedConverterProfiles() []domain.DwgConverterProfile {
	return []domain.DwgConverterProfile{
		{
			ID:              "acadsharp-mit",
			Name:            "ACadSharp (.NET 洁净室开源库自编译 CLI)",
			RepoURL:         "https://github.com/DomCR/ACadSharp",
			License:         "MIT（宽松开源，零传染风险）",
			IsolationMode:   "进程隔离 CLI 或 MIT 原生分发",
			CommandTemplate: "acadsharp-dwg2dxf {input} {output}",
			Notes:           "GitHub 免费 MIT 许可证 C# 库（支持 AC1014~AC1032 AutoCAD 2018+ DwgReader/DxfWriter），与 Apache-2.0 / MIT 开源仓库完全兼容。",
		},
		{
			ID:              "ezdwg-mit",
			Name:            "ezdwg[dxf] (Rust 内核 + MIT ezdxf CLI/脚本)",
			RepoURL:         "https://github.com/monozukuri-ai/ezdwg",
			License:         "MIT（宽松开源，零传染风险）",
			IsolationMode:   "进程隔离 CLI / Python 脚本",
			CommandTemplate: "ezdwg convert {input} {output}",
			Notes:           "GitHub 免费 MIT 许可 Rust DWG R13~R2018 高性能读取器配合 MIT ezdxf（pip install \"ezdwg[dxf]\"），亦可通过 python3 /app/scripts/converters/ezdwg_to_dxf.py {input} {output} 调用。",
		},
		{
			ID:              "libredwg-cli",
			Name:            "GNU LibreDWG dwg2dxf (独立系统进程外挂)",
			RepoURL:         "https://github.com/LibreDWG/libredwg",
			License:         "GPL-3.0-or-later（须由部署方独立安装，主仓不打包）",
			IsolationMode:   "OS 子进程文件管道隔离（无静态/动态库链接）",
			CommandTemplate: "dwg2dxf -y --as r2018 -o {output} {input}",
			Notes:           "GitHub 上生态最成熟的 C 原生命令行工具；主项目若采用 Apache-2.0 开源，须由用户自行在宿主机或独立 Sidecar 安装外挂，勿内置进默认发行包。",
		},
		{
			ID:              "libdxfrw-cli",
			Name:            "LibreCAD libdxfrw dwg2dxf (FreeCAD 同款外挂)",
			RepoURL:         "https://github.com/LibreCAD/libdxfrw",
			License:         "GPL-2.0-or-later（须由部署方独立安装，主仓不打包）",
			IsolationMode:   "OS 子进程文件管道隔离",
			CommandTemplate: "dwg2dxf {input} -o {output} -y",
			Notes:           "LibreCAD / FreeCAD 社区常用免费 C++ 命令行转换器，支持标准 -o 输出参数。",
		},
		{
			ID:              "oda-file-converter",
			Name:            "ODA File Converter (官方免费独立目录转换工具)",
			RepoURL:         "https://www.opendesign.com/guestfiles/oda_file_converter",
			License:         "免费专有工具（禁止二次分发安装包，由用户挂载）",
			IsolationMode:   "OS 子进程临时沙箱目录转换 ({input_dir} -> {output_dir})",
			CommandTemplate: "ODAFileConverter {input_dir} {output_dir} ACAD2018 DXF 0 1 {input_name}",
			Notes:           "对高版本复杂 AutoCAD DWG 兼容性极高；DwgBridge 已原生支持 {input_dir}/{output_dir} 自动隔离目录转换。",
		},
	}
}
