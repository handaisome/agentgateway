package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

// ErrNotFound is returned by store lookups for unknown agents.
var ErrNotFound = errors.New("agent not found")

var idRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

type AgentStatus string

const (
	// StatusOnline: lease fresh, route pushed, eligible for discovery.
	StatusOnline AgentStatus = "online"
	// StatusDraining: lease expired but grace not elapsed. The route stays up so
	// in-flight calls can finish; the agent drops out of discovery.
	StatusDraining AgentStatus = "draining"
	// StatusPaused: operator-controlled out-of-rotation. Discovery excludes the
	// agent and the reconciler removes its route; the lease keeps renewing while
	// the runner heartbeats. Heartbeats deliberately do NOT auto-recover from
	// paused — only Resume, lease expiry or deregister ends it. This is what
	// makes management actions stick on live runners.
	StatusPaused AgentStatus = "paused"
	// StatusOffline: out of the fleet; route deleted.
	StatusOffline AgentStatus = "offline"
)

// Agent is one registered agent-runner instance.
type Agent struct {
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Site         string            `json:"site"`
	Endpoint     string            `json:"endpoint"` // host:port reachable from the gateway
	Capabilities []string          `json:"capabilities"`
	Labels       map[string]string `json:"labels,omitempty"`

	Status    AgentStatus `json:"status"`
	BusyTasks int         `json:"busyTasks"`
	Capacity  int         `json:"capacity"`
	Message   string      `json:"message,omitempty"`

	// Static marks an operator-registered external agent (already serving A2A
	// at Endpoint; no runner process, no heartbeat). Lease rules do not apply:
	// it stays online until paused/deregistered. Liveness hints come from the
	// card probe (Reachable/ProbedAt) and gateway health eviction, not leases.
	Static    bool       `json:"static,omitempty"`
	Reachable *bool      `json:"reachable,omitempty"`
	ProbedAt  *time.Time `json:"probedAt,omitempty"`

	RegisteredAt  time.Time  `json:"registeredAt"`
	LastHeartbeat time.Time  `json:"lastHeartbeat"`
	LeaseExpires  time.Time  `json:"leaseExpires"`
	DrainedAt     *time.Time `json:"drainedAt,omitempty"`
}

// RouteName is the agentgateway traffic.route resource name for this agent.
func (a *Agent) RouteName() string { return "a2a-" + a.ID }

// RoutePath is the gateway path prefix that routes to this agent.
func (a *Agent) RoutePath(prefix string) string { return prefix + a.ID + "/" }

func (a *Agent) clone() *Agent {
	c := *a
	c.Capabilities = append([]string(nil), a.Capabilities...)
	if a.Labels != nil {
		c.Labels = make(map[string]string, len(a.Labels))
		for k, v := range a.Labels {
			c.Labels[k] = v
		}
	}
	if a.DrainedAt != nil {
		t := *a.DrainedAt
		c.DrainedAt = &t
	}
	if a.ProbedAt != nil {
		t := *a.ProbedAt
		c.ProbedAt = &t
	}
	if a.Reachable != nil {
		v := *a.Reachable
		c.Reachable = &v
	}
	return &c
}

type RegisterRequest struct {
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Site         string            `json:"site"`
	Endpoint     string            `json:"endpoint"`
	Capabilities []string          `json:"capabilities"`
	Labels       map[string]string `json:"labels"`
	BusyTasks    int               `json:"busyTasks"`
	Capacity     int               `json:"capacity"`
}

type HeartbeatRequest struct {
	BusyTasks int    `json:"busyTasks"`
	Capacity  int    `json:"capacity"`
	Message   string `json:"message"`
}

type Store struct {
	mu      sync.Mutex
	cfg     Config
	log     *log.Logger
	agents  map[string]*Agent
	changed chan struct{}
	dirty   bool
}

func NewStore(cfg Config, logf *log.Logger) *Store {
	return &Store{cfg: cfg, log: logf, agents: map[string]*Agent{}, changed: make(chan struct{}, 1)}
}

// signalChanged exposes the change-notification channel consumed by the
// gateway reconciler.
func (s *Store) signalChanged() <-chan struct{} { return s.changed }

func (s *Store) notify() {
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

// Register upserts an agent and resets its lease. Re-registering an existing
// agent updates its endpoint/capabilities in place (route gets re-pushed).
func (s *Store) Register(req RegisterRequest) (*Agent, error) {
	if !idRe.MatchString(req.ID) {
		return nil, fmt.Errorf("id %q invalid: must match %s (lowercase alphanumeric/dash, 1-63 chars, no leading/trailing dash)", req.ID, idRe.String())
	}
	if req.Endpoint == "" || !strings.Contains(req.Endpoint, ":") {
		return nil, fmt.Errorf("endpoint %q invalid: must be host:port reachable from the gateway", req.Endpoint)
	}
	if req.Name == "" {
		req.Name = req.ID
	}
	if req.Site == "" {
		req.Site = "default"
	}
	if req.Capacity <= 0 {
		req.Capacity = 1
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	a, existed := s.agents[req.ID]
	if existed && a.Static {
		return nil, fmt.Errorf("agent id %q is an operator-registered static agent; runner registration is not allowed (deregister it first)", req.ID)
	}
	if !existed {
		a = &Agent{ID: req.ID, RegisteredAt: now}
		s.agents[req.ID] = a
	}
	a.Name, a.Site = req.Name, req.Site
	a.Endpoint = req.Endpoint
	a.Capabilities = append([]string(nil), req.Capabilities...)
	a.Labels = req.Labels
	a.BusyTasks, a.Capacity = req.BusyTasks, req.Capacity
	a.Status = StatusOnline
	a.DrainedAt = nil
	a.LastHeartbeat = now
	a.LeaseExpires = now.Add(s.cfg.LeaseTTL)
	s.dirty = true
	if err := s.saveSnapshot(); err != nil {
		s.log.Printf("snapshot save: %v", err)
	}
	s.notify()
	return a.clone(), nil
}

// Heartbeat renews the lease and updates capacity/status reporting. An agent
// that was draining (or somehow offline) transitions back to online; a paused
// agent keeps renewing its lease but stays paused until explicitly resumed.
func (s *Store) Heartbeat(id string, req HeartbeatRequest) (*Agent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.agents[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s (register first via POST /v1/agents)", ErrNotFound, id)
	}
	if a.Static {
		return nil, fmt.Errorf("agent %s is static (operator-registered); runner heartbeat is not applicable", id)
	}
	prev := a.Status
	now := time.Now()
	a.LastHeartbeat = now
	a.LeaseExpires = now.Add(s.cfg.LeaseTTL)
	a.BusyTasks = req.BusyTasks
	if req.Capacity > 0 {
		a.Capacity = req.Capacity
	}
	if prev == StatusPaused {
		return a.clone(), nil
	}
	a.Status = StatusOnline
	a.DrainedAt = nil
	a.Message = req.Message
	if prev != StatusOnline {
		s.log.Printf("agent %s: heartbeat recovered from %s", id, prev)
		s.dirty = true
		if err := s.saveSnapshot(); err != nil {
			s.log.Printf("snapshot save: %v", err)
		}
		s.notify()
	}
	return a.clone(), nil
}

// Deregister removes an agent from the fleet immediately (route deleted on the
// next reconcile pass).
func (s *Store) Deregister(id string) (*Agent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.agents[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, id)
	}
	a.Status = StatusOffline
	a.LeaseExpires = time.Time{}
	a.Message = "deregistered"
	s.dirty = true
	if err := s.saveSnapshot(); err != nil {
		s.log.Printf("snapshot save: %v", err)
	}
	s.notify()
	return a.clone(), nil
}

// Pause takes an agent out of rotation: discovery excludes it and the
// reconciler removes its route (in-flight A2A calls lose their route within
// one reconcile cycle). Only valid from online/draining; heartbeats do not
// auto-recover a paused agent.
func (s *Store) Pause(id string) (*Agent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.agents[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, id)
	}
	if a.Status != StatusOnline && a.Status != StatusDraining {
		return nil, fmt.Errorf("cannot pause agent %s in status %s (want online or draining)", id, a.Status)
	}
	a.Status = StatusPaused
	a.DrainedAt = nil
	a.Message = "paused by operator"
	s.dirty = true
	if err := s.saveSnapshot(); err != nil {
		s.log.Printf("snapshot save: %v", err)
	}
	s.notify()
	return a.clone(), nil
}

// Resume puts a paused agent back into rotation: discovery includes it again
// and the reconciler re-pushes its route. The lease is intentionally not reset
// — a dead runner's expired lease moves the agent through the normal
// draining/offline path on the next sweep.
func (s *Store) Resume(id string) (*Agent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.agents[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, id)
	}
	if a.Status != StatusPaused {
		return nil, fmt.Errorf("cannot resume agent %s in status %s (want paused)", id, a.Status)
	}
	a.Status = StatusOnline
	a.Message = ""
	s.dirty = true
	if err := s.saveSnapshot(); err != nil {
		s.log.Printf("snapshot save: %v", err)
	}
	s.notify()
	return a.clone(), nil
}

// StaticAgentRequest registers an externally-running A2A agent (already
// serving at Endpoint) that has no runner process behind it.
type StaticAgentRequest struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Site         string   `json:"site"`
	Endpoint     string   `json:"endpoint"`
	Capabilities []string `json:"capabilities"`
}

// RegisterStatic upserts a static agent. Runner-managed ids are rejected
// (mutual exclusion) so the two registration paths can never fight over one
// id. Re-registering an existing static id updates it in place and brings it
// back online (an explicit operator edit).
func (s *Store) RegisterStatic(req StaticAgentRequest) (*Agent, error) {
	if !idRe.MatchString(req.ID) {
		return nil, fmt.Errorf("id %q invalid: must match %s (lowercase alphanumeric/dash, 1-63 chars, no leading/trailing dash)", req.ID, idRe.String())
	}
	if req.Endpoint == "" || !strings.Contains(req.Endpoint, ":") {
		return nil, fmt.Errorf("endpoint %q invalid: must be host:port reachable from the gateway", req.Endpoint)
	}
	if req.Name == "" {
		req.Name = req.ID
	}
	if req.Site == "" {
		req.Site = "default"
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	a, existed := s.agents[req.ID]
	if existed && !a.Static {
		return nil, fmt.Errorf("agent id %q is runner-managed; choose another id or deregister it first", req.ID)
	}
	if !existed {
		a = &Agent{ID: req.ID, RegisteredAt: now}
		s.agents[req.ID] = a
	}
	a.Name, a.Site = req.Name, req.Site
	a.Endpoint = req.Endpoint
	a.Capabilities = append([]string(nil), req.Capabilities...)
	a.Static = true
	a.Status = StatusOnline
	a.DrainedAt = nil
	a.Message = ""
	a.Reachable = nil
	a.ProbedAt = nil
	a.LastHeartbeat = time.Time{}
	a.LeaseExpires = time.Time{}
	s.dirty = true
	if err := s.saveSnapshot(); err != nil {
		s.log.Printf("snapshot save: %v", err)
	}
	s.notify()
	return a.clone(), nil
}

func (s *Store) Get(id string) (*Agent, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.agents[id]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, id)
	}
	return a.clone(), nil
}

// List returns agents matching the filters. Empty status means "online"
// (discovery default); status "all" disables status filtering.
func (s *Store) List(site, capability, status string) []*Agent {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*Agent, 0, len(s.agents))
	for _, a := range s.agents {
		if status != "" && status != "all" && string(a.Status) != status {
			continue
		}
		if status == "" && a.Status != StatusOnline {
			continue
		}
		if site != "" && a.Site != site {
			continue
		}
		if capability != "" && !hasString(a.Capabilities, capability) {
			continue
		}
		out = append(out, a.clone())
	}
	return out
}

func hasString(xs []string, v string) bool {
	for _, x := range xs {
		if x == v {
			return true
		}
	}
	return false
}

func (s *Store) CountByStatus() map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	m := map[string]int{}
	for _, a := range s.agents {
		m[string(a.Status)]++
	}
	return m
}

// DesiredRoutes returns clones of every agent that should currently have a
// gateway route: online, plus draining (the route is kept during the grace
// period so in-flight calls can finish).
func (s *Store) DesiredRoutes() map[string]*Agent {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]*Agent{}
	for id, a := range s.agents {
		if a.Status == StatusOnline || a.Status == StatusDraining {
			out[id] = a.clone()
		}
	}
	return out
}

// RunSweeper applies lease expiry and grace transitions until the process exits.
func (s *Store) RunSweeper() {
	t := time.NewTicker(s.cfg.SweepEvery)
	defer t.Stop()
	for range t.C {
		s.sweep()
	}
}

func (s *Store) sweep() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	changed := false
	for _, a := range s.agents {
		switch a.Status {
		case StatusOnline:
			if !a.Static && now.After(a.LeaseExpires) {
				a.Status = StatusDraining
				t2 := now
				a.DrainedAt = &t2
				s.log.Printf("agent %s: lease expired at %s -> draining (route kept for %s)",
					a.ID, a.LeaseExpires.Format(time.Kitchen), s.cfg.GracePeriod)
				changed = true
			}
		case StatusDraining:
			if a.DrainedAt != nil && now.After(a.DrainedAt.Add(s.cfg.GracePeriod)) {
				a.Status = StatusOffline
				a.DrainedAt = nil
				s.log.Printf("agent %s: grace elapsed -> offline (route removed)", a.ID)
				changed = true
			}
		case StatusPaused:
			// A paused agent whose runner stopped heartbeating leaves the fleet
			// like any other expired agent (its route is already gone). Static
			// agents have no lease to expire.
			if !a.Static && now.After(a.LeaseExpires) {
				a.Status = StatusOffline
				a.Message = "paused agent lease expired"
				s.log.Printf("agent %s: paused but lease expired -> offline (route removed)", a.ID)
				changed = true
			}
		}
	}
	if changed {
		s.dirty = true
		if err := s.saveSnapshot(); err != nil {
			s.log.Printf("snapshot save: %v", err)
		}
		s.notify()
	}
}

type snapshot struct {
	Agents  []*Agent  `json:"agents"`
	SavedAt time.Time `json:"savedAt"`
}

// RunProber periodically probes static agents' A2A card endpoints so the
// management UI can surface liveness without heartbeats. Probe results are
// in-memory hints (never status changes); the interval typically matches the
// reconcile cycle.
func (s *Store) RunProber(every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for range t.C {
		s.probeStatic()
	}
}

func (s *Store) probeStatic() {
	s.mu.Lock()
	targets := make([]*Agent, 0, 4)
	for _, a := range s.agents {
		if a.Static && a.Status == StatusOnline {
			targets = append(targets, a)
		}
	}
	s.mu.Unlock()
	if len(targets) == 0 {
		return
	}
	var wg sync.WaitGroup
	for _, a := range targets {
		wg.Add(1)
		go func(a *Agent) {
			defer wg.Done()
			ok := probeCard(a.Endpoint)
			now := time.Now()
			s.mu.Lock()
			a.Reachable = &ok
			a.ProbedAt = &now
			s.mu.Unlock()
		}(a)
	}
	wg.Wait()
}

// probeCard fetches the agent card over plain HTTP; any response below 500
// counts as reachable (even a 404 card endpoint proves the service is up).
func probeCard(endpoint string) bool {
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://" + endpoint + "/.well-known/agent-card.json")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	return resp.StatusCode < 500
}

// Load reads the state snapshot. A missing file is not an error.
func (s *Store) Load() error {
	data, err := os.ReadFile(s.cfg.StateFile)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var snap snapshot
	if err := json.Unmarshal(data, &snap); err != nil {
		return fmt.Errorf("parse %s: %w", s.cfg.StateFile, err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	loaded := 0
	for _, a := range snap.Agents {
		if a == nil || !idRe.MatchString(a.ID) {
			continue
		}
		if a.Capacity <= 0 {
			a.Capacity = 1
		}
		s.agents[a.ID] = a
		loaded++
	}
	s.log.Printf("loaded %d agent(s) from %s", loaded, s.cfg.StateFile)
	return nil
}

// saveSnapshot writes the inventory atomically (tmp + rename). The caller must
// hold s.mu.
func (s *Store) saveSnapshot() error {
	agents := make([]*Agent, 0, len(s.agents))
	for _, a := range s.agents {
		agents = append(agents, a.clone())
	}
	data, err := json.MarshalIndent(snapshot{Agents: agents, SavedAt: time.Now()}, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.cfg.StateFile + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.cfg.StateFile); err != nil {
		return err
	}
	s.dirty = false
	return nil
}
