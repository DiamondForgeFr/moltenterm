// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentchain

import (
	"path/filepath"
	"testing"
)

// #3169: a request says that work was handed, a launch says whose sub-agent the receiver is.

func recordVia(t *testing.T, r *Registry, lead string, sub string, via string) bool {
	t.Helper()
	changed, err := r.Record(lead, sub, "", "", via)
	if err != nil {
		t.Fatalf("Record(%s, %s, %s): %v", lead, sub, via, err)
	}
	return changed
}

func TestALaterRequestLeavesALaunchALaunch(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), FileName)
	r := Open(path)
	recordVia(t, r, "Nadia", "Odile", ViaLaunch)
	if recordVia(t, r, "nadia", "odile", ViaHandoff) {
		t.Error("nothing new for the windows")
	}
	if got := Open(path).Edges(); len(got) != 1 || got[0].Via != ViaLaunch {
		t.Fatalf("links: %+v", got)
	}
}

func TestARequestBecomesALaunch(t *testing.T) {
	t.Parallel()
	r := Open("")
	recordVia(t, r, "Nadia", "Odile", ViaHandoff)
	if len(Launches(r.Edges())) != 0 {
		t.Fatal("a request is no launch")
	}
	if !recordVia(t, r, "Nadia", "Odile", ViaLaunch) {
		t.Error("the windows are told that the link is a launch now")
	}
	if got := r.Edges(); len(got) != 1 || got[0].Via != ViaLaunch {
		t.Fatalf("links: %+v", got)
	}
}

func TestALaunchWinsOverTheRequestItsAgentSentFirst(t *testing.T) {
	t.Parallel()
	r := Open("")
	recordVia(t, r, "Odile", "Nadia", ViaHandoff)
	recordVia(t, r, "Nadia", "Odile", ViaLaunch)
	got := r.Edges()
	if len(got) != 1 || got[0].Lead != "Nadia" || got[0].Sub != "Odile" {
		t.Fatalf("links: %+v", got)
	}
	if _, err := r.Record("Odile", "Nadia", "", "", ViaLaunch); err == nil {
		t.Fatal("two agents cannot have started each other")
	}
}
