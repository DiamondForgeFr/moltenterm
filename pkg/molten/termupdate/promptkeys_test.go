// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The developer's editor key is told from any other key, in each form a terminal sends it (#3197).
func TestTheEditorKeyIsKnown(t *testing.T) {
	for _, tc := range []struct {
		name   string
		inputs []string
		want   bool
	}{
		{"Ctrl+G", []string{"\x07"}, true},
		{"behind text", []string{"abc\x07"}, true},
		{"Ctrl+X Ctrl+E", []string{"\x18", "\x05"}, true},
		{"Ctrl+X Ctrl+E at once", []string{"\x18\x05"}, true},
		{"kitty", []string{"\x1b[103;5u"}, true},
		{"kitty, a press named", []string{"\x1b[103;5:1u"}, true},
		{"kitty, with the caps lock", []string{"\x1b[103;69u"}, true},
		{"kitty, the chord", []string{"\x1b[120;5u", "\x1b[101;5u"}, true},
		{"modifyOtherKeys", []string{"\x1b[27;5;103~"}, true},
		{"a release", []string{"\x1b[103;5:3u"}, false},
		{"g alone", []string{"g"}, false},
		{"Ctrl+Alt+G as kitty reports it", []string{"\x1b[103;7u"}, false},
		{"Ctrl+E alone", []string{"\x05"}, false},
		{"Ctrl+X, then something else", []string{"\x18", "a", "\x05"}, false},
		{"Enter", []string{"\r"}, false},
		{"an arrow", []string{"\x1b[A"}, false},
		{"in a paste", []string{pasteStart + "a\x07b" + pasteEnd}, false},
		{"the end of an answer of the terminal", []string{"\x1b]52;c;YQ==\x07"}, false},
		{"after such an answer", []string{"\x1b]52;c;YQ==\x07\x07"}, true},
	} {
		now := time.Unix(1_800_000_000, 0)
		w := makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return molten.AgentRunInfo{}, false }, nil)
		w.now = func() time.Time { return now }
		for _, in := range tc.inputs {
			w.input("b1", []byte(in))
		}
		if got := w.promptKeys("b1").Editor == now.UnixMilli(); got != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
	}
}

// The draft is told of each key that emptied the prompt, and whose it was: MoltenTerm's own takes none of its words out (#3197).
func TestAPromptThatIsEmptiedIsTold(t *testing.T) {
	run := molten.AgentRunInfo{BlockId: "b1", Agent: "claude", Running: true, Started: 10, State: molten.AgentStateIdle}
	w := makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return run, run.Running }, func(string) bool { return true })
	told := ""
	w.onEmptied = func(blockId string, byHand bool, byEnter bool) {
		// Outside the watch's lock: who hears it may ask the watch.
		w.state(blockId)
		told += map[bool]string{true: "a person's ", false: "its own "}[byHand] + map[bool]string{true: "Enter "}[byEnter]
	}
	own := func(keys string) {
		w.expectOwn("b1", []byte(keys))
		w.input("b1", []byte(keys))
	}
	for _, tc := range []struct {
		name string
		do   func()
		want string
	}{
		{"letters", func() { w.input("b1", []byte("hello")) }, ""},
		{"Enter", func() { w.input("b1", []byte("\r")) }, "a person's Enter "},
		{"Ctrl+C", func() { w.input("b1", []byte("a\x03")) }, "a person's "},
		{"a line cleared", func() { w.input("b1", []byte("again\x15")) }, "a person's "},
		{"a text and its Enter at once", func() { w.input("b1", []byte("again\r")) }, "a person's Enter "},
		{"MoltenTerm's own message", func() { own("hello\r") }, "its own Enter "},
		{"MoltenTerm's own clearing", func() { w.input("b1", []byte("a")); own("\x03") }, "its own "},
		{"an answer to the agent's question", func() {
			run.State = molten.AgentStateWaiting
			w.input("b1", []byte("1\r"))
			run.State = molten.AgentStateIdle
		}, ""},
		{"an Enter in a shell", func() {
			run.Running = false
			w.input("b1", []byte("ls\r"))
			run.Running = true
		}, ""},
	} {
		told = ""
		if tc.do(); told != tc.want {
			t.Errorf("%s: told of %q, want %q", tc.name, told, tc.want)
		}
	}
}

func TestWhatWasLastTypedAndDrawn(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	w := makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return molten.AgentRunInfo{}, false }, nil)
	w.now = func() time.Time { return now }
	step := func(what string, fn func(), want PromptKeys) {
		t.Helper()
		now = now.Add(time.Second)
		fn()
		if got := w.promptKeys("b1"); got != want {
			t.Errorf("%s: %+v, want %+v", what, got, want)
		}
	}
	at := func(s int64) int64 { return (1_800_000_000 + s) * 1000 }
	step("a letter", func() { w.input("b1", []byte("a")) }, PromptKeys{Typed: at(1)})
	step("Enter", func() { w.input("b1", []byte("\r")) }, PromptKeys{Typed: at(2), Control: at(2)})
	step("the pointer and the focus", func() { w.input("b1", []byte("\x1b[<35;10;5M\x1b[I")) }, PromptKeys{Typed: at(2), Control: at(2)})
	step("MoltenTerm's own key", func() {
		w.expectOwn("b1", []byte("x\r"))
		w.input("b1", []byte("x\r"))
	}, PromptKeys{Typed: at(2), Control: at(2)})
	step("something drawn", func() { w.output("b1", []byte("hello")) }, PromptKeys{Typed: at(2), Control: at(2), Drawn: at(5)})
	step("another terminal", func() { w.input("b2", []byte("\x07")) }, PromptKeys{Typed: at(2), Control: at(2), Drawn: at(5)})
	step("the editor key", func() { w.input("b1", []byte("\x07")) }, PromptKeys{Typed: at(7), Control: at(7), Editor: at(7), Drawn: at(5)})
}
