// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// fills: no write of the terminal's file works, as on a full disk, and a removal still does.
func fills(t *testing.T, dir string) (frees func()) {
	t.Helper()
	tmp := filepath.Join(dir, "b1.json.tmp")
	if err := os.MkdirAll(filepath.Join(tmp, "x"), 0700); err != nil {
		t.Fatal(err)
	}
	return func() { os.RemoveAll(tmp) }
}

// runsSpawned runs what was to run in the background, the worker of the outbox apart, which never ends by itself.
func (f *draftTerm) runsSpawned() {
	spawned := f.spawned
	f.spawned = nil
	for _, does := range spawned {
		does()
	}
}

// On a full disk, nothing that the file does not tell happens: no message leaves, and none is taken from the field.
func TestOutboxOnAFullDisk(t *testing.T) {
	dir := t.TempDir()
	f := makeOutTerm(t, dir)
	w := f.window("w1")
	w.puts("1", "one")
	w.puts("2", "two")
	f.spawned = nil
	frees := fills(t, dir)
	f.runsBox(6)
	expectBox(t, f, "full", "one: waiting("+InputReasonNotKept+") | two: waiting", "")

	view := w.puts("3", "three")
	if view.Refused == nil || view.Refused.Reason != InputReasonNotKept || w.shows() != "three" {
		t.Errorf("sent on a full disk: %+v, the field shows %q", view.Refused, w.shows())
	}
	expectBox(t, f, "sent on a full disk", "one: waiting("+InputReasonNotKept+") | two: waiting", "three")

	frees()
	f.runsSpawned()
	f.restartApp()
	f.quiet()
	f.runsBox(20)
	f.ends()
	f.runsBox(20)
	expectBox(t, f, "with room again", "", "three", "one", "two")
}

// The disk fills at any moment of a message's way: it leaves once all the same. Another one waits, without which the file would be
// removed, and not written.
func TestOutboxWhenTheDiskFills(t *testing.T) {
	for _, s := range []struct{ mine, first string }{{"", "one\ntwo"}, {"mine", "one\ntwo"}, {"", "{a} one"}, {"mine", "{a} one"}} {
		for at := 1; ; at++ {
			dir := t.TempDir()
			f := makeOutTerm(t, dir)
			if s.mine != "" {
				f.types(s.mine)
				f.quiet()
			}
			w := f.window("w1")
			w.puts("1", s.first)
			w.puts("2", "three")
			f.spawned = nil
			n, filled := 0, false
			changed := f.u.env.DraftChanged
			mayFill := func() {
				if n++; n == at {
					filled = true
					fills(t, dir)
				}
			}
			f.stops = mayFill
			f.u.drafts.changed = func(c DraftChange) { changed(c); mayFill() }
			f.runsBox(12)
			f.stops, f.u.drafts.changed = nil, changed
			if !filled {
				if at < 6 {
					t.Errorf("only %d moments", at)
				}
				break
			}
			// The app stops before the disk has room again.
			os.RemoveAll(filepath.Join(dir, "b1.json.tmp"))
			f.restartApp()
			for range 3 {
				f.runsBox(20)
				f.readAll()
				f.ends()
				f.quiet()
			}
			if f.box() == "{a} one: asking("+InputReasonPromptImage+") | three: waiting" && len(f.sent) == 0 && strings.HasSuffix(f.draft(), s.mine) {
				// The image was in the prompt, and its number on no disk: nobody can tell whose it is, and the writer is asked.
				continue
			}
			if !slices.Equal(f.sent, []string{s.first, "three"}) || f.box() != "" || f.draft() != s.mine {
				t.Errorf("%+v, full from moment %d: sent %q, the outbox is %q, the draft %q", s, at, f.sent, f.box(), f.draft())
			}
		}
	}
}

// What the disk did not take of a cancel, or of a message that left, it takes later.
func TestOutboxWritesAgain(t *testing.T) {
	dir := t.TempDir()
	f := makeOutTerm(t, dir)
	f.waits()
	w := f.window("w1")
	w.puts("1", "one")
	f.spawned = nil
	frees := fills(t, dir)
	w.asks(DraftRequest{Cancel: "1"})
	expectBox(t, f, "cancelled on a full disk", "", "one")
	if !f.window("w2").syncs("").Unkept {
		t.Error("no window is told that the cancel is not kept")
	}
	told := len(f.told)
	slept := f.ticks
	waits := 0
	f.ticks = func() {
		if waits++; waits == 8 {
			frees()
		}
	}
	began := f.u.env.Now()
	f.runsSpawned()
	f.ticks = slept
	if f.window("w3").syncs("").Unkept || len(f.told) == told {
		t.Errorf("once the disk takes it: %d changes told", len(f.told)-told)
	}
	if waits != 8 || f.u.env.Now().Sub(began) < time.Minute {
		t.Errorf("%d tries in %v", waits, f.u.env.Now().Sub(began))
	}
	f.restartApp()
	f.rests()
	f.quiet()
	f.runsBox(20)
	expectBox(t, f, "after a restart", "", "one")
}

// A file that could not be read may hold messages: it is put aside, and the conversation says so.
func TestDraftFileThatCannotBeRead(t *testing.T) {
	for _, c := range []struct {
		name   string
		breaks func(file string) error
	}{
		{"no right to it", func(file string) error { return os.Chmod(file, 0) }},
		{"cut", func(file string) error { return os.Truncate(file, 40) }},
	} {
		dir := t.TempDir()
		f := makeOutTerm(t, dir)
		f.waits()
		file := filepath.Join(dir, "b1.json")
		for n := range maxAside + 2 {
			f.window("w1").puts("m"+string(rune('a'+n)), "one")
			kept, err := os.ReadFile(file)
			if err == nil {
				err = c.breaks(file)
			}
			if err != nil {
				t.Fatal(err)
			}
			f.restartApp()
			view := f.window("w2").syncs("")
			if !view.Aside || view.Text != "" {
				t.Errorf("%s: the conversation shows %+v", c.name, view)
			}
			if _, err := os.Stat(file); err != nil {
				t.Errorf("%s: the file went before anything took its place: %v", c.name, err)
			}
			f.window("w3").writes("x").syncs("")
			if data, err := os.ReadFile(file); err != nil || !strings.Contains(string(data), `"x"`) {
				t.Errorf("%s: the new draft is not kept: %s, %v", c.name, data, err)
			}
			aside, _ := filepath.Glob(file + asideSuffix + "*")
			if len(aside) != min(n+1, maxAside) {
				t.Errorf("%s: %d files aside after %d", c.name, len(aside), n+1)
			}
			if n == 0 {
				os.Chmod(aside[0], 0600)
				if data, _ := os.ReadFile(aside[0]); len(data) == 0 || !strings.HasPrefix(string(kept), string(data)) {
					t.Errorf("%s: aside is %q", c.name, data)
				}
			}
			f.restartApp()
			if view := f.window("w4").syncs(""); view.Aside || view.Text != "x" {
				t.Errorf("%s: after another restart: %+v", c.name, view)
			}
			f.window("w5").syncs("")
			f.u.drafts.update("b1", func(s *draftState) { s.Draft = draftText{} })
		}
		f.u.drafts.forget("b1")
		if left, _ := filepath.Glob(filepath.Join(dir, "*")); len(left) > 0 {
			t.Errorf("%s: the closed terminal left %v", c.name, left)
		}
	}
}

// "Send" gives the message to the run that is there then, and to no later one.
func TestOutboxSentAgainToOneRun(t *testing.T) {
	f := makeOutTerm(t, "")
	f.waits()
	w := f.window("w1")
	w.puts("1", "one")
	f.runsBox(2)
	f.endAgent()
	f.startAgent()
	f.runsBox(4)
	f.waits()
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(2)
	f.endAgent()
	f.startAgent()
	f.runsBox(8)
	expectBox(t, f, "a third run", "one: asking("+InputReasonOtherRun+")", "")
	f.endAgent()
	w.asks(DraftRequest{Resend: "1"})
	f.startAgent()
	f.runsBox(8)
	expectBox(t, f, "sent while none ran", "", "", "one")
}

func (f *draftTerm) session(id string) {
	f.setRun(func(run *molten.AgentRunInfo) { run.SessionId = id })
}

// A message is for the conversation it was written in.
func TestOutboxOfAnotherSession(t *testing.T) {
	f := makeOutTerm(t, "")
	f.session("a")
	f.waits()
	w := f.window("w1")
	w.puts("1", "one")
	f.runsBox(2)
	f.session("b")
	f.rests()
	f.quiet()
	f.runsBox(20)
	expectBox(t, f, "another session", "one: asking("+InputReasonOtherSession+")", "")
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(20)
	expectBox(t, f, "sent to that one", "", "", "one")

	f = makeOutTerm(t, "")
	f.waits()
	f.window("w1").puts("1", "one")
	f.runsBox(2)
	f.session("a")
	f.runsBox(2)
	f.rests()
	f.quiet()
	f.runsBox(20)
	expectBox(t, f, "a session that was not known yet", "", "", "one")

	f = makeOutTerm(t, "")
	f.waits()
	f.window("w1").puts("1", "one")
	f.session("a")
	f.runsBox(2)
	// Known while it waited, it is the message's.
	f.rests()
	f.types("x")
	f.runsBox(1)
	f.quiet()
	f.runsBox(1)
	if f.box() != "" {
		f.session("b")
		f.runsBox(20)
	}
	expectBox(t, f, "typed beside", f.box(), f.draft(), f.sent...)
}

// What waits behind a /clear of the outbox goes to the conversation it begins, and to no other.
func TestOutboxBehindAClear(t *testing.T) {
	for _, late := range []bool{false, true} {
		f := makeOutTerm(t, "")
		f.session("a")
		f.waits()
		w := f.window("w1")
		w.puts("1", "/clear")
		w.puts("2", "two")
		w.puts("3", "three")
		f.rests()
		f.quiet()
		for len(f.sent) == 0 {
			f.runsBox(1)
		}
		f.rests()
		if !late {
			f.session("b")
		}
		for len(f.sent) < 2 && f.box() != "" && !strings.Contains(f.box(), "asking") {
			f.runsBox(1)
		}
		f.session("b")
		f.runsBox(4)
		if got := f.sent[1:]; !slices.Equal(got, []string{"two"}) {
			t.Errorf("late %v: sent %q, the outbox is %q", late, f.sent, f.box())
		}
		f.ends()
		f.waits()
		w.puts("4", "four")
		f.runsBox(3)
		f.session("c")
		f.rests()
		f.quiet()
		f.runsBox(8)
		if !strings.Contains(f.box(), "four: ") || slices.Contains(f.sent, "four") {
			t.Errorf("late %v: a third session got %q, the outbox is %q", late, f.sent, f.box())
		}
	}
}

// The writer agreed to lose the images they were asked about, and no later one.
func TestOutboxLosesTheImagesItAskedAbout(t *testing.T) {
	f := makeOutTerm(t, "")
	w := f.window("w1")
	f.pastes("x")
	f.quiet()
	w.puts("1", "one")
	f.runsBox(4)
	if !strings.Contains(f.box(), InputReasonPromptImage) {
		t.Fatalf("the outbox is %q", f.box())
	}
	f.pastes("y")
	f.quiet()
	w.syncs(DraftToField)
	f.settles()
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(8)
	if len(f.sent) > 0 || f.box() != "one: asking("+InputReasonPromptImage+")" || !strings.Contains(f.holds(), "{y}") {
		t.Errorf("sent %q, the outbox is %q, the prompt holds %q", f.sent, f.box(), f.holds())
	}
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(8)
	if !slices.Equal(f.sent, []string{"one"}) {
		t.Errorf("asked about both: sent %q, the outbox is %q", f.sent, f.box())
	}
}

// The record of a message may come while the writer reads that nothing tells of it.
func TestOutboxLateRecordAndSend(t *testing.T) {
	f := makeOutTerm(t, "")
	f.recordsIn = 33 * time.Second
	w := f.window("w1")
	w.puts("1", "one")
	f.stops = func() {
		if len(f.sent) > 0 {
			f.rests()
		}
	}
	for range 100 {
		if strings.Contains(f.box(), InputReasonUnproven) {
			break
		}
		f.runsBox(1)
	}
	f.stops = nil
	f.u.env.Sleep(4 * time.Second)
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(8)
	expectBox(t, f, "its record is there", "", "", "one")
}

// A worker that panics is not the last one.
func TestOutboxWorkerThatPanics(t *testing.T) {
	f := makeOutTerm(t, "")
	f.waits()
	f.window("w1").puts("1", "one")
	run := f.u.env.AgentRun
	f.u.env.AgentRun = func(string) (molten.AgentRunInfo, bool) { panic("once") }
	f.runsSpawned()
	f.u.env.AgentRun = run
	f.rests()
	f.u.agentChanged("b1")
	if len(f.spawned) == 0 {
		t.Error("no other worker starts")
	}
}

// In a dialog that no sign tells of, the key that reads the prompt is pressed a few times, and then the writer is asked.
func TestOutboxInAnUnknownDialog(t *testing.T) {
	f := makeOutTerm(t, "")
	f.restartApp()
	f.rests()
	f.asks = true
	w := f.window("w1")
	w.puts("1", "one")
	goesOn := func() {
		began := f.u.env.Now()
		for try := 0; f.u.env.Now().Sub(began) < 2*time.Hour; try++ {
			_, wait := f.u.outStep("b1", try)
			if f.u.env.Sleep(time.Second); wait > 0 {
				f.u.env.Sleep(wait)
			}
			f.watch.output("b1", []byte("."))
		}
	}
	goesOn()
	if f.box() != "one: asking("+InputReasonNoAnswer+")" || len(f.answered) > handTriesInAll {
		t.Errorf("the outbox is %q, the dialog got %d keys", f.box(), len(f.answered))
	}
	if slices.ContainsFunc(f.answered, func(key string) bool { return key != keyEditor }) {
		t.Errorf("the dialog got %q", f.answered)
	}
	f.asks, f.answered = false, nil
	w.asks(DraftRequest{Resend: "1"})
	f.runsBox(40)
	expectBox(t, f, "the dialog is closed", "", "", "one")
}

// A file that comes while MoltenTerm runs is none of its own: what waits there is asked about.
func TestOutboxOfAFileFromElsewhere(t *testing.T) {
	dir := t.TempDir()
	f := makeOutTerm(t, dir)
	f.restartApp()
	data := `{"draft":{},"prompt":{},"agent":{},"outbox":[{"id":"x","message":{"text":"not theirs"},"phase":"waiting","agent":"claude"}]}`
	if err := os.WriteFile(filepath.Join(dir, "b1.json"), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	f.u.agentChanged("b1")
	f.window("w1").syncs("")
	f.quiet()
	f.runsBox(10)
	expectBox(t, f, "from elsewhere", "not theirs: asking("+InputReasonForeign+")", "")
}
