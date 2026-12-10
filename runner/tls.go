package main

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net/http"
	"os"
	"time"
)

// newHTTPClient builds the control-plane client. When control.tlsCert/tlsKey
// are set it authenticates with mTLS; control.tlsCa adds a private CA for the
// server certificate (instead of the system roots).
func newHTTPClient(cfg *Config, timeout time.Duration) (*http.Client, error) {
	tc := cfg.Control
	if tc.TlsCert == "" && tc.TlsKey == "" && tc.TlsCa == "" {
		return &http.Client{Timeout: timeout}, nil
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if tc.TlsCert != "" || tc.TlsKey != "" {
		cert, err := tls.LoadX509KeyPair(tc.TlsCert, tc.TlsKey)
		if err != nil {
			return nil, fmt.Errorf("load client cert: %w", err)
		}
		tlsConfig.Certificates = []tls.Certificate{cert}
	}
	if tc.TlsCa != "" {
		pem, err := os.ReadFile(tc.TlsCa)
		if err != nil {
			return nil, fmt.Errorf("read ca: %w", err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("ca %s contains no certificates", tc.TlsCa)
		}
		tlsConfig.RootCAs = pool
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: &http.Transport{TLSClientConfig: tlsConfig},
	}, nil
}
