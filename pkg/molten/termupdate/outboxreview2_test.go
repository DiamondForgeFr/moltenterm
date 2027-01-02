// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"
	"strings"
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

// MoltenTerm's own stop gives the message back where the prompt cannot be read: its writer is asked.
func TestOutboxGivenBackUnread(t *testing.T) {
	f := makeOutTerm(t, t.TempDir())
	f.noHelper()
	f.works()
	w := f.window("w1")
	w.puts("1", "go on")
	f.runsBox(4)
	f.goesUp()
	f.rests()
	f.quiet()
	f.runsBox(40)
	if got := f.box(); got != "go on: asking("+InputReasonHumanDraft+")" || len(f.sent) > 0 || f.holds() != "go on" {
		t.Errorf("the outbox is %q, sent %q, the prompt holds %q", got, f.sent, f.holds())
	}
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(20)
	expectBox(t, f, "sent again", "", "", "go on")
}

// The same, and something that nothing tells of holds the screen: the keys that read the prompt are counted.
func TestOutboxGivenBackBehindADialog(t *testing.T) {
	f := makeOutTerm(t, t.TempDir())
	f.works()
	w := f.window("w1")
	w.puts("1", "go on")
	f.runsBox(4)
	f.goesUp()
	f.rests()
	f.asks = true
	f.quiet()
	for range 2000 {
		_, wait := f.u.outStep("b1", 0)
		f.u.env.Sleep(max(wait, time.Second))
		f.watch.output("b1", []byte("."))
	}
	if got := f.box(); got != "go on: asking("+InputReasonNoAnswer+")" || len(f.answered) > handTriesInAll {
		t.Errorf("%d keys, the outbox is %q", len(f.answered), got)
	}
}

// The agent writes the number of an image while the images of a message are pasted in its turn: each keeps its place.
func TestOutboxImagesAndANumberOfTheAgent(t *testing.T) {
	for off := -3; off <= 3; off++ {
		for _, text := range []string{"see {a} and {b} now", "{a} {b} look", "{a} {b} {c} {d} {e} {f} all"} {
			for _, which := range []string{"a", "b"} {
				f := makeOutTerm(t, "")
				f.works()
				f.takes = time.Second
				f.stops = func() {
					if n := len(f.unread); n > 0 && strings.Contains(f.unread[n-1].data, draftImageDir) && strings.Contains(f.unread[n-1].data, wireId(which)) {
						f.watch.output("b1", []byte("as "+imageLabel(f.highest+1+off)+" shows"))
					}
				}
				f.window("w1").puts("1", text)
				f.runsBox(12)
				if n := f.u.drafts.state("b1").Numbered; n > f.highest {
					t.Errorf("off %d, at %s, %q: the number %d of the agent is kept as an image's", off, which, text, n)
				}
				if len(f.queue) != 1 {
					t.Errorf("off %d, at %s, %q: not in the turn, the outbox is %q", off, which, text, f.box())
				}
				for range 3 {
					f.ends()
					f.quiet()
					f.runsBox(20)
				}
				if !slices.Equal(f.sent, []string{text}) {
					t.Errorf("off %d, at %s: sent %q for %q, the outbox is %q", off, which, f.sent, text, f.box())
				}
			}
		}
	}
}

// The first of two images never comes in the prompt, and the agent writes the number it would have had: the second one is not taken for it.
func TestOutboxFirstImageLostInATurn(t *testing.T) {
	const text = "see {a} and {b} now"
	f := makeOutTerm(t, "")
	f.works()
	lost := false
	f.takes = time.Second
	f.stops = func() {
		if n := len(f.unread); !lost && n > 0 && strings.Contains(f.unread[n-1].data, wireId("a")) {
			lost, f.unread = true, f.unread[:n-1]
			f.watch.output("b1", []byte("as "+imageLabel(f.highest+1)+" shows"))
		}
	}
	f.window("w1").puts("1", text)
	f.runsBox(12)
	for range 3 {
		f.ends()
		f.quiet()
		f.runsBox(20)
	}
	if !lost {
		t.Error("no image was lost")
	}
	if len(f.sent) > 0 && !slices.Equal(f.sent, []string{text}) || (len(f.sent) == 0 && !strings.HasPrefix(f.box(), text+": asking(")) {
		t.Errorf("sent %q, the outbox is %q", f.sent, f.box())
	}
}

// As many images as a message holds go in one try, each read in the prompt before the next one.
func TestOutboxManyImagesInATurn(t *testing.T) {
	const text = "{a} {b} {c} {d} {e} {f} {g} {h} {i} {j} all"
	f := makeOutTerm(t, "")
	f.works()
	f.window("w1").puts("1", text)
	f.runsBox(1)
	if len(f.queue) != 1 {
		t.Errorf("after one try, the outbox is %q", f.box())
	}
	f.runsBox(4)
	f.ends()
	f.runsBox(4)
	expectBox(t, f, "read", "", "", text)
}
