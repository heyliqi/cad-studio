package converter

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// DwgBridge invokes an administrator-supplied external CLI tool via OS process execution
// (configured by CAD_DWG_CONVERTER_CMD, using placeholders {input} and {output}).
// It never statically or dynamically links GPL libraries into CAD Studio, and never mutates the source DWG.
type DwgBridge struct {
	CommandTemplate string
}

func NewDwgBridgeFromEnv() *DwgBridge {
	return &DwgBridge{
		CommandTemplate: strings.TrimSpace(os.Getenv("CAD_DWG_CONVERTER_CMD")),
	}
}

func (b *DwgBridge) IsConfigured() bool {
	return b != nil && b.CommandTemplate != ""
}

func (b *DwgBridge) ConvertToDerivedDxf(parentCtx context.Context, inputDwgPath, outputDxfPath string) error {
	if !b.IsConfigured() {
		return fmt.Errorf("external DWG converter is not configured")
	}
	if err := os.MkdirAll(filepath.Dir(outputDxfPath), 0o755); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(parentCtx, 90*time.Second)
	defer cancel()

	// Safely substitute {input} and {output} via environment variables passed to sh -c
	// or explicit token replacement without shell injection.
	tokens := strings.Fields(b.CommandTemplate)
	if len(tokens) == 0 {
		return fmt.Errorf("empty converter command")
	}
	args := make([]string, 0, len(tokens)-1)
	replacedInput := false
	replacedOutput := false
	for i, tok := range tokens {
		if i == 0 {
			continue
		}
		switch tok {
		case "{input}":
			args = append(args, inputDwgPath)
			replacedInput = true
		case "{output}":
			args = append(args, outputDxfPath)
			replacedOutput = true
		default:
			args = append(args, tok)
		}
	}
	if !replacedInput {
		args = append(args, inputDwgPath)
	}
	if !replacedOutput {
		args = append(args, outputDxfPath)
	}

	cmd := exec.CommandContext(ctx, tokens[0], args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("external dwg converter failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	info, statErr := os.Stat(outputDxfPath)
	if statErr != nil || info.Size() == 0 {
		return fmt.Errorf("external dwg converter produced no output file")
	}
	return nil
}
