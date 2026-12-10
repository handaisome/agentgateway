package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
)

// A2AServer exposes the runner as an A2A agent:
//   - GET  */.well-known/agent-card.json (or legacy agent.json) -> agent card
//   - POST anything                        -> JSON-RPC (message/send, tasks/get,
//     tasks/cancel; streaming methods return UnsupportedOperation)
//
// Any path is accepted: the gateway may route the runner under a path prefix
// (e.g. /a2a/agents/<id/...) and the gateway's a2a filter rewrites the card's
// url back to the gateway, so callers never learn the runner's real address.
type A2AServer struct {
	cfg *Config
	tm  *TaskManager
	log *log.Logger
}

func (s *A2AServer) Handler() http.Handler {
	return s.withCORS(http.HandlerFunc(s.handleRoot))
}

// withCORS reflects any browser origin. The runner is a LAN-internal service
// with no auth of its own, and the fleet playground dispatches to it directly
// from the browser; tighten to an allowlist if the runner ever gets auth.
func (s *A2AServer) withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin == "" {
			next.ServeHTTP(w, r)
			return
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", origin)
		h.Add("Vary", "Origin")
		h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		h.Set("Access-Control-Max-Age", "600")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *A2AServer) handleRoot(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		if isCardPath(r.URL.Path) {
			s.handleCard(w, r)
			return
		}
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not found"})
	case http.MethodPost:
		s.handleRPC(w, r)
	default:
		w.Header().Set("Allow", "GET, POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}

func isCardPath(p string) bool {
	return strings.HasSuffix(p, "/.well-known/agent-card.json") || strings.HasSuffix(p, "/.well-known/agent.json")
}

func (s *A2AServer) handleCard(w http.ResponseWriter, r *http.Request) {
	skills := make([]map[string]any, 0, len(s.cfg.Adapters))
	for _, ac := range s.cfg.Adapters {
		skill := map[string]any{
			"id":          ac.Name,
			"name":        ac.Name,
			"description": ac.Description,
		}
		if len(ac.Tags) > 0 {
			skill["tags"] = ac.Tags
		}
		skills = append(skills, skill)
	}
	card := map[string]any{
		"protocolVersion": "0.3.0",
		"name":            s.cfg.Name,
		"description":     fmt.Sprintf("Agent runner %s at site %s", s.cfg.Name, s.cfg.Site),
		"url":             requestBaseURL(r),
		"version":         "1.0.0",
		"capabilities": map[string]any{
			"streaming":              false,
			"pushNotifications":      false,
			"stateTransitionHistory": false,
		},
		"defaultInputModes":  []string{"text"},
		"defaultOutputModes": []string{"text"},
		"skills":             skills,
	}
	writeJSON(w, http.StatusOK, card)
}

func requestBaseURL(r *http.Request) string {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if fwd := r.Header.Get("X-Forwarded-Proto"); fwd != "" {
		scheme = fwd
	}
	host := r.Host
	if fwd := r.Header.Get("X-Forwarded-Host"); fwd != "" {
		host = fwd
	}
	return scheme + "://" + host
}

// ---------- JSON-RPC ----------

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  map[string]any  `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// A2A-style JSON-RPC error codes (subset).
const (
	codeParseError        = -32700
	codeMethodNotFound    = -32601
	codeInvalidParams     = -32602
	codeTaskNotFound      = -32001
	codeTaskNotCancelable = -32002
	codeUnsupportedOp     = -32004
)

func (s *A2AServer) handleRPC(w http.ResponseWriter, r *http.Request) {
	defer r.Body.Close()
	var req rpcRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeRPC(w, nil, nil, &rpcError{Code: codeParseError, Message: "parse error: " + err.Error()})
		return
	}
	result, rerr := s.dispatch(req.Method, req.Params)
	writeRPC(w, req.ID, result, rerr)
}

func writeRPC(w http.ResponseWriter, id json.RawMessage, result any, rerr *rpcError) {
	resp := map[string]any{"jsonrpc": "2.0"}
	if len(id) == 0 {
		resp["id"] = nil
	} else {
		resp["id"] = id
	}
	if rerr != nil {
		resp["error"] = rerr
	} else {
		resp["result"] = result
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *A2AServer) dispatch(method string, params map[string]any) (any, *rpcError) {
	switch method {
	case "message/send":
		return s.messageSend(params)
	case "tasks/get":
		return s.tasksGet(params)
	case "tasks/cancel":
		return s.tasksCancel(params)
	case "message/stream", "tasks/resubscribe":
		return nil, &rpcError{Code: codeUnsupportedOp,
			Message: method + " is not supported by this runner; use message/send + tasks/get polling"}
	default:
		return nil, &rpcError{Code: codeMethodNotFound, Message: "method not found: " + method}
	}
}

// messageSend creates an async task and returns it immediately in "submitted"
// state; callers poll tasks/get (A2A async task pattern). The target skill is
// taken from params.metadata.skill or message.metadata.skill; empty/"auto"
// resolves to the first configured adapter.
func (s *A2AServer) messageSend(params map[string]any) (any, *rpcError) {
	msg, ok := params["message"].(map[string]any)
	if !ok {
		return nil, &rpcError{Code: codeInvalidParams, Message: "params.message is required"}
	}
	prompt, ok := textOfParts(msg["parts"])
	if !ok {
		return nil, &rpcError{Code: codeInvalidParams, Message: "params.message.parts must contain at least one text part"}
	}
	skill := skillFrom(params["metadata"])
	if skill == "" {
		skill = skillFrom(msg["metadata"])
	}
	contextID := stringOf(msg["contextId"])
	if contextID == "" {
		contextID = "ctx-" + randHex(8)
	}
	t, err := s.tm.CreateTask("task-"+randHex(12), contextID, skill, prompt)
	if err != nil {
		return nil, &rpcError{Code: codeInvalidParams, Message: err.Error()}
	}
	s.log.Printf("task accepted: %s skill=%s context=%s prompt=%d bytes",
		t.id, t.skill, t.contextID, len(prompt))
	return t.wire(), nil
}

func (s *A2AServer) tasksGet(params map[string]any) (any, *rpcError) {
	id := stringOf(params["id"])
	if id == "" {
		return nil, &rpcError{Code: codeInvalidParams, Message: "params.id is required"}
	}
	t, ok := s.tm.GetTask(id)
	if !ok {
		return nil, &rpcError{Code: codeTaskNotFound, Message: "task not found: " + id}
	}
	return t.wire(), nil
}

func (s *A2AServer) tasksCancel(params map[string]any) (any, *rpcError) {
	id := stringOf(params["id"])
	if id == "" {
		return nil, &rpcError{Code: codeInvalidParams, Message: "params.id is required"}
	}
	t, err := s.tm.CancelTask(id)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			return nil, &rpcError{Code: codeTaskNotFound, Message: err.Error()}
		}
		return nil, &rpcError{Code: codeTaskNotCancelable, Message: err.Error()}
	}
	s.log.Printf("task %s: cancel requested", id)
	return t.wire(), nil
}

// ---------- helpers ----------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func textOfParts(v any) (string, bool) {
	parts, ok := v.([]any)
	if !ok {
		return "", false
	}
	var texts []string
	for _, p := range parts {
		pm, ok := p.(map[string]any)
		if !ok {
			continue
		}
		if kind := stringOf(pm["kind"]); kind != "" && kind != "text" {
			continue
		}
		if txt := stringOf(pm["text"]); txt != "" {
			texts = append(texts, txt)
		}
	}
	if len(texts) == 0 {
		return "", false
	}
	return strings.Join(texts, "\n"), true
}

func stringOf(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func skillFrom(v any) string {
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	return stringOf(m["skill"])
}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}
