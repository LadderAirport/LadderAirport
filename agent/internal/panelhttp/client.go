// Package panelhttp is the shared HTTP client for Agent → Panel calls
// (PKI renew, uplink report, config HEAD/POST). One Transport keeps the TLS
// connection alive so periodic polls do not redo a full handshake.
package panelhttp

import (
	"crypto/tls"
	"net"
	"net/http"
	"strings"
	"time"
)

const (
	RequestTimeout  = 30 * time.Second
	IdleConnTimeout = 3 * time.Minute
)

// TransportOptions configures the shared Agent → Panel HTTP transport.
type TransportOptions struct {
	// BindInterface pins outbound Panel connections to a specific host NIC
	// (SO_BINDTODEVICE on Linux). Empty uses the OS default routing table.
	BindInterface string
}

// NewClient returns an HTTP client with keep-alive and TLS session resumption.
func NewClient() *http.Client {
	return NewClientWithOptions(TransportOptions{})
}

// NewClientWithOptions returns an HTTP client configured with opts.
func NewClientWithOptions(opts TransportOptions) *http.Client {
	return &http.Client{
		Timeout:   RequestTimeout,
		Transport: NewTransportWithOptions(opts),
	}
}

// NewTransport is a dedicated pool for the Panel host. Callers that need to
// inject test TLS settings should Clone() this transport first.
func NewTransport() *http.Transport {
	return NewTransportWithOptions(TransportOptions{})
}

// NewTransportWithOptions builds a dedicated HTTP transport for the Panel host.
func NewTransportWithOptions(opts TransportOptions) *http.Transport {
	dialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	if iface := strings.TrimSpace(opts.BindInterface); iface != "" {
		dialer.Control = bindToDeviceControl(iface)
	}
	return &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          8,
		MaxIdleConnsPerHost:   2,
		MaxConnsPerHost:       4,
		IdleConnTimeout:       IdleConnTimeout,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		DisableKeepAlives:     false,
		TLSClientConfig: &tls.Config{
			MinVersion:         tls.VersionTLS12,
			ClientSessionCache: tls.NewLRUClientSessionCache(32),
		},
	}
}
