// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// FR-CONV-003 (#3070), the review of #3088: what the conversation view's message reads of a run's own hooks and of the keys
// typed in its terminal (molten.AgentRunInfo): when the main session's hooks reported, whether the state is one a hook said
// or an Enter made, and how many answers a hook confirmed.

func (h *agentHarness) run(t *testing.T, block string) molten.AgentRunInfo {
	t.Helper()
	run, ok := h.states.runOf(block)
	if !ok {
		t.Fatalf("no run in %s", block)
	}
	return run
}

func (h *agentHarness) hook(t *testing.T, req molten.AgentStateRequest) {
	t.Helper()
	h.clock = h.clock.Add(time.Second)
	if req.BlockId == "" {
		req.BlockId = "b1"
	}
	if req.Agent == "" {
		req.Agent = "claude"
	}
	if _, _, err := h.states.report(req); err != nil {
		t.Fatalf("report %+v: %v", req, err)
	}
}

func (h *agentHarness) keys(data string) {
	h.clock = h.clock.Add(time.Second)
	h.states.input("b1", []byte(data))
}

func TestRunInfoReadsTheMainSessionsHooks(t *testing.T) {
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true})
	started := h.run(t, "b1")
	if started.SessionStartAt == 0 || started.HookedAt != started.SessionStartAt || started.StartKnown {
		t.Fatalf("a record a hook made: %+v", started)
	}
	if !started.StateByHook {
		t.Fatalf("the idle a SessionStart hook reported is a hook's: %+v", started)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	working := h.run(t, "b1")
	if working.HookedAt <= started.HookedAt || working.SessionStartAt != started.SessionStartAt {
		t.Fatalf("a later hook moves HookedAt only: %+v then %+v", started, working)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateDone})
	done := h.run(t, "b1")
	if done.EndedAt != done.HookedAt || done.EndedAt <= working.HookedAt {
		t.Fatalf("a turn's end: %+v", done)
	}
}

// A command the pane saw is a start of its own; a record a hook made is not (its start is the hook's, not the run's).
func TestRunInfoKnowsWhenTheStartIsTheRunsOwn(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	run := h.run(t, "b1")
	if !run.StartKnown || run.HookedAt != 0 || run.SessionStartAt != 0 || run.StateByHook {
		t.Fatalf("a run its command started, no hook yet: %+v", run)
	}
}

// What a sub-agent's hooks report, and what another source's turn-end notice says, is not the main session's hook.
func TestRunInfoIgnoresSubagentsAndTurnEndNotices(t *testing.T) {
	h := makeAgentHarness()
	h.out("b1", cmdMark("claude"))
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
	if run := h.run(t, "b1"); run.HookedAt != 0 {
		t.Fatalf("a sub-agent's hook is not the main session's: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateDone, TurnEnd: true})
	if run := h.run(t, "b1"); run.HookedAt != 0 || run.EndedAt != 0 || run.StateByHook {
		t.Fatalf("a turn-end notice is not a hook of the pane: %+v", run)
	}
	// It still says the run is past the questions a Codex asks as it starts (#3152), and only this run.
	if run := h.run(t, "b1"); run.NotifiedAt != h.clock.UnixMilli() {
		t.Fatalf("a turn-end notice left no date: %+v", run)
	}
	h.out("b1", cmdMark("claude"))
	if run := h.run(t, "b1"); run.NotifiedAt != 0 {
		t.Fatalf("the next run inherits the notice: %+v", run)
	}
}

// M1 of the review: the idle an Enter makes when the agent waits is not the agent moving on, and nothing a person types
// counts as an answer a hook confirmed until the agent's own hook reports after it.
func TestRunInfoAnIdleThatAnEnterMadeIsNotTheAgentMovingOn(t *testing.T) {
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	waiting := h.run(t, "b1")
	if waiting.State != molten.AgentStateWaiting || !waiting.StateByHook || waiting.StateAnswered || waiting.Answered != 0 {
		t.Fatalf("waiting: %+v", waiting)
	}
	h.keys("\r")
	idle := h.run(t, "b1")
	if idle.State != molten.AgentStateIdle || !idle.StateAnswered || idle.StateByHook || idle.Answered != 0 {
		t.Fatalf("an Enter ended the wait: %+v", idle)
	}
	if idle.HookedAt != waiting.HookedAt {
		t.Fatalf("a key is not a hook: %+v then %+v", waiting, idle)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	working := h.run(t, "b1")
	if working.StateAnswered || !working.StateByHook || working.Answered != 1 {
		t.Fatalf("the agent's hook confirmed the answer: %+v", working)
	}
}

// A digit or a letter picks an option of a dialog without Enter: the hook that follows confirms it all the same.
func TestRunInfoAKeyThatPicksAnOptionIsConfirmedByTheNextHook(t *testing.T) {
	for _, key := range []string{"1", "y", "n", "\x1b"} {
		h := makeAgentHarness()
		h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
		h.keys(key)
		if run := h.run(t, "b1"); run.State != molten.AgentStateWaiting || run.Answered != 0 {
			t.Fatalf("%q: a key without Enter changed what is known: %+v", key, run)
		}
		h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
		if run := h.run(t, "b1"); run.Answered != 1 {
			t.Fatalf("%q: the hook after the answer did not confirm it: %+v", key, run)
		}
	}
}

// Keys that only move in a dialog, and a hook that comes while it is still on the screen, confirm nothing.
func TestRunInfoAHookWhileTheDialogIsOpenConfirmsNothing(t *testing.T) {
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("\x1b[B")
	h.keys("hello there")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if run := h.run(t, "b1"); run.Answered != 0 {
		t.Fatalf("a parallel tool's hook while the dialog is open: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("\r")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	if run := h.run(t, "b1"); run.Answered != 0 {
		t.Fatalf("a hook that says the agent waits again confirms no answer: %+v", run)
	}
}

// Each answer is counted once: two dialogs answered one after the other are two answers, not one.
func TestRunInfoCountsEachAnswerOnce(t *testing.T) {
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("\r")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if run := h.run(t, "b1"); run.Answered != 1 {
		t.Fatalf("one answer, one count: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("1")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if run := h.run(t, "b1"); run.Answered != 2 {
		t.Fatalf("a second answer: %+v", run)
	}
}

// A dialog may hold a text field (the words to tell the agent instead, a free answer): a lone digit, y or n is an answer only
// while nothing else is typed, and a hook of a parallel tool that reports meanwhile must not take it for one. Enter and Escape
// stay answers. What is not sure is not counted, so the request stays in flight.
func TestRunInfoALoneCharacterIsAnAnswerOnlyWhileNothingElseIsTyped(t *testing.T) {
	for _, tc := range []struct {
		name     string
		keys     []string
		answered int
	}{
		{"a lone digit", []string{"2"}, 1},
		{"a lone y", []string{"y"}, 1},
		{"a lone n", []string{"n"}, 1},
		{"a character then more text, key by key", []string{"n", "o"}, 0},
		{"a character then a word pasted", []string{"3", "hello"}, 0},
		{"a character then an arrow", []string{"1", "\x1b[B"}, 0},
		{"a character then Tab", []string{"1", "\t"}, 0},
		{"two characters", []string{"1", "2"}, 0},
		{"a word pasted then a character", []string{"hello", "y"}, 0},
		{"text typed key by key then a character", []string{"h", "e", "n"}, 0},
		{"an arrow then a digit", []string{"\x1b[B", "2"}, 0},
		{"Tab then a digit", []string{"\t", "1"}, 0},
		{"a character then Enter", []string{"n", "\r"}, 1},
		{"text then Enter", []string{"n", "o", "\r"}, 1},
		{"text then Escape", []string{"hello", "\x1b"}, 1},
		{"Enter then text", []string{"\r", "x"}, 1},
		{"Enter then a character", []string{"\r", "y"}, 1},
		{"a character, more text, then Enter", []string{"y", "e", "\r"}, 1},
	} {
		h := makeAgentHarness()
		h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
		for _, k := range tc.keys {
			h.keys(k)
		}
		h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
		if run := h.run(t, "b1"); run.Answered != tc.answered {
			t.Errorf("%s: %d answers confirmed, want %d: %+v", tc.name, run.Answered, tc.answered, run)
		}
	}
}

// The text of a wait stays text until the wait is answered or the turn ends: a hook that reports the agent working while the
// dialog may still be open starts no new wait, and a turn's end does.
func TestRunInfoTheTextOfAWaitIsForgottenWhenItIsAnsweredOrTheTurnEnds(t *testing.T) {
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("hello")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("1")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if run := h.run(t, "b1"); run.Answered != 0 {
		t.Fatalf("a hook that says working does not make the wait a new one: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateDone})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("1")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if run := h.run(t, "b1"); run.Answered != 1 {
		t.Fatalf("a digit after the turn ended is an answer again: %+v", run)
	}
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("hello")
	h.keys("\r")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("2")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	if run := h.run(t, "b1"); run.Answered != 3 {
		t.Fatalf("an Enter forgets the text of its wait: %+v", run)
	}
}

// A new agent in the same pane starts every fact over.
func TestRunInfoAnotherAgentStartsEveryFactOver(t *testing.T) {
	h := makeAgentHarness()
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWaiting})
	h.keys("\r")
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking})
	h.hook(t, molten.AgentStateRequest{State: molten.AgentStateWorking, Agent: "codex"})
	run := h.run(t, "b1")
	if run.Answered != 0 || run.StateAnswered || run.EndedAt != 0 || run.SessionStartAt != 0 {
		t.Fatalf("what the first agent's hooks said is inherited: %+v", run)
	}
}
