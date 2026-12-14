package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ModelRuntime is the per-task model/provider override resolved by the
// agentfleet control plane (GET /inf/fleet/runner/tasks/{taskId}/model-runtime).
// It is injected into the spawned CLI process only — never written to the
// runner's own config, ~/.claude, ~/.codex or any global state. The apiKey
// lives in the child process env (and, for codex, an env_key indirection in a
// 0600 per-task CODEX_HOME config); it is never logged or persisted elsewhere.
type ModelRuntime struct {
	Provider string `json:"provider"`
	Protocol string `json:"protocol"` // "anthropic" | "openai"
	Model    string `json:"model"`
	APIBase  string `json:"apiBase"`
	APIKey   string `json:"apiKey"`
}

// ModelRuntimeFn resolves the runtime spec for a task that carried a
// modelRef. Installed by the control loop; nil in legacy registry mode.
type ModelRuntimeFn func(ctx context.Context, taskID string) (*ModelRuntime, error)

// inferProtocol maps an asset provider name to the wire protocol the CLI
// expects. The platform's `protocol` field wins when present; this is the
// fallback (and the heuristic asset will eventually replace with an explicit
// column — see fio docs/agent-fleet-model-dispatch.md §4.8).
func inferProtocol(provider string) string {
	p := strings.ToLower(provider)
	switch {
	case strings.Contains(p, "anthropic"), strings.Contains(p, "claude"):
		return "anthropic"
	default:
		return "openai"
	}
}

func (rt *ModelRuntime) protocolOrInfer() string {
	if rt == nil {
		return ""
	}
	if rt.Protocol != "" {
		return strings.ToLower(rt.Protocol)
	}
	return inferProtocol(rt.Provider)
}

// checkProtocolCompat rejects combos the CLI cannot serve: Claude Code speaks
// only the Anthropic wire protocol; codex only OpenAI-style (chat/responses).
func checkProtocolCompat(adapterType string, rt *ModelRuntime) error {
	if rt == nil {
		return nil
	}
	protocol := rt.protocolOrInfer()
	switch adapterType {
	case "claude":
		if protocol != "anthropic" {
			return fmt.Errorf("model runtime protocol %q is incompatible with runtimeKind=claude (needs an anthropic-protocol endpoint; route openai-compatible providers through a translating gateway)", protocol)
		}
	case "codex":
		if protocol != "openai" {
			return fmt.Errorf("model runtime protocol %q is incompatible with runtimeKind=codex (needs an openai-wire endpoint)", protocol)
		}
	}
	return nil
}

// effectiveModel is the default-value chain: task modelRef runtime wins over
// the profile-level model baked into the adapter.
func effectiveModel(ac AdapterConfig, rt *ModelRuntime) string {
	if rt != nil && rt.Model != "" {
		return rt.Model
	}
	return ac.Model
}

// codexConfig renders a CODEX_HOME config.toml for the per-task provider.
// The secret is referenced via env_key, never embedded in the file.
func codexConfig(rt *ModelRuntime, model string) string {
	var b strings.Builder
	b.WriteString("# generated per-task by agentgateway-runner; safe to delete\n")
	if model != "" {
		fmt.Fprintf(&b, "model = %q\n", model)
	}
	if rt != nil && rt.APIBase != "" {
		fmt.Fprintf(&b, "model_provider = \"fleet\"\n\n")
		fmt.Fprintf(&b, "[model_providers.fleet]\n")
		fmt.Fprintf(&b, "name = \"fleet\"\n")
		fmt.Fprintf(&b, "base_url = %q\n", rt.APIBase)
		fmt.Fprintf(&b, "wire_api = \"chat\"\n")
		if rt.APIKey != "" {
			fmt.Fprintf(&b, "env_key = \"FLEET_PROVIDER_API_KEY\"\n")
		}
	}
	return b.String()
}

// writeCodexHome materializes the per-task isolated CODEX_HOME under the task
// workdir (0700 dir, 0600 config). Nothing outside the task dir is touched.
func writeCodexHome(dir string, rt *ModelRuntime, model string) (string, error) {
	home := filepath.Join(dir, "codex-home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		return "", fmt.Errorf("create codex home: %w", err)
	}
	path := filepath.Join(home, "config.toml")
	if err := os.WriteFile(path, []byte(codexConfig(rt, model)), 0o600); err != nil {
		return "", fmt.Errorf("write codex config: %w", err)
	}
	return home, nil
}

// modelRefFrom reads the caller-specified model reference from an A2A
// metadata object (same shape handling as skillFrom / fleetTaskFrom).
func modelRefFrom(v any) string {
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	return strings.TrimSpace(stringOf(m["modelRef"]))
}
