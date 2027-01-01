// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
)

func draftDeskIn(dir string) *draftDesk { return makeDraftDesk(dir, time.Now, nil) }

func deskEdit(client string, seq int64, heard int64, was string, now string) DraftEdit {
	return DraftEdit{Client: client, Seq: seq, Heard: heard, Was: wireText(drafted(was)), Now: wireText(drafted(now))}
}

// AC-6: the draft is there after a restart, in a file that is the user's alone, and the file goes with the draft.
func TestDraftDeskFile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "drafts")
	d := draftDeskIn(dir)
	path := filepath.Join(dir, "b1.json")
	d.edit("b1", deskEdit("w1", 1, 0, "", "two\nlines {a}"))
	for name, want := range map[string]os.FileMode{dir: 0700, path: 0600} {
		info, err := os.Stat(name)
		if err != nil {
			t.Fatal(err)
		}
		if runtime.GOOS != "windows" && info.Mode().Perm() != want {
			t.Errorf("%s: mode %v, want %v", filepath.Base(name), info.Mode().Perm(), want)
		}
	}
	again := makeDraftDesk(dir, func() time.Time { return time.Now().Add(time.Minute) }, nil)
	if got := again.state("b1").Draft; got.Text != "two\nlines "+imageMark || !again.images.has("b1", wireId("a")) {
		t.Errorf("after a restart the draft is %+v", got)
	}
	if was, now := d.view("b1").Rev, again.view("b1").Rev; now < was {
		t.Errorf("the draft %d is older than the one a window knows, %d", now, was)
	}
	again.edit("b1", deskEdit("w2", 1, 0, "two\nlines {a}", ""))
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("the file outlived the draft: %v", err)
	}
	if again.images.has("b1", wireId("a")) {
		t.Errorf("the image outlived the draft")
	}
}

// A message that was leaving when MoltenTerm stopped is in the draft: nothing says that it left.
func TestDraftDeskFileOfAMessageOnItsWay(t *testing.T) {
	dir := t.TempDir()
	d := draftDeskIn(dir)
	d.edit("b1", deskEdit("w1", 1, 0, "", "go {a}"))
	d.update("b1", func(s *draftState) { s.leaving(s.Draft, 1) })
	if !d.images.has("b1", wireId("a")) {
		t.Errorf("the image of a message on its way may be swept")
	}
	if got := shown(draftText{Text: d.state("b1").Draft.Text}); got != "" {
		t.Errorf("the draft still holds %q", got)
	}
	if got := draftDeskIn(dir).state("b1"); got.Draft.Text != "go "+imageMark || got.Out != nil {
		t.Errorf("after a restart: %+v", got)
	}
}

// What is no file of ours is no draft, and what it holds is in no log.
func TestDraftDeskBadFile(t *testing.T) {
	var out bytes.Buffer
	log.SetOutput(&out)
	defer log.SetOutput(os.Stderr)
	dir, elsewhere := t.TempDir(), filepath.Join(t.TempDir(), "other.json")
	secret := []byte(`{"draft":{"text":"secret"}}`)
	if err := os.WriteFile(elsewhere, secret, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "broken.json"), []byte(`{"draft":{"text":"secret`), 0600); err != nil {
		t.Fatal(err)
	}
	blocks := []string{"broken", "../" + filepath.Base(dir) + "/broken", ""}
	if err := os.Symlink(elsewhere, filepath.Join(dir, "linked.json")); err == nil {
		blocks = append(blocks, "linked")
	}
	d := draftDeskIn(dir)
	for _, block := range blocks {
		if s := d.state(block); !s.bare() {
			t.Errorf("%q: the draft is %+v", block, s.Draft)
		}
	}
	if strings.Contains(out.String(), "secret") {
		t.Errorf("the log holds the file:\n%s", out.String())
	}
	d.edit("linked", deskEdit("w1", 1, 0, "", "mine"))
	if data, err := os.ReadFile(elsewhere); err != nil || !bytes.Equal(data, secret) {
		t.Errorf("the draft was written through a link: %v", err)
	}
}

func TestDraftDeskForgetsAClosedTerminal(t *testing.T) {
	dir := t.TempDir()
	d := draftDeskIn(dir)
	d.edit("b1", deskEdit("w1", 1, 0, "", "one {a}"))
	d.edit("b2", deskEdit("w1", 1, 0, "", "two"))
	d.forget("b1")
	if s := d.state("b1"); !s.bare() || d.images.has("b1", wireId("a")) {
		t.Errorf("the draft of a closed terminal: %+v", s.Draft)
	}
	if kept := d.kept(); len(kept) != 1 || kept[0] != "b2" {
		t.Errorf("the files of %q are left", kept)
	}
	// The window's last words come after the terminal closed.
	d.edit("b1", deskEdit("w1", 2, 1, "one {a}", "one {a} and more"))
	d.update("b1", func(s *draftState) { s.Draft = drafted("the end of a send") })
	if d.heads("b1", DraftToField) {
		t.Errorf("a worker starts for a closed terminal")
	}
	if kept := d.kept(); len(kept) != 1 || !d.state("b1").bare() || d.images.has("b1", wireId("a")) {
		t.Errorf("after its last words, the files of %q are left, and the draft %+v", kept, d.state("b1").Draft)
	}
	// One that no window had asked for since the app started.
	d = draftDeskIn(dir)
	d.forget("b2")
	if kept := d.kept(); len(kept) != 0 {
		t.Errorf("the files of %q are left", kept)
	}
}

// A terminal that closes in the middle of a hand-over or of a send: the worker ends, and nothing of the draft is on the disk.
func TestDraftOfATerminalThatClosesMeanwhile(t *testing.T) {
	// run closes the terminal at the nth time MoltenTerm presses a key or waits, and tells whether it came to that.
	run := func(sends bool, nth int) (closed bool) {
		dir := t.TempDir()
		f := makeDraftTerm(t, dir)
		w := f.window("w1")
		times := 0
		closes := func() {
			if times++; times == nth {
				closed = true
				f.u.drafts.forget("b1")
			}
		}
		w.writes("secret words {a}")
		f.stops, f.ticks = closes, closes
		if sends {
			w.sends()
		} else if w.syncs(DraftToPrompt); !f.settles() {
			t.Errorf("closed at %d: the worker goes on", nth)
		}
		entries, err := os.ReadDir(dir)
		if closed && (err != nil || len(entries) != 0) {
			t.Errorf("sends %v, closed at %d: %v is left (%v)", sends, nth, entries, err)
		}
		return closed
	}
	for _, sends := range []bool{false, true} {
		nth := 1
		for run(sends, nth) {
			nth++
		}
		if nth < 5 {
			t.Errorf("sends %v: only %d moments", sends, nth)
		}
	}
}

// What a write cut by the app's end left is removed at the next start, and nothing else is.
func TestDraftDeskDropsCutFiles(t *testing.T) {
	dir := t.TempDir()
	d := draftDeskIn(dir)
	d.edit("b1", deskEdit("w1", 1, 0, "", "one"))
	for _, name := range []string{"b1.json.tmp", "b2.json.tmp"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("{"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if got := draftDeskIn(dir).state("b1").Draft.Text; got != "one" {
		t.Errorf("the draft is %q", got)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 || entries[0].Name() != "b1.json" {
		t.Errorf("%v is left (%v)", entries, err)
	}
}

// A long change in one terminal: the others, and the keys typed there, do not wait for it.
func TestDraftDeskLocksOneTerminal(t *testing.T) {
	d := draftDeskIn(t.TempDir())
	d.edit("b2", deskEdit("w1", 1, 0, "", "two"))
	done := make(chan struct{})
	d.update("b1", func(*draftState) {
		go func() {
			defer close(done)
			d.edit("b2", deskEdit("w1", 2, 1, "two", "two more"))
			d.emptied("b2", (*draftState).promptEmptied)
			d.wakes("b2")
			d.forget("b3")
		}()
		select {
		case <-done:
		case <-time.After(time.Minute):
			t.Errorf("another terminal waits for this one")
		}
	})
	<-done
	if got := d.view("b2").Text; got != "two more" {
		t.Errorf("the other draft is %q", got)
	}
}

func TestDraftDeskRefusesWhatIsNoDraft(t *testing.T) {
	u := MakeUpdater(Env{Now: time.Now})
	edit := func(now DraftText) *DraftEdit { return &DraftEdit{Client: "w1", Seq: 1, Now: now} }
	for name, req := range map[string]DraftRequest{
		"no terminal":             {BlockId: "", Edit: edit(DraftText{Text: "a"})},
		"a path":                  {BlockId: "../b1", Edit: edit(DraftText{Text: "a"})},
		"another display":         {BlockId: "b1", Shows: "elsewhere"},
		"a text with no end":      {BlockId: "b1", Edit: edit(DraftText{Text: strings.Repeat("a", maxDraftBytes+1)})},
		"an image that is a file": {BlockId: "b1", Edit: edit(DraftText{Text: imageMark, Images: []DraftImage{{Id: "../../x"}}})},
	} {
		if _, err := u.ConversationDraft(req); err == nil || !u.drafts.state("b1").bare() {
			t.Errorf("%s: %v, the draft is %+v", name, err, u.drafts.state("b1").Draft)
		}
	}
	view, err := u.ConversationDraft(DraftRequest{BlockId: "b1", Edit: edit(DraftText{Text: "a\x1b[31mb\x07 c\td"})})
	if err != nil || strings.ContainsAny(view.Text, "\x1b\x07") {
		t.Errorf("a text with control characters: %q, %v", view.Text, err)
	}
}

// A change is made once, whatever became of its answer.
func TestDraftDeskEditsOnce(t *testing.T) {
	for _, c := range []struct {
		name  string
		edits []DraftEdit
		want  string
	}{
		{"the same one twice", []DraftEdit{deskEdit("w1", 1, 0, "", "one"), deskEdit("w1", 1, 0, "", "one")}, "one"},
		{"the next one, its answer unheard", []DraftEdit{deskEdit("w1", 1, 0, "", "one"), deskEdit("w1", 2, 0, "", "one two")}, "one two"},
		{"an old one that comes late", []DraftEdit{deskEdit("w1", 2, 0, "", "one two"), deskEdit("w1", 1, 0, "", "one")}, "one two"},
		{"another window's", []DraftEdit{deskEdit("w1", 1, 0, "", "one"), deskEdit("w2", 1, 0, "one", "zero one"), deskEdit("w1", 2, 1, "one", "one two")}, "zero one two"},
		{"deleted, its answer unheard", []DraftEdit{deskEdit("w1", 1, 0, "", "one"), deskEdit("w1", 2, 1, "one", ""), deskEdit("w1", 3, 1, "one", "two")}, "two"},
	} {
		d := draftDeskIn("")
		for _, e := range c.edits {
			d.edit("b1", e)
		}
		if got := d.view("b1").Text; got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// Any program of a terminal may hear the event: it says that the draft changed, and nothing of it.
func TestDraftChangeCarriesNoText(t *testing.T) {
	var told []DraftChange
	d := makeDraftDesk("", time.Now, func(c DraftChange) { told = append(told, c) })
	d.edit("b1", deskEdit("w1", 1, 0, "", "secret"))
	d.edit("b1", deskEdit("w1", 1, 0, "", "secret"))
	if len(told) != 1 {
		t.Fatalf("told %d times of one change", len(told))
	}
	data, err := json.Marshal(told[0])
	var fields map[string]any
	if err != nil || json.Unmarshal(data, &fields) != nil {
		t.Fatal(err)
	}
	if len(fields) != 2 || fields["blockid"] != "b1" || fields["rev"] == nil {
		t.Errorf("the event holds %s", data)
	}
}

// The worker itself: the switch asks for it and returns, and it ends once the draft arrived.
func TestDraftWorkerGoesOnUntilThePromptIsBack(t *testing.T) {
	f := makeDraftTerm(t, "")
	var workers []func()
	f.u.spawn = func(fn func()) { workers = append(workers, fn) }
	w := f.window("w1")
	w.writes("do it")
	f.waits()
	w.syncs(DraftToPrompt)
	w.syncs(DraftToPrompt)
	if len(workers) != 1 || f.holds() != "" {
		t.Fatalf("%d workers, and the prompt holds %q before any ran", len(workers), f.holds())
	}
	// Each try looks at the terminal once: the agent's question is answered before the third.
	tries, load := 0, f.u.env.LoadJob
	f.u.env.LoadJob = func(ctx context.Context, blockId string) (*waveobj.Block, *waveobj.Job, error) {
		if tries++; tries == 3 {
			f.rests()
			f.u.drafts.wakes("b1")
		}
		return load(ctx, blockId)
	}
	workers[0]()
	if tries < 3 {
		t.Errorf("the draft went to a prompt behind a question, after %d tries", tries)
	}
	expectDraft(t, f, "the worker ended", "do it", "do it")
	if w.syncs(DraftToField); len(workers) != 2 {
		t.Errorf("no worker for a switch after the last one ended")
	}
}

// A worker that broke keeps the draft where it was, and the next switch hands it over.
func TestDraftAfterAWorkerThatBroke(t *testing.T) {
	f := makeDraftTerm(t, "")
	f.u.spawn = func(fn func()) { fn() }
	w := f.window("w1")
	w.writes("do it")
	load := f.u.env.LoadJob
	f.u.env.LoadJob = func(context.Context, string) (*waveobj.Block, *waveobj.Job, error) { panic("broken") }
	w.syncs(DraftToPrompt)
	expectDraft(t, f, "the worker broke", "", "do it")
	f.u.env.LoadJob = load
	w.syncs(DraftToPrompt)
	expectDraft(t, f, "the next switch", "do it", "do it")
}

// An agent that changes its state wakes the worker of its terminal, if one waits, and no other.
func TestDraftWakesOnlyTheWorkerThatWaits(t *testing.T) {
	d := draftDeskIn("")
	for _, blockId := range []string{"b1", "b2"} {
		d.heads(blockId, DraftToPrompt)
		<-d.poked(blockId)
	}
	d.edit("b3", deskEdit("w1", 1, 0, "", "one"))
	tab, block := uuid.NewString(), uuid.NewString()
	scopes := []string{waveobj.MakeORef(waveobj.OType_Tab, tab).String(), waveobj.MakeORef(waveobj.OType_Block, block).String(), "other"}
	if got := blocksOf(&wps.WaveEvent{Scopes: scopes}); !slices.Equal(got, []string{block}) {
		t.Errorf("the event is about %q", got)
	}
	d.wakes("b1")
	d.wakes("b1")
	d.wakes("b3")
	d.wakes("b4")
	if got := []int{len(d.poked("b1")), len(d.poked("b2")), len(d.poked("b3"))}; !slices.Equal(got, []int{1, 0, 0}) || d.knows("b4") {
		t.Errorf("woken: %d", got)
	}
}

// The agent ended. With nothing to hand over, the worker ends; with a draft, it waits for the next agent and looks at nothing
// meanwhile.
func TestDraftWorkerAfterItsAgent(t *testing.T) {
	f := makeDraftTerm(t, "")
	w := f.window("w1")
	f.endAgent()
	for _, dir := range []string{DraftToPrompt, DraftToField} {
		if w.syncs(dir); !f.step(0) {
			t.Errorf("%s: the worker goes on with no agent and no draft", dir)
		}
	}
	w.writes("for the next one").syncs(DraftToPrompt)
	if done, again, wait := f.u.handStep("b1", 1); done || again || wait != 0 {
		t.Errorf("with a draft: done %v, again %v, it looks again after %v", done, again, wait)
	}
	var ended sync.WaitGroup
	ended.Go(func() { f.u.handDraft("b1") })
	w.writes("").syncs("")
	ended.Wait()

	w.writes("for the next one").syncs(DraftToPrompt)
	f.startAgent()
	if f.step(0); f.holds() != "for the next one" {
		t.Errorf("the next agent's prompt holds %q", f.holds())
	}
}
