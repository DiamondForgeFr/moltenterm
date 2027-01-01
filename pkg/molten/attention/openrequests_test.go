// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"fmt"
	"slices"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3203: the requests the gate says are still open in the terminal, over what the hooks report. The whole sequences are
// tested with the gate, in pkg/molten/keepawake/gate_states_test.go.

func TestOpenRequestKeepsTheAgentWaiting(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	since := h.clock.UnixMilli()
	h.states.setOpenRequests("b1", OpenRequests{InFlight: true, Since: since, Subagents: true})
	if !h.states.work.Asking("b1") {
		t.Fatal("the companion is not told to follow the sub-agent")
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateDone})
	run, info := h.run(t, "b1"), h.info("b1")
	if run.State != molten.AgentStateWaiting || run.StateSince != since || info.State != molten.AgentStateWaiting || info.Since != since {
		t.Fatalf("the run %+v, shown %+v", run, info)
	}
	if own, _ := run.OwnState(); own != molten.AgentStateDone {
		t.Fatalf("the main session's own state is lost: %s", own)
	}
	if len(h.notices) != 0 {
		t.Fatalf("told %q", h.notices)
	}
	h.states.setOpenRequests("b1", OpenRequests{})
	if run := h.run(t, "b1"); run.State != molten.AgentStateDone || run.HeldState != "" || h.states.work.Asking("b1") {
		t.Fatalf("once it is over: %+v", run)
	}
}

func TestOpenRequestsAreClaudeCodesAndTheRunsOwn(t *testing.T) {
	t.Parallel()
	open := OpenRequests{InFlight: true, Since: 1}
	codex := makeAgentHarness()
	codex.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking, Agent: molten.AgentIdCodex})
	codex.states.setOpenRequests("b1", open)
	if run := codex.run(t, "b1"); run.State != molten.AgentStateWorking {
		t.Fatalf("Codex's state is its dialogs': %+v", run)
	}
	h := makeAgentHarness()
	h.states.setOpenRequests("none", open)
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	h.states.setOpenRequests("b1", open)
	h.states.setOpenRequests("b1", OpenRequests{Over: true})
	if run := h.run(t, "b1"); run.State != molten.AgentStateWorking {
		t.Fatalf("a sub-agent's end stops no work: %+v", run)
	}
}

// #3211: the windows are told which sub-agents ask, as the gate says it, and told again when only that changes.
func TestTheWindowsAreToldWhichSubagentsAsk(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if asking := h.info("b1").Asking; asking != nil {
		t.Fatalf("nobody asks: %v", asking)
	}
	since := h.clock.UnixMilli()
	h.states.setOpenRequests("b1", OpenRequests{InFlight: true, Since: since, Subagents: true, Asking: []string{"a-1", "a-2"}})
	both := h.info("b1")
	if !slices.Equal(both.Asking, []string{"a-1", "a-2"}) {
		t.Fatalf("two ask: %v", both.Asking)
	}
	h.states.takeDirty()
	h.states.setOpenRequests("b1", OpenRequests{InFlight: true, Since: since, Subagents: true, Asking: []string{"a-2"}})
	if told := h.states.takeDirty(); len(told) != 1 || !slices.Equal(told[0].info.Asking, []string{"a-2"}) {
		t.Fatalf("only who asks changed: %+v", told)
	}
	h.states.setOpenRequests("b1", OpenRequests{})
	if asking := h.info("b1").Asking; asking != nil {
		t.Fatalf("once it is over: %v", asking)
	}
}

// The answer typed in the terminal is confirmed by the sub-agent that asked, not by another one that works beside it.
func TestOnlyTheSubagentThatAskedConfirmsTheAnswer(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true, WaitFor: "a-1"})
	h.keys("\r")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "a-2"})
	if run := h.run(t, "b1"); run.Answered != 0 {
		t.Fatalf("another sub-agent confirmed it: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "a-1"})
	if run := h.run(t, "b1"); run.Answered != 1 {
		t.Fatalf("the one that asked did not: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "a-1"})
	if run := h.run(t, "b1"); run.Answered != 1 {
		t.Fatalf("one answer counted twice: %+v", run)
	}
}

func TestOnlyAClaudeCodeThatAsksIsWaitedFor(t *testing.T) {
	t.Parallel()
	asks := molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: "a-1"}
	for name, tc := range map[string]struct {
		agent string
		req   molten.AgentStateRequest
	}{
		"another agent":    {molten.AgentIdCodex, asks},
		"no wait":          {molten.AgentIdClaude, molten.AgentStateRequest{State: molten.AgentStateWorking, WaitFor: "a-1"}},
		"the main session": {molten.AgentIdClaude, molten.AgentStateRequest{State: molten.AgentStateWaiting}},
	} {
		rec := &agentRecord{agent: tc.agent}
		if waiterLocked(rec, tc.req); len(rec.waiters) != 0 {
			t.Errorf("%s: %v", name, rec.waiters)
		}
	}
	rec := &agentRecord{agent: molten.AgentIdClaude}
	for i := range maxWaiters + 5 {
		waiterLocked(rec, molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: fmt.Sprintf("a-%d", i)})
	}
	if len(rec.waiters) != maxWaiters || !rec.waiters["a-0"] {
		t.Errorf("%d are followed, want %d", len(rec.waiters), maxWaiters)
	}
}
