// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wcloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
)

// Moltenterm never contacts Wave's cloud (FR-FORK-003): the endpoints stay empty
// even when the historical environment variables point somewhere.
func TestNoWaveCloudEndpoints(t *testing.T) {
	t.Setenv(WCloudEndpointVarName, "https://api.example.invalid/central")
	t.Setenv(WCloudPingEndpointVarName, "https://ping.example.invalid/central")

	if err := CacheAndRemoveEnvVars(); err != nil {
		t.Fatalf("CacheAndRemoveEnvVars must accept any environment, got: %v", err)
	}
	if _, found := os.LookupEnv(WCloudEndpointVarName); found {
		t.Fatalf("%s must be removed from the environment", WCloudEndpointVarName)
	}
	if got := GetEndpoint(); got != "" {
		t.Fatalf("GetEndpoint must be empty, got %q", got)
	}
	if got := GetPingEndpoint(); got != "" {
		t.Fatalf("GetPingEndpoint must be empty, got %q", got)
	}
	if _, err := makeAnonPostReq(context.Background(), TEventsUrl, nil); err == nil {
		t.Fatalf("no telemetry request may be built")
	}
	if _, err := makePingPostReq(context.Background(), PingUrl, nil); err == nil {
		t.Fatalf("no ping request may be built")
	}
	if err := SendDiagnosticPing(context.Background(), "test-client", false); err != nil {
		t.Fatalf("the diagnostic ping must be a silent no-op, got: %v", err)
	}
}

// The two historical variables name a live local server here, and every call that used to reach Wave's cloud runs with
// the usage flag off and on: the server must see no request at all (#2827).
func TestNoRequestLeavesTheCloudCalls(t *testing.T) {
	var received atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	t.Setenv(WCloudEndpointVarName, server.URL)
	t.Setenv(WCloudPingEndpointVarName, server.URL)

	for _, usageTelemetry := range []bool{false, true} {
		if err := SendDiagnosticPing(context.Background(), "test-client", usageTelemetry); err != nil {
			t.Fatalf("the diagnostic ping must be a silent no-op (usage %v), got: %v", usageTelemetry, err)
		}
		if err := SendNoTelemetryUpdate(context.Background(), "test-client", !usageTelemetry); err == nil {
			t.Fatalf("the no-telemetry update must not build a request (usage %v)", usageTelemetry)
		}
	}
	if got := received.Load(); got != 0 {
		t.Fatalf("the cloud calls reached a server %d times, want 0", got)
	}
}
