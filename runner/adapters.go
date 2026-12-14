package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// Desired is the last-known-good configuration written by the control loop.
// It is replayed at startup when the control plane is unreachable.
type Desired struct {
	RunnerID  string          `json:"runnerId"`
	AgentID   string          `json:"agentId"`
	Revision  string          `json:"revision"`
	Adapters  []AdapterConfig `json:"adapters"`
	UpdatedAt string          `json:"updatedAt"`
}

var adapterNameRe = regexp.MustCompile(`[^a-z0-9-]+`)

func desiredPath(cfg *Config) string {
	return filepath.Join(filepath.Dir(cfg.Control.TokenFile), "desired.json")
}

// buildAdapters validates a control-plane profile/binding pair and turns it
// into runner adapters. Only structured fields are honored; the profile's
// model provides the default — a per-task override arrives separately as
// metadata.modelRef and is resolved at execution start (see model.go).
func buildAdapters(cfg *Config, profile, binding map[string]any) ([]AdapterConfig, error) {
	if len(profile) == 0 {
		return nil, fmt.Errorf("profile is empty")
	}
	kind := stringOf(profile["runtimeKind"])
	switch kind {
	case "claude", "codex", "command", "mock":
	case "":
		return nil, fmt.Errorf("profile.runtimeKind is required")
	default:
		return nil, fmt.Errorf("profile.runtimeKind %q is not supported (want claude|codex|command|mock)", kind)
	}

	model := stringOf(profile["model"])
	if allowed := stringList(profile["limits"], "allowedModels"); len(allowed) > 0 && model != "" {
		ok := false
		for _, candidate := range allowed {
			if candidate == model {
				ok = true
				break
			}
		}
		if !ok {
			return nil, fmt.Errorf("model %q is not in limits.allowedModels", model)
		}
	}

	args, err := stringSlice(profile["args"])
	if err != nil {
		return nil, fmt.Errorf("profile.args: %w", err)
	}
	permissionPrompt := boolValue(profile["permissionPrompt"])
	if permissionPrompt && kind != "claude" {
		return nil, fmt.Errorf("profile.permissionPrompt is only supported for runtimeKind=claude")
	}

	name := strings.Trim(adapterNameRe.ReplaceAllString(strings.ToLower(stringOf(profile["name"])), "-"), "-")
	if name == "" {
		name = kind
	}

	mode := orDef(stringOf(profile["workspaceMode"]), "ephemeral")
	if mode != "ephemeral" && mode != "persistent" {
		return nil, fmt.Errorf("profile.workspaceMode %q is not supported (want ephemeral|persistent)", mode)
	}

	adapter := AdapterConfig{
		Name:                name,
		Type:                kind,
		Description:         stringOf(profile["name"]),
		Model:               model,
		ExtraArgs:           args,
		WorkspaceMode:       mode,
		PermissionPrompt:    permissionPrompt,
		PermissionMCPConfig: permissionMCPConfigPath(cfg),
	}
	if binding != nil {
		adapter.Binary = stringOf(binding["binary"])
		adapter.Command = stringOf(binding["command"])
		adapter.WorkingDir = stringOf(binding["workingDir"])
		if tmpl, err := stringSlice(binding["argsTemplate"]); err != nil {
			return nil, fmt.Errorf("binding.argsTemplate: %w", err)
		} else if len(tmpl) > 0 {
			adapter.ArgsTemplate = tmpl
		}
		if err := validateWorkspace(cfg, stringOf(binding["workspaceRoot"])); err != nil {
			return nil, err
		}
	}

	if kind != "mock" {
		if _, err := adapter.argv("probe", ""); err != nil {
			return nil, err
		}
		binary := adapter.Binary
		if binary == "" {
			binary = map[string]string{"claude": "claude", "codex": "codex"}[kind]
		}
		if kind == "command" {
			binary = adapter.Command
		}
		if binary != "" {
			if _, err := exec.LookPath(binary); err != nil {
				return nil, fmt.Errorf("adapter %q: binary %q not found/executable", name, binary)
			}
		}
	}
	return []AdapterConfig{adapter}, nil
}

// validateWorkspace enforces the site allowlist for binding.workspaceRoot.
// An unset root is fine (taskWorkDir is used). Empty allowlist means only
// taskWorkDir itself is allowed.
func validateWorkspace(cfg *Config, root string) error {
	if strings.TrimSpace(root) == "" {
		return nil
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return fmt.Errorf("workspaceRoot %q: %w", root, err)
	}
	roots := cfg.WorkspaceRoots
	if len(roots) == 0 {
		roots = []string{orDef(cfg.TaskWorkDir, "./work")}
	}
	for _, allowed := range roots {
		allowedAbs, err := filepath.Abs(allowed)
		if err != nil {
			continue
		}
		rel, err := filepath.Rel(allowedAbs, abs)
		if err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return nil
		}
	}
	return fmt.Errorf("workspaceRoot %q is outside the site allowlist %v", root, roots)
}

func writeDesired(cfg *Config, desired *Desired) error {
	path := desiredPath(cfg)
	data, err := json.MarshalIndent(desired, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func loadDesired(cfg *Config) (*Desired, error) {
	if cfg.Control.TokenFile == "" {
		return nil, fmt.Errorf("control.tokenFile is empty")
	}
	data, err := os.ReadFile(desiredPath(cfg))
	if err != nil {
		return nil, err
	}
	var desired Desired
	if err := json.Unmarshal(data, &desired); err != nil {
		return nil, err
	}
	return &desired, nil
}

func stringList(value any, key string) []string {
	m, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	out, _ := stringSlice(m[key])
	return out
}

func boolValue(value any) bool {
	b, _ := value.(bool)
	return b
}

// permissionMCPConfigPath is the static MCP config generated next to the
// runner token; the claude adapter references it with --mcp-config.
func permissionMCPConfigPath(cfg *Config) string {
	if cfg.Control.TokenFile == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(cfg.Control.TokenFile), "mcp-fleet-approval.json")
}

func stringSlice(value any) ([]string, error) {
	if value == nil {
		return nil, nil
	}
	items, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("must be an array of strings")
	}
	out := make([]string, 0, len(items))
	for _, item := range items {
		s, ok := item.(string)
		if !ok {
			return nil, fmt.Errorf("must be an array of strings")
		}
		out = append(out, s)
	}
	return out, nil
}
