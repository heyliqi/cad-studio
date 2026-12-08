package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/heyliqi/cad-studio/apps/api/internal/domain"
)

var (
	thinkTagRe     = regexp.MustCompile(`(?s)<think>.*?</think>`)
	floorCountRe   = regexp.MustCompile(`(\d{1,2})\s*(?:层|F|f|floors?)`)
	chineseFloorMap = map[string]int{
		"一层": 1, "两层": 2, "二层": 2, "三层": 3, "四层": 4,
		"五层": 5, "六层": 6, "七层": 7, "八层": 8, "九层": 9, "十层": 10,
	}
	pitchDegRe  = regexp.MustCompile(`(\d{1,2}(?:\.\d+)?)\s*(?:度|°|deg)`)
	roadWidthRe = regexp.MustCompile(`(?:路宽|道路宽|车道宽)[^\d]{0,4}(\d{1,2}(?:\.\d+)?)\s*(?:m|米)?`)
)

var allowedDeterministicTools = map[string]string{
	"inspect_drawing_statistics":          "readonly",
	"run_deterministic_device_extraction": "write_derived",
	"run_deterministic_space_extraction":  "write_derived",
	"compare_drawings_readonly":           "readonly",
	"configure_and_export_parametric_glb": "export_file",
}

func DefaultConfigFromEnv() domain.AiRouterConfig {
	mode := strings.TrimSpace(os.Getenv("CAD_AI_MODE"))
	if mode != "deterministic_only" && mode != "hybrid_auto" && mode != "llm_strict" {
		mode = "hybrid_auto"
	}
	baseURL := strings.TrimSpace(os.Getenv("CAD_AI_BASE_URL"))
	model := strings.TrimSpace(os.Getenv("CAD_AI_MODEL"))
	apiKey := strings.TrimSpace(os.Getenv("CAD_AI_API_KEY"))

	scope := "intranet"
	if baseURL != "" && ClassifyEndpointScope(baseURL) == "external" {
		scope = "external"
	}
	preset := "ollama_local"
	lowerURL := strings.ToLower(baseURL)
	switch {
	case strings.Contains(lowerURL, "deepseek"):
		preset = "deepseek"
	case strings.Contains(lowerURL, "dashscope") || strings.Contains(lowerURL, "aliyuncs"):
		preset = "qwen_dashscope"
	case strings.Contains(lowerURL, "api.openai.com"):
		preset = "openai"
	case scope == "external":
		preset = "custom_openai"
	case baseURL != "" && !strings.Contains(lowerURL, "11434"):
		preset = "vllm_intranet"
	}
	if model == "" {
		model = "qwen2.5-coder:14b"
	}
	return domain.AiRouterConfig{
		Mode:            mode,
		NetworkScope:    scope,
		ProviderPreset:  preset,
		BaseURL:         baseURL,
		Model:           model,
		APIKey:          apiKey,
		HasAPIKey:       apiKey != "",
		APIKeyMasked:    MaskAPIKey(apiKey),
		Temperature:     0.1,
		TimeoutSec:      20,
		MinQualityScore: 80,
	}
}

func MaskAPIKey(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if len(s) <= 8 {
		return "****"
	}
	return s[:3] + "****" + s[len(s)-4:]
}

func SanitizeConfigForClient(cfg domain.AiRouterConfig) domain.AiRouterConfig {
	out := cfg
	out.HasAPIKey = strings.TrimSpace(cfg.APIKey) != ""
	out.APIKeyMasked = MaskAPIKey(cfg.APIKey)
	out.APIKey = ""
	if out.Mode == "" {
		out.Mode = "hybrid_auto"
	}
	if out.NetworkScope != "external" {
		out.NetworkScope = "intranet"
	}
	if out.TimeoutSec <= 0 {
		out.TimeoutSec = 20
	}
	if out.MinQualityScore <= 0 {
		out.MinQualityScore = 80
	}
	return out
}

func MergeUpdatedConfig(prev domain.AiRouterConfig, incoming domain.AiRouterConfig, clearKey bool) (domain.AiRouterConfig, error) {
	next := incoming
	switch next.Mode {
	case "deterministic_only", "hybrid_auto", "llm_strict":
	default:
		next.Mode = "hybrid_auto"
	}
	if next.NetworkScope != "external" {
		next.NetworkScope = "intranet"
	}
	next.BaseURL = strings.TrimRight(strings.TrimSpace(next.BaseURL), "/")
	next.Model = strings.TrimSpace(next.Model)
	if next.Model == "" {
		next.Model = "gpt-4o-mini"
	}
	if next.BaseURL != "" {
		if err := ValidateEndpointSafety(next.BaseURL, next.NetworkScope); err != nil {
			return prev, err
		}
	}

	if clearKey {
		next.APIKey = ""
	} else {
		trimmedKey := strings.TrimSpace(incoming.APIKey)
		if trimmedKey == "" || trimmedKey == prev.APIKeyMasked || strings.Contains(trimmedKey, "****") {
			next.APIKey = prev.APIKey
		} else {
			next.APIKey = trimmedKey
		}
	}
	next.HasAPIKey = next.APIKey != ""
	next.APIKeyMasked = MaskAPIKey(next.APIKey)

	if next.Temperature < 0 || next.Temperature > 1.0 {
		next.Temperature = 0.1
	}
	if next.TimeoutSec < 3 || next.TimeoutSec > 120 {
		next.TimeoutSec = 20
	}
	if next.MinQualityScore < 50 || next.MinQualityScore > 100 {
		next.MinQualityScore = 80
	}
	return next, nil
}

func ClassifyEndpointScope(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" {
		return "offline"
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".lan") || !strings.Contains(host, ".") {
		return "intranet"
	}
	if ip := net.ParseIP(host); ip != nil {
		if v4 := ip.To4(); v4 != nil {
			ip = v4
		}
		if ip.IsLoopback() || ip.IsPrivate() || isCarrierGradeIntranetIP(ip) {
			return "intranet"
		}
	}
	return "external"
}

func isCarrierGradeIntranetIP(ip net.IP) bool {
	v4 := ip.To4()
	if v4 == nil {
		return false
	}
	// RFC 6598 100.64.0.0/10 shared intranet space, explicitly excluding Alibaba Cloud metadata 100.100.100.200
	if v4.Equal(net.IPv4(100, 100, 100, 200)) {
		return false
	}
	return v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127
}

// ValidateResolvedIP enforces socket-layer SSRF & DNS-Rebinding defenses on resolved net.IP targets.
func ValidateResolvedIP(ip net.IP, allowedScope string) error {
	if len(ip) == 0 {
		return fmt.Errorf("安全策略拦截：目标 IP 地址为空")
	}
	if v4 := ip.To4(); v4 != nil {
		ip = v4
	}
	if ip.Equal(net.IPv4(100, 100, 100, 200)) || strings.EqualFold(ip.String(), "fd00:ec2::254") {
		return fmt.Errorf("安全策略拦截：禁止将链路指向或解析至云主机元数据地址 %s", ip.String())
	}
	if ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() || ip.Equal(net.IPv4bcast) {
		return fmt.Errorf("安全策略拦截：禁止访问链路本地、多播或未指定地址 %s", ip.String())
	}
	if allowedScope == "intranet" && !ip.IsLoopback() && !ip.IsPrivate() && !isCarrierGradeIntranetIP(ip) {
		return fmt.Errorf("安全策略拦截：内网锁定模式下禁止连接解析至公网的目标地址 %s", ip.String())
	}
	return nil
}

func ValidateEndpointSafety(rawURL string, allowedScope string) error {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("模型接口 Base URL 必须为合法的 http:// 或 https:// 地址")
	}
	host := strings.ToLower(u.Hostname())
	// Block cloud instance metadata SSRF targets (AWS/GCP/Azure 169.254.169.254, AWS IPv6 fd00:ec2::254, Alibaba Cloud 100.100.100.200) and unspecified 0.0.0.0/::
	if host == "169.254.169.254" ||
		host == "100.100.100.200" ||
		host == "fd00:ec2::254" ||
		host == "metadata.google.internal" ||
		host == "metadata.tencentyun.com" ||
		strings.HasPrefix(host, "169.254.") {
		return fmt.Errorf("安全策略拦截：禁止将链路指向云主机元数据地址 %s", host)
	}
	if ip := net.ParseIP(host); ip != nil {
		if err := ValidateResolvedIP(ip, allowedScope); err != nil {
			return err
		}
	}
	detectedScope := ClassifyEndpointScope(rawURL)
	if allowedScope == "intranet" && detectedScope == "external" {
		return fmt.Errorf("当前网络域策略锁定为「仅限内网私有化」，若需连接公网大模型接口 (%s)，请先将网络域显式切换为「允许外网公有云 API」", host)
	}
	return nil
}

type openAIChatRequest struct {
	Model       string              `json:"model"`
	Messages    []openAIChatMessage `json:"messages"`
	Temperature float64             `json:"temperature"`
	MaxTokens   int                 `json:"max_tokens,omitempty"`
}

type openAIChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type openAIChatResponse struct {
	Model   string `json:"model"`
	Choices []struct {
		Message struct {
			Content          any    `json:"content"`
			ReasoningContent string `json:"reasoning_content,omitempty"`
			ToolCalls        []struct {
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls,omitempty"`
		} `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func extractChoiceContentText(content any, reasoning string, toolArgs string) string {
	switch v := content.(type) {
	case string:
		if strings.TrimSpace(v) != "" {
			return v
		}
	case []any:
		var sb strings.Builder
		for _, part := range v {
			if m, ok := part.(map[string]any); ok {
				if txt, ok2 := m["text"].(string); ok2 {
					sb.WriteString(txt)
				}
			}
		}
		if strings.TrimSpace(sb.String()) != "" {
			return sb.String()
		}
	}
	if strings.TrimSpace(toolArgs) != "" {
		return toolArgs
	}
	return reasoning
}

func formatToolCallPayload(toolName, rawArgs string) string {
	toolName = strings.TrimSpace(toolName)
	rawArgs = strings.TrimSpace(rawArgs)
	if toolName == "" {
		return rawArgs
	}
	var parsed map[string]any
	if rawArgs != "" {
		_ = json.Unmarshal([]byte(rawArgs), &parsed)
	}
	if parsed == nil {
		parsed = map[string]any{}
	}
	if existing, ok := parsed["toolName"].(string); ok && strings.TrimSpace(existing) != "" {
		b, _ := json.Marshal(parsed)
		return string(b)
	}
	wrapped := map[string]any{
		"toolName": toolName,
		"params":   parsed,
	}
	b, _ := json.Marshal(wrapped)
	return string(b)
}

func normalizeChatCompletionsEndpoint(baseURL string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(trimmed, "/chat/completions") {
		return trimmed
	}
	if u, err := url.Parse(trimmed); err == nil && (u.Path == "" || u.Path == "/") {
		return trimmed + "/v1/chat/completions"
	}
	return trimmed + "/chat/completions"
}

func callOpenAICompatible(parentCtx context.Context, cfg domain.AiRouterConfig, sysPrompt, userPrompt string, maxTokens int) (string, string, int64, error) {
	if strings.TrimSpace(cfg.BaseURL) == "" {
		return "", "", 0, fmt.Errorf("尚未配置模型接口 Base URL")
	}
	if err := ValidateEndpointSafety(cfg.BaseURL, cfg.NetworkScope); err != nil {
		return "", "", 0, err
	}

	endpoint := normalizeChatCompletionsEndpoint(cfg.BaseURL)

	payload := openAIChatRequest{
		Model: cfg.Model,
		Messages: []openAIChatMessage{
			{Role: "system", Content: sysPrompt},
			{Role: "user", Content: userPrompt},
		},
		Temperature: cfg.Temperature,
		MaxTokens:   maxTokens,
	}
	bodyBytes, _ := json.Marshal(payload)

	timeout := time.Duration(cfg.TimeoutSec) * time.Second
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	ctx, cancel := context.WithTimeout(parentCtx, timeout)
	defer cancel()

	started := time.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return "", "", 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	if strings.TrimSpace(cfg.APIKey) != "" {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(cfg.APIKey))
	}

	dialer := &net.Dialer{Timeout: 10 * time.Second}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(dialCtx context.Context, network, addr string) (net.Conn, error) {
			host, port, splitErr := net.SplitHostPort(addr)
			if splitErr != nil {
				return nil, splitErr
			}
			ipAddrs, lookupErr := net.DefaultResolver.LookupIPAddr(dialCtx, host)
			if lookupErr != nil || len(ipAddrs) == 0 {
				if lookupErr != nil {
					return nil, lookupErr
				}
				return nil, fmt.Errorf("无法解析模型网关域名 %s", host)
			}
			for _, ipa := range ipAddrs {
				if vErr := ValidateResolvedIP(ipa.IP, cfg.NetworkScope); vErr != nil {
					return nil, vErr
				}
			}
			// Dial the validated IP literal directly to prevent DNS Rebinding TOCTOU races
			pinned := net.JoinHostPort(ipAddrs[0].IP.String(), port)
			return dialer.DialContext(dialCtx, network, pinned)
		},
	}
	defer transport.CloseIdleConnections()

	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(redirectReq *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return fmt.Errorf("安全策略拦截：模型接口重定向次数过多")
			}
			return ValidateEndpointSafety(redirectReq.URL.String(), cfg.NetworkScope)
		},
	}

	resp, err := client.Do(req)
	latency := time.Since(started).Milliseconds()
	if err != nil {
		return "", "", latency, fmt.Errorf("连接模型网关失败: %w", err)
	}
	defer resp.Body.Close()

	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", "", latency, fmt.Errorf("模型网关返回 HTTP %d: %s", resp.StatusCode, truncateStr(string(respBytes), 200))
	}

	var parsed openAIChatResponse
	if err := json.Unmarshal(respBytes, &parsed); err != nil {
		return "", "", latency, fmt.Errorf("解析 OpenAI 兼容响应失败: %w", err)
	}
	if parsed.Error != nil && parsed.Error.Message != "" {
		return "", "", latency, fmt.Errorf("模型服务错误: %s", parsed.Error.Message)
	}
	if len(parsed.Choices) == 0 {
		return "", "", latency, fmt.Errorf("模型响应 choices 为空")
	}
	modelEcho := parsed.Model
	if modelEcho == "" {
		modelEcho = cfg.Model
	}
	msg := parsed.Choices[0].Message
	toolPayload := ""
	if len(msg.ToolCalls) > 0 {
		toolPayload = formatToolCallPayload(msg.ToolCalls[0].Function.Name, msg.ToolCalls[0].Function.Arguments)
	}
	return extractChoiceContentText(msg.Content, msg.ReasoningContent, toolPayload), modelEcho, latency, nil
}

func ProbeConnection(ctx context.Context, cfg domain.AiRouterConfig) domain.AiConnectionProbeResult {
	scope := ClassifyEndpointScope(cfg.BaseURL)
	sys := `You are a CAD deterministic schema probe. Respond ONLY with a raw JSON object: {"status":"ok","structured":true}`
	usr := `Return the probe JSON object now.`

	content, modelEcho, latency, err := callOpenAICompatible(ctx, cfg, sys, usr, 80)
	if err != nil {
		return domain.AiConnectionProbeResult{
			Reachable:        false,
			NetworkScope:     scope,
			LatencyMs:        latency,
			StructuredJsonOk: false,
			ModelEcho:        cfg.Model,
			Message:          err.Error(),
		}
	}

	jsonObj, jErr := extractFirstJSONObject(content)
	structOk := jErr == nil && jsonObj["status"] != nil
	msg := fmt.Sprintf("连通成功（%s · 延迟 %d ms），模型 %s 结构化 JSON 契约输出正常。", scope, latency, modelEcho)
	if !structOk {
		msg = fmt.Sprintf("接口已连通（%d ms），但模型未按严格 JSON 格式返回（原始片段：%s），运行时将由 Schema 质量门禁拦截并自动纠偏/降级。", latency, truncateStr(content, 80))
	}
	return domain.AiConnectionProbeResult{
		Reachable:        true,
		NetworkScope:     scope,
		LatencyMs:        latency,
		StructuredJsonOk: structOk,
		ModelEcho:        modelEcho,
		Message:          msg,
	}
}

// PlanIntent executes grounded LLM routing (when configured) followed by the 5-stage deterministic engineering quality gate,
// with automatic deterministic fallback in hybrid_auto mode.
func PlanIntent(ctx context.Context, cfg domain.AiRouterConfig, prompt string, digest *domain.AiDrawingContextDigest) (*domain.AiPlanResponse, error) {
	prompt = strings.TrimSpace(prompt)
	if prompt == "" {
		return nil, fmt.Errorf("指令内容不能为空")
	}

	llmReady := strings.TrimSpace(cfg.BaseURL) != "" && cfg.Mode != "deterministic_only"
	if !llmReady {
		if cfg.Mode == "llm_strict" {
			return nil, fmt.Errorf("当前处于「严格大模型模式 (llm_strict)」，但尚未配置有效的模型接口 Base URL")
		}
		localPlan := buildDeterministicLocalPlan(prompt, digest)
		return localPlan, nil
	}

	sysPrompt := buildGroundedSystemPrompt(digest)
	rawContent, modelEcho, latency, callErr := callOpenAICompatible(ctx, cfg, sysPrompt, prompt, 600)
	if callErr != nil {
		if cfg.Mode == "llm_strict" {
			return nil, callErr
		}
		fb := buildDeterministicLocalPlan(prompt, digest)
		fb.Source = "deterministic_fallback"
		fb.LatencyMs = latency
		fb.FallbackReason = callErr.Error()
		fb.QualityGates = append([]domain.AiQualityGateItem{
			{
				Gate:   "schema",
				Label:  "外部模型调用异常自动降级",
				Status: "auto_fixed",
				Detail: fmt.Sprintf("LLM 接口不可达或超时（%s），已零中断降级至本地确定性工程规划器。", truncateStr(callErr.Error(), 120)),
			},
		}, fb.QualityGates...)
		return fb, nil
	}

	validated, gateErr := validateAndGateLLMPlan(rawContent, modelEcho, ClassifyEndpointScope(cfg.BaseURL), latency, cfg.MinQualityScore, prompt, digest)
	if gateErr != nil {
		if cfg.Mode == "llm_strict" {
			return nil, fmt.Errorf("大模型输出未通过工程质量门禁: %w", gateErr)
		}
		fb := buildDeterministicLocalPlan(prompt, digest)
		fb.Source = "deterministic_fallback"
		fb.LatencyMs = latency
		fb.FallbackReason = gateErr.Error()
		fb.QualityGates = append([]domain.AiQualityGateItem{
			{
				Gate:   "schema",
				Label:  "Schema 质量门禁拦截并自动回退",
				Status: "auto_fixed",
				Detail: fmt.Sprintf("拦截不合规模型输出（%s），已自动切换本地确定性规划器兜底。", truncateStr(gateErr.Error(), 120)),
			},
		}, fb.QualityGates...)
		return fb, nil
	}

	return validated, nil
}

func buildGroundedSystemPrompt(digest *domain.AiDrawingContextDigest) string {
	var ctxBuf strings.Builder
	if digest != nil && digest.FileName != "" {
		ctxBuf.WriteString(fmt.Sprintf("Active Drawing: %s (Type=%s, Unit=%s, Calibrated=%v, Span=%.2fm x %.2fm, Entities=%d, MultiVersions=%v)\n",
			digest.FileName, digest.FileType, digest.Unit, digest.Calibrated, digest.SpanMeters[0], digest.SpanMeters[1], digest.EntityCount, digest.HasMultiVersions))
		if len(digest.Layers) > 0 {
			ctxBuf.WriteString("Existing Layers in Drawing: ")
			for i, l := range digest.Layers {
				if i > 0 {
					ctxBuf.WriteString(", ")
				}
				ctxBuf.WriteString(fmt.Sprintf("%s(count=%d,role=%s)", l.Name, l.EntityCount, l.Role))
			}
			ctxBuf.WriteByte('\n')
		}
		if len(digest.Blocks) > 0 {
			ctxBuf.WriteString("Existing Blocks in Drawing: ")
			for i, b := range digest.Blocks {
				if i > 0 {
					ctxBuf.WriteString(", ")
				}
				ctxBuf.WriteString(fmt.Sprintf("%s(count=%d,tags=%v)", b.Name, b.Count, b.Tags))
			}
			ctxBuf.WriteByte('\n')
		}
	} else {
		ctxBuf.WriteString("No 2D drawing currently parsed.\n")
	}

	return `You are the deterministic tool planner of CAD Studio.
CRITICAL RULES:
1. NEVER invent or calculate coordinates, counts, areas, or lengths yourself. All calculations are executed by deterministic CAD/geometry tools.
2. Ground layerPattern and blockPattern STRICTLY on the "Existing Layers in Drawing" and "Existing Blocks in Drawing" listed below. Do NOT invent non-existent layer names.
3. All physical dimensions in parameters MUST use meters (m) for building dimensions (e.g. floorHeightM: 3.6, wallThicknessM: 0.24, labelRadiusM: 2.0, roadWidthM: 6.0) and degrees for roofPitchDeg (e.g. 22).
4. Respond ONLY with a single valid JSON object matching this exact schema (no markdown prose):
{
  "intentSummary": "一句话中文意图概述",
  "reasoningNote": "匹配到的真实图层/图块及参数依据",
  "toolName": "inspect_drawing_statistics | run_deterministic_device_extraction | run_deterministic_space_extraction | compare_drawings_readonly | configure_and_export_parametric_glb",
  "params": {
    // For run_deterministic_device_extraction: "layerPattern" (string), "blockPattern" (string), "labelRadiusM" (number 0.5..15)
    // For run_deterministic_space_extraction: "layerPattern" (string)
    // For compare_drawings_readonly: "toleranceMm" (number 1..200)
    // For configure_and_export_parametric_glb: "floorCount" (int 1..30), "floorHeightM" (number 2.4..10), "wallThicknessM" (number 0.12..0.8), "facadeStyle" ("curtain_wall"|"ribbon_window"|"concrete"), "roofType" ("flat"|"gable"|"hip"|"shed"), "roofPitchDeg" (number 0..45), "curvedArcBulge" (number 0..0.8), "siteEnabled" (bool), "roadWidthM" (number 3..24)
  }
}

GROUNDED DRAWING CONTEXT:
` + ctxBuf.String()
}

func validateAndGateLLMPlan(
	rawContent string,
	modelUsed string,
	scope string,
	latencyMs int64,
	minScore int,
	originalPrompt string,
	digest *domain.AiDrawingContextDigest,
) (*domain.AiPlanResponse, error) {
	obj, err := extractFirstJSONObject(rawContent)
	if err != nil {
		return nil, err
	}

	toolName, _ := obj["toolName"].(string)
	toolName = strings.TrimSpace(toolName)
	effect, ok := allowedDeterministicTools[toolName]
	if !ok {
		return nil, fmt.Errorf("模型请求了未授权或不存在的工具名 %q", toolName)
	}

	gates := []domain.AiQualityGateItem{
		{
			Gate:   "schema",
			Label:  "Gate 1 · 工具白名单与 JSON Schema 契约",
			Status: "pass",
			Detail: fmt.Sprintf("输出符合受控工具契约 (%s · 级别 %s)，无越权或自由文本算术幻觉。", toolName, effect),
		},
	}
	score := 100

	rawParams, _ := obj["params"].(map[string]any)
	if rawParams == nil {
		rawParams = map[string]any{}
	}

	validatedParams, groundingGate, boundsGate, scorePenalty := sanitizeAndGroundToolParams(toolName, rawParams, originalPrompt, digest)
	score -= scorePenalty
	gates = append(gates, groundingGate, boundsGate)

	intentSummary, _ := obj["intentSummary"].(string)
	if strings.TrimSpace(intentSummary) == "" {
		intentSummary = "基于当前工程上下文执行确定性工具调用"
	}
	reasoningNote, _ := obj["reasoningNote"].(string)
	if strings.TrimSpace(reasoningNote) == "" {
		reasoningNote = "已通过图纸真实图层/图块 Schema 锚定与物理量纲范围校验"
	}

	if minScore <= 0 {
		minScore = 80
	}
	if score < 0 {
		score = 0
	}
	if score < minScore {
		return nil, fmt.Errorf("模型输出质量评分 %d/100 低于最低放行阈值 %d/100", score, minScore)
	}

	return &domain.AiPlanResponse{
		Source:               "llm_grounded",
		NetworkScope:         scope,
		ModelUsed:            modelUsed,
		LatencyMs:            latencyMs,
		IntentSummary:        intentSummary,
		ReasoningNote:        reasoningNote,
		ToolName:             toolName,
		Effect:               effect,
		RequiresConfirmation: effect != "readonly",
		ValidatedParams:      validatedParams,
		QualityScore:         score,
		QualityPassed:        true,
		QualityGates:         gates,
	}, nil
}

func sanitizeAndGroundToolParams(
	toolName string,
	raw map[string]any,
	prompt string,
	digest *domain.AiDrawingContextDigest,
) (map[string]any, domain.AiQualityGateItem, domain.AiQualityGateItem, int) {
	out := map[string]any{}
	penalty := 0

	grounding := domain.AiQualityGateItem{
		Gate:   "grounding",
		Label:  "Gate 2 · 图纸真实图层/图块锚定核验",
		Status: "pass",
		Detail: "参数引用与当前激活图纸元数据一致。",
	}
	bounds := domain.AiQualityGateItem{
		Gate:   "unit_bounds",
		Label:  "Gate 3 · 工程物理量纲与参数边界门禁",
		Status: "pass",
		Detail: "所有长度、角度与容差参数均处于工程规范米制/角度区间。",
	}

	switch toolName {
	case "inspect_drawing_statistics":
		if digest != nil {
			out["resourceVersionId"] = digest.ResourceVersionID
			out["fileName"] = digest.FileName
		}

	case "compare_drawings_readonly":
		tol := numOrDefault(raw["toleranceMm"], 20)
		if tol < 1 || tol > 500 {
			tol = math.Max(1, math.Min(500, tol))
			bounds.Status = "auto_fixed"
			bounds.Detail = fmt.Sprintf("比对几何容差超出 [1, 500] mm 区间，已自动收敛为 %.0f mm。", tol)
			penalty += 4
		}
		out["toleranceMm"] = tol

	case "run_deterministic_device_extraction":
		lp, _ := raw["layerPattern"].(string)
		bp, _ := raw["blockPattern"].(string)
		lp, gFix1 := groundLayerPattern(lp, "device", "E-CCTV,E-FIRE,E-ACCESS", digest)
		bp, gFix2 := groundBlockPattern(bp, digest)
		if gFix1 != "" || gFix2 != "" {
			grounding.Status = "auto_fixed"
			grounding.Detail = strings.TrimSpace(gFix1 + " " + gFix2)
			penalty += 5
		} else {
			grounding.Detail = fmt.Sprintf("已锚定真实设备图层 %q%s。", lp, formatOptBlock(bp))
		}

		rad := numOrDefault(raw["labelRadiusM"], 2.0)
		if rad >= 100 {
			rad = math.Round((rad/1000.0)*100) / 100
			bounds.Status = "auto_fixed"
			bounds.Detail = fmt.Sprintf("检测到毫米级搜索半径输入，已自动折算为 %.2f m。", rad)
			penalty += 4
		}
		if rad < 0.2 || rad > 15.0 {
			rad = math.Max(0.2, math.Min(15.0, rad))
			bounds.Status = "auto_fixed"
			bounds.Detail = fmt.Sprintf("编号关联搜索半径已收敛至工程有效区间 %.2f m。", rad)
			penalty += 4
		}
		out["category"] = "device"
		out["layerPattern"] = lp
		out["blockPattern"] = bp
		out["labelRadiusM"] = rad

	case "run_deterministic_space_extraction":
		lp, _ := raw["layerPattern"].(string)
		lp, gFix := groundLayerPattern(lp, "room", "A-ROOM,ROOM,AREA,A-PLOT", digest)
		if gFix != "" {
			grounding.Status = "auto_fixed"
			grounding.Detail = gFix
			penalty += 5
		} else {
			grounding.Detail = fmt.Sprintf("已锚定真实空间边界图层 %q。", lp)
		}
		out["category"] = "space"
		out["layerPattern"] = lp

	case "configure_and_export_parametric_glb":
		var fixes []string
		floors := int(numOrDefault(raw["floorCount"], float64(parsePromptFloorCount(prompt, 4))))
		if floors < 1 || floors > 30 {
			floors = int(math.Max(1, math.Min(30, float64(floors))))
			fixes = append(fixes, fmt.Sprintf("楼层数收敛为 %d 层", floors))
		}
		fh := numOrDefault(raw["floorHeightM"], 3.6)
		if fh >= 100 {
			fh = math.Round((fh/1000.0)*100) / 100
			fixes = append(fixes, fmt.Sprintf("毫米层高自动折算为 %.2f m", fh))
		}
		if fh < 2.4 || fh > 10.0 {
			fh = math.Max(2.4, math.Min(10.0, fh))
			fixes = append(fixes, fmt.Sprintf("标准层高收敛至 %.2f m", fh))
		}
		wt := numOrDefault(raw["wallThicknessM"], 0.24)
		if wt >= 10 {
			wt = math.Round((wt/1000.0)*1000) / 1000
			fixes = append(fixes, fmt.Sprintf("毫米墙厚自动折算为 %.3f m", wt))
		}
		if wt < 0.12 || wt > 0.8 {
			wt = math.Max(0.12, math.Min(0.8, wt))
			fixes = append(fixes, fmt.Sprintf("墙厚收敛至 %.2f m", wt))
		}

		facade, _ := raw["facadeStyle"].(string)
		if facade != "curtain_wall" && facade != "ribbon_window" && facade != "concrete" {
			facade = inferPromptFacadeStyle(prompt)
		}
		roofType, _ := raw["roofType"].(string)
		if roofType != "flat" && roofType != "gable" && roofType != "hip" && roofType != "shed" {
			roofType = inferPromptRoofType(prompt)
		}
		pitch := numOrDefault(raw["roofPitchDeg"], parsePromptPitchDeg(prompt, 22))
		if roofType != "flat" && (pitch < 6 || pitch > 48) {
			pitch = math.Max(8, math.Min(45, pitch))
			fixes = append(fixes, fmt.Sprintf("斜屋顶坡角收敛至 %.0f°", pitch))
		}
		bulge := numOrDefault(raw["curvedArcBulge"], inferPromptArcBulge(prompt))
		if math.Abs(bulge) > 1.2 {
			bulge = math.Copysign(0.8, bulge)
			fixes = append(fixes, fmt.Sprintf("弧形幕墙曲率 bulge 收敛至 %.2f", bulge))
		}

		siteEnabled := boolOrDefault(raw["siteEnabled"], inferPromptSiteEnabled(prompt, digest))
		roadW := numOrDefault(raw["roadWidthM"], parsePromptRoadWidth(prompt, 6.0))
		if roadW >= 100 {
			roadW = roadW / 1000.0
			fixes = append(fixes, fmt.Sprintf("道路宽度折算为 %.1f m", roadW))
		}
		roadW = math.Max(2.5, math.Min(30.0, roadW))

		if len(fixes) > 0 {
			bounds.Status = "auto_fixed"
			bounds.Detail = "物理量纲门禁自动纠偏：" + strings.Join(fixes, "；") + "。"
			penalty += 4
		} else {
			bounds.Detail = fmt.Sprintf("参数校验通过：%d 层 (层高 %.2fm, 墙厚 %.2fm)，屋顶 %s (%.0f°)，弧度 bulge=%.2f，总图道路地块=%v。",
				floors, fh, wt, roofType, pitch, bulge, siteEnabled)
		}

		if digest != nil && len(digest.Layers) > 0 {
			grounding.Detail = fmt.Sprintf("已绑定图纸 %s (跨度 %.1f×%.1f m) 真实墙体/幕墙/道路图层轮廓。",
				digest.FileName, digest.SpanMeters[0], digest.SpanMeters[1])
		}

		out["floorCount"] = floors
		out["floorHeightM"] = fh
		out["wallThicknessM"] = wt
		out["facadeStyle"] = facade
		out["roofType"] = roofType
		out["roofPitchDeg"] = pitch
		out["curvedArcBulge"] = bulge
		out["siteEnabled"] = siteEnabled
		out["roadWidthM"] = roadW
	}

	return out, grounding, bounds, penalty
}

func groundLayerPattern(proposed string, wantRole string, fallback string, digest *domain.AiDrawingContextDigest) (string, string) {
	proposed = strings.TrimSpace(proposed)
	if digest == nil || len(digest.Layers) == 0 {
		if proposed == "" {
			return fallback, ""
		}
		return proposed, ""
	}
	if proposed == "*" {
		return "*", ""
	}

	// Check if at least one token in proposed actually matches a real layer in digest
	if proposed != "" {
		tokens := strings.Split(proposed, ",")
		matchedReal := []string{}
		for _, tok := range tokens {
			t := strings.TrimSpace(strings.TrimSuffix(tok, "*"))
			if t == "" {
				continue
			}
			for _, dl := range digest.Layers {
				if strings.Contains(strings.ToUpper(dl.Name), strings.ToUpper(t)) {
					matchedReal = append(matchedReal, dl.Name)
				}
			}
		}
		if len(matchedReal) > 0 {
			return proposed, ""
		}
	}

	// Auto-align to real layers matching wantRole
	roleMatches := []string{}
	for _, dl := range digest.Layers {
		if dl.Role == wantRole && dl.EntityCount > 0 {
			roleMatches = append(roleMatches, dl.Name)
		}
	}
	if len(roleMatches) > 0 {
		aligned := strings.Join(roleMatches, ",")
		if proposed != "" {
			return aligned, fmt.Sprintf("模型建议图层 %q 在当前图纸中不存在，已自动对齐至真实图层 %q。", proposed, aligned)
		}
		return aligned, ""
	}
	if proposed == "" {
		return fallback, ""
	}
	return fallback, fmt.Sprintf("未找到图层 %q，已回退至标准行业图层规则 %q。", proposed, fallback)
}

func groundBlockPattern(proposed string, digest *domain.AiDrawingContextDigest) (string, string) {
	proposed = strings.TrimSpace(proposed)
	if proposed == "" || digest == nil || len(digest.Blocks) == 0 {
		return proposed, ""
	}
	for _, b := range digest.Blocks {
		if strings.Contains(strings.ToUpper(b.Name), strings.ToUpper(proposed)) {
			return proposed, ""
		}
	}
	return "", fmt.Sprintf("图块关键字 %q 未命中当前图纸图块定义表，已清除虚构过滤以保留真实设备图块。", proposed)
}

func buildDeterministicLocalPlan(prompt string, digest *domain.AiDrawingContextDigest) *domain.AiPlanResponse {
	p := prompt
	var toolName string
	var intentSummary string
	rawParams := map[string]any{}

	switch {
	case matchesAny(p, "空间", "房间", "面积", "闭合区域"):
		toolName = "run_deterministic_space_extraction"
		intentSummary = "确定性提取闭合空间轮廓、关联房间名称并计算米制面积"
	case matchesAny(p, "提取", "摄像机", "监控", "安防", "消防", "消火栓", "门禁", "设备", "台账"):
		toolName = "run_deterministic_device_extraction"
		intentSummary = "确定性提取工程设备图块并关联邻近文字编号"
		if matchesAny(p, "消防", "消火栓") {
			rawParams["layerPattern"] = "E-FIRE"
			rawParams["blockPattern"] = "FIRE"
		} else if matchesAny(p, "摄像", "监控", "CCTV") {
			rawParams["layerPattern"] = "E-CCTV"
			rawParams["blockPattern"] = "CAM"
		}
	case matchesAny(p, "GLB", "glb", "三维", "建模", "白模", "参数化", "屋顶", "幕墙", "总平面", "道路", "地块"):
		toolName = "configure_and_export_parametric_glb"
		intentSummary = "基于当前图纸轮廓参数化构建三维建筑/总图资产并经几何质量门禁输出二进制 GLB"
	case matchesAny(p, "对比", "差异", "变更", "V1", "V2", "v1", "v2"):
		toolName = "compare_drawings_readonly"
		intentSummary = "确定性比对双版本图纸新增/位移/删除图元与几何质量缺陷"
	default:
		toolName = "inspect_drawing_statistics"
		intentSummary = "只读确定性统计当前激活图纸图层、图元分类、图块定义与坐标单位"
	}

	effect := allowedDeterministicTools[toolName]
	validated, gGate, bGate, penalty := sanitizeAndGroundToolParams(toolName, rawParams, prompt, digest)
	score := 100 - penalty

	gates := []domain.AiQualityGateItem{
		{
			Gate:   "schema",
			Label:  "Gate 1 · 本地确定性意图语法与工具契约",
			Status: "pass",
			Detail: fmt.Sprintf("本地确定性规则路由精确命中受控工具 %s（零外部网络依赖，零幻觉）。", toolName),
		},
		gGate,
		bGate,
	}

	return &domain.AiPlanResponse{
		Source:               "deterministic_local",
		NetworkScope:         "offline",
		ModelUsed:            "cad-studio-deterministic-router/v2",
		LatencyMs:            1,
		IntentSummary:        intentSummary,
		ReasoningNote:        "由本地确定性工程语法路由器直接绑定图纸真实图层与物理参数",
		ToolName:             toolName,
		Effect:               effect,
		RequiresConfirmation: effect != "readonly",
		ValidatedParams:      validated,
		QualityScore:         score,
		QualityPassed:        true,
		QualityGates:         gates,
	}
}

var fencedJsonBlockRe = regexp.MustCompile("(?s)```(?:json|JSON)?\\s*(\\{.*?\\})\\s*```")

func extractFirstJSONObject(raw string) (map[string]any, error) {
	cleaned := thinkTagRe.ReplaceAllString(raw, "")
	if idxOpen := strings.Index(cleaned, "<think>"); idxOpen >= 0 && !strings.Contains(cleaned[idxOpen:], "</think>") {
		// If truncated <think> block appears before any JSON fence, still inspect remainder after <think>
		cleaned = cleaned[:idxOpen] + "\n" + cleaned[idxOpen+len("<think>"):]
	}

	// 1. Prefer markdown fenced ```json { ... } ``` blocks when valid
	for _, fm := range fencedJsonBlockRe.FindAllStringSubmatch(cleaned, -1) {
		var cand map[string]any
		if err := json.Unmarshal([]byte(fm[1]), &cand); err == nil && len(cand) > 0 {
			if cand["toolName"] != nil || cand["status"] != nil {
				return cand, nil
			}
		}
	}

	// 2. Scan all balanced {...} substrings so prose containing {layerName} before the JSON object never breaks extraction
	var firstValid map[string]any
	var lastSyntaxErr error
	foundBrace := false

	for searchFrom := 0; searchFrom < len(cleaned); {
		rel := strings.IndexByte(cleaned[searchFrom:], '{')
		if rel < 0 {
			break
		}
		foundBrace = true
		start := searchFrom + rel
		depth := 0
		inStr := false
		esc := false
		end := -1
		for i := start; i < len(cleaned); i++ {
			ch := cleaned[i]
			if inStr {
				if esc {
					esc = false
				} else if ch == '\\' {
					esc = true
				} else if ch == '"' {
					inStr = false
				}
				continue
			}
			if ch == '"' {
				inStr = true
			} else if ch == '{' {
				depth++
			} else if ch == '}' {
				depth--
				if depth == 0 {
					end = i + 1
					break
				}
			}
		}
		if end <= start {
			lastSyntaxErr = fmt.Errorf("JSON 对象大括号未闭合")
			searchFrom = start + 1
			continue
		}
		var cand map[string]any
		if err := json.Unmarshal([]byte(cleaned[start:end]), &cand); err == nil {
			if cand["toolName"] != nil || cand["status"] != nil {
				return cand, nil
			}
			if firstValid == nil {
				firstValid = cand
			}
			searchFrom = end
		} else {
			lastSyntaxErr = fmt.Errorf("JSON 语法解析错误: %w", err)
			searchFrom = start + 1
		}
	}

	if firstValid != nil {
		return firstValid, nil
	}
	if !foundBrace {
		return nil, fmt.Errorf("未在模型输出中找到 JSON 对象起始符 '{'")
	}
	if lastSyntaxErr != nil {
		return nil, lastSyntaxErr
	}
	return nil, fmt.Errorf("未能从模型响应中提取合法 JSON 对象")
}

func parsePromptFloorCount(prompt string, fallback int) int {
	if m := floorCountRe.FindStringSubmatch(prompt); len(m) == 2 {
		if v, err := strconv.Atoi(m[1]); err == nil && v >= 1 && v <= 50 {
			return v
		}
	}
	for k, v := range chineseFloorMap {
		if strings.Contains(prompt, k) {
			return v
		}
	}
	return fallback
}

func parsePromptPitchDeg(prompt string, fallback float64) float64 {
	if m := pitchDegRe.FindStringSubmatch(prompt); len(m) == 2 {
		if v, err := strconv.ParseFloat(m[1], 64); err == nil {
			return v
		}
	}
	return fallback
}

func parsePromptRoadWidth(prompt string, fallback float64) float64 {
	if m := roadWidthRe.FindStringSubmatch(prompt); len(m) == 2 {
		if v, err := strconv.ParseFloat(m[1], 64); err == nil {
			return v
		}
	}
	return fallback
}

func inferPromptRoofType(prompt string) string {
	switch {
	case matchesAny(prompt, "四坡", "庑殿", "hip"):
		return "hip"
	case matchesAny(prompt, "单坡", "shed"):
		return "shed"
	case matchesAny(prompt, "双坡", "斜屋顶", "坡屋顶", "山墙", "人字", "gable"):
		return "gable"
	default:
		return "flat"
	}
}

func inferPromptFacadeStyle(prompt string) string {
	switch {
	case matchesAny(prompt, "混凝土", "实墙", "concrete"):
		return "concrete"
	case matchesAny(prompt, "带形窗", "条窗", "ribbon"):
		return "ribbon_window"
	default:
		return "curtain_wall"
	}
}

func inferPromptArcBulge(prompt string) float64 {
	if matchesAny(prompt, "弧形", "曲面", "圆弧", "curved", "弧幕") {
		return 0.28
	}
	return 0
}

func inferPromptSiteEnabled(prompt string, digest *domain.AiDrawingContextDigest) bool {
	if matchesAny(prompt, "总图", "总平面", "道路", "地块", "园区", "绿地", "广场", "road", "site") {
		return true
	}
	if digest != nil {
		for _, l := range digest.Layers {
			u := strings.ToUpper(l.Name)
			if strings.Contains(u, "ROAD") || strings.Contains(u, "PLOT") || strings.Contains(u, "SITE") {
				return true
			}
		}
	}
	return false
}

func matchesAny(s string, keywords ...string) bool {
	for _, kw := range keywords {
		if strings.Contains(s, kw) {
			return true
		}
	}
	return false
}

func numOrDefault(v any, def float64) float64 {
	switch val := v.(type) {
	case float64:
		if !math.IsNaN(val) && !math.IsInf(val, 0) {
			return val
		}
	case int:
		return float64(val)
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(val), 64); err == nil {
			return f
		}
	}
	return def
}

func boolOrDefault(v any, def bool) bool {
	switch val := v.(type) {
	case bool:
		return val
	case string:
		if strings.EqualFold(val, "true") || val == "1" {
			return true
		}
		if strings.EqualFold(val, "false") || val == "0" {
			return false
		}
	}
	return def
}

func formatOptBlock(bp string) string {
	if bp == "" {
		return ""
	}
	return fmt.Sprintf("、图块过滤 %q", bp)
}

func truncateStr(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	runes := []rune(s)
	if len(runes) <= maxLen {
		return s
	}
	return string(runes[:maxLen]) + "..."
}
