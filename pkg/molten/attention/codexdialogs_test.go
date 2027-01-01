// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"slices"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3104: the dialogs of a Codex pane (the model at the top of codexdialogs.go). Two properties: no state a typer accepts
// while a dialog may be open, and an answered dialog stops waiting by itself.

// The notifications of Codex 0.167.0 (tui/src/chatwidget: tool_requests.rs, turn_runtime.rs, notifications.rs): a question
// is announced with the plan's own words, then its header or how many there are.
const (
	codexOneQuestion  = "\x1b]9;Plan mode prompt: Database\x07"
	codexTwoQuestions = "\x1b]9;Plan mode prompt: 2 questions requested\x07"
	codexPlanPrompt   = "\x1b]9;Plan mode prompt: Implement this plan?\x07"
)

func codexSubWait(id string) molten.AgentStateRequest {
	return molten.AgentStateRequest{State: molten.AgentStateWaiting, WaitFor: id, TurnId: "turn-1", Message: "Approve " + id}
}

func codexTurnEnded(h *agentHarness, r *codexRollout, turn string) {
	r.write(codexEvent(h.clock, "task_complete", turn))
	h.settle(time.Second)
}

func codexMainWait() molten.AgentStateRequest {
	return molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true, Message: "Approve main"}
}

func codexDone(turn string) molten.AgentStateRequest {
	return molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: turn, TurnEnd: true}
}

func (h *agentHarness) key(keys ...string) {
	for _, k := range keys {
		h.states.input("b1", []byte(k))
	}
}

// wantRest reads the main session's own state, the one the typers read: a sub-agent at work shows the pane working in the
// background over it.
func wantRest(t *testing.T, h *agentHarness, why string) {
	t.Helper()
	if run, _ := h.states.runOf("b1"); !atRest(run.State) {
		t.Fatalf("%s: %q %q", why, run.State, planMessage(h))
	}
}

// codexSubPane: a pane whose main turn is over, with a dialog open for each sub-agent named.
func codexSubPane(t *testing.T, ids ...string) (*agentHarness, *codexRollout) {
	t.Helper()
	h, r := codexPane(t)
	codexTurnStarted(t, h, r, "turn-1")
	codexTurnEnded(h, r, "turn-1")
	for _, id := range ids {
		codexReport(t, h, codexSubWait(id))
	}
	if len(ids) > 0 {
		wantCodexState(t, h, molten.AgentStateWaiting, "the sub-agents' dialogs are open")
	}
	return h, r
}

// #3211: the windows are told which sub-agents ask, and told again when one of them stops while another still asks.
func TestCodexSaysWhichSubagentsAsk(t *testing.T) {
	wantAsking := func(t *testing.T, h *agentHarness, why string, want ...string) {
		t.Helper()
		told := h.states.takeDirty()
		if len(told) != 1 || !slices.Equal(told[0].info.Asking, want) {
			t.Fatalf("%s: told %+v, want %v", why, told, want)
		}
		if got := h.info("b1").Asking; !slices.Equal(got, want) {
			t.Fatalf("%s: %v, want %v", why, got, want)
		}
	}
	h, _ := codexSubPane(t, "sub-1")
	wantAsking(t, h, "one asks", "sub-1")
	codexReport(t, h, codexSubWait("sub-2"))
	wantAsking(t, h, "a second one asks", "sub-1", "sub-2")
	codexReport(t, h, codexMainWait())
	h.states.takeDirty()
	codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "sub-1"})
	wantAsking(t, h, "the first stopped, the main session asks too", "sub-2")
	h.key("\r", "\r")
	wantAsking(t, h, "every dialog was answered")
}

// One key answers one dialog, whoever asked, and one request is one dialog.
func TestCodexOneKeyAnswersOneDialog(t *testing.T) {
	t.Run("the main session's and a sub-agent's", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexMainWait())
		codexReport(t, h, codexSubWait("sub-1"))
		h.key("\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "one key, two dialogs")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
		codexReport(t, h, codexDone("turn-1"))
		codexTurnEnded(h, r, "turn-1")
		wantCodexState(t, h, molten.AgentStateWaiting, "the sub-agent's is still open")
		h.key("\r")
		wantRest(t, h, "both answered")
	})
	t.Run("the main session's late report beside a sub-agent's dialog", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexMainWait())
		codexReport(t, h, codexSubWait("sub-1"))
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
		h.key("\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "the report proved nothing: one key, two dialogs")
	})
	t.Run("two requests of one sub-agent", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1", "sub-1")
		h.key("\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "one key, two dialogs")
		h.key("\r")
		wantRest(t, h, "both answered")
	})
	t.Run("the sub-agent that stops may not be the one the key answered", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1", "sub-2", "sub-3")
		h.key("\r")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "sub-1"})
		h.key("\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "the stop took its own answer: one of the two others is open")
		h.key("\r")
		wantRest(t, h, "all answered")
	})
	t.Run("an approval no hook reports, and a question, are dialogs of their own", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		h.out("b1", "\x1b]9;Approval requested: ls\x07")
		h.out("b1", codexOneQuestion)
		h.key("\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "the hook's request and its notification are one, the question is another")
		h.key("\r")
		wantRest(t, h, "both answered")
	})
	t.Run("two approvals no hook reports", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		h.out("b1", "\x1b]9;Approval requested: ls\x07")
		h.out("b1", "\x1b]9;Approval requested: pwd\x07")
		h.key("\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "one key, two dialogs")
	})
	t.Run("a signal of the terminal that names no dialog", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		h.out("b1", "\x1b]9;Codex needs your attention\x07")
		h.key("\r")
		wantRest(t, h, "it was about the dialog already open")
	})
	t.Run("a paste of several lines", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		h.key("\x1b[200~first line\nsecond line\x1b[201~")
		wantCodexState(t, h, molten.AgentStateWaiting, "its newlines are text")
		h.key("\r")
		wantRest(t, h, "Enter answers")
	})
}

// Codex draws no dialog while the developer types in its prompt: the Enter that sends their message answers nothing.
func TestCodexKeyBeforeTheDialogIsDrawn(t *testing.T) {
	h, r := codexPane(t)
	codexTurnStarted(t, h, r, "turn-1")
	h.key("also run the tests")
	codexReport(t, h, codexSubWait("sub-1"))
	h.key("\r")
	codexTurnEnded(h, r, "turn-1")
	wantCodexState(t, h, molten.AgentStateWaiting, "Enter sent a message, the dialog is still open")
	h.clock = h.clock.Add(dialogDrawDelay)
	h.key("\r")
	wantRest(t, h, "the dialog, drawn since, took this one")
}

// Each character typed in the prompt holds the dialog back again.
func TestCodexTypingGoesOnBeforeTheDialogIsDrawn(t *testing.T) {
	h, _ := codexSubPane(t)
	h.key("also run")
	codexReport(t, h, codexSubWait("sub-1"))
	h.clock = h.clock.Add(time.Second)
	h.key(" the tests")
	h.clock = h.clock.Add(time.Second)
	h.key("\r")
	wantCodexState(t, h, molten.AgentStateWaiting, "Enter sent the message typed a second before")
}

// Codex counts the keys that correct a prompt as typing too.
func TestCodexCorrectingThePromptHoldsTheDialogBack(t *testing.T) {
	for _, key := range []string{"\x7f", "\b", "\t", "\x1b[3~"} {
		h, _ := codexSubPane(t)
		h.key("run the tets")
		codexReport(t, h, codexSubWait("sub-1"))
		h.clock = h.clock.Add(time.Second)
		h.key(key)
		h.clock = h.clock.Add(time.Second)
		h.key("\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "Enter sent the message corrected a second before")
	}
}

// A question is a dialog of the main session: its turn's work or end closes it, and it is no plan's dialog.
func TestCodexQuestion(t *testing.T) {
	asked := func(t *testing.T, text string) (*agentHarness, *codexRollout) {
		t.Helper()
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		h.out("b1", text)
		wantCodexState(t, h, molten.AgentStateWaiting, "it asks")
		if msg := planMessage(h); msg == rolloutPlanMessage {
			t.Fatal("it is no plan's dialog")
		}
		return h, r
	}
	for _, text := range []string{codexOneQuestion, codexTwoQuestions, "\x1b]9;Plan mode prompt: Question requested\x07"} {
		t.Run("the turn works on "+text, func(t *testing.T) {
			h, _ := asked(t, text)
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
			settleFor(h, 2*dialogCharGrace)
			wantCodexState(t, h, molten.AgentStateWorking, "answered")
		})
	}
	for _, key := range []string{"\r", "1"} {
		t.Run("answered, the turn ends, key "+key, func(t *testing.T) {
			h, r := asked(t, codexOneQuestion)
			h.key(key)
			settleFor(h, 2*dialogCharGrace)
			wantCodexState(t, h, molten.AgentStateWorking, "answered: its turn goes on")
			codexReport(t, h, codexDone("turn-1"))
			codexTurnEnded(h, r, "turn-1")
			wantRest(t, h, "and ends")
		})
		t.Run("answered, then the same turn completes a plan, key "+key, func(t *testing.T) {
			h, r := asked(t, codexOneQuestion)
			h.key(key)
			settleFor(h, 2*dialogCharGrace)
			h.states.flush()
			from := len(h.published)
			r.write(codexPlanItem(h.clock, "turn-1"))
			codexReport(t, h, codexDone("turn-1"))
			h.states.flush()
			h.out("b1", codexPlanPrompt)
			codexTurnEnded(h, r, "turn-1")
			wantCodexState(t, h, molten.AgentStateWaiting, "the plan's dialog is open")
			if msg := planMessage(h); msg != rolloutPlanMessage {
				t.Fatalf("message %q", msg)
			}
			noRest(t, published(h, from))
			h.key("\x1b")
			wantRest(t, h, "it was one dialog")
		})
	}
	t.Run("two questions, a digit on each", func(t *testing.T) {
		h, _ := asked(t, codexTwoQuestions)
		h.key("1")
		h.settle(time.Second)
		h.key("2")
		wantCodexState(t, h, molten.AgentStateWorking, "the second digit is an answer too")
		h.settle(time.Second)
		h.key("1")
		codexReport(t, h, codexMainWait())
		wantCodexState(t, h, molten.AgentStateWaiting, "three digits are one dialog's: the next request waits")
	})
}

// A sub-agent's dialog answered while the main session works stops waiting, however it was answered.
func TestCodexAnswerWhileTheMainSessionWorks(t *testing.T) {
	for _, key := range []string{"\r", "\x1b", "\x03", "y", "1", "a"} {
		t.Run(key, func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			codexReport(t, h, codexSubWait("sub-1"))
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
			wantCodexState(t, h, molten.AgentStateWaiting, "the main session works on, the developer is still waited for")
			h.key(key)
			wantCodexState(t, h, molten.AgentStateWorking, "answered")
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
			settleFor(h, 10*time.Second)
			wantCodexState(t, h, molten.AgentStateWorking, "the main turn goes on")
			signal, _, err := h.states.report(molten.AgentStateRequest{BlockId: "b1", Agent: molten.AgentIdCodex, State: molten.AgentStateDone, TurnId: "turn-1"})
			if err != nil || signal == nil {
				t.Fatalf("the turn's done notifies: %v %v", signal, err)
			}
			codexTurnEnded(h, r, "turn-1")
			wantRest(t, h, "answered, and the turn ended")
		})
	}
}

// A shortcut is an answer not confirmed yet: working, never a rest, until something confirms it or takes it back.
func TestCodexShortcut(t *testing.T) {
	t.Run("y and n are confirmed by time", func(t *testing.T) {
		for _, key := range []string{"y", "n"} {
			h, _ := codexSubPane(t, "sub-1")
			h.key(key)
			settleFor(h, dialogCharGrace-time.Second)
			wantCodexState(t, h, molten.AgentStateWorking, "not confirmed yet")
			settleFor(h, 2*time.Second)
			wantRest(t, h, key+" answers every approval")
		}
	})
	t.Run("any other goes back to waiting, and the sub-agent's report still confirms it", func(t *testing.T) {
		for _, key := range []string{"7", "a"} {
			h, _ := codexSubPane(t, "sub-1")
			h.key(key)
			wantCodexState(t, h, molten.AgentStateWorking, "maybe answered")
			settleFor(h, dialogCharGrace+time.Second)
			wantCodexState(t, h, molten.AgentStateWaiting, "nothing proved it: the dialog may be open")
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-2"})
			wantCodexState(t, h, molten.AgentStateWaiting, "another sub-agent proves nothing")
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
			wantRest(t, h, "the sub-agent goes on")
		}
	})
	t.Run("more text takes it back", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		h.key("n", "o")
		wantCodexState(t, h, molten.AgentStateWaiting, "it was the start of a text")
		settleFor(h, dialogCharGrace+time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "and time does not confirm it")
	})
	t.Run("a second one with no dialog left takes it back", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		h.key("a", "n")
		settleFor(h, dialogCharGrace+time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "it was the start of a text")
	})
	t.Run("an arrow is no text", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		h.key("y", "\x1b[A")
		wantCodexState(t, h, molten.AgentStateWorking, "the answer stands")
	})
	t.Run("one for each of two dialogs", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1", "sub-2")
		h.key("y")
		wantCodexState(t, h, molten.AgentStateWaiting, "one of the two is open")
		h.key("y")
		wantCodexState(t, h, molten.AgentStateWorking, "both answered")
		settleFor(h, dialogCharGrace+time.Second)
		wantRest(t, h, "both confirmed")
	})
	t.Run("a sub-agent that stops takes it", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1", "sub-2")
		h.key("y")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "sub-1"})
		wantCodexState(t, h, molten.AgentStateWaiting, "it may have answered the one that stopped")
		settleFor(h, dialogCharGrace+time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "and time confirms nothing for the other")
	})
	t.Run("a digit then Enter is one answer", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1", "sub-2")
		h.key("2", "\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "the digit and Enter may have been for the same dialog")
	})
	t.Run("the main session's dialog", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexMainWait())
		h.key("y")
		settleFor(h, 2*dialogCharGrace)
		wantCodexState(t, h, molten.AgentStateWorking, "answered: its turn goes on")
		codexTurnEnded(h, r, "turn-1")
		wantRest(t, h, "and ends")
	})
	t.Run("a main dialog of no known turn", func(t *testing.T) {
		h, _ := codexPane(t)
		h.out("b1", "\x1b]9;Approval requested\x07")
		h.key("y")
		settleFor(h, 2*dialogCharGrace)
		wantCodexState(t, h, molten.AgentStateWaiting, "no turn would hold the pane: the letter proves nothing")
	})
	t.Run("a letter on the plan's dialog", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexTurnEnded(h, r, "turn-1")
		h.key("y")
		wantCodexState(t, h, molten.AgentStateWaiting, "it takes no letter")
		h.key("1")
		wantCodexState(t, h, molten.AgentStateWorking, "maybe a choice")
		settleFor(h, dialogCharGrace+time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "no turn began")
	})
	t.Run("a letter with the plan's dialog and a sub-agent's", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexSubWait("sub-1"))
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexTurnEnded(h, r, "turn-1")
		h.key("y", "\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "the plan's dialog may have been on top of the letter")
	})
}

// The plan's dialog with others: it opens behind a sub-agent's, and a permission of the same turn is not it.
func TestCodexPlanDialogWithOthers(t *testing.T) {
	bothOpen := func(t *testing.T, done bool) (*agentHarness, *codexRollout, int) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexSubWait("sub-1"))
		r.write(codexPlanItem(h.clock, "turn-1"))
		if done {
			codexReport(t, h, codexDone("turn-1"))
		}
		codexTurnEnded(h, r, "turn-1")
		wantCodexState(t, h, molten.AgentStateWaiting, "both are open")
		h.states.flush()
		return h, r, len(h.published)
	}
	for _, done := range []bool{true, false} {
		h, _, from := bothOpen(t, done)
		h.key("\r")
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "one key, the other dialog is open")
		noRest(t, append([]string{molten.AgentStateWaiting}, published(h, from)...))
	}
	t.Run("the sub-agent stops", func(t *testing.T) {
		h, _, from := bothOpen(t, false)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "sub-1"})
		wantCodexState(t, h, molten.AgentStateWaiting, "the plan's dialog is open")
		noRest(t, append([]string{molten.AgentStateWaiting}, published(h, from)...))
	})
	t.Run("the plan accepted, the sub-agent's dialog still open", func(t *testing.T) {
		h, r, _ := bothOpen(t, true)
		h.key("\r")
		h.clock = h.clock.Add(time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-2"))
		h.settle(time.Second)
		codexTurnEnded(h, r, "turn-2")
		wantCodexState(t, h, molten.AgentStateWaiting, "the plan's turn closed the plan's dialog only")
		h.key("\r")
		wantRest(t, h, "both answered")
	})
	for _, byHook := range []bool{false, true} {
		name := "a permission after the plan, by the terminal's signal"
		if byHook {
			name = "a permission after the plan, by its hook"
		}
		t.Run(name, func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			r.write(codexPlanItem(h.clock, "turn-1"))
			h.settle(time.Second)
			if byHook {
				codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWaiting, TurnId: "turn-1", Message: "Approve ls"})
			} else {
				h.out("b1", "\x1b]9;Approval requested: ls\x07")
			}
			h.key("\r")
			wantCodexState(t, h, molten.AgentStateWorking, "answered")
			codexReport(t, h, codexDone("turn-1"))
			codexTurnEnded(h, r, "turn-1")
			settleFor(h, 3*time.Second)
			wantCodexState(t, h, molten.AgentStateWaiting, "the turn completed with a plan: its dialog is open")
		})
	}
	t.Run("Ctrl-C", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexTurnEnded(h, r, "turn-1")
		h.key("\x03")
		settleFor(h, 10*time.Second)
		wantRest(t, h, "it closes the dialog")
	})
	t.Run("its notification after the done keeps the message", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexReport(t, h, codexDone("turn-1"))
		h.out("b1", "\x1b]9;Plan mode prompt: Implement this plan?\x07")
		if msg := planMessage(h); msg != rolloutPlanMessage {
			t.Fatalf("message %q", msg)
		}
		h.key("\x1b")
		wantRest(t, h, "and is no second dialog")
	})
	t.Run("Escape between the notification and the done", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		h.out("b1", "\x1b]9;Plan mode prompt: Implement this plan?\x07")
		h.key("\x1b")
		codexReport(t, h, codexDone("turn-1"))
		codexTurnEnded(h, r, "turn-1")
		wantRest(t, h, "dismissed, it does not open again")
	})
	t.Run("a permission after an aborted plan turn", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"), codexAborted(h.clock, "turn-1"))
		h.settle(time.Second)
		h.out("b1", "\x1b]9;Approval requested\x07")
		settleFor(h, 3*time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "the wait stands")
		if msg := planMessage(h); msg == rolloutPlanMessage {
			t.Fatal("it is no plan's dialog")
		}
	})
	t.Run("an aborted plan turn under sub-agents' dialogs", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexSubWait("sub-1"))
		codexReport(t, h, codexSubWait("sub-2"))
		h.key("\r")
		r.write(codexPlanItem(h.clock, "turn-1"), codexAborted(h.clock, "turn-1"))
		h.settle(time.Second)
		h.key("\r")
		wantRest(t, h, "no plan's dialog opened, so none took an answer")
	})
	t.Run("a done that names no turn ends the plan's", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexReport(t, h, codexDone(""))
		wantCodexState(t, h, molten.AgentStateWaiting, "the plan's dialog is open")
		h.key("\x1b")
		wantRest(t, h, "dismissed before the end record: no turn is open")
	})
	t.Run("sub-agents that never reported their stop", func(t *testing.T) {
		for _, done := range []bool{true, false} {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
			r.write(codexPlanItem(h.clock, "turn-1"))
			if done {
				codexReport(t, h, codexDone("turn-1"))
			}
			codexTurnEnded(h, r, "turn-1")
			h.key("\x1b")
			wantCodexState(t, h, molten.AgentStateIdle, "they went with the turn")
		}
	})
	t.Run("a sub-agent whose dialog is open under the plan's", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
		codexReport(t, h, codexSubWait("sub-1"))
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexReport(t, h, codexDone("turn-1"))
		h.key("\x1b", "\x1b")
		wantRest(t, h, "both answered")
		wantCodexState(t, h, molten.AgentStateWorking, "the sub-agent goes on in the background")
	})
	t.Run("the next turn's hook, read before its record", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		h.settle(time.Second)
		end := h.clock
		h.clock = h.clock.Add(100 * time.Millisecond)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-2"})
		r.write(codexEvent(end, "task_complete", "turn-1"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "another turn works: the plan's dialog was answered")
	})
	t.Run("a plan known, the next turn's hook closes it", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexReport(t, h, codexDone("turn-1"))
		wantCodexState(t, h, molten.AgentStateWaiting, "open")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-2"})
		wantCodexState(t, h, molten.AgentStateWorking, "Codex works on another turn")
	})
}

// A main turn that begins by itself (a queued message) is no proof that a sub-agent's dialog closed; one that a prompt typed
// since began is.
func TestCodexLaterTurnAndASubagentDialog(t *testing.T) {
	t.Run("a queued message", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexSubWait("sub-1"))
		h.clock = h.clock.Add(time.Second)
		r.write(codexEvent(h.clock, "task_complete", "turn-1"), codexEvent(h.clock.Add(50*time.Millisecond), "task_started", "turn-2"))
		h.settle(time.Second)
		codexTurnEnded(h, r, "turn-2")
		wantCodexState(t, h, molten.AgentStateWaiting, "no key was typed since the dialog opened")
	})
	t.Run("an answer to another dialog", func(t *testing.T) {
		h, r := codexSubPane(t, "sub-1", "sub-2")
		h.key("\r")
		h.clock = h.clock.Add(time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-2"))
		h.settle(time.Second)
		codexTurnEnded(h, r, "turn-2")
		wantCodexState(t, h, molten.AgentStateWaiting, "Enter alone is no prompt")
	})
	t.Run("a prompt typed", func(t *testing.T) {
		h, r := codexSubPane(t, "sub-1", "sub-2")
		h.key("next prompt", "\r")
		wantCodexState(t, h, molten.AgentStateWaiting, "Enter is one answer")
		h.clock = h.clock.Add(time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the prompt took it: no dialog was open")
		codexTurnEnded(h, r, "turn-2")
		wantRest(t, h, "nothing is left")
	})
}

// What another agent or another process shows is never the previous one's dialog.
func TestCodexDialogsGoWithTheirRun(t *testing.T) {
	t.Run("another agent in the same record", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexSubWait("sub-1"))
		claude := func(req molten.AgentStateRequest) {
			t.Helper()
			req.BlockId, req.Agent = "b1", molten.AgentIdClaude
			if _, _, err := h.states.report(req); err != nil {
				t.Fatal(err)
			}
		}
		claude(molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true})
		wantCodexState(t, h, molten.AgentStateIdle, "Claude Code starts at its prompt")
		claude(molten.AgentStateRequest{State: molten.AgentStateWorking})
		claude(molten.AgentStateRequest{State: molten.AgentStateDone})
		wantCodexState(t, h, molten.AgentStateDone, "its Stop shows")
	})
	t.Run("another agent's first request notifies", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		signal, _, err := h.states.report(molten.AgentStateRequest{BlockId: "b1", Agent: molten.AgentIdClaude, State: molten.AgentStateWaiting, Message: "Allow ls?"})
		if err != nil || signal == nil {
			t.Fatalf("the previous agent's wait is not its own: %v %v", signal, err)
		}
	})
	t.Run("a new process of Codex in a hook's record", func(t *testing.T) {
		h := makeAgentHarness()
		r := makeCodexRollout(t)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateIdle, Start: true})
		start := h.clock.UnixMilli()
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: start}, true)
		h.states.setRollout("b1", molten.AgentIdCodex, codexTestPid, start, r.path)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexSubWait("sub-1"))
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: start}, true)
		wantCodexState(t, h, molten.AgentStateWaiting, "the same process found again changes nothing")
		h.clock = h.clock.Add(time.Minute)
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid + 1, StartMs: h.clock.UnixMilli()}, true)
		wantCodexState(t, h, molten.AgentStateIdle, "a new Codex at its prompt")
	})
	t.Run("a run that ended in error, then a late report", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexSubWait("sub-1"))
		code := 1
		h.states.shellMark("b1", ShellMark{Kind: ShellMarkDone, ExitCode: &code})
		wantCodexState(t, h, molten.AgentStateError, "the run ended")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateIdle})
		wantCodexState(t, h, molten.AgentStateIdle, "its dialogs ended with it")
	})
}

// What the input watch reads to know that this Codex is past the questions it asks as it starts (#3152): the main session's
// own hooks (HookedAt) and the notify (NotifiedAt), never a sub-agent's report, whatever the dialogs do of the state.
func TestCodexDialogsAndTheRunsOwnReports(t *testing.T) {
	facts := func(t *testing.T, h *agentHarness) molten.AgentRunInfo {
		t.Helper()
		run, ok := h.states.runOf("b1")
		if !ok {
			t.Fatal("no run")
		}
		return run
	}
	asked := func(t *testing.T) (*agentHarness, *codexRollout) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: "sub-1"})
		codexReport(t, h, codexSubWait("sub-1"))
		if run := facts(t, h); run.HookedAt != 0 || run.NotifiedAt != 0 || run.StateByHook || run.State != molten.AgentStateWaiting {
			t.Fatalf("a sub-agent's reports are not the main session's: %+v", run)
		}
		h.clock = h.clock.Add(time.Second)
		return h, r
	}
	t.Run("the main session's Stop under a sub-agent's dialog", func(t *testing.T) {
		h, _ := asked(t)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1"})
		run := facts(t, h)
		if run.HookedAt != h.clock.UnixMilli() || run.State != molten.AgentStateWaiting {
			t.Fatalf("its hook reported, and the dialog is open: %+v", run)
		}
		if run.EndedAt != 0 || run.Answered != 0 {
			t.Fatalf("an end would say that no request is left on the screen: %+v", run)
		}
	})
	t.Run("the notify under a sub-agent's dialog", func(t *testing.T) {
		h, _ := asked(t)
		codexReport(t, h, codexDone("turn-1"))
		run := facts(t, h)
		if run.NotifiedAt != h.clock.UnixMilli() || run.HookedAt != 0 || run.State != molten.AgentStateWaiting {
			t.Fatalf("the notify is no hook, and the dialog is open: %+v", run)
		}
	})
	t.Run("the main session's own request", func(t *testing.T) {
		h, _ := asked(t)
		codexReport(t, h, codexMainWait())
		if run := facts(t, h); run.HookedAt != h.clock.UnixMilli() || !run.StateByHook {
			t.Fatalf("its hook reported: %+v", run)
		}
	})
	t.Run("the notify of a plan's turn", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexReport(t, h, codexDone("turn-1"))
		if run := facts(t, h); run.NotifiedAt != h.clock.UnixMilli() || run.HookedAt != 0 || run.State != molten.AgentStateWaiting {
			t.Fatalf("it reported, and the plan's dialog is open: %+v", run)
		}
	})
}

// A dialog is held with no rollout linked, and a notification's own words decide what it is.
func TestCodexDialogSources(t *testing.T) {
	t.Run("no rollout linked", func(t *testing.T) {
		h := makeAgentHarness()
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
		codexReport(t, h, codexSubWait("sub-1"))
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateDone, TurnId: "turn-1"})
		wantCodexState(t, h, molten.AgentStateWaiting, "a report named the dialog")
		h.key("y")
		settleFor(h, dialogCharGrace+time.Second)
		wantRest(t, h, "answered")
	})
	t.Run("no rollout linked, the plan refused with Enter", func(t *testing.T) {
		h := makeAgentHarness()
		codexReport(t, h, molten.AgentStateRequest{State: molten.AgentStateWorking, TurnId: "turn-1"})
		codexReport(t, h, codexDone("turn-1"))
		h.out("b1", codexPlanPrompt)
		h.key("\x1b[B", "\x1b[B", "\r")
		wantCodexState(t, h, molten.AgentStateWorking, "Enter most often accepts the plan")
		settleFor(h, time.Minute)
		wantRest(t, h, "no turn began: the output's quiet ends the work")
	})
	t.Run("the plan refused with Enter, then another rollout linked", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		r.write(codexPlanItem(h.clock, "turn-1"))
		codexTurnEnded(h, r, "turn-1")
		h.key("\r")
		rec := h.states.records["b1"]
		h.states.setRollout("b1", molten.AgentIdCodex, rec.pid, rec.pidStart, makeCodexRollout(t).path)
		settleFor(h, time.Minute)
		wantRest(t, h, "no rollout tells of a turn: the output's quiet ends the work")
	})
	t.Run("no rollout linked, the main session's done", func(t *testing.T) {
		h := makeAgentHarness()
		codexReport(t, h, codexMainWait())
		codexReport(t, h, codexDone("turn-1"))
		wantCodexState(t, h, molten.AgentStateDone, "its turn is over, its dialog too")
	})
	t.Run("a turn that starts right after a refused one", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexReport(t, h, codexMainWait())
		h.clock = h.clock.Add(time.Second)
		aborted, started := h.clock, h.clock.Add(500*time.Millisecond)
		r.write(codexAborted(aborted, "turn-1"))
		h.settle(time.Second)
		wantRest(t, h, "the turn's end closed its dialog")
		r.write(codexEvent(started, "task_started", "turn-2"))
		h.settle(time.Second)
		wantCodexState(t, h, molten.AgentStateWorking, "the rest is dated at the turn's end, before this start")
	})
	for _, hooked := range []bool{true, false} {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		if hooked {
			codexReport(t, h, codexMainWait())
		}
		h.out("b1", "\x1b]9;Approval requested: echo done > demo.txt\x07")
		settleFor(h, 5*time.Second)
		wantCodexState(t, h, molten.AgentStateWaiting, "a command that says done is no done")
	}
	for _, key := range []string{"\x1b", "y"} {
		t.Run("a notification while the main session runs no turn, key "+key, func(t *testing.T) {
			h, r := codexPane(t)
			codexTurnStarted(t, h, r, "turn-1")
			codexTurnEnded(h, r, "turn-1")
			h.out("b1", "\x1b]9;Approval requested: ls\x07")
			wantCodexState(t, h, molten.AgentStateWaiting, "a sub-agent asks, whose hook is not trusted")
			h.key(key)
			settleFor(h, dialogCharGrace+time.Second)
			wantRest(t, h, "answered as a sub-agent's dialog is")
		})
	}
	t.Run("a notification of a turn just begun", func(t *testing.T) {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		codexTurnEnded(h, r, "turn-1")
		h.clock = h.clock.Add(time.Second)
		r.write(codexEvent(h.clock, "task_started", "turn-2"))
		h.out("b1", "\x1b]9;Approval requested: ls\x07")
		h.key("\x1b")
		wantCodexState(t, h, molten.AgentStateWaiting, "the main session asks: Escape alone proves nothing")
		r.write(codexAborted(h.clock, "turn-2"))
		h.settle(time.Second)
		wantRest(t, h, "its turn's end does")
	})
	t.Run("a done notification leaves a sub-agent's dialog", func(t *testing.T) {
		h, _ := codexSubPane(t, "sub-1")
		h.out("b1", "\x1b]9;Agent turn complete\x07")
		wantCodexState(t, h, molten.AgentStateWaiting, "the dialog is open")
	})
}
