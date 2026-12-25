// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wshfs

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// #2899 review: a request waits 5 seconds unless it says otherwise (wshutil.DefaultTimeoutMs), which a delete of a big
// folder over a slow link outlasts. The delete's hop to the connection says it waits long, as the drop copy's does, and
// still goes to that connection.
func TestDeleteOnAConnectionWaitsMuchLongerThanARequestDoes(t *testing.T) {
	opts := MakeDeleteOpts("dev-box")
	if opts.Route != wshutil.MakeConnectionRouteId("dev-box") {
		t.Fatalf("the delete goes to %q, want the connection's route", opts.Route)
	}
	if opts.Timeout < (10 * time.Minute).Milliseconds() {
		t.Fatalf("the delete waits %d ms, want at least 10 minutes (a request waits %d ms by default)", opts.Timeout, wshutil.DefaultTimeoutMs)
	}
	if opts.Timeout > (24 * time.Hour).Milliseconds() {
		t.Fatalf("the delete waits %d ms: it is a long wait, not a wait for ever", opts.Timeout)
	}
}
