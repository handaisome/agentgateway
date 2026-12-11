package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// permissionPromptTool is the MCP tool Claude Code calls for tool approvals.
const permissionPromptTool = "mcp__fleet_approval__approve"

const (
	permissionMCPName = "fleet_approval"
	permissionMCPTool = "approve"
)

// ensurePermissionMCPConfig writes the static MCP server config next to the
// runner token. The claude adapter references it with --mcp-config; the MCP
// subprocess then loads the same runner config for control-plane URL/TLS.
func ensurePermissionMCPConfig(cfg *Config) error {
	path := permissionMCPConfigPath(cfg)
	if path == "" {
		return fmt.Errorf("control.tokenFile is empty")
	}
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("resolve executable: %w", err)
	}
	exe, err = filepath.Abs(exe)
	if err != nil {
		return fmt.Errorf("resolve executable path: %w", err)
	}
	cfgPath := cfg.ConfigPath
	if cfgPath == "" {
		return fmt.Errorf("config path is empty")
	}
	doc := map[string]any{
		"mcpServers": map[string]any{
			permissionMCPName: map[string]any{
				"command": exe,
				"args":    []string{"permission-mcp", "--config", cfgPath},
			},
		},
	}
	data, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return err
	}
	return nil
}

// runPermissionMCP is the stdio MCP server entrypoint. stdout is protocol
// only; diagnostics go to stderr.
func runPermissionMCP(args []string) {
	fs := flag.NewFlagSet("permission-mcp", flag.ExitOnError)
	cfgPath := fs.String("config", "runner-config.json", "path to the JSON config file")
	_ = fs.Parse(args)

	logf := log.New(os.Stderr, "[permission-mcp] ", log.LstdFlags)
	cfg, err := loadConfig(*cfgPath)
	if err != nil {
		logf.Fatalf("config error: %v", err)
	}
	if cfg.Control.URL == "" || cfg.Control.TokenFile == "" {
		logf.Fatalf("control.url and control.tokenFile are required")
	}
	client, err := newControlClient(cfg.Control.URL, cfg)
	if err != nil {
		logf.Fatalf("control client: %v", err)
	}
	token := readToken(cfg.Control.TokenFile)
	if token == "" {
		logf.Fatalf("runner token missing at %s", cfg.Control.TokenFile)
	}
	taskID := strings.TrimSpace(os.Getenv("FLEET_TASK_ID"))
	if taskID == "" {
		logf.Fatalf("FLEET_TASK_ID is empty (runner must inject it when spawning claude)")
	}
	server := &permissionMCP{
		client:  client,
		token:   token,
		taskID:  taskID,
		log:     logf,
		timeout: permissionWindow(),
	}
	server.serve(os.Stdin, os.Stdout)
}

func permissionWindow() time.Duration {
	raw := strings.TrimSpace(os.Getenv("FLEET_PERMISSION_TIMEOUT_SECONDS"))
	if raw == "" {
		return 0 // 默认不设过期：无人值守任务等待人工的时长由人决定
	}
	var seconds int
	if _, err := fmt.Sscanf(raw, "%d", &seconds); err != nil {
		return 0
	}
	if seconds <= 0 {
		return 0
	}
	if seconds < 30 {
		seconds = 30
	}
	if seconds > 3600 {
		seconds = 3600
	}
	return time.Duration(seconds) * time.Second
}

type permissionMCP struct {
	client  *controlClient
	token   string
	taskID  string
	log     *log.Logger
	timeout time.Duration
}

type mcpRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type mcpResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *mcpError       `json:"error,omitempty"`
}

type mcpError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (s *permissionMCP) serve(in io.Reader, out io.Writer) {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	encoder := json.NewEncoder(out)
	encoder.SetEscapeHTML(false)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var req mcpRequest
		if err := json.Unmarshal(line, &req); err != nil {
			s.log.Printf("invalid MCP message: %v", err)
			continue
		}
		resp := s.handle(&req)
		if resp == nil {
			continue // notification
		}
		if err := encoder.Encode(resp); err != nil {
			s.log.Printf("write MCP response: %v", err)
			return
		}
	}
	if err := scanner.Err(); err != nil {
		s.log.Printf("read MCP stream: %v", err)
	}
}

func (s *permissionMCP) handle(req *mcpRequest) *mcpResponse {
	notification := len(req.ID) == 0 || string(req.ID) == "null"
	reply := func(result any) *mcpResponse {
		if notification {
			return nil
		}
		return &mcpResponse{JSONRPC: "2.0", ID: req.ID, Result: result}
	}
	fail := func(code int, message string) *mcpResponse {
		if notification {
			return nil
		}
		return &mcpResponse{JSONRPC: "2.0", ID: req.ID, Error: &mcpError{Code: code, Message: message}}
	}

	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		version := params.ProtocolVersion
		if version == "" {
			version = "2024-11-05"
		}
		return reply(map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "fleet-approval", "version": "0.1.0"},
		})
	case "notifications/initialized", "notifications/cancelled":
		return nil
	case "ping":
		return reply(map[string]any{})
	case "tools/list":
		return reply(map[string]any{"tools": []any{approvalTool()}})
	case "prompts/list":
		return reply(map[string]any{"prompts": []any{}})
	case "resources/list":
		return reply(map[string]any{"resources": []any{}})
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return fail(-32602, "params 必须是对象")
		}
		if params.Name != permissionMCPTool {
			return fail(-32602, "unknown tool: "+params.Name)
		}
		text := s.approve(params.Arguments)
		return reply(map[string]any{
			"content": []any{map[string]any{"type": "text", "text": text}},
			"isError": false,
		})
	default:
		return fail(-32601, "method not found: "+req.Method)
	}
}

func approvalTool() map[string]any {
	return map[string]any{
		"name":        permissionMCPTool,
		"description": "Request human approval for a tool call that requires it. Returns allow or deny.",
		"inputSchema": map[string]any{
			"type": "object",
			"properties": map[string]any{
				"tool_use_id": map[string]any{"type": "string"},
				"tool_name":   map[string]any{"type": "string"},
				"input":       map[string]any{"type": "object"},
			},
			"additionalProperties": true,
		},
	}
}

// approve reports the request to agentfleet and blocks until the platform
// decides (or the approval window expires). The returned text is the JSON
// contract Claude Code expects from --permission-prompt-tool.
func (s *permissionMCP) approve(args map[string]any) string {
	toolUseID := stringArg(args, "tool_use_id")
	toolName := stringArg(args, "tool_name")
	rawInput := args["input"]
	if strings.TrimSpace(toolName) == "" {
		toolName = "unknown"
	}
	requestID := "perm-" + randHex(16)
	body := map[string]any{
		"requestId": requestID,
		"toolUseId": toolUseID,
		"toolName":  truncate(toolName, 80),
		"inputJson": sanitizeForWire(rawInput),
		"summary":   summarize(toolName, rawInput),
	}
	if s.timeout > 0 {
		body["expiresInSeconds"] = int(s.timeout.Seconds())
		body["expiresAt"] = time.Now().Add(s.timeout).Format("2006-01-02 15:04:05")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	_, err := s.client.call(ctx, s.token, http.MethodPost, s.permissionsPath(), body)
	cancel()
	if err != nil {
		s.log.Printf("create permission %s failed: %v", requestID, err)
		return denyDecision("无法上报授权请求：" + err.Error())
	}
	s.log.Printf("permission %s requested: tool=%s task=%s wait=%s",
		requestID, toolName, s.taskID, describeWindow(s.timeout))

	var deadline time.Time
	if s.timeout > 0 {
		deadline = time.Now().Add(s.timeout)
	}
	for {
		if !deadline.IsZero() && time.Now().After(deadline) {
			return denyDecision(fmt.Sprintf("审批超时（%s）", s.timeout))
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		data, err := s.client.call(ctx, s.token, http.MethodGet, s.permissionsPath()+"/"+url.PathEscape(requestID), nil)
		cancel()
		if err != nil {
			s.log.Printf("poll permission %s: %v", requestID, err)
			time.Sleep(time.Second)
			continue
		}
		var out struct {
			Status       string          `json:"status"`
			Decision     string          `json:"decision"`
			UpdatedInput json.RawMessage `json:"updatedInput"`
			Reason       string          `json:"reason"`
		}
		if err := json.Unmarshal(data, &out); err != nil {
			s.log.Printf("decode permission %s: %v", requestID, err)
			time.Sleep(time.Second)
			continue
		}
		switch out.Status {
		case "pending":
			time.Sleep(time.Second)
		case "allowed":
			s.log.Printf("permission %s allowed", requestID)
			result := map[string]any{"behavior": "allow"}
			if len(out.UpdatedInput) > 0 && string(out.UpdatedInput) != "null" {
				result["updatedInput"] = out.UpdatedInput
			}
			raw, _ := json.Marshal(result)
			return string(raw)
		case "denied":
			s.log.Printf("permission %s denied: %s", requestID, out.Reason)
			return denyDecision(orDef(out.Reason, "平台拒绝了该工具调用"))
		case "expired":
			return denyDecision("审批已过期")
		case "canceled":
			return denyDecision(orDef(out.Reason, "任务已结束，授权已取消"))
		default:
			return denyDecision("未知审批状态：" + out.Status)
		}
	}
}

func (s *permissionMCP) permissionsPath() string {
	return fmt.Sprintf("/inf/fleet/runner/tasks/%s/permissions", url.PathEscape(s.taskID))
}

func denyDecision(message string) string {
	raw, _ := json.Marshal(map[string]any{"behavior": "deny", "message": message})
	return string(raw)
}

func describeWindow(d time.Duration) string {
	if d <= 0 {
		return "unbounded"
	}
	return d.String()
}

func stringArg(args map[string]any, key string) string {
	value, _ := args[key].(string)
	return strings.TrimSpace(value)
}

var sensitiveKeyRe = regexp.MustCompile(`(?i)(token|secret|password|passwd|authorization|api[_-]?key|private[_-]?key|access[_-]?key)`)

func sanitizeInput(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		out := make(map[string]any, len(typed))
		for key, item := range typed {
			if sensitiveKeyRe.MatchString(key) {
				out[key] = "***"
				continue
			}
			out[key] = sanitizeInput(item)
		}
		return out
	case []any:
		out := make([]any, len(typed))
		for i, item := range typed {
			out[i] = sanitizeInput(item)
		}
		return out
	case string:
		return truncate(typed, 4000)
	default:
		return value
	}
}

// sanitizeInput caps the wire payload so a huge Write/Edit body does not
// flood the platform. The approval UI only needs enough context to decide.
const maxPermissionInputBytes = 8192

func sanitizeForWire(value any) any {
	clean := sanitizeInput(value)
	raw, err := json.Marshal(clean)
	if err != nil || len(raw) <= maxPermissionInputBytes {
		return clean
	}
	return map[string]any{
		"truncated": true,
		"preview":   truncate(string(raw), 2000),
	}
}

func summarize(toolName string, input any) string {
	fields, _ := input.(map[string]any)
	if fields != nil {
		if command, ok := fields["command"].(string); ok && strings.TrimSpace(command) != "" {
			return truncate(toolName+": "+command, 500)
		}
		for _, key := range []string{"file_path", "path", "notebook_path"} {
			if path, ok := fields[key].(string); ok && strings.TrimSpace(path) != "" {
				return truncate(toolName+": "+path, 500)
			}
		}
	}
	return truncate(toolName, 500)
}
