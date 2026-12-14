package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ---------- Adapter configuration ----------

// AdapterConfig describes how to run one CLI agent. Type selects the argv
// builder: "claude" (claude -p ... --output-format json), "codex" (codex exec
// --skip-git-repo-check ...), generic "command" with {{.task}} templating
// (used e.g. for deepseek-herness-agent / dsh) and in-process "mock" for
// tests. Process adapters run in a per-task working directory inside their own
// process group, so cancellation kills the whole tree.
type AdapterConfig struct {
	Name        string   `json:"name"`
	Type        string   `json:"type"`
	Description string   `json:"description"`
	Tags        []string `json:"tags"`

	Binary string `json:"binary"` // overrides default binary name

	// Model is the profile-level default model (fleet_profiles.model). A task
	// modelRef runtime overrides it. Empty = CLI's own default. Never passed
	// per-task by callers; the control plane owns this value.
	Model string `json:"model"`

	Command      string   `json:"command"`      // command type: program to run
	ArgsTemplate []string `json:"argsTemplate"` // command type: argv, {{.task}} placeholders
	ExtraArgs    []string `json:"extraArgs"`    // appended to argv for every type
	WorkingDir   string   `json:"workingDir"`   // overrides global TaskWorkDir

	// WorkspaceMode: ephemeral (per-task dir, default) or persistent
	// (stable dir per adapter, serialized task execution).
	WorkspaceMode string `json:"workspaceMode"`

	// PermissionPrompt enables Claude Code's --permission-prompt-tool bridge:
	// tools that would ask for approval are routed to the fleet approval MCP
	// server, which reports the request to agentfleet and waits for a decision.
	PermissionPrompt    bool   `json:"permissionPrompt"`
	PermissionMCPConfig string `json:"permissionMcpConfig"`

	MockDelaySeconds int `json:"mockDelaySeconds"` // mock type: simulated runtime
}

func orDef(v, def string) string {
	if v != "" {
		return v
	}
	return def
}

// argv builds the command line for this adapter given a task prompt and the
// effective model. An empty model falls back to the profile-level ac.Model
// ("" after that = CLI default). The model flag is appended before ExtraArgs
// so an explicit --model/-m in the profile args still wins (last-flag-wins
// for both CLIs).
func (ac AdapterConfig) argv(prompt, model string) ([]string, error) {
	if model == "" {
		model = ac.Model
	}
	switch ac.Type {
	case "claude":
		args := []string{orDef(ac.Binary, "claude"), "-p", prompt, "--output-format", "json"}
		if model != "" {
			args = append(args, "--model", model)
		}
		args = append(args, ac.ExtraArgs...)
		if ac.PermissionPrompt && ac.PermissionMCPConfig != "" {
			args = append(args, "--mcp-config", ac.PermissionMCPConfig, "--permission-prompt-tool", permissionPromptTool)
		}
		return args, nil
	case "codex":
		base := []string{orDef(ac.Binary, "codex"), "exec", "--skip-git-repo-check"}
		if model != "" {
			base = append(base, "-m", model)
		}
		return append(append(base, prompt), ac.ExtraArgs...), nil
	case "command":
		if ac.Command == "" {
			return nil, fmt.Errorf("adapter %q: type %q requires .command", ac.Name, ac.Type)
		}
		args := make([]string, 0, len(ac.ArgsTemplate)+len(ac.ExtraArgs)+1)
		args = append(args, ac.Command)
		for _, tmpl := range ac.ArgsTemplate {
			tmpl = strings.ReplaceAll(tmpl, "{{.task}}", prompt)
			tmpl = strings.ReplaceAll(tmpl, "{{.model}}", model)
			args = append(args, tmpl)
		}
		args = append(args, ac.ExtraArgs...)
		return args, nil
	case "mock":
		return nil, nil // handled in-process
	default:
		return nil, fmt.Errorf("adapter %q: unknown type %q (want claude|codex|command|mock)", ac.Name, ac.Type)
	}
}

// ---------- Task ----------

type TaskState string

const (
	StateSubmitted TaskState = "submitted"
	StateWorking   TaskState = "working"
	StateCompleted           = "completed"
	StateFailed    TaskState = "failed"
	StateCanceled  TaskState = "canceled"
)

type TaskPart struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
}

type TaskArtifact struct {
	ArtifactID string     `json:"artifactId"`
	Name       string     `json:"name"`
	Parts      []TaskPart `json:"parts"`
}

// Task is one dispatched unit of work bound to a skill (adapter).
type Task struct {
	mu        sync.Mutex
	id        string
	eventSeq  int64
	contextID string
	skill     string
	prompt    string
	// modelRef is the caller-specified model reference (metadata.modelRef,
	// "provider:model_id" or bare model_id). Resolved to a ModelRuntime at
	// execution start; empty = profile default chain.
	modelRef string

	status        TaskState
	statusMessage string
	artifacts     []TaskArtifact
	cancelWanted  bool
	logPath       string

	createdAt, startedAt, finishedAt time.Time
	cancelFn                         context.CancelFunc
}

// wire renders the A2A v0.3 task object shape.
func (t *Task) wire() map[string]any {
	t.mu.Lock()
	defer t.mu.Unlock()
	status := map[string]any{"state": string(t.status)}
	if t.statusMessage != "" {
		status["message"] = map[string]any{
			"kind":      "message",
			"role":      "agent",
			"messageId": t.id + "-status",
			"parts":     []any{map[string]any{"kind": "text", "text": t.statusMessage}},
		}
	}
	arts := t.artifacts
	if arts == nil {
		arts = []TaskArtifact{}
	}
	return map[string]any{
		"kind":      "task",
		"id":        t.id,
		"contextId": t.contextID,
		"status":    status,
		"artifacts": arts,
	}
}

func (t *Task) isTerminal() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.status == StateCompleted || t.status == StateFailed || t.status == StateCanceled
}

func (t *Task) errText() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.statusMessage
}

func (t *Task) statusNow() TaskState {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.status
}

func (t *Task) setWorking() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.status = StateWorking
	t.startedAt = time.Now()
}

func (t *Task) setCompleted(text string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.status = StateCompleted
	t.finishedAt = time.Now()
	t.artifacts = []TaskArtifact{{
		ArtifactID: t.id + "-out",
		Name:       "output",
		Parts:      []TaskPart{{Kind: "text", Text: text}},
	}}
}

func (t *Task) setFailed(msg string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.status = StateFailed
	t.statusMessage = msg
	t.finishedAt = time.Now()
}

func (t *Task) setCanceled(msg string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.status = StateCanceled
	t.statusMessage = msg
	t.finishedAt = time.Now()
}

func (t *Task) setCancelFn(c context.CancelFunc) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.cancelFn = c
}

// cancelRun asks for cancellation; the worker classifies the outcome as
// "canceled" rather than "failed" when cancelWanted is set.
func (t *Task) cancelRun() {
	t.mu.Lock()
	c := t.cancelFn
	t.cancelWanted = true
	t.mu.Unlock()
	if c != nil {
		c()
	}
}

func (t *Task) cancelWantedFlag() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.cancelWanted
}

func (t *Task) setLogPath(p string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.logPath = p
}

func (t *Task) logPathNow() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.logPath
}

// ---------- Task manager ----------

type TaskManager struct {
	cfg *Config
	log *log.Logger

	adaptersMu sync.RWMutex
	adapters   map[string]AdapterConfig

	eventFn func(taskID string, seq int64, event string, payload map[string]any)

	// modelFn resolves per-task model/provider runtimes from the control
	// plane; nil in legacy registry mode (tasks with modelRef then fail).
	modelFn ModelRuntimeFn

	mu    sync.Mutex
	tasks map[string]*Task

	queue chan *Task
	done  chan struct{}
	wg    sync.WaitGroup

	// persistentSem serializes tasks that share a persistent workspace.
	persistentSem chan struct{}
}

func NewTaskManager(cfg *Config, logf *log.Logger) *TaskManager {
	tm := &TaskManager{
		cfg:           cfg,
		log:           logf,
		adapters:      map[string]AdapterConfig{},
		tasks:         map[string]*Task{},
		queue:         make(chan *Task, 256),
		done:          make(chan struct{}),
		persistentSem: make(chan struct{}, 1),
	}
	tm.ReplaceAdapters(cfg.Adapters)
	return tm
}

// RunWorkspaceCleanup prunes persistent workspace dirs idle beyond retentionDays.
// 0 disables pruning; the first pass runs immediately, then every 6h.
func (tm *TaskManager) RunWorkspaceCleanup(ctx context.Context, retentionDays int) {
	if retentionDays <= 0 {
		return
	}
	tm.cleanupWorkspaces(retentionDays)
	ticker := time.NewTicker(6 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			tm.cleanupWorkspaces(retentionDays)
		}
	}
}

func (tm *TaskManager) cleanupWorkspaces(retentionDays int) {
	root := filepath.Join(orDef(tm.cfg.TaskWorkDir, "./work"), "workspaces")
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-time.Duration(retentionDays) * 24 * time.Hour)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.ModTime().Before(cutoff) {
			continue
		}
		dir := filepath.Join(root, entry.Name())
		if err := os.RemoveAll(dir); err != nil {
			tm.log.Printf("workspace prune failed: %s: %v", dir, err)
			continue
		}
		tm.log.Printf("workspace pruned: %s (idle > %dd)", dir, retentionDays)
	}
}

// ReplaceAdapters hot-swaps the adapter set (control plane convergence).
// In-flight tasks keep the adapter they started with.
func (tm *TaskManager) ReplaceAdapters(list []AdapterConfig) {
	next := make(map[string]AdapterConfig, len(list))
	for _, ac := range list {
		next[ac.Name] = ac
	}
	tm.adaptersMu.Lock()
	tm.adapters = next
	tm.adaptersMu.Unlock()
}

func (tm *TaskManager) adapter(name string) (AdapterConfig, bool) {
	tm.adaptersMu.RLock()
	defer tm.adaptersMu.RUnlock()
	ac, ok := tm.adapters[name]
	return ac, ok
}

// AdapterList returns a copy for card/status rendering.
func (tm *TaskManager) AdapterList() []AdapterConfig {
	tm.adaptersMu.RLock()
	defer tm.adaptersMu.RUnlock()
	out := make([]AdapterConfig, 0, len(tm.adapters))
	for _, ac := range tm.adapters {
		out = append(out, ac)
	}
	return out
}

// SetEventSink installs the task event emitter (control plane outbox).
func (tm *TaskManager) SetEventSink(fn func(taskID string, seq int64, event string, payload map[string]any)) {
	tm.eventFn = fn
}

// SetModelRuntimeFn installs the per-task model runtime resolver (control
// plane pull). Tasks dispatched with metadata.modelRef fail fast when unset.
func (tm *TaskManager) SetModelRuntimeFn(fn ModelRuntimeFn) {
	tm.modelFn = fn
}

func (tm *TaskManager) emit(t *Task, event string, payload map[string]any) {
	if tm.eventFn == nil {
		return
	}
	t.mu.Lock()
	t.eventSeq++
	seq := t.eventSeq
	t.mu.Unlock()
	if payload == nil {
		payload = map[string]any{}
	}
	tm.eventFn(t.id, seq, event, payload)
}

// Run starts the worker pool (MaxConcurrentTasks workers). On ctx
// cancellation it cancels every in-flight task and waits for the workers to
// drain; tm.done closes when finished.
func (tm *TaskManager) Run(ctx context.Context) {
	defer close(tm.done)
	n := tm.cfg.MaxConcurrentTasks
	if n <= 0 {
		n = 1
	}
	for i := 0; i < n; i++ {
		tm.wg.Add(1)
		go func() {
			defer tm.wg.Done()
			tm.workerLoop(ctx)
		}()
	}
	<-ctx.Done()
	tm.log.Printf("task manager shutting down: canceling in-flight tasks")
	tm.mu.Lock()
	all := make([]*Task, 0, len(tm.tasks))
	for _, t := range tm.tasks {
		all = append(all, t)
	}
	tm.mu.Unlock()
	for _, t := range all {
		t.cancelRun()
	}
	tm.wg.Wait()
}

func (tm *TaskManager) workerLoop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case t := <-tm.queue:
			tm.execute(ctx, t)
		}
	}
}

func (tm *TaskManager) Wait() { <-tm.done }

func (tm *TaskManager) skillNames() string {
	adapters := tm.AdapterList()
	names := make([]string, 0, len(adapters))
	for _, ac := range adapters {
		names = append(names, ac.Name)
	}
	return strings.Join(names, ", ")
}

// CreateTask queues a new task. An empty or "auto" skill resolves to the
// first configured adapter. modelRef is an optional per-task model override
// ("provider:model_id" or bare model_id), resolved at execution start.
func (tm *TaskManager) CreateTask(id, contextID, skill, prompt, modelRef string) (*Task, error) {
	if existing, ok := tm.GetTask(id); ok {
		return existing, nil // 同一 fleetTaskId 重放：端到端幂等
	}
	adapters := tm.AdapterList()
	if len(adapters) == 0 {
		return nil, fmt.Errorf("no adapters configured (control plane not converged)")
	}
	if skill == "" || skill == "auto" {
		skill = adapters[0].Name
	}
	if _, ok := tm.adapter(skill); !ok {
		return nil, fmt.Errorf("unknown skill %q (have: %s)", skill, tm.skillNames())
	}
	if strings.TrimSpace(prompt) == "" {
		return nil, fmt.Errorf("task prompt is empty")
	}
	t := &Task{id: id, contextID: contextID, skill: skill, prompt: prompt, modelRef: strings.TrimSpace(modelRef), status: StateSubmitted, createdAt: time.Now()}
	tm.mu.Lock()
	tm.tasks[id] = t
	tm.mu.Unlock()
	select {
	case tm.queue <- t:
		tm.emit(t, "accepted", map[string]any{"skill": t.skill})
		return t, nil
	default:
		tm.mu.Lock()
		delete(tm.tasks, id)
		tm.mu.Unlock()
		return nil, fmt.Errorf("task queue is full, try later")
	}
}

func (tm *TaskManager) GetTask(id string) (*Task, bool) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	t, ok := tm.tasks[id]
	return t, ok
}

func (tm *TaskManager) CancelTask(id string) (*Task, error) {
	t, ok := tm.GetTask(id)
	if !ok {
		return nil, fmt.Errorf("task %s not found", id)
	}
	if t.isTerminal() {
		return nil, fmt.Errorf("task %s already in terminal state %s", id, t.statusNow())
	}
	t.cancelRun()
	return t, nil
}

// BusyCount counts non-terminal tasks (queued + running); reported as
// busyTasks in heartbeats so the orchestrator can prefer idle runners.
func (tm *TaskManager) BusyCount() int {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	n := 0
	for _, t := range tm.tasks {
		if !t.isTerminal() {
			n++
		}
	}
	return n
}

// ---------- Execution ----------

func (tm *TaskManager) execute(ctx context.Context, t *Task) {
	ac, ok := tm.adapter(t.skill)
	if !ok {
		t.setFailed(fmt.Sprintf("skill %q is no longer configured", t.skill))
		tm.emit(t, "failed", map[string]any{"error": "skill_removed"})
		return
	}

	// Per-task model override: pull the runtime spec from the control plane
	// and gate protocol compatibility before touching the CLI.
	var modelRT *ModelRuntime
	if t.modelRef != "" {
		if tm.modelFn == nil {
			t.setFailed(fmt.Sprintf("task carries modelRef %q but this runner has no control plane to resolve it (legacy registry mode)", t.modelRef))
			tm.emit(t, "failed", map[string]any{"error": "model_ref_unresolvable"})
			return
		}
		rt, err := tm.modelFn(ctx, t.id)
		if err != nil {
			t.setFailed(fmt.Sprintf("model runtime for %q: %v", t.modelRef, err))
			tm.emit(t, "failed", map[string]any{"error": "model_runtime_fetch_failed"})
			return
		}
		if err := checkProtocolCompat(ac.Type, rt); err != nil {
			t.setFailed(err.Error())
			tm.emit(t, "failed", map[string]any{"error": "model_protocol_incompatible"})
			return
		}
		modelRT = rt
		tm.log.Printf("task %s: model override modelRef=%s model=%s protocol=%s", t.id, t.modelRef, rt.Model, rt.protocolOrInfer())
	}

	t.setWorking()
	tm.emit(t, "working", nil)
	tm.log.Printf("task %s: start skill=%s", t.id, t.skill)

	timeout := time.Duration(tm.cfg.TaskTimeoutSeconds) * time.Second
	var taskCtx context.Context
	var cancel context.CancelFunc
	if ac.PermissionPrompt {
		// 无人值守审批：等人工的时长不可预估，任务只由完成/取消/进程退出收口。
		taskCtx, cancel = context.WithCancel(ctx)
	} else {
		if timeout <= 0 {
			timeout = 30 * time.Minute
		}
		taskCtx, cancel = context.WithTimeout(ctx, timeout)
	}
	t.setCancelFn(cancel)

	var runErr error
	var outBuf, errBuf strings.Builder

	workRoot := orDef(tm.cfg.TaskWorkDir, "./work")
	dir := filepath.Join(workRoot, t.id)
	if ac.WorkingDir != "" {
		dir = ac.WorkingDir
	}
	if ac.WorkspaceMode == "persistent" {
		// 稳定目录 + 进程内串行：同 adapter 的持久任务不会并发写同一 workspace。
		dir = filepath.Join(workRoot, "workspaces", adapterNameRe.ReplaceAllString(strings.ToLower(ac.Name), "-"))
		select {
		case tm.persistentSem <- struct{}{}:
			defer func() { <-tm.persistentSem }()
		case <-taskCtx.Done():
			if t.cancelWantedFlag() {
				t.setCanceled("canceled by caller")
				tm.emit(t, "canceled", nil)
			} else {
				t.setFailed("timed out waiting for persistent workspace")
				tm.emit(t, "failed", map[string]any{"error": "timed_out"})
			}
			cancel()
			return
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.setFailed(fmt.Sprintf("create workdir: %v", err))
		tm.emit(t, "failed", map[string]any{"error": t.errText()})
		cancel()
		return
	}
	logPath := filepath.Join(dir, "output.log")
	t.setLogPath(logPath)
	lf, err := os.Create(logPath)
	if err != nil {
		t.setFailed(fmt.Sprintf("create output log: %v", err))
		tm.emit(t, "failed", map[string]any{"error": t.errText()})
		cancel()
		return
	}

	if ac.Type == "mock" {
		runErr = tm.runMock(taskCtx, t, lf, &outBuf, ac.MockDelaySeconds)
	} else {
		runErr = tm.runProcess(taskCtx, ac, lf, &outBuf, &errBuf, dir, t, modelRT)
	}
	lf.Close()

	select {
	case <-taskCtx.Done():
		if t.cancelWantedFlag() {
			t.setCanceled("canceled by caller")
			tm.emit(t, "canceled", nil)
			tm.log.Printf("task %s: canceled (skill=%s)", t.id, t.skill)
		} else if ac.PermissionPrompt {
			t.setFailed("runner shutting down")
			tm.emit(t, "failed", map[string]any{"error": "runner_shutdown"})
			tm.log.Printf("task %s: runner shutting down (skill=%s)", t.id, t.skill)
		} else {
			t.setFailed(fmt.Sprintf("timed out after %s", timeout))
			tm.emit(t, "failed", map[string]any{"error": "timed_out"})
			tm.log.Printf("task %s: timed out (log: %s)", t.id, t.logPathNow())
		}
	default:
		if runErr != nil {
			t.setFailed(truncate(runErr.Error(), 500))
			tm.emit(t, "failed", map[string]any{"error": t.errText()})
			tm.log.Printf("task %s: failed: %v (log: %s)", t.id, runErr, t.logPathNow())
		} else {
			text := extractResult(ac, outBuf.String())
			t.setCompleted(text)
			tm.emit(t, "completed", map[string]any{"artifacts": t.wire()["artifacts"]})
			tm.log.Printf("task %s: completed skill=%s (%d bytes, log: %s)", t.id, t.skill, len(text), t.logPathNow())
		}
	}
	cancel()
}

// spawnEnv returns the environment for adapter processes with launcher-inherited
// agent env vars stripped (see Config.EnvStripPrefixes), so each CLI agent uses
// its own on-disk configuration rather than the runner launcher's session env.
func (tm *TaskManager) spawnEnv() []string {
	env := os.Environ()
	if len(tm.cfg.EnvStripPrefixes) == 0 {
		return env
	}
	out := make([]string, 0, len(env))
	for _, e := range env {
		name := e
		if i := strings.IndexByte(e, '='); i >= 0 {
			name = e[:i]
		}
		strip := false
		for _, p := range tm.cfg.EnvStripPrefixes {
			if strings.HasPrefix(name, p) {
				strip = true
				break
			}
		}
		if !strip {
			out = append(out, e)
		}
	}
	return out
}

// setEnv replaces (or appends) one env key so per-task values win over the
// launcher's environment without producing duplicate entries.
func setEnv(env []string, key, value string) []string {
	prefix := key + "="
	out := env[:0]
	for _, item := range env {
		if !strings.HasPrefix(item, prefix) {
			out = append(out, item)
		}
	}
	return append(out, prefix+value)
}

// runProcess spawns the adapter CLI in its own process tree; ctx cancellation
// terminates the whole tree (process group on Unix, Job Object on Windows).
// Output is tee'd to the per-task log file and an in-memory buffer used for the
// task artifact.
func (tm *TaskManager) runProcess(ctx context.Context, ac AdapterConfig, lf *os.File, outBuf, errBuf *strings.Builder, dir string, t *Task, modelRT *ModelRuntime) error {
	model := effectiveModel(ac, modelRT)
	argv, err := ac.argv(t.prompt, model)
	if err != nil {
		return err
	}
	argv = adaptArgv(argv)
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = dir
	env := tm.spawnEnv()
	// The approval MCP subprocess inherits these from the claude process.
	env = setEnv(env, "FLEET_TASK_ID", t.id)
	env = setEnv(env, "FLEET_RUNNER_ID", tm.cfg.ID)
	if ac.PermissionPrompt {
		// 审批默认不设过期；给 Claude Code 的 MCP 工具调用一个极大上限，
		// 避免审批等待先被 MCP 客户端超时打断。
		env = setEnv(env, "MCP_TOOL_TIMEOUT", "2147483647")
	}
	// Task-scoped model provider injection. Runs after spawnEnv()'s
	// ANTHROPIC_* strip, so control-plane-supplied values win over anything
	// the launcher inherited. Process-level only: no global config is touched.
	if modelRT != nil {
		switch ac.Type {
		case "claude":
			// Anthropic-protocol gateway: base URL + bearer token via env.
			if modelRT.APIBase != "" {
				env = setEnv(env, "ANTHROPIC_BASE_URL", modelRT.APIBase)
			}
			if modelRT.APIKey != "" {
				env = setEnv(env, "ANTHROPIC_AUTH_TOKEN", modelRT.APIKey)
			}
		case "codex":
			// Per-task CODEX_HOME (0700/0600) isolates ~/.codex; the config
			// references the key via env_key, so the file holds no secret.
			home, err := writeCodexHome(dir, modelRT, model)
			if err != nil {
				return err
			}
			env = setEnv(env, "CODEX_HOME", home)
			if modelRT.APIKey != "" {
				env = setEnv(env, "FLEET_PROVIDER_API_KEY", modelRT.APIKey)
			}
		case "command":
			env = setEnv(env, "FLEET_MODEL_PROVIDER", modelRT.Provider)
			env = setEnv(env, "FLEET_MODEL_PROTOCOL", modelRT.protocolOrInfer())
			env = setEnv(env, "FLEET_MODEL_ID", model)
			if modelRT.APIBase != "" {
				env = setEnv(env, "FLEET_MODEL_API_BASE", modelRT.APIBase)
			}
			if modelRT.APIKey != "" {
				env = setEnv(env, "FLEET_MODEL_API_KEY", modelRT.APIKey)
			}
		}
	}
	cmd.Env = env
	cmd.Stdout = io.MultiWriter(lf, outBuf)
	cmd.Stderr = io.MultiWriter(lf, errBuf)
	prepareCommand(cmd, tm.cfg.Sandbox)

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start %s: %w", argv[0], err)
	}
	handle := newProcessHandle(cmd)
	reaped := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			select {
			case <-reaped:
				// already reaped; the handle may have been reused, do not kill
			default:
				handle.terminate()
			}
		case <-reaped:
		}
	}()
	waitErr := cmd.Wait()
	close(reaped)
	handle.release()
	if waitErr != nil {
		return fmt.Errorf("%w (stderr: %s)", waitErr, truncate(errBuf.String(), 300))
	}
	return nil
}

func (tm *TaskManager) runMock(ctx context.Context, t *Task, lf *os.File, outBuf *strings.Builder, delaySec int) error {
	delay := time.Duration(delaySec) * time.Second
	if delaySec <= 0 {
		delay = 2 * time.Second
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(delay):
	}
	fmt.Fprintf(lf, "[mock] task %s prompt: %s\n", t.id, t.prompt)
	fmt.Fprintf(outBuf, "[mock %s] executed: %s\n", t.skill, t.prompt)
	return nil
}

// extractResult pulls the human-readable result text from adapter output.
// claude --output-format json emits a single JSON object with a "result"
// field; anything else falls back to raw stdout, rune-safely truncated.
func extractResult(ac AdapterConfig, stdout string) string {
	if ac.Type == "claude" {
		var parsed struct {
			Result string `json:"result"`
		}
		if err := json.Unmarshal([]byte(strings.TrimSpace(stdout)), &parsed); err == nil && parsed.Result != "" {
			return truncate(parsed.Result, maxArtifactChars)
		}
	}
	return truncate(strings.TrimSpace(stdout), maxArtifactChars)
}

// maxArtifactChars 是单次运行保留的产物字符上限。控制面会把超过
// [artifact].inline_max_bytes 的文本落盘并换成签名 URL，因此这里保留全量
// 输出（上限 256K 字符），避免下游只能看到截断内容。
const maxArtifactChars = 262144

func truncate(s string, n int) string {
	rs := []rune(s)
	if len(rs) <= n {
		return s
	}
	return string(rs[:n]) + "…(truncated)"
}
