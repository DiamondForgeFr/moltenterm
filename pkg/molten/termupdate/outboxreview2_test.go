// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

func (f *draftTerm) upsPressed() (n int) {
	for _, key := range f.input {
		if key == keyUp {
			n++
		}
	}
	return n
}

// The agent reads its keys seconds late, and a window may show the list it left: one Up for the one row, and none in the prompt, where
// it would bring back an earlier message or one of the queue.
func TestOutboxOneUpForALateAgent(t *testing.T) {
	for _, late := range []time.Duration{0, 2 * time.Second, 4 * time.Second, 8 * time.Second, 15 * time.Second} {
		for _, queued := range []bool{false, true} {
			for _, lags := range []bool{false, true} {
				f := makeOutTerm(t, "")
				if queued {
					f.works()
					f.types("theirs")
					f.readAll()
					f.types("\r")
					f.readAll()
				} else {
					f.history = "an old message"
				}
				f.goesInList(0, 4)
				f.quiet()
				f.takes = late
				w, other := &listWindow{f: f}, &listWindow{f: f}
				f.window("w1").puts("1", "one")
				for range 200 {
					w.runs(1)
					if lags {
						other.tells(&AgentListWord{Row: 0, Rows: 4})
					}
				}
				if n := f.upsPressed(); n != 1 {
					t.Errorf("late %v, queued %v, a window that lags %v: %d Ups", late, queued, lags, n)
				}
			}
		}
	}
}

// The rows that left the list moved the keyboard's row, and the Up that is on its way did not.
func TestOutboxListThatGetsShorter(t *testing.T) {
	f := makeOutTerm(t, "")
	l := f.goesInList(2, 4)
	l.stuck = true
	f.quiet()
	w := &listWindow{f: f}
	f.window("w1").puts("1", "one")
	w.runs(20)
	l.row, l.rows = 1, 3
	w.runs(40)
	if n := f.upsPressed(); n != 1 {
		t.Errorf("%d Ups", n)
	}
	l.row = 0
	w.runs(40)
	if n := f.upsPressed(); n != 2 {
		t.Errorf("once the list shows it: %d Ups", n)
	}
}

// A window that reads the screen every two seconds still brings the keyboard back, on a computer that is slow to list its processes.
func TestOutboxListOfASlowWindow(t *testing.T) {
	f := makeOutTerm(t, "")
	l := f.goesInList(1, 3)
	f.quiet()
	table := f.u.env.ReadTable
	f.u.env.ReadTable = func() (*proctree.Table, error) {
		f.u.env.Sleep(70 * time.Millisecond)
		return table()
	}
	w := &listWindow{f: f}
	f.window("w1").puts("1", "one")
	for range 20 {
		w.runs(1)
		f.u.env.Sleep(2 * time.Second)
	}
	if !slices.Equal(l.keys, []string{keyUp, keyUp}) {
		t.Errorf("the list got %q", l.keys)
	}
}

// A /compact keeps the conversation: what waits behind it, or comes later, does not go to another one.
func TestOutboxBehindACompact(t *testing.T) {
	f := makeOutTerm(t, "")
	f.session("a")
	w := f.window("w1")
	w.puts("1", "/compact")
	f.runsBox(6)
	f.ends()
	f.runsBox(4)
	f.quiet()
	f.waits()
	w.puts("2", "for a")
	f.runsBox(2)
	f.session("b")
	f.rests()
	f.quiet()
	f.runsBox(20)
	expectBox(t, f, "another conversation", "for a: asking("+InputReasonOtherSession+")", "", "/compact")
}
