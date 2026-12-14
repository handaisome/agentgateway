package main

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestInferProtocol(t *testing.T) {
	cases := map[string]string{
		"anthropic":        "anthropic",
		"Anthropic":        "anthropic",
		"claude-proxy":     "anthropic",
		"openai":           "openai",
		"deepseek":         "openai",
		"ark":              "openai",
		"qwen":             "openai",
		"":                 "openai",
		"some-unknown-llm": "openai",
	}
	for provider, want := range cases {
		if got := inferProtocol(provider); got != want {
			t.Errorf("inferProtocol(%q) = %q, want %q", provider, got, want)
		}
	}
}

func TestProtocolOrInferPrefersExplicit(t *testing.T) {
	rt := &ModelRuntime{Provider: "openai", Protocol: "anthropic"}
	if got := rt.protocolOrInfer(); got != "anthropic" {
		t.Fatalf("explicit protocol should win: %q", got)
	}
	var nilRT *ModelRuntime
	if got := nilRT.protocolOrInfer(); got != "" {
		t.Fatalf("nil runtime protocol should be empty: %q", got)
	}
}

func TestCheckProtocolCompat(t *testing.T) {
	anTH := &ModelRuntime{Provider: "anthropic", Model: "m"}
	openAI := &ModelRuntime{Provider: "deepseek", Model: "m"}
	if err := checkProtocolCompat("claude", anTH); err != nil {
		t.Fatalf("claude+anthropic should pass: %v", err)
	}
	if err := checkProtocolCompat("claude", openAI); err == nil {
		t.Fatal("claude+openai must be rejected")
	}
	if err := checkProtocolCompat("codex", openAI); err != nil {
		t.Fatalf("codex+openai should pass: %v", err)
	}
	if err := checkProtocolCompat("codex", anTH); err == nil {
		t.Fatal("codex+anthropic must be rejected")
	}
	if err := checkProtocolCompat("command", openAI); err != nil {
		t.Fatalf("command adapter is protocol-agnostic: %v", err)
	}
	if err := checkProtocolCompat("claude", nil); err != nil {
		t.Fatalf("nil runtime should pass: %v", err)
	}
}

func TestEffectiveModelChain(t *testing.T) {
	ac := AdapterConfig{Model: "profile-model"}
	if got := effectiveModel(ac, nil); got != "profile-model" {
		t.Fatalf("profile model should be the fallback: %q", got)
	}
	rt := &ModelRuntime{Model: "task-model"}
	if got := effectiveModel(ac, rt); got != "task-model" {
		t.Fatalf("task runtime should win: %q", got)
	}
	emptyRT := &ModelRuntime{}
	if got := effectiveModel(ac, emptyRT); got != "profile-model" {
		t.Fatalf("empty runtime model should fall back: %q", got)
	}
}

func TestArgvModelFlags(t *testing.T) {
	claude := AdapterConfig{Name: "c", Type: "claude", Model: "default-m", ExtraArgs: []string{"--verbose"}}
	argv, err := claude.argv("hi", "")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(argv, []string{"claude", "-p", "hi", "--output-format", "json", "--model", "default-m", "--verbose"}) {
		t.Fatalf("claude argv with profile model: %v", argv)
	}
	argv, err = claude.argv("hi", "task-m")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(argv, []string{"claude", "-p", "hi", "--output-format", "json", "--model", "task-m", "--verbose"}) {
		t.Fatalf("claude argv with task model: %v", argv)
	}
	claudeNoModel := AdapterConfig{Name: "c", Type: "claude"}
	argv, err = claudeNoModel.argv("hi", "")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(argv, " "), "--model") {
		t.Fatalf("no --model when model empty: %v", argv)
	}

	codex := AdapterConfig{Name: "x", Type: "codex"}
	argv, err = codex.argv("hi", "m1")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(argv, []string{"codex", "exec", "--skip-git-repo-check", "-m", "m1", "hi"}) {
		t.Fatalf("codex argv: %v", argv)
	}
	argv, err = codex.argv("hi", "")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(argv, []string{"codex", "exec", "--skip-git-repo-check", "hi"}) {
		t.Fatalf("codex argv without model: %v", argv)
	}

	cmd := AdapterConfig{Name: "d", Type: "command", Command: "dsh", ArgsTemplate: []string{"run", "--model={{.model}}", "{{.task}}"}}
	argv, err = cmd.argv("do it", "m2")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(argv, []string{"dsh", "run", "--model=m2", "do it"}) {
		t.Fatalf("command argv template: %v", argv)
	}
}

func TestCodexConfigNeverHoldsSecret(t *testing.T) {
	rt := &ModelRuntime{Provider: "deepseek", APIBase: "https://gw.example/v1", APIKey: "sk-super-secret", Model: "dsv4"}
	cfgText := codexConfig(rt, "dsv4")
	if strings.Contains(cfgText, "sk-super-secret") {
		t.Fatal("config.toml must not embed the api key")
	}
	for _, want := range []string{`model = "dsv4"`, `model_provider = "fleet"`, `base_url = "https://gw.example/v1"`, `env_key = "FLEET_PROVIDER_API_KEY"`, `wire_api = "chat"`} {
		if !strings.Contains(cfgText, want) {
			t.Errorf("config.toml missing %q:\n%s", want, cfgText)
		}
	}
	// No provider (profile-default model only): bare model line, no provider block.
	bare := codexConfig(nil, "gpt-x")
	if strings.Contains(bare, "model_providers") || !strings.Contains(bare, `model = "gpt-x"`) {
		t.Fatalf("bare codex config unexpected:\n%s", bare)
	}
}

func TestWriteCodexHomePerms(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("posix perms not meaningful on windows")
	}
	dir := t.TempDir()
	rt := &ModelRuntime{Provider: "openai", APIBase: "https://x/v1", APIKey: "k", Model: "m"}
	home, err := writeCodexHome(dir, rt, "m")
	if err != nil {
		t.Fatal(err)
	}
	if home != filepath.Join(dir, "codex-home") {
		t.Fatalf("unexpected home: %s", home)
	}
	info, err := os.Stat(filepath.Join(home, "config.toml"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("config.toml perms = %v, want 0600", info.Mode().Perm())
	}
	homeInfo, err := os.Stat(home)
	if err != nil {
		t.Fatal(err)
	}
	if homeInfo.Mode().Perm() != 0o700 {
		t.Fatalf("codex-home perms = %v, want 0700", homeInfo.Mode().Perm())
	}
}

func TestModelRefFrom(t *testing.T) {
	if got := modelRefFrom(map[string]any{"modelRef": " anthropic:claude-sonnet-5-5 "}); got != "anthropic:claude-sonnet-5-5" {
		t.Fatalf("modelRef trim: %q", got)
	}
	if got := modelRefFrom(map[string]any{"skill": "x"}); got != "" {
		t.Fatalf("missing modelRef should be empty: %q", got)
	}
	if got := modelRefFrom("not-a-map"); got != "" {
		t.Fatalf("non-map should be empty: %q", got)
	}
	if got := modelRefFrom(nil); got != "" {
		t.Fatalf("nil should be empty: %q", got)
	}
}

func TestBuildAdaptersCarriesProfileModel(t *testing.T) {
	cfg := &Config{Control: ControlConfig{TokenFile: filepath.Join(t.TempDir(), "runner.token")}}
	profile := map[string]any{
		"runtimeKind": "claude",
		"name":        "claude-164",
		"model":       "claude-sonnet-5-5",
		"args":        []any{"--verbose"},
		"limits":      map[string]any{"allowedModels": []any{"claude-sonnet-5-5", "claude-opus-5-5"}},
	}
	adapters, err := buildAdapters(cfg, profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(adapters) != 1 || adapters[0].Model != "claude-sonnet-5-5" {
		t.Fatalf("profile model not carried: %+v", adapters)
	}
	// Model outside allowedModels must be rejected.
	profile["model"] = "gpt-4"
	if _, err := buildAdapters(cfg, profile, nil); err == nil {
		t.Fatal("model outside allowedModels must be rejected")
	}
}
