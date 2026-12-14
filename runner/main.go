// Command runner is the site-side agent daemon of the A2A agent fleet.
//
// It wraps locally installed CLI agents (Claude Code, Codex,
// deepseek-herness-agent/dsh, any command-template agent) as an A2A server,
// keeps a heartbeat lease with the central registry, and executes dispatched
// tasks in per-task working directories. The registry renders one
// agentgateway traffic.route per runner, so callers (the PM system's task
// orchestrator) reach this runner exclusively through the gateway.
//
// Stdlib only. Configuration is a JSON file (-config); see README.md.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

type Config struct {
	// RunnerID is the v2 control-plane field; ID is the legacy registry field.
	RunnerID string `json:"runnerId"`
	ID       string `json:"id"`
	Name     string `json:"name"`
	Site     string `json:"site"`
	// ListenAddr is the local listen address for the A2A server.
	ListenAddr string `json:"listenAddr"`
	// AdvertiseEndpoint is the host:port the gateway can reach this runner on
	// (defaults to ListenAddr; set it when listening behind a port mapping).
	AdvertiseEndpoint  string         `json:"advertiseEndpoint"`
	Registry           RegistryConfig `json:"registry"`
	Control            ControlConfig  `json:"control"`
	MaxConcurrentTasks int            `json:"maxConcurrentTasks"`
	TaskWorkDir        string         `json:"taskWorkDir"`
	// WorkspaceRetentionDays prunes persistent workspace dirs not modified within
	// the window. 0 keeps everything (default).
	WorkspaceRetentionDays int `json:"workspaceRetentionDays"`
	// WorkspaceRoots is the site allowlist for binding.workspaceRoot.
	WorkspaceRoots     []string        `json:"workspaceRoots"`
	TaskTimeoutSeconds int             `json:"taskTimeoutSeconds"`
	Adapters           []AdapterConfig `json:"adapters"`
	// EnvStripPrefixes removes launcher-inherited env vars with these prefixes
	// before spawning adapters. CLI agents read their own on-disk config (e.g.
	// Claude Code's ~/.claude/settings.json); leaking the launcher's ANTHROPIC_*
	// would silently hijack the backend URL, auth token and model aliases.
	EnvStripPrefixes []string `json:"envStripPrefixes"`
	// Sandbox runs adapters in new mount/pid/ipc/uts namespaces (network stays
	// shared so CLI agents can reach model APIs). Requires CAP_SYS_ADMIN;
	// default false. See runner/README.md.
	Sandbox bool `json:"sandbox"`
	// ConfigPath is the absolute path of the loaded config (not persisted);
	// the approval MCP subprocess reads the same file for control/TLS settings.
	ConfigPath string `json:"-"`
}

type RegistryConfig struct {
	URL             string `json:"url"`
	Token           string `json:"token"`
	IntervalSeconds int    `json:"intervalSeconds"`
}

// ControlConfig is the agentfleet control plane (v2). tokenFile holds the
// runner token written by enroll; enrollToken is one-time and never persisted.
type ControlConfig struct {
	URL             string `json:"url"`
	TokenFile       string `json:"tokenFile"`
	EnrollToken     string `json:"enrollToken"`
	IntervalSeconds int    `json:"intervalSeconds"`
	ProtocolVersion int    `json:"protocolVersion"`
	// Optional mTLS to the control plane (agentfleet [server].tls_*).
	TlsCert string `json:"tlsCert"`
	TlsKey  string `json:"tlsKey"`
	TlsCa   string `json:"tlsCa"`
}

var runnerIDRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

func loadConfig(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}

	if cfg.RunnerID != "" {
		cfg.ID = cfg.RunnerID
	}
	// Defaults.
	if cfg.ListenAddr == "" {
		cfg.ListenAddr = ":9100"
	}
	if cfg.MaxConcurrentTasks <= 0 {
		cfg.MaxConcurrentTasks = 2
	}
	if cfg.TaskTimeoutSeconds <= 0 {
		cfg.TaskTimeoutSeconds = 1800
	}
	if cfg.Registry.IntervalSeconds <= 0 {
		cfg.Registry.IntervalSeconds = 10
	}
	if cfg.Control.IntervalSeconds <= 0 {
		cfg.Control.IntervalSeconds = 15
	}
	if cfg.Control.ProtocolVersion <= 0 {
		cfg.Control.ProtocolVersion = 2
	}
	if cfg.Name == "" {
		cfg.Name = cfg.ID
	}
	if cfg.EnvStripPrefixes == nil {
		cfg.EnvStripPrefixes = []string{"ANTHROPIC_"}
	}
	if err := validateSandbox(cfg.Sandbox); err != nil {
		return nil, err
	}

	// Environment overrides (containers / systemd units).
	if v := os.Getenv("RUNNER_ID"); v != "" {
		cfg.ID = v
	}
	if v := os.Getenv("RUNNER_SITE"); v != "" {
		cfg.Site = v
	}
	if v := os.Getenv("RUNNER_ENDPOINT"); v != "" {
		cfg.AdvertiseEndpoint = v
	}
	if v := os.Getenv("REGISTRY_URL"); v != "" {
		cfg.Registry.URL = v
	}
	if v := os.Getenv("REGISTRY_TOKEN"); v != "" {
		cfg.Registry.Token = v
	}
	if v := os.Getenv("RUNNER_CONTROL_URL"); v != "" {
		cfg.Control.URL = v
	}
	if v := os.Getenv("RUNNER_CONTROL_TOKEN_FILE"); v != "" {
		cfg.Control.TokenFile = v
	}
	if v := os.Getenv("RUNNER_ENROLL_TOKEN"); v != "" {
		cfg.Control.EnrollToken = v
	}

	// Validation.
	if !runnerIDRe.MatchString(cfg.ID) {
		return nil, fmt.Errorf("id %q invalid: must match %s (lowercase alphanumeric/dash, 1-63 chars)", cfg.ID, runnerIDRe.String())
	}
	if cfg.Site == "" {
		cfg.Site = "default"
	}
	if cfg.Registry.URL == "" && cfg.Control.URL == "" {
		return nil, fmt.Errorf("control.url or registry.url is required")
	}
	if cfg.Control.URL != "" && cfg.Control.TokenFile == "" {
		return nil, fmt.Errorf("control.tokenFile is required when control.url is set")
	}
	// v2: adapters may be empty when the control plane will supply them.
	if len(cfg.Adapters) == 0 && cfg.Control.URL == "" {
		return nil, fmt.Errorf("at least one adapter is required")
	}
	seen := map[string]bool{}
	for i := range cfg.Adapters {
		ac := &cfg.Adapters[i]
		if ac.Name == "" {
			return nil, fmt.Errorf("adapters[%d].name is required", i)
		}
		if seen[ac.Name] {
			return nil, fmt.Errorf("duplicate adapter name %q", ac.Name)
		}
		seen[ac.Name] = true
		if ac.Type != "mock" {
			// Validate the argv template early (catches a missing .command,
			// unknown types) without running anything.
			if _, err := ac.argv("probe", ""); err != nil {
				return nil, err
			}
		}
		if ac.PermissionPrompt {
			if ac.Type != "claude" {
				return nil, fmt.Errorf("adapter %q: permissionPrompt is only supported for type=claude", ac.Name)
			}
			ac.PermissionMCPConfig = permissionMCPConfigPath(&cfg)
		}
	}
	return &cfg, nil
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "permission-mcp" {
		runPermissionMCP(os.Args[2:])
		return
	}
	cfgPath := flag.String("config", "runner-config.json", "path to the JSON config file")
	flag.Parse()
	cfg, err := loadConfig(*cfgPath)
	if err != nil {
		log.Fatalf("[runner] config error: %v", err)
	}
	if abs, err := filepath.Abs(*cfgPath); err == nil {
		cfg.ConfigPath = abs
	} else {
		cfg.ConfigPath = *cfgPath
	}
	logf := log.New(os.Stdout, "[runner] ", log.LstdFlags)
	if err := ensurePermissionMCPConfig(cfg); err != nil {
		logf.Printf("approval MCP config not written: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), shutdownSignals()...)
	defer stop()

	tm := NewTaskManager(cfg, logf)
	go tm.Run(ctx)
	go tm.RunWorkspaceCleanup(ctx, cfg.WorkspaceRetentionDays)
	var bg sync.WaitGroup
	bg.Add(1)
	if cfg.Control.URL != "" {
		go func() {
			defer bg.Done()
			runControl(ctx, cfg, tm, logf)
		}()
	} else {
		go func() {
			defer bg.Done()
			runHeartbeat(ctx, cfg, tm, logf)
		}()
	}

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           (&A2AServer{cfg: cfg, tm: tm, log: logf}).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logf.Fatalf("listen: %v", err)
		}
	}()
	mode := "legacy registry " + cfg.Registry.URL
	if cfg.Control.URL != "" {
		mode = "control " + cfg.Control.URL
	}
	logf.Printf("listening on %s | id=%s site=%s adapters=[%s] %s maxConcurrent=%d",
		cfg.ListenAddr, cfg.ID, cfg.Site, tm.skillNames(), mode, cfg.MaxConcurrentTasks)

	<-ctx.Done()
	logf.Printf("shutting down")
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutCtx); err != nil {
		logf.Printf("http shutdown: %v", err)
	}
	tm.Wait() // in-flight tasks were canceled
	bg.Wait() // control loop flushed the event outbox / deregistered
	logf.Printf("bye")
}
