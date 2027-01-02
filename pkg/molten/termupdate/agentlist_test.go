// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// fakeAgentList is the list under the prompt while it has the keyboard: Up goes one row up, and from the first row to the prompt. Any other
// key would do something to an agent. stuck: it answers no key.
type fakeAgentList struct {
	row, rows int
	stuck     bool
	keys      []string
}

func (f *draftTerm) keyInList(data string) {
	l := f.list
	l.keys = append(l.keys, data)
	if data != keyUp || l.stuck {
		return
	}
	if l.row--; l.row < 0 {
		f.list = nil
		f.watch.output("b1", []byte("⏸ manual mode on · ↓ to manage"))
	}
}

func (f *draftTerm) goesInList(row int, rows int) *fakeAgentList {
	f.types("\x1b[B")
	f.readAll()
	f.list = &fakeAgentList{row: row, rows: rows}
	f.watch.output("b1", []byte("↑/↓ to select"))
	return f.list
}

// listWindow is a window that reads the screen: with the mark it was given at its last call, as live-list.ts does.
type listWindow struct {
	f    *draftTerm
	mark string
}

func (w *listWindow) word() *AgentListWord {
	if l := w.f.list; l != nil {
		return &AgentListWord{Row: l.row, Rows: l.rows}
	}
	return &AgentListWord{Left: true}
}

func (w *listWindow) tells(word *AgentListWord) {
	answer, kept := w.f.watch.agentListSeen(PromptSeen{BlockId: "b1", Mark: w.mark, List: word})
	if w.mark = answer.Mark; kept {
		w.f.u.agentListRead("b1")
	}
}

// runs is the worker, looked at every quarter of a second, while the window reads the list.
func (w *listWindow) runs(steps int) {
	for range steps {
		if w.f.u.promptKeys("b1").inAgentList() || w.f.list != nil {
			w.tells(w.word())
		}
		if done, _ := w.f.u.outStep("b1", 0); done {
			return
		}
		w.f.u.env.Sleep(250 * time.Millisecond)
	}
}

// The keyboard comes back by one Up a row, and the message goes; no other key is pressed in the list.
func TestOutboxBringsTheKeyboardBack(t *testing.T) {
	for _, late := range []time.Duration{0, 700 * time.Millisecond, 2 * time.Second} {
		for row := range 4 {
			for _, turn := range []bool{false, true} {
				f := makeOutTerm(t, "")
				if turn {
					f.works()
				}
				l := f.goesInList(row, 4)
				f.quiet()
				f.takes = late
				w := &listWindow{f: f}
				f.window("w1").puts("1", "{a} one")
				w.runs(120)
				ups := slices.DeleteFunc(slices.Clone(f.input), func(key string) bool { return key != keyUp })
				if want := slices.Repeat([]string{keyUp}, row+1); f.list != nil || !slices.Equal(l.keys, want) || len(ups) != len(want) {
					t.Errorf("row %d, in a turn %v, late %v: the list got %q of %q", row, turn, late, l.keys, ups)
				}
				if f.ends(); turn {
					w.runs(20)
				}
				expectBox(t, f, "back", "", "", "{a} one")
			}
		}
	}
}

// With no window to read the screen, or while the developer uses the list, or while something else holds the terminal, nothing is pressed.
func TestOutboxLeavesTheListAlone(t *testing.T) {
	for name, does := range map[string]func(f *draftTerm, w *listWindow){
		"nobody reads the screen": func(f *draftTerm, _ *listWindow) { f.runsBox(20) },
		"the developer goes through the list": func(f *draftTerm, w *listWindow) {
			for range 10 {
				f.types("\x1b[B")
				w.runs(4)
			}
		},
		"a permission is asked": func(f *draftTerm, w *listWindow) {
			f.u.env.RequestInFlight = func(string) bool { return true }
			w.runs(40)
		},
		"a reading from before a key": func(f *draftTerm, w *listWindow) {
			for range 20 {
				w.tells(w.word())
				f.watch.input("b1", []byte("\x1b[B"))
				f.watch.output("b1", []byte("↑/↓ to select"))
				f.quiet()
				w.tells(w.word())
				w.mark = ""
				f.u.outStep("b1", 0)
			}
		},
		"an old reading": func(f *draftTerm, w *listWindow) {
			w.tells(w.word())
			w.tells(w.word())
			f.u.env.Sleep(listReadFor + time.Second)
			f.runsBox(20)
		},
		"a permission comes up at the last moment": func(f *draftTerm, w *listWindow) {
			f.u.env.RequestInFlight = func(string) bool { return true }
			w.tells(w.word())
			w.tells(w.word())
			f.u.leavesAgentList("b1")
		},
		"a key was just typed": func(f *draftTerm, w *listWindow) {
			f.types("\x1b[B")
			f.u.env.Sleep(typingQuiet + 100*time.Millisecond)
			w.tells(w.word())
			w.tells(w.word())
			f.u.leavesAgentList("b1")
		},
		"no list of that shape": func(f *draftTerm, w *listWindow) {
			for range 20 {
				w.tells(&AgentListWord{Row: 5, Rows: 3})
				f.u.outStep("b1", 0)
			}
		},
	} {
		f := makeOutTerm(t, "")
		l := f.goesInList(1, 4)
		f.quiet()
		w := &listWindow{f: f}
		f.window("w1").puts("1", "one")
		does(f, w)
		if slices.ContainsFunc(l.keys, func(key string) bool { return key != "\x1b[B" }) {
			t.Errorf("%s: the list got %q", name, l.keys)
		}
		if got := f.box(); !strings.HasPrefix(got, "one: waiting") {
			t.Errorf("%s: the outbox is %q", name, got)
		}
	}
}

// A list that keeps the keyboard gets one Up for each row and one more, and the message waits and says so; a key of the developer's
// starts afresh.
func TestOutboxListThatKeepsTheKeyboard(t *testing.T) {
	f := makeOutTerm(t, "")
	l := f.goesInList(2, 3)
	l.stuck = true
	f.quiet()
	w := &listWindow{f: f}
	f.window("w1").puts("1", "one")
	w.runs(400)
	if !slices.Equal(l.keys, slices.Repeat([]string{keyUp}, 4)) {
		t.Errorf("the list got %q", l.keys)
	}
	if got := f.box(); got != "one: waiting("+InputReasonAgentList+")" {
		t.Errorf("the outbox is %q", got)
	}
	l.stuck = false
	f.types("\x1b[B")
	w.runs(120)
	expectBox(t, f, "afresh", "", "", "one")
}

// The list went away by itself, its agents done: no key is pressed, and the message goes.
func TestOutboxListThatGoesAway(t *testing.T) {
	f := makeOutTerm(t, "")
	l := f.goesInList(0, 2)
	f.quiet()
	f.window("w1").puts("1", "one")
	f.runsBox(2)
	if got := f.box(); got != "one: waiting("+InputReasonAgentList+")" {
		t.Errorf("the outbox is %q", got)
	}
	f.list = nil
	(&listWindow{f: f}).runs(40)
	expectBox(t, f, "gone", "", "", "one")
	if len(l.keys) > 0 || slices.Contains(f.input, keyUp) {
		t.Errorf("the keys were %q", f.input)
	}
}

// wavesrv never saw the footer of the list whole: the window tells, whatever key it had pressed there.
func TestOutboxListThatOnlyTheWindowSaw(t *testing.T) {
	f := makeOutTerm(t, "")
	l := f.goesInList(0, 2)
	f.types("\x1b[B")
	f.quiet()
	f.window("w1").puts("1", "one")
	f.runsBox(1)
	(&listWindow{f: f}).runs(400)
	if slices.ContainsFunc(l.keys, func(key string) bool { return key != keyUp && key != keyEditor && key != "\x1b[B" }) {
		t.Errorf("the list got %q", l.keys)
	}
	expectBox(t, f, "told", "", "", "one")
}

// The message is in the agent's queue when the keyboard goes in the list: taking it back waits for the prompt, and brings the keyboard there.
func TestOutboxCancelsFromTheList(t *testing.T) {
	f := makeOutTerm(t, "")
	f.works()
	window := f.window("w1")
	window.puts("1", "one")
	f.runsBox(8)
	l := f.goesInList(1, 2)
	f.quiet()
	window.asks(DraftRequest{Cancel: "1"})
	(&listWindow{f: f}).runs(80)
	if !slices.Equal(l.keys, []string{keyUp, keyUp}) {
		t.Errorf("the list got %q", l.keys)
	}
	expectBox(t, f, "taken back", "", "one")
}

// The app stops around any key of the list: the message arrives once.
func TestOutboxListAndTheStopsOfTheApp(t *testing.T) {
	for at := 1; at < 60; at++ {
		f := makeOutTerm(t, t.TempDir())
		l := f.goesInList(2, 3)
		f.quiet()
		f.window("w1").puts("1", "one")
		w := &listWindow{f: f}
		if !f.stopsAt(at, func() { w.runs(60) }) {
			if at < 6 {
				t.Errorf("only %d stops", at)
			}
			return
		}
		f.restartApp()
		f.window("w1").asks(DraftRequest{})
		w.mark = ""
		w.runs(160)
		if slices.ContainsFunc(l.keys, func(key string) bool { return key != keyUp && key != keyEditor }) {
			t.Errorf("at %d: the list got %q", at, l.keys)
		}
		f.checksAll(t, "in the list", []string{"one"})
	}
}
