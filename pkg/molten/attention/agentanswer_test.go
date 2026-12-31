// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3203: a request held beside its dialog. The key that may answer it in the terminal is noted at once, before any hook, in
// a waiting state and in the working one a parallel tool's report makes of it.
func TestAnswerKeyIsNotedAtOnce(t *testing.T) {
	t.Parallel()
	for _, state := range []string{molten.AgentStateWaiting, molten.AgentStateWorking} {
		for _, key := range []string{"\r", "\x1b", "1", "2", "y", "n"} {
			h := makeAgentHarness()
			h.hook(t, molten.AgentStateRequest{State: state})
			h.states.flush()
			h.published = nil
			h.keys(key)
			if run := h.run(t, "b1"); run.AnswerKeyAt != h.clock.UnixMilli() {
				t.Errorf("%s, key %q: noted at %d, typed at %d", state, key, run.AnswerKeyAt, h.clock.UnixMilli())
			}
			h.states.flush()
			if len(h.published) == 0 {
				t.Errorf("%s, key %q: no event tells the gate", state, key)
			}
		}
	}
}

func TestOtherKeysAndAgentsNoteNoAnswer(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	for _, key := range []string{"\x1b[A", "\x1b[I", "\t", "x", "0", "hello"} {
		h.keys(key)
	}
	if run := h.run(t, "b1"); run.AnswerKeyAt != 0 {
		t.Fatalf("no answer was typed: %+v", run)
	}
	codex := makeAgentHarness()
	codex.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking, Agent: "codex"})
	codex.keys("1")
	if run := codex.run(t, "b1"); run.AnswerKeyAt != 0 {
		t.Fatalf("Codex holds nothing beside its dialog: %+v", run)
	}
}

// Answered from a window, the agent is at work again: its next hook may only come when a long command ends.
func TestAnsweredInWindowGoesOn(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true})
	h.states.answeredInWindow("b1")
	if run := h.run(t, "b1"); run.State != molten.AgentStateWorking || !run.StateByHook || run.StateAnswered || run.Answered != 0 {
		t.Fatalf("after the answer: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateDone})
	h.states.answeredInWindow("b1")
	if run := h.run(t, "b1"); run.State != molten.AgentStateDone {
		t.Fatalf("an agent that does not wait was moved: %+v", run)
	}
	codex := makeAgentHarness()
	codex.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting, Agent: "codex"})
	codex.states.answeredInWindow("b1")
	if run := codex.run(t, "b1"); run.State != molten.AgentStateWaiting {
		t.Fatalf("Codex's state is its dialogs': %+v", run)
	}
}

// The hook says the agent waits while it still holds the request; Claude Code's own Notification, seconds later, says it
// again: the developer is told once.
func TestHeldRequestNotifiesOnce(t *testing.T) {
	t.Parallel()
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if err := h.report("b1", molten.AgentStateWaiting, "claude"); err != nil {
		t.Fatal(err)
	}
	h.clock = h.clock.Add(AttentionDedup * 2)
	if err := h.report("b1", molten.AgentStateWaiting, "claude"); err != nil {
		t.Fatal(err)
	}
	if len(h.notices) != 1 || h.state("b1") != molten.AgentStateWaiting {
		t.Fatalf("notices %q, state %s", h.notices, h.state("b1"))
	}
}
