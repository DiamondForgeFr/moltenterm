// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func pending(changed <-chan struct{}) bool {
	select {
	case <-changed:
		return true
	default:
		return false
	}
}

// #3108: a caller waiting for a terminal's agent to come to rest is told of each change the states publish for that
// terminal, a change it had not asked for yet is kept, and the other terminals' changes are none of its business.
func TestWatchAgentStateTellsEachChangeOfItsBlockOnly(t *testing.T) {
	h := makeAgentHarness()
	changed, stop := h.states.watches.watch("b1")
	defer stop()
	other, stopOther := h.states.watches.watch("b2")
	defer stopOther()

	if err := h.report("b1", molten.AgentStateWorking, "claude"); err != nil {
		t.Fatalf("report: %v", err)
	}
	if pending(changed) {
		t.Fatal("told before the states published anything")
	}
	h.states.flush()
	if !pending(changed) {
		t.Fatal("a change of the block was not told")
	}
	if pending(other) {
		t.Error("the change of another block was told")
	}
	if pending(changed) {
		t.Error("the same change was told twice")
	}

	// Two changes while nobody reads make one pending change, and it is kept until read.
	if err := h.report("b1", molten.AgentStateWaiting, "claude"); err != nil {
		t.Fatalf("report: %v", err)
	}
	h.states.flush()
	if err := h.report("b1", molten.AgentStateDone, "claude"); err != nil {
		t.Fatalf("report: %v", err)
	}
	h.states.flush()
	if !pending(changed) || pending(changed) {
		t.Error("changes nobody had read were not kept as one")
	}

	stop()
	if err := h.report("b1", molten.AgentStateWorking, "claude"); err != nil {
		t.Fatalf("report: %v", err)
	}
	h.states.flush()
	if pending(changed) {
		t.Error("told after the watch was let go")
	}
	if len(h.states.watches.watches["b1"]) != 0 {
		t.Error("a watch let go is still kept")
	}
}
