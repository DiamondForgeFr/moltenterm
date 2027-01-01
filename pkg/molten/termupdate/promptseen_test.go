// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// What a window's word that the agent's prompt is back on the screen ends, and what it never does (#3221).

// seenPrompt does what a window does: it asks for the mark, and gives it back. between: what happens in the terminal while
// the window reads the screen.
func seenPrompt(w *inputWatch, between func()) PromptSeenAnswer {
	answer := w.promptSeen("b1", "")
	if answer.Mark == "" {
		return answer
	}
	if between != nil {
		between()
	}
	return w.promptSeen("b1", answer.Mark)
}

// A footer that Claude Code draws after a menu, as it comes in each mode: the cells that changed, and a weak mark.
var cutFooters = map[string]string{
	"default":     "\x1b[2mmanual mode on\x1b[0m",
	"plan":        "\x1b[2mplan\x1b[3Cde on",
	"acceptEdits": "\x1b[2mpt edits\x1b[3Con",
	"bypass":      "\x1b[2mbypass perm\x1b[7Cs on",
	"auto":        "\x1b[2mauto\x1b[1Cmo\x1b[1Ce on",
	"nothing":     "\x1b[2K",
}

func TestTheWindowsWordEndsConfigAfterEscape(t *testing.T) {
	for mode, footer := range cutFooters {
		f, w, u := menuTerm(t)
		if out := convSend(u, "/config"); out.Kind != KindMenu {
			t.Fatalf("%s: the menu command: %+v", mode, out)
		}
		w.output("b1", []byte(menuFooter))
		w.input("b1", []byte("\x1b"))
		w.output("b1", []byte(footer))
		if !menuOf(w) {
			t.Fatalf("%s: the footer was read after all, and this test proves nothing", mode)
		}
		if answer := seenPrompt(w, nil); answer.Open || menuOf(w) {
			t.Fatalf("%s: the prompt is on the screen and the menu is still open: %+v", mode, answer)
		}
		f.input = nil
		if out := convSend(u, "hello"); out.Result != InputSent {
			t.Fatalf("%s: the message after the menu: %+v", mode, out)
		}
	}
}

// Each case breaks one condition: the window's word then ends nothing, and the message is refused as before.
func TestTheWindowsWordEndsNoMenuInDoubt(t *testing.T) {
	left := func(w *inputWatch) {
		w.output("b1", []byte(menuFooter))
		w.input("b1", []byte("\x1b"))
		w.output("b1", []byte("\x1b[2K"))
	}
	for name, tc := range map[string]struct {
		before  func(f *inputTerm, w *inputWatch)
		between func(f *inputTerm, w *inputWatch)
	}{
		"no key closed it": {before: func(f *inputTerm, w *inputWatch) { w.output("b1", []byte(menuFooter)) }},
		"no key closed it, and its footer was not read": {before: func(f *inputTerm, w *inputWatch) {}},
		"one Escape of two levels": {before: func(f *inputTerm, w *inputWatch) {
			left(w)
			w.output("b1", []byte(menuFooter))
		}},
		"printed since the screen was read": {before: func(f *inputTerm, w *inputWatch) { left(w) },
			between: func(f *inputTerm, w *inputWatch) { w.output("b1", []byte("x")) }},
		"a key since the screen was read": {before: func(f *inputTerm, w *inputWatch) { left(w) },
			between: func(f *inputTerm, w *inputWatch) { w.input("b1", []byte("\x1b[A")) }},
		"another run of the same process": {before: func(f *inputTerm, w *inputWatch) { left(w) },
			between: func(f *inputTerm, w *inputWatch) {
				f.setRun(func(run *molten.AgentRunInfo) { run.Started += 1000 })
			}},
		"a dialog drawn right after": {before: func(f *inputTerm, w *inputWatch) { left(w) },
			between: func(f *inputTerm, w *inputWatch) { w.output("b1", []byte(menuFooter)) }},
		"the agent waits": {before: func(f *inputTerm, w *inputWatch) {
			left(w)
			f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWaiting })
		}},
		"the agent works": {before: func(f *inputTerm, w *inputWatch) {
			left(w)
			f.setRun(func(run *molten.AgentRunInfo) { run.State = molten.AgentStateWorking })
		}},
	} {
		f, w, _ := menuTerm(t)
		f.setRun(func(run *molten.AgentRunInfo) { run.Pid, run.PidStartMs = 42, run.Started-10 })
		w.input("b1", []byte("/config\r"))
		tc.before(f, w)
		between := func() {}
		if tc.between != nil {
			between = func() { tc.between(f, w) }
		}
		if answer := seenPrompt(w, between); !answer.Open || !menuOf(w) {
			t.Errorf("%s: the menu was ended (%+v)", name, answer)
		}
	}
}

// A mark of nobody's ends nothing, and a menu that ended says so to the other window, which has nothing to prove.
func TestTheWordOfTwoWindows(t *testing.T) {
	_, w, _ := menuTerm(t)
	if answer := w.promptSeen("b1", "0:0:0"); answer != (PromptSeenAnswer{}) {
		t.Fatalf("with no menu: %+v", answer)
	}
	w.input("b1", []byte("/config\r"))
	w.input("b1", []byte("\x1b"))
	if answer := w.promptSeen("b1", "0:0:0"); !answer.Open || answer.Mark == "" || !menuOf(w) {
		t.Fatalf("a mark that was not given: %+v", answer)
	}
	first, second := w.promptSeen("b1", ""), w.promptSeen("b1", "")
	if answer := w.promptSeen("b1", first.Mark); answer.Open {
		t.Fatalf("the first window: %+v", answer)
	}
	if answer := w.promptSeen("b1", second.Mark); answer.Open || menuOf(w) {
		t.Fatalf("the second window: %+v", answer)
	}
	w.input("b1", []byte("/config\r"))
	if answer := w.promptSeen("b1", second.Mark); !answer.Open || !menuOf(w) {
		t.Fatalf("an old mark ended the next menu: %+v", answer)
	}
}
