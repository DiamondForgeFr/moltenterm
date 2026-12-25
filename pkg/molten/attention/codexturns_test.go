// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3104, second round: Codex's hooks and its rollout make one state (the rules at the top of codexrollout.go). Codex trusts
// its hooks one by one, so each one may report alone; the hooks and the records may come in either order.

func codexReport(t *testing.T, h *agentHarness, req molten.AgentStateRequest) {
	t.Helper()
	req.BlockId, req.Agent = "b1", molten.AgentIdCodex
	if _, _, err := h.states.report(req); err != nil {
		t.Fatal(err)
	}
}

func wantCodexState(t *testing.T, h *agentHarness, want string, why string) {
	t.Helper()
	if got := h.state("b1"); got != want {
		t.Fatalf("%s: %q, want %q", why, got, want)
	}
}

// settleFor runs the settle ticks for a while, one a second.
func settleFor(h *agentHarness, d time.Duration) {
	for range int(d / time.Second) {
		h.settle(time.Second)
	}
}

// codexTurnStarted: the rollout tells a turn's start, and the next tick reads it.
func codexTurnStarted(t *testing.T, h *agentHarness, r *codexRollout, turn string) {
	t.Helper()
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", turn))
	h.settle(time.Second)
	wantCodexState(t, h, molten.AgentStateWorking, "a turn's start gives working")
}

// Each hook Codex may trust alone, with the rollout: the state follows the turns, whichever hooks report.
func TestCodexEachTrustedHookAlone(t *testing.T) {
	t.Run("PostToolUse", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "the turn's end ends the hook's working")
		// The trial: once a PostToolUse reported, the next turn still shows from its start.
		codexTurnStarted(t, h, r, "turn-2")
		r.write(codexEvent(h.clock, "task_complete", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "the second turn's end")
	})
	t.Run("PermissionRequest", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWaiting, TurnId: "turn-1", Message: "Approve date > second.txt"})
		wantCodexState(t, h, molten.AgentStateWaiting, "the hook's wait")
		h.states.input("b1", []byte{0x1b})
		settleFor(h, 3*time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "Escape alone proves nothing")
		r.write(codexAborted(h.clock, "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "the turn's abort ends the hook's wait, though no hook said so")
	})
	t.Run("the sub-agents' hooks", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
		settleFor(h, 10*time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the turn runs while a sub-agent works")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "the turn's end")
	})
	for _, notify := range []bool{false, true} {
		name := "Stop"
		if notify {
			name = "the notify"
		}
		t.Run(name, func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1", TurnEnd: notify})
			settleFor(h, 2*rolloutRestGrace)
			wantCodexState(t, h, molten.AgentStateDone, "a done that names the open turn ends it, before its record")
			r.write(codexEvent(h.clock, "task_complete", "turn-1"))
			settleFor(h, 2*time.Second)
			wantCodexState(t, h, molten.AgentStateDone, "its record comes after")
			codexTurnStarted(t, h, r, "turn-2")
		})
	}
}

// Every hook trusted, and an Escape at a permission: Codex runs no hook then, and its record ends the wait.
func TestCodexFullTrustEscapeAtAPermission(t *testing.T) {
	h, r := codexPane(t)
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true})
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", "turn-1"))
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
	h.settle(time.Second)
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWaiting, TurnId: "turn-1", Message: "Approve rm demo.txt"})
	h.out("b1", "\x1b]9;Approval requested: rm demo.txt\x07")
	settleFor(h, 3*time.Second)
	wantCodexState(t, h, molten.AgentStateWaiting, "the permission waits")
	h.states.input("b1", []byte{0x1b})
	h.clock = h.clock.Add(300 * time.Millisecond)
	r.write(codexAborted(h.clock, "turn-1"))
	h.settle(time.Second)
	wantCodexState(t, h, molten.AgentStateIdle, "the refused permission rests within a tick")
	codexTurnStarted(t, h, r, "turn-2")
}

// The hooks and the records come in either order: a late report never brings back a state that nothing ends, and a report
// of the next turn is never ended by the previous turn's end.
func TestCodexHookAndRecordOrders(t *testing.T) {
	t.Run("a late PostToolUse after its turn's end", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
		wantCodexState(t, h, molten.AgentStateIdle, "a report of a turn known ended is dropped")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWaiting, TurnId: "turn-1"})
		wantCodexState(t, h, molten.AgentStateIdle, "so is a late wait of it")
	})
	t.Run("a late PostToolUse with no turn id", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking})
		wantCodexState(t, h, molten.AgentStateWorking, "a report with no id applies at once")
		settleFor(h, rolloutTieGrace+activityQuiet+2*time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "a working of no turn is the output's, and quiet ends it")
	})
	t.Run("the next turn's hook before the previous end", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		end1, start2 := h.clock, h.clock.Add(50*time.Millisecond)
		h.clock = h.clock.Add(time.Second)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-2"})
		r.write(codexEvent(end1, "task_complete", "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the previous turn's end leaves the next turn's working")
		r.write(codexEvent(start2, "task_started", "turn-2"))
		settleFor(h, rolloutTieGrace+activityQuiet+2*time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the next turn holds it")
		r.write(codexEvent(h.clock, "task_complete", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "its own end ends it")
	})
	t.Run("the next turn's hook with no id, read with both records", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		end1, start2 := h.clock, h.clock.Add(50*time.Millisecond)
		h.clock = h.clock.Add(time.Second)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking})
		r.write(codexEvent(end1, "task_complete", "turn-1"), codexEvent(start2, "task_started", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the next turn works")
	})
	t.Run("a late done of the previous turn", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"), codexEvent(h.clock.Add(50*time.Millisecond), "task_started", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the next turn works")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1"})
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1", TurnEnd: true})
		wantCodexState(t, h, molten.AgentStateWorking, "a late done of the previous turn is dropped")
	})
	t.Run("a late done with no turn id", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"), codexEvent(h.clock.Add(50*time.Millisecond), "task_started", "turn-2"))
		h.settle(time.Second)
		h.clock = h.clock.Add(300 * time.Millisecond)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnEnd: true})
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateDone, "a done of no id stands a while: it may be the open turn's")
		settleFor(h, rolloutRestGrace)
		wantCodexState(t, h, molten.AgentStateWorking, "the turn still open after that works")
	})
}

// A turn that starts right after another one ends is at work (the review's A): the rest is dated at the end record.
func TestCodexTurnRightAfterAnother(t *testing.T) {
	for _, gap := range []time.Duration{50 * time.Millisecond, 200 * time.Millisecond} {
		t.Run(fmt.Sprintf("%v, in one read", gap), func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			r.write(codexEvent(h.clock, "task_complete", "turn-1"), codexEvent(h.clock.Add(gap), "task_started", "turn-2"))
			h.clock = h.clock.Add(gap + 10*time.Millisecond)
			h.settle(900 * time.Millisecond)
			wantCodexState(t, h, molten.AgentStateWorking, "the second turn works")
		})
		t.Run(fmt.Sprintf("%v, read apart", gap), func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			end := h.clock
			r.write(codexEvent(end, "task_complete", "turn-1"))
			h.settle(900 * time.Millisecond)
			wantCodexState(t, h, molten.AgentStateIdle, "the first turn's end")
			if run, _ := h.states.runOf("b1"); run.StateSince != end.UnixMilli() {
				t.Fatalf("the rest is dated at its end record: %d, want %d", run.StateSince, end.UnixMilli())
			}
			r.write(codexEvent(end.Add(gap), "task_started", "turn-2"))
			h.settle(time.Second)
			wantCodexState(t, h, molten.AgentStateWorking, "a start written after the read, dated before it")
		})
	}
}

// A turn whose end is not read as such still has a way out (the review's B).
func TestCodexLostEndHasAWayOut(t *testing.T) {
	t.Run("an end with a long last message", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"task_complete","turn_id":"turn-1","last_agent_message":%q}}`, stamp(h.clock), strings.Repeat("a", 200*1024)))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "an end is read whatever its length")
	})
	t.Run("an end with no turn id", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"turn_aborted","reason":"interrupted"}}`, stamp(h.clock)))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "an end with no id ends the open turn")
	})
	t.Run("an end with no turn id, dated before the open turn", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"task_complete"}}`, stamp(h.clock.Add(-time.Minute))))
		settleFor(h, 3*time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "it is no end of a turn begun after it")
	})
	t.Run("an end never read, then the next turn", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(`{"timestamp":"cut short","type":"event_msg","payload":{"type":"task_complete","turn_id":"turn-1"`)
		settleFor(h, 3*time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "nothing ended the turn yet")
		codexTurnStarted(t, h, r, "turn-2")
		r.write(codexEvent(h.clock, "task_complete", "turn-2"))
		settleFor(h, 2*rolloutRestGrace)
		wantCodexState(t, h, molten.AgentStateIdle, "the next turn's start ended the first: nothing stays open")
	})
}

// Quiet output and an interrupt key never end a working state whose turn is open, whoever set it.
func TestCodexOpenTurnHoldsItsWork(t *testing.T) {
	t.Run("a guess of the output", func(t *testing.T) {
		h, r := codexPane(t)
		h.clock = h.clock.Add(5 * time.Second)
		r.write(codexEvent(h.clock.Add(-time.Second), "task_started", "turn-1"))
		h.stream("b1", 100*time.Millisecond, 3*time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the output guessed the turn")
		for range 12 {
			h.settle(time.Second)
			wantCodexState(t, h, molten.AgentStateWorking, "its open turn holds it, though the output is quiet")
		}
	})
	t.Run("an interrupt key", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking})
		h.states.input("b1", []byte{0x1b})
		h.clock = h.clock.Add(2 * activityQuiet)
		h.states.settleActivity()
		wantCodexState(t, h, molten.AgentStateWorking, "Escape may close a menu: only the turn's record ends it")
	})
}

// Enter that answers a dialog goes on with its turn (the trial's point 3, the review's C).
func TestCodexEnterAnswersIntoItsTurn(t *testing.T) {
	for _, refused := range []bool{false, true} {
		t.Run(fmt.Sprintf("refused %v", refused), func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			h.out("b1", "\x1b]9;Approval requested: date > second.txt\x07")
			wantCodexState(t, h, molten.AgentStateWaiting, "the permission waits")
			h.states.input("b1", []byte("\r"))
			wantCodexState(t, h, molten.AgentStateWorking, "Enter goes on with the open turn, never at rest")
			if run, _ := h.states.runOf("b1"); run.StateAnswered {
				t.Fatal("working is no answered idle")
			}
			settleFor(h, 10*time.Second)
			wantCodexState(t, h, molten.AgentStateWorking, "the turn holds it")
			if refused {
				r.write(codexAborted(h.clock, "turn-1"))
			} else {
				r.write(codexEvent(h.clock, "task_complete", "turn-1"))
			}
			h.settle(time.Second)
			wantCodexState(t, h, molten.AgentStateIdle, "the turn's own record ends it")
		})
	}
	t.Run("a wait of no known turn", func(t *testing.T) {
		h, _ := codexPane(t)
		h.out("b1", "\x1b]9;Approval requested\x07")
		h.states.input("b1", []byte("\r"))
		wantCodexState(t, h, molten.AgentStateIdle, "the answered idle, as without a rollout")
		if run, _ := h.states.runOf("b1"); !run.StateAnswered {
			t.Fatal("it is the answered idle")
		}
	})
}

func codexPlanItem(at time.Time, turn string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"item_completed","thread_id":"t1","turn_id":%q,"item":{"type":"Plan","id":"%s-plan","text":"# Demo plan\n\n1. Change hello.go"}}}`, stamp(at), turn, turn)
}

// A turn that completed a plan leaves Codex's "Implement this plan?" dialog open once it ends (the third trial's 1): the
// pane waits, so nothing is typed into it, until the next turn, Enter or Escape.
func TestCodexPlanDialogWaits(t *testing.T) {
	planTurn := func(t *testing.T) (*agentHarness, *codexRollout) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"), codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "the plan's dialog is open")
		if run, _ := h.states.runOf("b1"); run.State != molten.AgentStateWaiting {
			t.Fatalf("the published run waits, so the typers refuse it: %+v", run)
		}
		return h, r
	}
	t.Run("it stands through quiet, and the turn's own done", func(t *testing.T) {
		h, _ := planTurn(t)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1", TurnEnd: true})
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone})
		settleFor(h, 60*time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "nothing but the developer closes it")
	})
	t.Run("the hook's done read before the end record", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		h.settle(time.Second)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1"})
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "the end record opens it all the same")
	})
	t.Run("Enter on Yes: the next turn works", func(t *testing.T) {
		h, r := planTurn(t)
		h.states.input("b1", []byte("\r"))
		wantCodexState(t, h, molten.AgentStateWorking, "Enter accepts the plan: working from the key, never at rest before its turn")
		codexTurnStarted(t, h, r, "turn-2")
		r.write(codexEvent(h.clock, "task_complete", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "a turn with no plan opens no dialog, and the old one not again")
	})
	t.Run("Enter on No: the output's quiet ends the work", func(t *testing.T) {
		h, _ := planTurn(t)
		h.states.input("b1", []byte("\r"))
		wantCodexState(t, h, molten.AgentStateWorking, "Enter closes the dialog")
		settleFor(h, rolloutTieGrace+activityQuiet+2*time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "no turn started: quiet ends it")
	})
	t.Run("Escape goes back to the prompt", func(t *testing.T) {
		h, _ := planTurn(t)
		h.states.input("b1", []byte{0x1b})
		wantCodexState(t, h, molten.AgentStateIdle, "Escape closes the dialog")
		settleFor(h, 5*time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "and it does not open again")
	})
	t.Run("the next turn's start, with no key seen", func(t *testing.T) {
		h, r := planTurn(t)
		codexTurnStarted(t, h, r, "turn-2")
	})
	t.Run("the next turn read with the plan's end", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"), codexEvent(h.clock, "task_complete", "turn-1"), codexEvent(h.clock.Add(time.Second), "task_started", "turn-2"))
		h.settle(2 * time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the dialog closed already: the plan is being implemented")
	})
	t.Run("a refused plan turn opens nothing", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"), codexAborted(h.clock, "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "turn_aborted is no completed plan")
	})
	t.Run("a plan turn from before the run opens nothing", func(t *testing.T) {
		h := makeAgentHarness()
		r := makeCodexRollout(t)
		old := h.clock.Add(-time.Hour)
		r.write(codexEvent(old, "task_started", "turn-old"), codexPlanItem(old, "turn-old"), codexEvent(old, "task_complete", "turn-old"))
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
		h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid, h.clock.UnixMilli(), r.path)
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "an old plan's dialog is not this run's")
	})
}

// published flushes the states and gives every state published for the pane since from.
func published(h *agentHarness, from int) []string {
	h.states.flush()
	var rtn []string
	for _, info := range h.published[from:] {
		if info.BlockId == "b1" {
			rtn = append(rtn, info.State)
		}
	}
	return rtn
}

// planMessage is the message of the pane's state.
func planMessage(h *agentHarness) string {
	for _, info := range h.states.snapshot() {
		if info.BlockId == "b1" {
			return info.Message
		}
	}
	return ""
}

// noRest: no rest among the published states, and something was published.
func noRest(t *testing.T, states []string) {
	t.Helper()
	if len(states) == 0 {
		t.Fatal("no state was published: nothing to look at")
	}
	for _, s := range states {
		if s != molten.AgentStateWorking && s != molten.AgentStateWaiting {
			t.Fatalf("a rest was published while a dialog was open: %v", states)
		}
	}
}

// The turn's done read before its end record (the fourth trial: "Idle" for 0.6 to 1 s before "Waiting for you"): with the
// plan known, the done opens the wait at once and the pane never shows a rest in between, in any state it publishes.
func TestCodexPlanDoneBeforeTheEndRecord(t *testing.T) {
	notify := molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1", TurnEnd: true}
	for _, read := range []string{"the plan read by a tick", "the plan written just before the done"} {
		t.Run(read, func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			from := len(h.published)
			r.write(codexPlanItem(h.clock, "turn-1"))
			if read == "the plan read by a tick" {
				h.settle(time.Second)
			}
			codexReport(t, h, notify)
			wantCodexState(t, h, molten.AgentStateWaiting, "the done opens the plan's dialog at once")
			states := published(h, from)
			r.write(codexEvent(h.clock, "task_complete", "turn-1"))
			settleFor(h, 10*time.Second)
			wantCodexState(t, h, molten.AgentStateWaiting, "the end record holds it")
			noRest(t, append(states, published(h, len(h.published))...))
		})
	}
	t.Run("the plan and the end record written just before the done", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		from := len(h.published)
		r.write(codexPlanItem(h.clock, "turn-1"), codexEvent(h.clock, "task_complete", "turn-1"))
		codexReport(t, h, notify)
		wantCodexState(t, h, molten.AgentStateWaiting, "the done, reading both, opens the plan's dialog at once")
		noRest(t, published(h, from))
	})
	for _, ended := range []string{"the end record after the done", "the end record before the done"} {
		t.Run("the terminal's plan notification first, "+ended, func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			from := len(h.published)
			r.write(codexPlanItem(h.clock, "turn-1"))
			h.out("b1", "\x1b]9;Implement this plan?\x07")
			wantCodexState(t, h, molten.AgentStateWaiting, "the notification opens the plan's dialog")
			if msg := planMessage(h); msg != rolloutPlanMessage {
				t.Fatalf("the notification's wait is the plan's dialog, with the plan read at once: %q", msg)
			}
			if ended == "the end record before the done" {
				r.write(codexEvent(h.clock, "task_complete", "turn-1"))
				h.settle(time.Second)
				wantCodexState(t, h, molten.AgentStateWaiting, "the end record, read by a tick, leaves it")
			}
			codexReport(t, h, notify)
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking})
			r.write(codexEvent(h.clock, "task_complete", "turn-1"))
			settleFor(h, 10*time.Second)
			wantCodexState(t, h, molten.AgentStateWaiting, "the done, and a late working of the plan's turn or of no turn, leave it")
			noRest(t, published(h, from))
			h.states.input("b1", []byte{0x1b})
			wantCodexState(t, h, molten.AgentStateIdle, "it is the plan's dialog: Escape closes it")
		})
	}
	t.Run("then turn_aborted", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexReport(t, h, notify)
		wantCodexState(t, h, molten.AgentStateWaiting, "the done opens it")
		r.write(codexAborted(h.clock, "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "an aborted turn ends at rest")
	})
	t.Run("no plan", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, notify)
		wantCodexState(t, h, molten.AgentStateDone, "a turn with no plan rests on its done, as before")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		if s := h.state("b1"); !atRest(s) {
			t.Fatalf("and stays at rest: %q", s)
		}
	})
}

// A sub-agent's dialog is not of the main session's turn (the second review's 1, the third's 2 and 3): neither the main
// turn's end nor its done or Stop ends it, a report of it after that end is not late, no other report of the sub-agent
// closes it, and it still ends: on Enter or a lone Escape, one dialog each, or on the sub-agent's own stop.
func TestCodexSubagentDialog(t *testing.T) {
	subWait := molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: "sub-1", TurnId: "turn-1", Message: "Approve rm demo.txt"}
	t.Run("the main turn ends while it is open", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
		codexReport(t, h, subWait)
		from := len(h.published)
		for _, done := range []molten.AgentStateRequest{
			{State: molten.AgentStateDone, TurnId: "turn-1", TurnEnd: true},
			{State: molten.AgentStateDone, TurnId: "turn-1"},
		} {
			done.BlockId, done.Agent = "b1", molten.AgentIdCodex
			if signal, _, err := h.states.report(done); err != nil || signal != nil {
				t.Fatalf("the main turn's done is dropped, and notifies nothing, while the dialog is open: %v %v", signal, err)
			}
		}
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		settleFor(h, 10*time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "the main turn's end, its notify and its Stop leave the sub-agent's dialog")
		noRest(t, append([]string{molten.AgentStateWaiting}, published(h, from)...))
	})
	t.Run("the main session works on, then its turn ends", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, subWait)
		from := len(h.published)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		settleFor(h, 10*time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "the dialog is still open")
		noRest(t, published(h, from))
	})
	t.Run("a late report of the sub-agent closes nothing, its stop does", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		codexReport(t, h, subWait)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "sub-2"})
		wantCodexState(t, h, molten.AgentStateWaiting, "a late PostToolUse, or another sub-agent's stop, proves nothing")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "sub-1"})
		wantCodexState(t, h, molten.AgentStateIdle, "a stopped sub-agent asks nothing more")
	})
	t.Run("two dialogs: one Enter each", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		codexReport(t, h, subWait)
		second := subWait
		second.WaitFor = "sub-2"
		codexReport(t, h, second)
		h.states.input("b1", []byte("\r"))
		wantCodexState(t, h, molten.AgentStateWaiting, "the second dialog is still open")
		h.states.input("b1", []byte("\r"))
		wantCodexState(t, h, molten.AgentStateIdle, "both answered")
	})
	t.Run("a turn begun after it closes it", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		codexReport(t, h, subWait)
		codexTurnStarted(t, h, r, "turn-2")
		r.write(codexEvent(h.clock, "task_complete", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "the terminal took a prompt: no dialog was open")
	})
	t.Run("it opens after the main turn's end", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		codexReport(t, h, subWait)
		wantCodexState(t, h, molten.AgentStateWaiting, "a sub-agent's dialog is never a late report")
		h.states.input("b1", []byte{0x1b})
		wantCodexState(t, h, molten.AgentStateIdle, "Escape refuses it: no main turn runs, so the answered idle")
		if run, _ := h.states.runOf("b1"); !run.StateAnswered {
			t.Fatal("it is the answered idle")
		}
	})
	t.Run("Enter while the main turn runs", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, subWait)
		h.states.input("b1", []byte("\r"))
		wantCodexState(t, h, molten.AgentStateWorking, "answered: the main turn goes on")
		r.write(codexEvent(h.clock, "task_complete", "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateIdle, "and ends on its record")
	})
}

// A turn left open before the run's process started is over (the second review's 2): Codex killed in a turn, then resumed.
func TestCodexOldUnfinishedTurnHoldsNothing(t *testing.T) {
	h := makeAgentHarness()
	r := makeCodexRollout(t)
	r.write(codexEvent(h.clock.Add(-time.Hour), "task_started", "turn-old"))
	h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
	h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid, h.clock.UnixMilli(), r.path)
	h.settle(time.Second)
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking})
	settleFor(h, rolloutTieGrace+activityQuiet+2*time.Second)
	wantCodexState(t, h, molten.AgentStateIdle, "a working no turn holds ends on quiet")
	h.clock = h.clock.Add(5 * time.Second)
	h.stream("b1", 100*time.Millisecond, activityHookedSustain+time.Second)
	wantCodexState(t, h, molten.AgentStateWorking, "the output of a hooked pane guessed a turn")
	settleFor(h, activityQuiet+2*time.Second)
	wantCodexState(t, h, molten.AgentStateIdle, "the old turn holds no guess either")
	codexTurnStarted(t, h, r, "turn-1")
}

// A run whose process start is unknown (a wavesrv restarted while a turn runs) counts no turn older than the run on the
// record's own start alone (the third review's 5): the open turn still works.
func TestCodexUnknownProcessStartKeepsTheLiveTurn(t *testing.T) {
	h := makeAgentHarness()
	r := makeCodexRollout(t)
	r.write(codexEvent(h.clock.Add(-10*time.Second), "task_started", "turn-1"))
	h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid}, true)
	h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid, 0, r.path)
	settleFor(h, rolloutRestGrace+2*time.Second)
	wantCodexState(t, h, molten.AgentStateWorking, "the live turn works, once the run's first rest has stood its grace")
}

// A done that names no turn, during a wait whose turn is open, is dropped (the second review's 3): it would hide the dialog.
func TestCodexDoneOfNoTurnLeavesAnOpenWait(t *testing.T) {
	h, r := codexPane(t)
	codexTurnStarted(t, h, r, "turn-1")
	h.out("b1", "\x1b]9;Approval requested\x07")
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnEnd: true})
	wantCodexState(t, h, molten.AgentStateWaiting, "the dialog stays")
	r.write(codexAborted(h.clock, "turn-1"))
	h.settle(time.Second)
	wantCodexState(t, h, molten.AgentStateIdle, "its turn's end ends it")
}

// A pane a run hooked keeps that mark for the next run (paneActivity outlives the record): the next run still reads its
// own rollout (the review's D).
func TestCodexLaterRunInTheSamePane(t *testing.T) {
	h, r := codexPane(t)
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true})
	h.states.processAgent("b1", molten.AgentProcess{}, false)
	wantCodexState(t, h, "", "the first run ended")
	next := makeCodexRollout(t)
	h.clock = h.clock.Add(time.Minute)
	h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid + 1, StartMs: h.clock.UnixMilli()}, true)
	h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid+1, h.clock.UnixMilli(), next.path)
	h.states.lock.Lock()
	hooked := h.states.panes["b1"] != nil && h.states.panes["b1"].hookedAgent == molten.AgentIdCodex
	h.states.lock.Unlock()
	if !hooked {
		t.Fatal("the pane is still marked hooked by the first run")
	}
	r.write(codexEvent(h.clock, "task_started", "turn-old"))
	codexTurnStarted(t, h, next, "turn-1")
}
