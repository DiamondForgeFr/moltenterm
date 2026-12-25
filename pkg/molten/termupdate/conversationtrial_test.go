// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The defects the real trials of #3070 found (#3097): a dialog answered from the view, and a stop before any answer.

// The footer Claude Code 2.1 draws once a permission was allowed: only the cells that changed, so the words come cut by cursor
// moves and no mark of the prompt's footer is ever read whole.
const redrawnFooter = "\x1b[38;2;168;168;168m⏸ manu\x1b[10Gl mode\x1b[17Gon · esc\x1b[29Ginte\x1b[34Grupt"

// dialogAnswered plays a question or a permission the agent asked and the developer answered from the view: the dialog's
// footer on the screen, the agent's hook that says it waits, the answer's key, then the hooks of the call's end and of the
// turn's, and the footer redrawn in pieces.
func dialogAnswered(f *inputTerm, w *inputWatch, answer string) {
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
	})
	w.output("b1", []byte(redrawnFooter))
	f.setRun(func(run *molten.AgentRunInfo) {
		run.State = molten.AgentStateIdle
		run.HookedAt++
	})
}

// Defect 1: after a question answered, a permission allowed or refused, the next message is sent.
func TestAfterADialogAnsweredTheNextMessageIsSent(t *testing.T) {
	for name, answer := range map[string]string{"question": "1", "permission allowed": "\r", "permission refused": "\x1b"} {
		f, w, u := menuTerm(t)
		dialogAnswered(f, w, answer)
		f.input = nil
		out := convSend(u, "and now the tests")
		// menuTerm's agent ran before the watch, so its shell mode is not ruled out: Backspace leaves it first (#3094).
		if out.Result != InputSent || typedKeys(f) != keys(keyBackspace, pasteStart+"and now the tests"+pasteEnd, "\r") {
			t.Errorf("%s: got %+v, typed %q", name, out, typedKeys(f))
		}
	}
}

// The footer drawn whole after a permission is the prompt's footer too.
func TestManualModeFooterIsThePrompts(t *testing.T) {
	_, w, _ := menuTerm(t)
	w.output("b1", []byte(menuFooter))
	w.output("b1", []byte("\x1b[38;2;168;168;168m⏸ manual mode on · esc to interrupt"))
	if menuOf(w) {
		t.Fatal("the footer of the manual mode did not end the menu")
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
