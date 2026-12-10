package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
)

// runHeartbeat keeps the runner's registry lease: register on start (with
// retry, the registry may come up later), renew every interval, re-register
// when the registry forgot us (HTTP 404, e.g. after its own restart), and
// deregister on shutdown so the route drops immediately.
func runHeartbeat(ctx context.Context, cfg *Config, tm *TaskManager, logf *log.Logger) {
	client := &http.Client{Timeout: 5 * time.Second}
	interval := time.Duration(cfg.Registry.IntervalSeconds) * time.Second
	if interval <= 0 {
		interval = 10 * time.Second
	}

	register := func() error {
		body, _ := json.Marshal(map[string]any{
			"id":           cfg.ID,
			"name":         cfg.Name,
			"site":         cfg.Site,
			"endpoint":     advertiseEndpoint(cfg),
			"capabilities": capabilityNames(cfg),
			"capacity":     cfg.MaxConcurrentTasks,
			"busyTasks":    tm.BusyCount(),
		})
		return doJSON(ctx, client, cfg, http.MethodPost, "/v1/agents", body)
	}

	heartbeat := func() error {
		body, _ := json.Marshal(map[string]any{
			"busyTasks": tm.BusyCount(),
			"capacity":  cfg.MaxConcurrentTasks,
			"message":   "ok",
		})
		return doJSON(ctx, client, cfg, http.MethodPut, "/v1/agents/"+cfg.ID+"/heartbeat", body)
	}

	for {
		err := register()
		if err == nil {
			logf.Printf("registered with registry %s as %s (endpoint=%s capabilities=[%s])",
				cfg.Registry.URL, cfg.ID, advertiseEndpoint(cfg), strings.Join(capabilityNames(cfg), ", "))
			break
		}
		logf.Printf("register failed (%v), retrying in 5s", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}

	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			deregister(client, cfg, logf)
			return
		case <-t.C:
			err := heartbeat()
			if err == nil {
				continue
			}
			logf.Printf("heartbeat failed: %v", err)
			if strings.Contains(err.Error(), "HTTP 404") {
				// registry lost our record (restart / state loss): re-register
				if rerr := register(); rerr != nil {
					logf.Printf("re-register failed: %v", rerr)
				} else {
					logf.Printf("re-registered with registry")
				}
			}
		}
	}
}

func advertiseEndpoint(cfg *Config) string {
	if cfg.AdvertiseEndpoint != "" {
		return cfg.AdvertiseEndpoint
	}
	return cfg.ListenAddr
}

func capabilityNames(cfg *Config) []string {
	names := make([]string, 0, len(cfg.Adapters))
	for _, ac := range cfg.Adapters {
		names = append(names, ac.Name)
	}
	return names
}

func deregister(client *http.Client, cfg *Config, logf *log.Logger) {
	dctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := doJSON(dctx, client, cfg, http.MethodDelete, "/v1/agents/"+cfg.ID, nil); err != nil {
		logf.Printf("deregister failed: %v (registry will drop us on lease expiry)", err)
		return
	}
	logf.Printf("deregistered from registry")
}

// doJSON performs a registry API call. Non-2xx becomes an error carrying the
// status code and a body snippet (callers match on "HTTP 404" etc.).
func doJSON(ctx context.Context, client *http.Client, cfg *Config, method, path string, body []byte) error {
	url := strings.TrimRight(cfg.Registry.URL, "/") + path
	var rdr io.Reader
	if body != nil {
		rdr = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, rdr)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if cfg.Registry.Token != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.Registry.Token)
	}
	resp, err := client.Do(req)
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
