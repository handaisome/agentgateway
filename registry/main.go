// Command registry is the control-plane service of the A2A agent fleet.
//
// Responsibilities:
//   - Maintain a live inventory of agent-runners: registration, heartbeat
//     leases, draining and offline transitions.
//   - Offer operator management: pause/resume an agent (out of rotation while
//     the runner keeps heartbeating), deregister, and register static agents
//     (external A2A services without a runner; lease-exempt, card-probed).
//   - Render one agentgateway `traffic.route` resource per reachable agent and
//     keep gateways in sync through the config-resource REST API
//     (PUT/DELETE /api/config/resources/traffic.route[/{id}). The gateway
//     hot-reloads on change: file watcher in File mode, Postgres
//     LISTEN/NOTIFY fan-out in Hybrid mode (all instances).
//   - Serve a discovery API for the task-orchestration caller: filter by site,
//     capability and status; each hit carries the home-site gateway entry URL
//     and the A2A route path to dispatch through.
//
// Stdlib only. Configuration is via environment variables; see README.md.
package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

// Config holds all registry settings, loaded from environment variables.
type Config struct {
	Addr           string // registry API listen address
	AuthToken      string // when set, agent-facing write APIs require this bearer token
	StateFile      string // JSON snapshot of the agent inventory
	LeaseTTL       time.Duration
	GracePeriod    time.Duration // how long a draining agent keeps its route
	SweepEvery     time.Duration
	ReconcileEvery time.Duration

	GatewayAdminURLs []string          // gateway config-resource API bases (push targets)
	GatewayPushToken string            // optional bearer token for the gateway admin API
	GatewayEntryURLs map[string]string // site -> client-facing gateway base URL (discovery hint)

	// Browser playground support: the fleet UI calls the registry API and
	// dispatches A2A tasks through the gateway route, both cross-origin.
	CorsOrigins      []string // origins allowed to call the registry API; "*" (default) reflects any. Writes still need the bearer token.
	RouteCORSOrigins []string // when non-empty, rendered agent routes carry a cors policy for these origins

	RoutePrefix string // path prefix under which agent routes are exposed
}

func loadConfig() Config {
	c := Config{
		Addr:             envStr("REGISTRY_ADDR", ":8700"),
		AuthToken:        envStr("REGISTRY_TOKEN", ""),
		StateFile:        envStr("REGISTRY_STATE_FILE", "registry-state.json"),
		LeaseTTL:         envDur("REGISTRY_LEASE_TTL", 30*time.Second),
		GracePeriod:      envDur("REGISTRY_GRACE_PERIOD", 90*time.Second),
		SweepEvery:       envDur("REGISTRY_SWEEP_INTERVAL", 5*time.Second),
		ReconcileEvery:   envDur("REGISTRY_RECONCILE_INTERVAL", 10*time.Second),
		GatewayAdminURLs: envList("GATEWAY_ADMIN_URLS"),
		GatewayPushToken: envStr("GATEWAY_PUSH_TOKEN", ""),
		GatewayEntryURLs: envMap("GATEWAY_ENTRY_URLS"),
		CorsOrigins:      envListOr("REGISTRY_CORS_ORIGINS", "*"),
		RouteCORSOrigins: envList("REGISTRY_ROUTE_CORS_ORIGINS"),
		RoutePrefix:      envStr("REGISTRY_ROUTE_PREFIX", "/a2a/agents/"),
	}
	if !strings.HasPrefix(c.RoutePrefix, "/") {
		c.RoutePrefix = "/" + c.RoutePrefix
	}
	if !strings.HasSuffix(c.RoutePrefix, "/") {
		c.RoutePrefix += "/"
	}
	return c
}

type Server struct {
	cfg Config
	st  *Store
	log *log.Logger
}

func main() {
	cfg := loadConfig()
	logf := log.New(os.Stdout, "[registry] ", log.LstdFlags)
	st := NewStore(cfg, logf)
	srv := &Server{cfg: cfg, st: st, log: logf}

	if err := st.Load(); err != nil {
		logf.Printf("state snapshot load failed (starting empty): %v", err)
	}

	gw := NewGatewayPusher(cfg, st, logf)
	go st.RunSweeper()
	go gw.RunReconciler()
	go st.RunProber(cfg.ReconcileEvery)

	logf.Printf("listening on %s | lease=%s grace=%s sweep=%s | routePrefix=%s",
		cfg.Addr, cfg.LeaseTTL, cfg.GracePeriod, cfg.SweepEvery, cfg.RoutePrefix)
	if len(cfg.GatewayAdminURLs) == 0 {
		logf.Printf("no GATEWAY_ADMIN_URLS set: DRY-RUN mode (route diffs are logged, not pushed)")
	} else {
		logf.Printf("gateway push targets: %s", strings.Join(cfg.GatewayAdminURLs, ", "))
	}

	if err := http.ListenAndServe(cfg.Addr, srv.mux()); err != nil {
		logf.Fatal(err)
	}
}

func (s *Server) mux() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /v1/healthz", s.handleHealth)
	// Discovery is read-only; keep it open on the trusted LAN (harden later if needed).
	m.HandleFunc("GET /v1/agents", s.handleList)
	m.HandleFunc("GET /v1/agents/{id}", s.handleGet)
	// Agent-facing write APIs require the bearer token when REGISTRY_TOKEN is set.
	m.HandleFunc("POST /v1/agents", s.requireAuth(s.handleRegister))
	m.HandleFunc("PUT /v1/agents/{id}/heartbeat", s.requireAuth(s.handleHeartbeat))
	m.HandleFunc("DELETE /v1/agents/{id}", s.requireAuth(s.handleDeregister))
	// Operator-registered static agents: external A2A services without a runner.
	m.HandleFunc("POST /v1/static-agents", s.requireAuth(s.handleRegisterStatic))
	// Operator management APIs (same bearer token): pause/resume take a live
	// runner out of rotation and back without killing it.
	m.HandleFunc("POST /v1/agents/{id}/pause", s.requireAuth(s.handlePause))
	m.HandleFunc("POST /v1/agents/{id}/resume", s.requireAuth(s.handleResume))
	return s.withCORS(m)
}

// withCORS serves browser clients (the fleet playground UI). Origins are
// matched against REGISTRY_CORS_ORIGINS ("*" reflects any origin); write
// endpoints still require the bearer token regardless of origin.
func (s *Server) withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin == "" || !s.corsAllowed(origin) {
			next.ServeHTTP(w, r)
			return
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", origin)
		h.Add("Vary", "Origin")
		h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		h.Set("Access-Control-Max-Age", "600")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) corsAllowed(origin string) bool {
	for _, o := range s.cfg.CorsOrigins {
		if o == "*" || strings.EqualFold(strings.TrimRight(o, "/"), strings.TrimRight(origin, "/")) {
			return true
		}
	}
	return false
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.AuthToken != "" && r.Header.Get("Authorization") != "Bearer "+s.cfg.AuthToken {
			writeErr(w, http.StatusUnauthorized, "missing or invalid bearer token")
			return
		}
		next(w, r)
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "agents": s.st.CountByStatus()})
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req RegisterRequest
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	a, err := s.st.Register(req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.log.Printf("registered %s site=%s endpoint=%s capabilities=%v",
		a.ID, a.Site, a.Endpoint, a.Capabilities)
	writeJSON(w, http.StatusOK, s.view(a))
}

func (s *Server) handleRegisterStatic(w http.ResponseWriter, r *http.Request) {
	var req StaticAgentRequest
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	a, err := s.st.RegisterStatic(req)
	if err != nil {
		writeErr(w, notFoundStatus(err), err.Error())
		return
	}
	s.log.Printf("static agent registered %s site=%s endpoint=%s capabilities=%v",
		a.ID, a.Site, a.Endpoint, a.Capabilities)
	writeJSON(w, http.StatusOK, s.view(a))
}

func (s *Server) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	var req HeartbeatRequest
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	a, err := s.st.Heartbeat(r.PathValue("id"), req)
	if err != nil {
		writeErr(w, notFoundStatus(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.view(a))
}

func (s *Server) handleDeregister(w http.ResponseWriter, r *http.Request) {
	a, err := s.st.Deregister(r.PathValue("id"))
	if err != nil {
		writeErr(w, notFoundStatus(err), err.Error())
		return
	}
	s.log.Printf("deregistered %s (route will be removed)", a.ID)
	writeJSON(w, http.StatusOK, s.view(a))
}

func (s *Server) handlePause(w http.ResponseWriter, r *http.Request) {
	a, err := s.st.Pause(r.PathValue("id"))
	if err != nil {
		writeErr(w, notFoundStatus(err), err.Error())
		return
	}
	s.log.Printf("paused %s (route will be removed, excluded from discovery)", a.ID)
	writeJSON(w, http.StatusOK, s.view(a))
}

func (s *Server) handleResume(w http.ResponseWriter, r *http.Request) {
	a, err := s.st.Resume(r.PathValue("id"))
	if err != nil {
		writeErr(w, notFoundStatus(err), err.Error())
		return
	}
	s.log.Printf("resumed %s (route will be re-pushed)", a.ID)
	writeJSON(w, http.StatusOK, s.view(a))
}

func (s *Server) handleList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	list := s.st.List(q.Get("site"), q.Get("capability"), q.Get("status"))
	views := make([]agentView, 0, len(list))
	for _, a := range list {
		views = append(views, s.view(a))
	}
	writeJSON(w, http.StatusOK, map[string]any{"count": len(views), "agents": views})
}

func (s *Server) handleGet(w http.ResponseWriter, r *http.Request) {
	a, err := s.st.Get(r.PathValue("id"))
	if err != nil {
		writeErr(w, notFoundStatus(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.view(a))
}

func notFoundStatus(err error) int {
	if errors.Is(err, ErrNotFound) {
		return http.StatusNotFound
	}
	return http.StatusBadRequest
}

// agentView is the API response shape: the stored agent plus routing hints for
// callers. A2AURL is where the orchestrator posts A2A JSON-RPC (the agent card
// lives at A2AURL + ".well-known/agent-card.json").
type agentView struct {
	*Agent
	RoutePath string `json:"routePath"`
	EntryURL  string `json:"entryUrl,omitempty"`
	A2AURL    string `json:"a2aUrl,omitempty"`
}

func (s *Server) view(a *Agent) agentView {
	v := agentView{Agent: a, RoutePath: a.RoutePath(s.cfg.RoutePrefix)}
	if u, ok := s.cfg.GatewayEntryURLs[a.Site]; ok && u != "" {
		v.EntryURL = strings.TrimRight(u, "/")
		v.A2AURL = v.EntryURL + v.RoutePath
	}
	return v
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func readJSON(r *http.Request, v any) error {
	defer r.Body.Close()
	return json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(v)
}

func envStr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envDur(key string, def time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		log.Printf("[registry] invalid %s=%q, using default %s", key, v, def)
		return def
	}
	return d
}

func envList(key string) []string {
	var out []string
	for _, part := range strings.Split(os.Getenv(key), ",") {
		if p := strings.TrimSpace(part); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// envListOr is envList with a fallback when the variable is unset or empty.
func envListOr(key string, def ...string) []string {
	if v := envList(key); len(v) > 0 {
		return v
	}
	return def
}

func envMap(key string) map[string]string {
	out := map[string]string{}
	for _, part := range strings.Split(os.Getenv(key), ",") {
		k, v, ok := strings.Cut(strings.TrimSpace(part), "=")
		if ok && k != "" {
			out[k] = strings.TrimSpace(v)
		}
	}
	return out
}
