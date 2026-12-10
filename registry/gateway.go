package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const resourceKind = "traffic.route"

// GatewayPusher renders traffic.route resources from the live agent inventory
// and keeps the configured gateway(s) in sync through the config-resource REST
// API (PUT/DELETE /api/config/resources/traffic.route[/{id}).
//
// Hybrid mode: one push lands in the shared Postgres store and every gateway
// instance hot-reloads via LISTEN/NOTIFY; pushing to all configured URLs is
// harmless (unchanged writes are a no-op). File mode: each gateway owns its
// file, so every URL receives the full diff. With no URLs configured the
// pusher runs in dry-run mode and only logs the diffs.
type GatewayPusher struct {
	cfg  Config
	st   *Store
	log  *log.Logger
	http *http.Client

	// lastPushed[base][routeName] = hash of the last successfully pushed value.
	lastPushed map[string]map[string]string
}

func NewGatewayPusher(cfg Config, st *Store, logf *log.Logger) *GatewayPusher {
	return &GatewayPusher{
		cfg: cfg, st: st, log: logf,
		http:       &http.Client{Timeout: 10 * time.Second},
		lastPushed: map[string]map[string]string{},
	}
}

func (g *GatewayPusher) RunReconciler() {
	t := time.NewTicker(g.cfg.ReconcileEvery)
	defer t.Stop()
	for {
		select {
		case <-t.C:
		case <-g.st.signalChanged():
		drain:
			for {
				select {
				case <-g.st.signalChanged():
					continue drain
				default:
					break drain
				}
			}
		}
		g.reconcile()
	}
}

func (g *GatewayPusher) reconcile() {
	desired := g.st.DesiredRoutes()
	rendered := make(map[string]map[string]any, len(desired))
	hashes := make(map[string]string, len(desired))
	// Key everything by the traffic.route resource name (a2a-<id>), which is
	// what the resource API uses for PUT bodies and DELETE paths.
	for _, a := range desired {
		v := g.renderRoute(a)
		name := a.RouteName()
		rendered[name] = v
		hashes[name] = hashJSON(v)
	}

	if len(g.cfg.GatewayAdminURLs) == 0 {
		g.logDryRun(rendered, hashes)
		g.lastPushed[""] = hashes
		return
	}
	for _, base := range g.cfg.GatewayAdminURLs {
		g.reconcileGateway(base, rendered, hashes)
	}
}

// renderRoute builds the traffic.route resource value for one agent: a
// path-prefix route carrying the a2a policy, with passive health eviction on
// the backend. The gateway's a2a filter also rewrites agent-card URLs to point
// back at the gateway, so clients never learn the runner's real address.
// When REGISTRY_ROUTE_CORS_ORIGINS is set, a cors policy is added so browser
// clients (the fleet playground UI) can dispatch through the route directly.
func (g *GatewayPusher) renderRoute(a *Agent) map[string]any {
	policies := map[string]any{"a2a": map[string]any{}}
	if len(g.cfg.RouteCORSOrigins) > 0 {
		policies["cors"] = map[string]any{
			"allowOrigins": g.cfg.RouteCORSOrigins,
			"allowMethods": []string{"GET", "POST", "OPTIONS"},
			"allowHeaders": []string{"content-type", "authorization"},
		}
	}
	return map[string]any{
		"name":     a.RouteName(),
		"matches":  []any{map[string]any{"path": map[string]any{"pathPrefix": a.RoutePath(g.cfg.RoutePrefix)}}},
		"policies": policies,
		"backends": []any{
			map[string]any{
				"host": a.Endpoint,
				"policies": map[string]any{
					"health": map[string]any{
						"eviction": map[string]any{
							"consecutiveFailures": 3,
							"duration":            "30s",
						},
					},
				},
			},
		},
	}
}

func (g *GatewayPusher) reconcileGateway(base string, rendered map[string]map[string]any, hashes map[string]string) {
	pushed := g.lastPushed[base]
	if pushed == nil {
		pushed = map[string]string{}
	}
	for name := range pushed {
		if _, ok := rendered[name]; ok {
			continue
		}
		if err := g.deleteRoute(base, name); err != nil {
			g.log.Printf("gateway %s: DELETE route %s failed: %v (will retry)", base, name, err)
			continue
		}
		g.log.Printf("gateway %s: route %s deleted", base, name)
		delete(pushed, name)
	}
	for name, value := range rendered {
		if h, ok := pushed[name]; ok && h == hashes[name] {
			continue
		}
		if err := g.upsertRoute(base, value); err != nil {
			g.log.Printf("gateway %s: PUT route %s failed: %v (will retry)", base, name, err)
			continue
		}
		g.log.Printf("gateway %s: route %s synced", base, name)
		pushed[name] = hashes[name]
	}
	g.lastPushed[base] = pushed
}

func (g *GatewayPusher) upsertRoute(base string, value map[string]any) error {
	body, err := json.Marshal(map[string]any{"resources": []any{map[string]any{"value": value}}})
	if err != nil {
		return err
	}
	u := strings.TrimRight(base, "/") + "/api/config/resources/" + resourceKind
	req, err := http.NewRequest(http.MethodPut, u, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	g.setAuth(req)
	resp, err := g.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	return nil
}

func (g *GatewayPusher) deleteRoute(base, name string) error {
	u := strings.TrimRight(base, "/") + "/api/config/resources/" + resourceKind + "/" + url.PathEscape(name)
	req, err := http.NewRequest(http.MethodDelete, u, nil)
	if err != nil {
		return err
	}
	g.setAuth(req)
	resp, err := g.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil // already gone
	}
	if resp.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	return nil
}

func (g *GatewayPusher) setAuth(req *http.Request) {
	if g.cfg.GatewayPushToken != "" {
		req.Header.Set("Authorization", "Bearer "+g.cfg.GatewayPushToken)
	}
}

func (g *GatewayPusher) logDryRun(rendered map[string]map[string]any, hashes map[string]string) {
	pushed := g.lastPushed[""]
	if pushed == nil {
		pushed = map[string]string{}
	}
	for name := range pushed {
		if _, ok := rendered[name]; !ok {
			g.log.Printf("DRY-RUN: would DELETE route %s", name)
		}
	}
	for name, h := range hashes {
		if ph, ok := pushed[name]; !ok || ph != h {
			b, _ := json.Marshal(rendered[name])
			g.log.Printf("DRY-RUN: would PUT route %s: %s", name, b)
		}
	}
}

func hashJSON(v any) string {
	b, _ := json.Marshal(v)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
