// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func (h *agentHarness) signedOut(block string) bool {
	run, ok := h.states.runOf(block)
	return ok && run.SignedOut
}

// FR-BOSS-018, AC-2: a refused sign-in is what the agent's own error record said, kept with its error state and gone with
// it; no later state, no other error and no silence keeps it.
func TestRefusedSignInGoesWithItsErrorState(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	if h.signedOut("b1") {
		t.Fatalf("a run that reported nothing is not signed out")
	}
	req := molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateError, Agent: "claude", SignedOut: true}
	if _, _, err := h.states.report(req); err != nil {
		t.Fatalf("report: %v", err)
	}
	if !h.signedOut("b1") || h.state("b1") != molten.AgentStateError {
		t.Fatalf("a StopFailure that named a refused sign-in: state %q, signed out %v", h.state("b1"), h.signedOut("b1"))
	}
	if err := h.report("b1", molten.AgentStateWorking, "claude"); err != nil {
		t.Fatalf("report: %v", err)
	}
	if h.signedOut("b1") {
		t.Fatalf("a new turn takes the refusal away")
	}
}

func TestAnotherErrorOfTheSameStateTakesTheRefusalAway(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	if _, _, err := h.states.report(molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateError, Agent: "claude", SignedOut: true}); err != nil {
		t.Fatalf("report: %v", err)
	}
	if _, _, err := h.states.report(molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateError, Agent: "claude"}); err != nil {
		t.Fatalf("report: %v", err)
	}
	if h.signedOut("b1") {
		t.Fatalf("an error that does not name a refused sign-in is not one")
	}
}

// A sign-in done another way (a sheet's Try again, Settings, /login in his terminal) is told by the agent's status, and Brokk
// takes the refusal off the record: nothing else of the record changes.
func TestAForgottenRefusalLeavesTheRestOfTheRecord(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	if _, _, err := h.states.report(molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateError, Agent: "claude", SignedOut: true}); err != nil {
		t.Fatalf("report: %v", err)
	}
	h.states.forgetSignedOut("nobody")
	h.states.forgetSignedOut("b1")
	run, ok := h.states.runOf("b1")
	if !ok || run.SignedOut || run.State != molten.AgentStateError || run.Agent != "claude" {
		t.Fatalf("after forgetting the refusal: %+v", run)
	}
}

func TestRefusedSignInNeedsAnErrorState(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	if _, _, err := h.states.report(molten.AgentStateRequest{BlockId: "b1", State: molten.AgentStateDone, Agent: "claude", SignedOut: true}); err != nil {
		t.Fatalf("report: %v", err)
	}
	if h.signedOut("b1") {
		t.Fatalf("only an error state says the sign-in was refused")
	}
}
