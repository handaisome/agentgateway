package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// ---------- control-plane client ----------

type controlClient struct {
	base string
	http *http.Client
}

func newControlClient(base string, cfg *Config) (*controlClient, error) {
	httpClient, err := newHTTPClient(cfg, 10*time.Second)
	if err != nil {
		return nil, err
	}
	return &controlClient{
		base: strings.TrimRight(base, "/"),
		http: httpClient,
	}, nil
}

// call performs one control-plane request and unwraps the fio envelope.
func (c *controlClient) call(ctx context.Context, token, method, path string, body any) (json.RawMessage, error) {
	var rdr io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		rdr = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, rdr)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	var env struct {
		Code    int             `json:"code"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(payload, &env); err != nil {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, truncate(string(payload), 200))
	}
	if resp.StatusCode/100 != 2 || env.Code != 200 {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, env.Message)
	}
	return env.Data, nil
}

// ---------- token ----------

func readToken(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func writeToken(path, token string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(token+"\n"), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// ensureRunnerToken enrolls once and persists the runner token.
func ensureRunnerToken(ctx context.Context, cfg *Config, client *controlClient, logf *log.Logger) (string, error) {
	if token := readToken(cfg.Control.TokenFile); token != "" {
		return token, nil
	}
	if cfg.Control.EnrollToken == "" {
		return "", fmt.Errorf("no runner token at %s and control.enrollToken is empty", cfg.Control.TokenFile)
	}
	body := map[string]any{
		"enrollToken":     cfg.Control.EnrollToken,
		"runnerId":        cfg.ID,
		"site":            cfg.Site,
		"protocolVersion": cfg.Control.ProtocolVersion,
		"capacity":        cfg.MaxConcurrentTasks,
	}
	data, err := client.call(ctx, "", http.MethodPost, "/inf/fleet/runner/enroll", body)
	if err != nil {
		return "", fmt.Errorf("enroll: %w", err)
	}
	var out struct {
		RunnerToken string `json:"runnerToken"`
		ControlURL  string `json:"controlUrl"`
	}
	if err := json.Unmarshal(data, &out); err != nil || out.RunnerToken == "" {
		return "", fmt.Errorf("enroll response missing runnerToken")
	}
	if err := writeToken(cfg.Control.TokenFile, out.RunnerToken); err != nil {
		return "", fmt.Errorf("persist runner token: %w", err)
	}
	logf.Printf("enrolled as %s, token saved to %s", cfg.ID, cfg.Control.TokenFile)
	return out.RunnerToken, nil
}

// ---------- state / status ----------

type controlState struct {
	Revision   *string       `json:"revision"`
	ServerTime string        `json:"serverTime"`
	Agent      *controlAgent `json:"agent"`
}

type controlAgent struct {
	AgentID      string         `json:"agentId"`
	DesiredState string         `json:"desiredState"`
	Profile      map[string]any `json:"profile"`
	Binding      map[string]any `json:"binding"`
}

func fetchState(ctx context.Context, client *controlClient, token string) (*controlState, error) {
	data, err := client.call(ctx, token, http.MethodGet, "/inf/fleet/runner/state", nil)
	if err != nil {
		return nil, err
	}
	var state controlState
	if err := json.Unmarshal(data, &state); err != nil {
		return nil, fmt.Errorf("parse state: %w", err)
	}
	return &state, nil
}

// convergeErr carries the last apply failure so status reports degraded
// without overwriting the adapters still running.
var convergeErr atomic.Value

func reportStatus(ctx context.Context, client *controlClient, token string, cfg *Config, tm *TaskManager) error {
	observed := appliedRevision(cfg)
	status := "converged"
	if v, ok := convergeErr.Load().(string); ok && v != "" {
		status = "degraded"
	}
	body := map[string]any{
		"status":          status,
		"adapters":        adapterWire(tm.AdapterList()),
		"card":            buildCard(cfg, tm.AdapterList()),
		"endpoint":        advertiseEndpoint(cfg),
		"busyTasks":       tm.BusyCount(),
		"capacity":        cfg.MaxConcurrentTasks,
		"protocolVersion": cfg.Control.ProtocolVersion,
	}
	if observed != "" {
		body["observedRevision"] = observed
	}
	_, callErr := client.call(ctx, token, http.MethodPost, "/inf/fleet/runner/status", body)
	return callErr
}

// appliedRevision reads the last-known-good revision marker.
func appliedRevision(cfg *Config) string {
	desired, err := loadDesired(cfg)
	if err != nil {
		return ""
	}
	return desired.Revision
}

func adapterWire(adapters []AdapterConfig) []map[string]any {
	out := make([]map[string]any, 0, len(adapters))
	for _, ac := range adapters {
		out = append(out, map[string]any{"name": ac.Name, "type": ac.Type, "description": ac.Description})
	}
	return out
}

func buildCard(cfg *Config, adapters []AdapterConfig) map[string]any {
	skills := make([]map[string]any, 0, len(adapters))
	for _, ac := range adapters {
		skill := map[string]any{"id": ac.Name, "name": ac.Name, "description": ac.Description}
		if len(ac.Tags) > 0 {
			skill["tags"] = ac.Tags
		}
		skills = append(skills, skill)
	}
	return map[string]any{
		"protocolVersion":    "0.3.0",
		"name":               cfg.Name,
		"description":        fmt.Sprintf("Agent runner %s at site %s", cfg.Name, cfg.Site),
		"version":            "1.0.0",
		"capabilities":       map[string]any{"streaming": false, "pushNotifications": false, "stateTransitionHistory": false},
		"defaultInputModes":  []string{"text"},
		"defaultOutputModes": []string{"text"},
		"skills":             skills,
	}
}

// ---------- events outbox ----------

type outboxEvent struct {
	TaskID  string         `json:"taskId"`
	Seq     int64          `json:"seq"`
	Event   string         `json:"event"`
	Payload map[string]any `json:"payload"`
}

// Outbox is an append-only JSONL queue: events survive runner restarts and
// are retried until the control plane accepts them.
type Outbox struct {
	path string
	mu   sync.Mutex
	rows []outboxEvent
}

func newOutbox(path string) (*Outbox, error) {
	o := &Outbox{path: path}
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return o, nil
		}
		return nil, err
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var row outboxEvent
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			continue // 损坏行跳过，避免卡死队列
		}
		o.rows = append(o.rows, row)
	}
	return o, nil
}

func (o *Outbox) Append(taskID string, seq int64, event string, payload map[string]any) {
	row := outboxEvent{TaskID: taskID, Seq: seq, Event: event, Payload: payload}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.rows = append(o.rows, row)
	data, err := json.Marshal(row)
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(o.path), 0o700); err != nil {
		return
	}
	f, err := os.OpenFile(o.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	_, _ = f.Write(append(data, '\n'))
	_ = f.Close()
}

// flush sends pending events in order; the first failure keeps the rest.
func (o *Outbox) flush(ctx context.Context, client *controlClient, token string, logf *log.Logger) {
	for {
		o.mu.Lock()
		if len(o.rows) == 0 {
			o.mu.Unlock()
			return
		}
		row := o.rows[0]
		o.mu.Unlock()

		body := map[string]any{"seq": row.Seq, "event": row.Event, "payload": row.Payload}
		path := "/inf/fleet/runner/tasks/" + row.TaskID + "/events"
		if _, err := client.call(ctx, token, http.MethodPost, path, body); err != nil {
			logf.Printf("event %s#%d flush failed: %v", row.TaskID, row.Seq, err)
			return
		}
		o.mu.Lock()
		if len(o.rows) > 0 {
			o.rows = o.rows[1:]
		}
		o.rewriteLocked()
		o.mu.Unlock()
	}
}

func (o *Outbox) rewriteLocked() {
	var buf bytes.Buffer
	for _, row := range o.rows {
		data, err := json.Marshal(row)
		if err != nil {
			continue
		}
		buf.Write(data)
		buf.WriteByte('\n')
	}
	tmp := o.path + ".tmp"
	if err := os.WriteFile(tmp, buf.Bytes(), 0o600); err != nil {
		return
	}
	_ = os.Rename(tmp, o.path)
}

func (o *Outbox) Run(ctx context.Context, client *controlClient, token func() string, logf *log.Logger) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			fctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			o.flush(fctx, client, token(), logf)
			cancel()
			return
		case <-ticker.C:
			o.flush(ctx, client, token(), logf)
		}
	}
}

// ---------- control loop ----------

func runControl(ctx context.Context, cfg *Config, tm *TaskManager, logf *log.Logger) {
	client, err := newControlClient(cfg.Control.URL, cfg)
	if err != nil {
		logf.Printf("control client TLS 配置失败：%v", err)
		return
	}
	var tokenMu sync.Mutex
	token := ""
	getToken := func() string {
		tokenMu.Lock()
		defer tokenMu.Unlock()
		return token
	}

	for {
		t, err := ensureRunnerToken(ctx, cfg, client, logf)
		if err == nil {
			tokenMu.Lock()
			token = t
			tokenMu.Unlock()
			break
		}
		logf.Printf("control enroll failed: %v (retrying in 5s)", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}

	outboxPath := filepath.Join(filepath.Dir(cfg.Control.TokenFile), "outbox.jsonl")
	outbox, err := newOutbox(outboxPath)
	if err != nil {
		logf.Printf("outbox load failed: %v (events will be memory-only)", err)
		outbox = &Outbox{path: outboxPath}
	}
	tm.SetEventSink(outbox.Append)
	go outbox.Run(ctx, client, getToken, logf)

	// Per-task model override: tasks carrying metadata.modelRef pull their
	// provider runtime spec here. The response (incl. apiKey) stays in
	// process memory — never logged, never written to desired.json.
	tm.SetModelRuntimeFn(func(ctx context.Context, taskID string) (*ModelRuntime, error) {
		fetchCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		data, err := client.call(fetchCtx, getToken(), http.MethodGet,
			"/inf/fleet/runner/tasks/"+taskID+"/model-runtime", nil)
		if err != nil {
			return nil, err
		}
		var rt ModelRuntime
		if err := json.Unmarshal(data, &rt); err != nil {
			return nil, fmt.Errorf("parse model-runtime: %w", err)
		}
		if rt.Model == "" && rt.APIBase == "" {
			return nil, fmt.Errorf("empty model-runtime response")
		}
		return &rt, nil
	})

	// Replay last-known-good before the first poll so a control-plane outage
	// does not leave the runner without adapters.
	if desired, err := loadDesired(cfg); err == nil && len(desired.Adapters) > 0 && len(tm.AdapterList()) == 0 {
		tm.ReplaceAdapters(desired.Adapters)
		logf.Printf("loaded last-known-good revision %s from %s", desired.Revision, desiredPath(cfg))
	}

	applied := ""
	interval := time.Duration(cfg.Control.IntervalSeconds) * time.Second
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		pollCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		state, err := fetchState(pollCtx, client, getToken())
		cancel()
		if err != nil {
			logf.Printf("control state failed: %v", err)
		} else if state.Agent != nil && state.Revision != nil {
			revision := *state.Revision
			if revision != applied {
				if err := applyRevision(cfg, tm, state.Agent, revision, logf); err != nil {
					convergeErr.Store(err.Error())
					logf.Printf("revision %s rejected: %v (keeping last-known-good)", revision, err)
				} else {
					convergeErr.Store("")
					applied = revision
					logf.Printf("revision %s applied: agent=%s skills=[%s]", revision, state.Agent.AgentID, tm.skillNames())
				}
			}
		}
		statusCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		if err := reportStatus(statusCtx, client, getToken(), cfg, tm); err != nil {
			logf.Printf("status report failed: %v", err)
		}
		cancel()

		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func applyRevision(cfg *Config, tm *TaskManager, agent *controlAgent, revision string, logf *log.Logger) error {
	if agent.DesiredState == "disabled" {
		logf.Printf("agent %s is disabled; keeping current adapters", agent.AgentID)
		return nil
	}
	adapters, err := buildAdapters(cfg, agent.Profile, agent.Binding)
	if err != nil {
		return err
	}
	tm.ReplaceAdapters(adapters)
	if err := writeDesired(cfg, &Desired{
		RunnerID:  cfg.ID,
		AgentID:   agent.AgentID,
		Revision:  revision,
		Adapters:  adapters,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		return fmt.Errorf("persist desired: %w", err)
	}
	return nil
}
