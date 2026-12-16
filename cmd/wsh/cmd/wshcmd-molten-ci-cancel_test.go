// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"strings"
	"testing"
)

// #2989: `molten ci cancel` finds the run by its id, its branch or a branch at its commit, and only the one that runs.
func TestMoltenCiCancelTargetIsTheRunningRun(t *testing.T) {
	state := moltenCiStateAnswer{
		Running: "r2",
		Runs: []moltenCiRun{
			{Id: "r2", Branch: "fix/2989-x", Status: moltenCiStatusRunning},
			{Id: "r1", Branch: "fix/2989-x", Status: moltenCiStatusCancelled},
		},
	}
	for _, target := range []string{"r2", "fix/2989-x"} {
		if run := moltenCiCancelTarget(state, target); run == nil || run.Id != "r2" {
			t.Errorf("%s names the running run: %+v", target, run)
		}
	}
	for _, target := range []string{"r1", "feature/1-other", ""} {
		if run := moltenCiCancelTarget(state, target); run != nil {
			t.Errorf("%q names nothing to cancel: %+v", target, run)
		}
	}
	detached := moltenCiStateAnswer{Running: "r3", Runs: []moltenCiRun{{Id: "r3", Detached: true, Heads: []string{"fix/1-a"}, Status: moltenCiStatusRunning}}}
	if run := moltenCiCancelTarget(detached, "fix/1-a"); run == nil {
		t.Errorf("a branch at a detached run's commit names it")
	}
	if run := moltenCiCancelTarget(moltenCiStateAnswer{Runs: state.Runs}, "r2"); run != nil {
		t.Errorf("nothing runs, nothing to cancel: %+v", run)
	}
}

// #2989: the cancel says what it stopped, and why the run ended.
func TestFormatMoltenCiCancelledSaysWhatItStopped(t *testing.T) {
	before := moltenCiRun{Id: "r2", Branch: "fix/2989-x", Sha: "aaaaaaaaaa", Status: moltenCiStatusRunning, Jobs: []moltenCiJob{
		{Name: "check", Status: "success"}, {Name: "unit", Status: moltenCiStatusRunning}, {Name: "e2e", Status: "queued"},
	}}
	after := before
	after.Status, after.Reason = moltenCiStatusCancelled, "cancelled by the developer"
	got := formatMoltenCiCancelled(before, after)
	if got != "local CI r2 on fix/2989-x @ aaaaaaa cancelled by the developer: stopped unit; dropped the queued e2e; its heavy-work slot is free" {
		t.Errorf("cancelled: %s", got)
	}
	if still := formatMoltenCiCancelled(before, before); !strings.Contains(still, "cancel asked, its processes are still stopping") {
		t.Errorf("still stopping: %s", still)
	}
}

// #2989: `molten ci run` ends on why its run was cancelled, and `molten ci status` says a code's run was cancelled.
func TestMoltenCiSaysWhyARunWasCancelled(t *testing.T) {
	if got := formatMoltenCiEnd(moltenCiRun{Status: moltenCiStatusCancelled, Reason: "cancelled: the branch moved to bbbbbbb"}); got != "local CI cancelled: the branch moved to bbbbbbb" {
		t.Errorf("end: %s", got)
	}
	if got := formatMoltenCiEnd(moltenCiRun{Status: moltenCiStatusRed}); got != "local CI failure" {
		t.Errorf("end: %s", got)
	}
	verdict := formatMoltenCiVerdict(moltenCiVerdict{Sha: "c20e0078", Status: moltenCiStatusCancelled, RunId: "r1", Reason: "cancelled: the branch moved to bbbbbbb"})
	if verdict != "local CI not run on c20e007: run r1 was cancelled: the branch moved to bbbbbbb; run it again with `molten ci run`" {
		t.Errorf("status: %s", verdict)
	}
}
