// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// What a window's word that the agent's prompt is back on the screen ends, and what it never does (#3221).

// seenPrompt does what a window does: it asks for the mark, and gives it back. between: what happens in the terminal while
// the window reads the screen.
func seenPrompt(w *inputWatch, between func()) PromptSeenAnswer {
	answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: "", Empty: true})
	if answer.Mark == "" {
		return answer
	}
	if between != nil {
		between()
	}
	return w.promptSeen(PromptSeen{BlockId: "b1", Mark: answer.Mark, Empty: true})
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

// "s" keeps the model for this session only, and a digit picks a choice: neither is a key that closes a menu by itself.
func TestTheWindowsWordEndsAMenuLeftByALetter(t *testing.T) {
	for _, key := range []string{"s", "2"} {
		for _, command := range []string{"/model", "/config"} {
			f, w, u := menuTerm(t)
			if out := convSend(u, command); out.Kind != KindMenu {
				t.Fatalf("the menu command: %+v", out)
			}
			w.output("b1", []byte(menuFooter))
			w.input("b1", []byte(key))
			w.output("b1", []byte(cutFooters["default"]))
			if !menuOf(w) {
				t.Fatalf("%s then %q: the menu ended before the window's word, and this test proves nothing", command, key)
			}
			answer := seenPrompt(w, nil)
			f.input = nil
			if out := convSend(u, "hello"); answer.Open || out.Result != InputSent {
				t.Errorf("%s then %q: answer %+v, message %s/%s", command, key, answer, out.Result, out.Reason)
			}
		}
	}
}

// A text in the prompt that came back is a person's: the menu ends, and the text is never sent with the message.
func TestTheWindowsWordKeepsATextInThePrompt(t *testing.T) {
	f, w, u := menuTerm(t)
	convSend(u, "/model")
	w.output("b1", []byte(menuFooter))
	w.input("b1", []byte("s"))
	w.output("b1", []byte(cutFooters["default"]))
	w.input("b1", []byte("half a line"))
	mark := w.promptSeen(PromptSeen{BlockId: "b1"}).Mark
	if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: mark}); answer.Open || menuOf(w) {
		t.Fatalf("the menu is still open: %+v", answer)
	}
	f.input = nil
	if out := convSend(u, "hello"); out.Result == InputSent || out.Reason != InputReasonHumanDraft {
		t.Fatalf("the message over a person's text: %+v", out)
	}
}

// A prompt read as empty before the agent drew the last key's letter is not: the menu waits for the next reading, and the text
// stays a person's.
func TestTheWindowsWordWaitsForTheEchoOfAKey(t *testing.T) {
	left := func() (*inputTerm, *inputWatch, *Updater, *time.Time) {
		f, w, u := menuTerm(t)
		at := time.Now()
		w.now = func() time.Time { return at }
		convSend(u, "/model")
		w.output("b1", []byte(menuFooter))
		w.input("b1", []byte("s"))
		w.output("b1", []byte(cutFooters["default"]))
		w.input("b1", []byte("rm "))
		if answer := seenPrompt(w, nil); !answer.Open || answer.Mark == "" {
			t.Fatalf("a letter that is not drawn yet was taken for an empty prompt: %+v", answer)
		}
		return f, w, u, &at
	}
	f, w, u, _ := left()
	w.output("b1", []byte("rm "))
	f.input = nil
	if out := convSend(u, "hello"); out.Result == InputSent {
		t.Fatalf("the message left with a person's text")
	}
	f, w, u, at := left()
	*at = at.Add(echoWaitMs * time.Millisecond)
	if answer := seenPrompt(w, nil); answer.Open {
		t.Fatalf("a key that shows nothing keeps the menu open: %+v", answer)
	}
	f.input = nil
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("the message after the menu: %+v", out)
	}
}

// What the agent prints after a text may be anything but that text: the end of the menu being drawn, or a count that runs.
func TestTheWindowsWordTakesNoOutputForAnEcho(t *testing.T) {
	for name, keys := range map[string][]string{
		"a text after the letter that chose":   {"s", "rm "},
		"a letter after the letter that chose": {"s", "r"},
		"a letter after Enter":                 {"\r", "r"},
		"a letter after Escape":                {"\x1b", "r"},
	} {
		f, w, u := menuTerm(t)
		at := time.Now()
		w.now = func() time.Time { return at }
		convSend(u, "/config")
		w.output("b1", []byte(menuFooter))
		for _, key := range keys {
			w.input("b1", []byte(key))
		}
		w.output("b1", []byte(cutFooters["default"]))
		if answer := seenPrompt(w, nil); !answer.Open {
			t.Errorf("%s: an output was taken for its echo", name)
		}
		f.input = nil
		if out := convSend(u, "hello"); out.Result == InputSent {
			t.Errorf("%s: the message left with a person's text", name)
		}
	}
}

// The whole path with background agents, whose counts are drawn again and again under the prompt.
func TestAMessageGoesAfterConfigWithAgentsAtWork(t *testing.T) {
	f, w, u := menuTerm(t)
	count := func() { w.output("b1", []byte("\x1b[2A\x1b[40C23s\x1b[2B")) }
	convSend(u, "/config")
	w.output("b1", []byte(menuFooter))
	w.input("b1", []byte("\x1b"))
	w.output("b1", []byte(menuFooter))
	count()
	w.input("b1", []byte("\x1b"))
	w.output("b1", []byte(cutFooters["default"]))
	count()
	if answer := seenPrompt(w, count); !answer.Open || answer.Mark == "" {
		t.Fatalf("a count drawn while the screen was read: %+v", answer)
	}
	if answer := seenPrompt(w, nil); answer.Open || menuOf(w) {
		t.Fatalf("between two counts: %+v", answer)
	}
	count()
	f.input = nil
	if out := convSend(u, "hello"); out.Result != InputSent {
		t.Fatalf("the message: %+v", out)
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
		"only the terminal's own answers since": {before: func(f *inputTerm, w *inputWatch) {
			w.output("b1", []byte(menuFooter))
			w.input("b1", []byte("\x1b[I"))
			w.input("b1", []byte("\x1b[<0;10;5M"))
		}},
		"only keys of MoltenTerm's since": {before: func(f *inputTerm, w *inputWatch) {
			w.output("b1", []byte(menuFooter))
			w.expectOwn("b1", []byte("x"))
			w.input("b1", []byte("x"))
		}},
		"a letter, and the menu drawn again": {before: func(f *inputTerm, w *inputWatch) {
			w.output("b1", []byte(menuFooter))
			w.input("b1", []byte("s"))
			w.output("b1", []byte(menuFooter))
		}},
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
		// Whatever the prompt is said to hold: an empty one has a condition of its own, which would hide the others.
		mark := w.promptSeen(PromptSeen{BlockId: "b1"}).Mark
		between()
		for _, empty := range []bool{false, true} {
			if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: mark, Empty: empty}); !answer.Open || !menuOf(w) {
				t.Errorf("%s: the menu was ended (%+v)", name, answer)
			}
		}
	}
}

// A mark of nobody's ends nothing, and a menu that ended says so to the other window, which has nothing to prove.
func TestTheWordOfTwoWindows(t *testing.T) {
	_, w, _ := menuTerm(t)
	if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: "0:0:0", Empty: true}); answer != (PromptSeenAnswer{}) {
		t.Fatalf("with no menu: %+v", answer)
	}
	w.input("b1", []byte("/config\r"))
	w.input("b1", []byte("\x1b"))
	w.output("b1", []byte(cutFooters["nothing"]))
	if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: "0:0:0", Empty: true}); !answer.Open || answer.Mark == "" || !menuOf(w) {
		t.Fatalf("a mark that was not given: %+v", answer)
	}
	first, second := w.promptSeen(PromptSeen{BlockId: "b1", Mark: "", Empty: true}), w.promptSeen(PromptSeen{BlockId: "b1", Mark: "", Empty: true})
	if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: first.Mark, Empty: true}); answer.Open {
		t.Fatalf("the first window: %+v", answer)
	}
	if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: second.Mark, Empty: true}); answer.Open || menuOf(w) {
		t.Fatalf("the second window: %+v", answer)
	}
	w.input("b1", []byte("/config\r"))
	if answer := w.promptSeen(PromptSeen{BlockId: "b1", Mark: second.Mark, Empty: true}); !answer.Open || !menuOf(w) {
		t.Fatalf("an old mark ended the next menu: %+v", answer)
	}
}
