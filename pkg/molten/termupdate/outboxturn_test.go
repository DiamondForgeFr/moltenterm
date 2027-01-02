// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"strings"
	"testing"
	"time"
)

// A message with images goes into the agent's queue during its turn, as any other, with each image at its place.
func TestOutboxImagesInATurn(t *testing.T) {
	for _, c := range []struct {
		name  string
		first func(f *draftTerm)
		texts []string
	}{
		{"before the words", func(*draftTerm) {}, []string{"{a} look", "two"}},
		{"among the words", func(*draftTerm) {}, []string{"see {a} and {b} now", "{c} too"}},
		{"alone", func(*draftTerm) {}, []string{"{a}", "{b}"}},
		{"an agent that reads late", func(f *draftTerm) { f.takes = 2 * time.Second }, []string{"{a} look", "two"}},
		{"a long one", func(*draftTerm) {}, []string{"{a} " + strings.Repeat("a long line\n", 1200) + "end"}},
		{"the agent says the very number the image takes", func(f *draftTerm) {
			f.takes = time.Second
			f.stops = func() {
				if n := len(f.unread); n > 0 && strings.Contains(f.unread[n-1].data, draftImageDir) {
					f.watch.output("b1", []byte("as "+imageLabel(f.highest+1)+" shows"))
				}
			}
		}, []string{"{a} look", "two"}},
		{"the agent says another number", func(f *draftTerm) {
			f.takes = time.Second
			f.stops = func() {
				if n := len(f.unread); n > 0 && strings.Contains(f.unread[n-1].data, draftImageDir) {
					f.watch.output("b1", []byte("as "+imageLabel(f.highest+2)+" shows"))
				}
			}
		}, []string{"{a} look", "two"}},
	} {
		f := makeOutTerm(t, "")
		f.works()
		c.first(f)
		w := f.window("w1")
		for i, text := range c.texts {
			w.puts(string(rune('1'+i)), text)
		}
		f.runsBox(12)
		if !strings.HasPrefix(f.box(), c.texts[0]+": entered(held)") || len(f.queue) != 1 || f.queue[0].shown != c.texts[0] {
			t.Errorf("%s: during the turn, the outbox is %.200q, the agent has %+v", c.name, f.box(), f.queue)
		}
		for range c.texts {
			f.ends()
			f.runsBox(12)
		}
		f.ends()
		f.runsBox(12)
		expectBox(t, f, c.name, "", "", c.texts...)
	}
}

// The one case where such a message waits for the turn's end: the prompt, read again after the paste, does not hold the image. No key
// that would stop the agent is pressed, and nothing is asked.
func TestOutboxImageNotTakenInATurn(t *testing.T) {
	f := makeOutTerm(t, "")
	f.works()
	f.refuses["a"] = true
	f.window("w1").puts("1", "{a} look")
	f.runsBox(12)
	expectBox(t, f, "in the turn", "{a} look: waiting("+InputReasonImageTurn+")", "")
	keys := strings.Join(f.input, "|")
	if strings.Contains(keys, keyClearInput) || strings.Contains(keys, "|\r") || strings.Count(keys, draftImageDir) != 1 {
		t.Errorf("the keys were %q", keys)
	}
	f.refuses["a"] = false
	f.ends()
	f.quiet()
	f.runsBox(20)
	expectBox(t, f, "once it rests", "", "", "{a} look")
}

// An image is in the agent's queue with its message, and comes back with it.
func TestOutboxCancelsAnImageInTheQueue(t *testing.T) {
	f := makeOutTerm(t, "")
	f.works()
	w := f.window("w1")
	w.puts("1", "{a} look")
	f.runsBox(8)
	if len(f.queue) != 1 {
		t.Fatalf("the outbox is %q", f.box())
	}
	w.asks(DraftRequest{Cancel: "1"})
	f.runsBox(8)
	expectBox(t, f, "taken back", "", "{a} look")
	f.ends()
	if f.prompt != "" && len(f.sent) > 0 {
		t.Errorf("sent %q, the prompt holds %q", f.sent, f.prompt)
	}
}

// The agent asks for a permission in the middle of the paste, wherever it is: nothing is sent, the message says it, and goes after the
// answer, whole and once.
func TestOutboxRequestBehindAnImageInATurn(t *testing.T) {
	seen := 0
	for at := 1; at < 40; at++ {
		f := makeOutTerm(t, "")
		f.works()
		open, calls := false, 0
		f.u.env.RequestInFlight = func(string) bool { return open }
		f.stops = func() {
			if calls++; calls == at {
				open = true
			}
		}
		f.window("w1").puts("1", "see {a} and {b}")
		f.runsBox(6)
		if !open {
			break
		}
		f.stops = nil
		if len(f.queue) == 0 {
			seen++
			if got := f.box(); got != "see {a} and {b}: waiting("+InputReasonRequestPending+")" {
				t.Errorf("at %d: the outbox is %q", at, got)
			}
		}
		open = false
		f.quiet()
		f.runsBox(20)
		f.ends()
		f.runsBox(20)
		expectBox(t, f, "after the answer", "", "", "see {a} and {b}")
	}
	if seen < 4 {
		t.Errorf("only %d requests came up before Enter", seen)
	}
}

// MoltenTerm stops following the agent's requests while the images are pasted: the message waits for the turn's end, and its images are
// not said to be gone.
func TestOutboxImagesWhenTheTurnCannotBeFollowed(t *testing.T) {
	seen := 0
	for at := 1; at < 40; at++ {
		f := makeOutTerm(t, "")
		f.works()
		follows, calls := true, 0
		f.u.env.RequestsFollowed = func() bool {
			if calls++; calls == at {
				follows = false
			}
			return follows
		}
		f.window("w1").puts("1", "see {a} and {b}")
		f.runsBox(6)
		if follows {
			break
		}
		calls = 1000
		if len(f.queue) == 0 {
			seen++
			if got := f.box(); got != "see {a} and {b}: waiting("+InputReasonWorking+")" {
				t.Errorf("at %d: the outbox is %q", at, got)
			}
		}
		follows = true
		f.quiet()
		f.runsBox(20)
		f.ends()
		f.runsBox(20)
		expectBox(t, f, "after the turn", "", "", "see {a} and {b}")
	}
	if seen < 4 {
		t.Errorf("it stopped only %d times before Enter", seen)
	}
}

// A request of the agent is said before its turn: the developer answers the one, and can only wait for the other.
func TestOutboxSaysTheRequestBeforeTheTurn(t *testing.T) {
	for _, text := range []string{"{a} look", "/context", "go on"} {
		for _, helper := range []bool{true, false} {
			f := makeOutTerm(t, "")
			if !helper {
				f.noHelper()
			}
			f.works()
			open := true
			f.u.env.RequestInFlight = func(string) bool { return open }
			f.window("w1").puts("1", text)
			f.runsBox(2)
			if got := f.box(); got != text+": waiting("+InputReasonRequestPending+")" {
				t.Errorf("%q, helper %v: the outbox is %q", text, helper, got)
			}
			open = false
			f.runsBox(8)
			f.ends()
			f.runsBox(20)
			if helper {
				expectBox(t, f, text, "", "", text)
			}
		}
	}
}
