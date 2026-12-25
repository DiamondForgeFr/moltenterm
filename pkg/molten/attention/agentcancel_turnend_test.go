// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
)

// #3101 in #3097 (findings-3097-6): the cancellation the transcript tells ends the turn as a hook would. The requests in flight
// end with its EndedAt, the key that cancelled answers no dialog, and the rest is the hook's proof. A late report dropped
// after it changes none of these.
func TestACancellationEndsTheTurnAsAHookWould(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	h.states.input("b1", []byte("\x1b"))
	h.clock = h.clock.Add(100 * time.Millisecond)
	s.write(rejectedCall(h.clock), userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	run, _ := h.states.runOf("b1")
	if run.State != molten.AgentStateIdle || run.EndedAt == 0 || !run.StateByHook || run.StateAnswered {
		t.Fatalf("the cancellation: %+v", run)
	}
	ended, hooked := run.EndedAt, run.HookedAt
	h.clock = h.clock.Add(3 * time.Second)
	h.lateNotification(t, s, "")
	// HookedAt too: a hook noted after the cancellation would read as a sign that came after it (point 3 of findings-3097-8).
	if run, _ = h.states.runOf("b1"); run.State != molten.AgentStateIdle || run.EndedAt != ended || !run.StateByHook || run.HookedAt != hooked {
		t.Fatalf("the late report changed the run: %+v", run)
	}
	// The next turn's hooks confirm no answer: the Escape that cancelled answered nothing, and a request of that turn must
	// not be taken as answered by them.
	s.write(userPrompt(h.clock, "Use the short suite"))
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventUserPromptSubmit, SessionId: "s1", TranscriptPath: s.path})
	h.hookEvent(t, "b1", "claude", agenthook.HookInput{HookEventName: agenthook.HookEventPostToolUse, SessionId: "s1", TranscriptPath: s.path})
	if run, _ = h.states.runOf("b1"); run.Answered != 0 {
		t.Fatalf("the cancelling key counted as an answer: %+v", run)
	}
}

// A cancellation disarmed by a sub-agent's dialog changes nothing of the run.
func TestADisarmedCancellationChangesNothing(t *testing.T) {
	t.Parallel()
	h, s := claudeAsking(t)
	before, _ := h.states.runOf("b1")
	h.lateNotification(t, s, "sub-7")
	h.states.input("b1", []byte("\x1b"))
	s.write(userText(h.clock, interruptedForTool))
	h.settle(time.Second)
	run, _ := h.states.runOf("b1")
	if run.State != molten.AgentStateWaiting || run.EndedAt != before.EndedAt {
		t.Fatalf("a disarmed cancellation: %+v", run)
	}
}
