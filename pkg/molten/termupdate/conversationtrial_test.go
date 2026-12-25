// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The defects the real trials of #3070 found (#3097): a dialog answered from the view, and a stop before any answer.

// The footer Claude Code 2.1 draws once a permission was allowed: only the cells that changed, so the words come cut by cursor
// moves and no mark of the prompt's footer is ever read whole.
const redrawnFooter = "\x1b[38;2;168;168;168m⏸ manu\x1b[10Gl mode\x1b[17Gon · esc\x1b[29Ginte\x1b[34Grupt"

// dialogAnswered plays a question or a permission the agent asked and the developer answered from the view: the dialog's
// footer on the screen, the agent's hook that says it waits, the answer's key, then the hook of the call's end (which
// confirms the answer when confirmed is true, as the attention layer counts it in Answered) and, when ended is true, the
// turn's end, with the footer redrawn in pieces between.
func dialogAnswered(f *inputTerm, w *inputWatch, answer string, confirmed, ended bool) {
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook = molten.AgentStateWorking, true
		run.HookedAt++
	})
	w.output("b1", []byte(menuFooter))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State = molten.AgentStateWaiting
		run.HookedAt++
	})
	w.input("b1", []byte(answer))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook, run.StateAnswered = molten.AgentStateIdle, false, true
	})
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook, run.StateAnswered = molten.AgentStateWorking, true, false
		run.HookedAt++
		if confirmed {
			run.Answered++
		}
	})
	w.output("b1", []byte(redrawnFooter))
	if !ended {
		return
	}
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State = molten.AgentStateDone
		run.HookedAt++
		run.EndedAt = run.HookedAt
	})
}

// Defect 1: after a question answered, a permission allowed or refused, the next message is sent: once the turn ended, or
// once the agent's hook confirmed the answer.
func TestAfterADialogAnsweredTheNextMessageIsSent(t *testing.T) {
	for name, answer := range map[string]string{"question": "1", "permission allowed": "\r", "permission refused": "\x1b"} {
		for _, proof := range []struct {
			name             string
			confirmed, ended bool
		}{{"turn ended", false, true}, {"answer confirmed", true, false}} {
			f, w, u := menuTerm(t)
			dialogAnswered(f, w, answer, proof.confirmed, proof.ended)
			f.input = nil
			out := convSend(u, "and now the tests")
			// menuTerm's agent ran before the watch, so its shell mode is not ruled out: Backspace leaves it first (#3094).
			if out.Result != InputSent || typedKeys(f) != keys(keyBackspace, pasteStart+"and now the tests"+pasteEnd, "\r") {
				t.Errorf("%s, %s: got %+v, typed %q", name, proof.name, out, typedKeys(f))
			}
		}
	}
}

// Point 1 of the review of #3102: a hook that only says the agent works is no proof the dialog closed, since a parallel call
// of the same message reports while the dialog is open. A: the agent works, the footer is drawn, a call's hook comes. B: the
// footer, the hook that says it waits, then a working hook of a parallel call. Both stay refused.
func TestAWorkingHookDoesNotEndADialog(t *testing.T) {
	f, w, u := menuTerm(t)
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook = molten.AgentStateWorking, true
		run.HookedAt++
	})
	w.output("b1", []byte(menuFooter))
	f.setRun(func(run *molten.AgentRunInfo) { run.HookedAt++ })
	if out := convSend(u, "hello"); out.Result != InputRefused || typedKeys(f) != "" {
		t.Fatalf("A: got %+v, typed %q", out, typedKeys(f))
	}
	f, w, u = menuTerm(t)
	w.output("b1", []byte(menuFooter))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook = molten.AgentStateWaiting, true
		run.HookedAt++
	})
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking; run.HookedAt++ })
	if out := convSend(u, "hello"); out.Result != InputRefused || typedKeys(f) != "" {
		t.Fatalf("B: got %+v, typed %q", out, typedKeys(f))
	}
	// Idle by a hook that is no turn's end and confirms no answer: still refused.
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateIdle; run.HookedAt++ })
	if !menuOf(w) {
		t.Fatal("an idle hook with no turn end and no answer confirmed ended the dialog")
	}
}

// Point 8 of the review of #3102: "manual mode on" are plain words a quoted text may hold: they tell the mode, never the end
// of a dialog's footer by themselves, nor cut from their glyph by a cursor move. Drawn as one with the glyph of the prompt's
// footer, they are that footer and end the dialog's (C of the third round). The footer of another mode, drawn whole, still
// does.
func TestManualModeWordsDoNotEndADialog(t *testing.T) {
	for _, drawn := range []string{
		"\x1b[38;2;168;168;168mthe footer says manual mode on · esc to interrupt",
		"⏸\x1b[31;5Hmanual mode on",
		"⏸ x manual mode on",
	} {
		_, w, _ := menuTerm(t)
		w.output("b1", []byte(menuFooter))
		w.output("b1", []byte(drawn))
		if !menuOf(w) {
			t.Fatalf("%q ended the dialog's footer", drawn)
		}
		if st := w.state("b1"); st.Mode != ModeDefault {
			t.Fatalf("the manual mode is the default one: %+v", st)
		}
	}
	for _, footer := range []string{
		"? for shortcuts",
		"\x1b[38;2;168;168;168m⏸ manual mode on · esc to interrupt",
		"⏸ \x1b[2mmanual mode on (shift+tab to cycle)\x1b[0m",
	} {
		_, w, _ := menuTerm(t)
		w.output("b1", []byte(menuFooter))
		w.output("b1", []byte(footer))
		if menuOf(w) {
			t.Fatalf("the prompt's own footer %q did not end the dialog's", footer)
		}
	}
}

// A dialog still open is refused: its footer is on the screen and no hook said the agent does not wait.
func TestADialogStillOpenIsRefused(t *testing.T) {
	f, w, u := menuTerm(t)
	w.output("b1", []byte(menuFooter))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State = molten.AgentStateWaiting
		run.HookedAt++
	})
	if !menuOf(w) {
		t.Fatal("the agent's hook that says it waits ended the dialog")
	}
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook, run.StateAnswered = molten.AgentStateIdle, false, true
	})
	if !menuOf(w) {
		t.Fatal("a key's answer, with no hook of the agent after it, ended the dialog")
	}
	f.setRun(func(run *molten.AgentRunInfo) { run.StateAnswered = false })
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonMenuOpen || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
	// A hook that came before the footer was drawn proves nothing of it.
	w.output("b1", []byte(menuFooter))
	if !menuOf(w) {
		t.Fatal("a hook reported before the footer ended it")
	}
}

// The hook that ends a dialog's footer never ends a menu a command opened: that one stays under its own rule.
func TestAHookAfterAMenuFooterKeepsACommandsMenuOpen(t *testing.T) {
	f, w, u := menuTerm(t)
	if out := convSend(u, "/config"); out.Result != InputSent || out.Kind != KindMenu {
		t.Fatalf("the menu command: %+v", out)
	}
	w.output("b1", []byte(menuFooter))
	hookReports(f)
	if !menuOf(w) {
		t.Fatal("a hook with no key that closes the menu ended it")
	}
	f.input = nil
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonMenuOpen || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// stoppedBeforeAnyAnswer: a message sent from the view, the agent's hook that says it works on it, the stop, and the state
// back to idle with no hook (the output went quiet).
func stoppedBeforeAnyAnswer(t *testing.T, f *inputTerm, w *inputWatch, u *Updater) {
	t.Helper()
	if out := convSend(u, "fix the title"); out.Result != InputSent {
		t.Fatalf("the first message: %+v", out)
	}
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State = molten.AgentStateWorking
		run.HookedAt++
	})
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State, run.StateByHook = molten.AgentStateIdle, false })
	f.input = nil
}

// Defect 2: stopped before it wrote anything, Claude Code puts the message back in its prompt. The next message is never typed
// after it: the writer is told, and only the writer's gesture clears it, then the message goes alone.
func TestAfterAStopBeforeAnyAnswerTheNextMessageGoesAlone(t *testing.T) {
	for _, rest := range []string{companion.RestUnanswered, companion.RestUnknown, companion.RestNone} {
		f, w, u := menuTerm(t)
		u.env.ConversationRest = restOf(rest)
		stoppedBeforeAnyAnswer(t, f, w, u)
		out := convSend(u, "only the tests")
		if out.Result != InputRefused || out.Reason != InputReasonRestored || out.Offer != OfferClear || typedKeys(f) != "" {
			t.Fatalf("transcript %q: got %+v, typed %q", rest, out, typedKeys(f))
		}
		if out.MessageText == nil || out.MessageText.Code != "termupdate.conversation.restored" {
			t.Fatalf("transcript %q: the refusal has no words of its own: %+v", rest, out)
		}
		if info := u.AgentInputInfo("b1"); !info.Draft {
			t.Fatalf("transcript %q: the panel does not say the prompt may hold text: %+v", rest, info)
		}
		out = u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "only the tests", ClearConfirmed: true})
		// Ctrl+C, since the message put back may hold several lines, then Backspace: what was put back came with no key the
		// watch followed, so its shell mode is not known (#3094).
		if out.Result != InputSent || typedKeys(f) != keys("\x03", keyBackspace, pasteStart+"only the tests"+pasteEnd, "\r") {
			t.Fatalf("transcript %q, cleared: got %+v, typed %q", rest, out, typedKeys(f))
		}
		f.input = nil
		if out := convSend(u, "and the docs"); out.Result != InputSent || typedKeys(f) != keys(pasteStart+"and the docs"+pasteEnd, "\r") {
			t.Fatalf("transcript %q: the message after: %+v, typed %q", rest, out, typedKeys(f))
		}
	}
}

// Stopped once the agent wrote something, Claude Code leaves its prompt empty: the transcript shows it, and the next message
// is sent at once.
func TestAfterAStopOnceTheAgentWroteTheNextMessageIsSent(t *testing.T) {
	for _, rest := range []string{companion.RestTurn, companion.RestAtRest} {
		f, w, u := menuTerm(t)
		u.env.ConversationRest = restOf(rest)
		stoppedBeforeAnyAnswer(t, f, w, u)
		if out := convSend(u, "only the tests"); out.Result != InputSent || typedKeys(f) != keys(keyBackspace, pasteStart+"only the tests"+pasteEnd, "\r") {
			t.Fatalf("transcript %q: got %+v, typed %q", rest, out, typedKeys(f))
		}
	}
}

// A person's message the agent put back is never cleared from the view, not even by the writer's gesture.
func TestAPersonsMessagePutBackIsNeverCleared(t *testing.T) {
	f, w, u := menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	w.input("b1", []byte("fix the title"))
	w.input("b1", []byte("\r"))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State = molten.AgentStateWorking
		run.HookedAt++
	})
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State, run.StateByHook = molten.AgentStateIdle, false })
	f.input = nil
	for _, confirmed := range []bool{false, true} {
		out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "hello", ClearConfirmed: confirmed})
		if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || out.Offer != OfferGoto || typedKeys(f) != "" {
			t.Fatalf("confirmed %v: got %+v, typed %q", confirmed, out, typedKeys(f))
		}
	}
	// The person sends or clears it in the terminal: the prompt is seen emptied.
	w.input("b1", []byte("\x15"))
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("after the person emptied the prompt: %+v", out)
	}
}

// Point 2 of the review of #3102: a person's message, a message the view queued while the agent worked on it, then a stop.
// Both may come back in the prompt; the person's is never cleared, whatever the writer confirms.
func TestAStopWithAQueueNeverClearsAPersonsMessage(t *testing.T) {
	f, w, u := menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	w.input("b1", []byte("fix the title"))
	w.input("b1", []byte("\r"))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook = molten.AgentStateWorking, true
		run.HookedAt++
	})
	if out := convSend(u, "and the docs"); out.Result != InputSent {
		t.Fatalf("the queued message: %+v", out)
	}
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State, run.StateByHook = molten.AgentStateIdle, false })
	f.input = nil
	if st := w.state("b1"); !st.Restored || !st.RestoredForeign || !st.Foreign {
		t.Fatalf("the prompt is not the person's: %+v", st)
	}
	for _, confirmed := range []bool{false, true} {
		out := u.typeConversation(context.Background(), ConversationRequest{BlockId: "b1", Agent: "claude", Text: "hello", ClearConfirmed: confirmed})
		if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
			t.Fatalf("confirmed %v: got %+v, typed %q", confirmed, out, typedKeys(f))
		}
	}
}

// Point 10 of the review of #3102 (the second real trials): /model typed in the terminal and closed with Escape started no turn,
// so nothing was put back and the next message is sent. A line that opens no menu may have started a turn, whether the hook said
// so or not yet (D of the third round): its stop is a restored message, which the transcript decides.
func TestALineThatStartedNoTurnPutsNothingBack(t *testing.T) {
	f, w, u := menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	w.input("b1", []byte("/model"))
	w.input("b1", []byte("\r"))
	// The output of the menu made the agent "working", with no hook.
	f.setRun(func(run *molten.AgentRunInfo) { run.State, run.StateByHook = molten.AgentStateWorking, false })
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateIdle })
	w.output("b1", []byte("? for shortcuts"))
	f.input = nil
	if st := w.state("b1"); st.Restored {
		t.Fatalf("/model then Escape: %+v", st)
	}
	if out := convSend(u, "hello"); out.Result != InputSent || typedKeys(f) != keys(pasteStart+"hello"+pasteEnd, "\r") {
		t.Fatalf("/model then Escape: got %+v, typed %q", out, typedKeys(f))
	}

	// A menu command is no turn even when a hook of the agent comes while its menu is open.
	f, w, _ = menuTerm(t)
	w.input("b1", []byte("/model"))
	w.input("b1", []byte("\r"))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook = molten.AgentStateWorking, true
		run.HookedAt++
	})
	w.input("b1", []byte("\x1b"))
	if st := w.state("b1"); st.Restored {
		t.Fatalf("/model, a hook, then Escape: %+v", st)
	}

	f, w, u = menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	w.input("b1", []byte("look at this"))
	w.input("b1", []byte("\r"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State, run.StateByHook = molten.AgentStateWorking, false })
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateIdle })
	// D of the third round: a line that opens no menu, stopped before the agent's hook said anything, may have started a turn
	// all the same; the transcript, which shows the message alone, says the agent may have put it back.
	if st := w.state("b1"); !st.Restored || !st.RestoredForeign {
		t.Fatalf("a line with no hook after it: %+v", st)
	}
	if out := convSend(u, "hello"); out.Result == InputSent || out.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
		t.Fatalf("a line with no hook after it: got %+v, typed %q", out, typedKeys(f))
	}

	f, w, u = menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	w.input("b1", []byte("look at this"))
	w.input("b1", []byte("\r"))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State, run.StateByHook = molten.AgentStateWorking, true
		run.HookedAt++
	})
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State, run.StateByHook = molten.AgentStateIdle, false })
	if st := w.state("b1"); !st.Restored || !st.RestoredForeign {
		t.Fatalf("a turn the hook said started: %+v", st)
	}
}

// newProcessTerm: a terminal whose watch never saw a key, then the agent's process started in it after the watch began: a
// fresh watch with its own run, whose prompt nobody emptied.
func newProcessTerm(t *testing.T, before func(f *inputTerm, w *inputWatch)) (*inputTerm, *inputWatch, *Updater) {
	t.Helper()
	f, w, u, _ := watchedTerm(t)
	u.env.RequestInFlight = func(string) bool { return false }
	u.env.RequestsFollowed = func() bool { return true }
	u.env.Integration = func(string) (molten.AgentIntegrationReport, bool) { return holdingReport(), true }
	// A new session's transcript is not written yet.
	u.env.ConversationRest = restOf(companion.RestNone)
	f.setRun(func(run *molten.AgentRunInfo) {
		run.Running, run.StartKnown = false, false
	})
	if before != nil {
		before(f, w)
	}
	f.setRun(func(run *molten.AgentRunInfo) {
		run.Running, run.Pid, run.PidStartMs = true, 4242, w.since+60_000
		run.Started = run.PidStartMs
	})
	return f, w, u
}

// Point 11 of the review of #3102: the first message of a new session, in an agent process that started while the watch saw
// every key of its terminal, is sent with nothing cleared.
func TestTheFirstMessageOfANewProcessIsSent(t *testing.T) {
	f, w, u := newProcessTerm(t, nil)
	if st := w.state("b1"); !st.Known || st.Draft {
		t.Fatalf("the prompt of a process the watch saw start: %+v", st)
	}
	if out := convSend(u, "hello"); out.Result != InputSent || typedKeys(f) != keys(pasteStart+"hello"+pasteEnd, "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// A key the watch took while no agent ran there, after the process started, could not be followed: the prompt stays unknown.
// A process that started before the watch began is unknown too.
func TestAProcessWithKeysTheWatchCouldNotFollowIsUnknown(t *testing.T) {
	f, w, u := newProcessTerm(t, nil)
	f.setRun(func(run *molten.AgentRunInfo) { run.Running = false })
	w.now = func() time.Time { return time.UnixMilli(w.since + 90_000) }
	w.input("b1", []byte("x"))
	f.setRun(func(run *molten.AgentRunInfo) { run.Running, run.Started = true, run.Started+1 })
	if st := w.state("b1"); st.Known {
		t.Fatalf("a key taken blind after the process started: %+v", st)
	}
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonUnknownPrompt || typedKeys(f) != "" {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}

	// A new run record of the same process (a new session in it) keeps the prompt the watch followed: a person's draft stays.
	f, w, u = newProcessTerm(t, nil)
	w.input("b1", []byte("half a sentence"))
	f.setRun(func(run *molten.AgentRunInfo) { run.Started++ })
	if st := w.state("b1"); !st.Foreign || !st.Known {
		t.Fatalf("a new record of the same process: %+v", st)
	}
	if out := convSend(u, "hello"); out.Result != InputRefused || out.Reason != InputReasonHumanDraft {
		t.Fatalf("a new record of the same process: %+v", out)
	}

	// The same, when the first record had no pid yet: a key typed since the process started keeps the prompt unknown.
	f, w, _ = newProcessTerm(t, nil)
	f.setRun(func(run *molten.AgentRunInfo) { run.Pid, run.PidStartMs = 0, 0 })
	w.now = func() time.Time { return time.UnixMilli(w.since + 90_000) }
	w.input("b1", []byte("half a sentence"))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.Started, run.Pid, run.PidStartMs = run.Started+1, 4242, w.since+60_000
	})
	// Its shell mode is not known either: the key may have opened it (#3094).
	if st := w.state("b1"); st.Known || st.ShellKnown {
		t.Fatalf("a new record, the first one with no pid: %+v", st)
	}

	f, w, _ = newProcessTerm(t, nil)
	f.setRun(func(run *molten.AgentRunInfo) { run.PidStartMs, run.Started = w.since-1, w.since-1 })
	if st := w.state("b1"); st.Known {
		t.Fatalf("a process older than the watch: %+v", st)
	}
}

// E of the third round: the process tree finds the agent after the watch made its record. The proof is read once the pid
// comes, with the same conditions: no key since the process started.
func TestAProcessFoundAfterTheRecordIsReadWhenItsPidComes(t *testing.T) {
	f, w, u := newProcessTerm(t, nil)
	pidStart := w.since + 60_000
	f.setRun(func(run *molten.AgentRunInfo) { run.Pid, run.PidStartMs = 0, 0 })
	if st := w.state("b1"); st.Known {
		t.Fatalf("before the pid: %+v", st)
	}
	f.setRun(func(run *molten.AgentRunInfo) { run.Pid, run.PidStartMs = 4242, pidStart })
	if st := w.state("b1"); !st.Known || st.Draft {
		t.Fatalf("once the pid came: %+v", st)
	}
	if out := convSend(u, "hello"); out.Result != InputSent || typedKeys(f) != keys(pasteStart+"hello"+pasteEnd, "\r") {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}

	// A key since the process started, before its pid came: still unknown.
	f, w, _ = newProcessTerm(t, nil)
	f.setRun(func(run *molten.AgentRunInfo) { run.Pid, run.PidStartMs = 0, 0 })
	w.now = func() time.Time { return time.UnixMilli(pidStart + 500) }
	w.input("b1", []byte("half"))
	f.setRun(func(run *molten.AgentRunInfo) { run.Pid, run.PidStartMs = 4242, pidStart })
	if st := w.state("b1"); st.Known {
		t.Fatalf("a key before the pid came: %+v", st)
	}
}

// F of the third round: a new run record of the same process keeps everything the watch followed, not only the draft: the
// message a stop put back, the menus, the queue.
func TestANewRecordOfTheSameProcessKeepsWhatTheWatchFollowed(t *testing.T) {
	f, w, u := menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	f.setRun(func(run *molten.AgentRunInfo) { run.Pid, run.PidStartMs = 4242, run.Started })
	w.input("b1", []byte("fix the title"))
	w.input("b1", []byte("\r"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking; run.HookedAt++ })
	w.input("b1", []byte("/config"))
	w.input("b1", []byte("\r"))
	w.input("b1", []byte("\x1b"))
	before := w.state("b1")
	if !before.Restored || !before.RestoredForeign {
		t.Fatalf("before: %+v", before)
	}
	f.setRun(func(run *molten.AgentRunInfo) { run.Started++ })
	if after := w.state("b1"); after.Restored != before.Restored || after.RestoredForeign != before.RestoredForeign ||
		after.Known != before.Known || after.Menu != before.Menu {
		t.Fatalf("a new record of the same process: before %+v, after %+v", before, after)
	}
}

// B of the third round: the terminal's answers taken while no agent runs there are no key the watch could not follow.
func TestTheTerminalsAnswersAreNoBlindKey(t *testing.T) {
	f, w, u := newProcessTerm(t, func(f *inputTerm, w *inputWatch) {
		w.now = func() time.Time { return time.UnixMilli(w.since + 90_000) }
		w.input("b1", []byte("\x1b]11;rgb:0000/0000/0000\x1b\\"))
		w.input("b1", []byte("\x1b[?1;2c"))
		w.input("b1", []byte("\x1bP1$r0m\x1b\\"))
		w.input("b1", []byte("\x1b[I"))
	})
	if st := w.state("b1"); !st.Known {
		t.Fatalf("answers taken before the process: %+v", st)
	}
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("got %+v, typed %q", out, typedKeys(f))
	}
}

// Point 3 of the review of #3102: Brokk's path reads the message a stop put back too. MoltenTerm's own is refused unless the
// clear is confirmed; a person's is refused whatever is confirmed.
func TestBrokksMessageAfterAStopBeforeAnyAnswer(t *testing.T) {
	f, w, u := menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	stoppedBeforeAnyAnswer(t, f, w, u)
	out := u.typeOwnMessage(context.Background(), "b1", "only the tests", OwnPromptFacts{})
	if out.Result != InputRefused || out.Reason != InputReasonUnknownPrompt || typedKeys(f) != "" {
		t.Fatalf("MoltenTerm's own message put back: got %+v, typed %q", out, typedKeys(f))
	}
	out = u.typeOwnMessage(context.Background(), "b1", "only the tests", OwnPromptFacts{ClearConfirmed: true})
	// Ctrl+C, then Backspace: what the agent may have put back came with no key the watch followed (#3094).
	if out.Result != InputSent || typedKeys(f) != keys("\x03", keyBackspace, pasteStart+"only the tests"+pasteEnd, "\r") {
		t.Fatalf("confirmed: got %+v, typed %q", out, typedKeys(f))
	}

	f, w, u = menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	w.input("b1", []byte("fix the title"))
	w.input("b1", []byte("\r"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking; run.HookedAt++ })
	w.input("b1", []byte("\x1b"))
	f.setRun(func(run *molten.AgentRunInfo) { run.State, run.StateByHook = molten.AgentStateIdle, false })
	f.input = nil
	for _, confirmed := range []bool{false, true} {
		out := u.typeOwnMessage(context.Background(), "b1", "hello", OwnPromptFacts{ClearConfirmed: confirmed})
		if out.Result != InputRefused || out.Reason != InputReasonHumanDraft || typedKeys(f) != "" {
			t.Fatalf("a person's message put back, confirmed %v: got %+v, typed %q", confirmed, out, typedKeys(f))
		}
	}
}

// A stop on a turn whose end the agent's hook reported is no stop of that line's turn.
func TestAStopAfterTheTurnEndedPutsNothingBack(t *testing.T) {
	f, w, u := menuTerm(t)
	u.env.ConversationRest = restOf(companion.RestUnanswered)
	if out := convSend(u, "fix the title"); out.Result != InputSent {
		t.Fatalf("the first message: %+v", out)
	}
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking; run.HookedAt++ })
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateIdle; run.HookedAt++ })
	// The window reads the prompt's state when the turn ends (the agent card, the panel).
	w.state("b1")
	f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking; run.HookedAt++ })
	w.input("b1", []byte("\x1b"))
	if st := w.state("b1"); st.Restored {
		t.Fatalf("a stop after the line's turn ended: %+v", st)
	}
}
