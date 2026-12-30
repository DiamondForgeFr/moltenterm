// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const day = 24 * time.Hour

// folder is a request's folder as the hand-offs make it, under the data folder's own.
func (b *bench) folder(name string) string {
	b.t.Helper()
	dir := filepath.Join(b.store.root, "handoffs", name)
	if err := os.MkdirAll(dir, 0700); err != nil {
		b.t.Fatal(err)
	}
	b.write(filepath.Join(dir, "brief.md"), "# Brief\n\nThe context.\n")
	return dir
}

func (b *bench) write(path string, text string) {
	b.t.Helper()
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		b.t.Fatal(err)
	}
}

// sent types a request with a folder and gives its entry's id.
func (b *bench) sent(dir string, req Request) string {
	b.t.Helper()
	req.BriefPath, req.OutcomePath = filepath.Join(dir, "brief.md"), filepath.Join(dir, "outcome.txt")
	b.typed(req, testLine, true)
	return b.entry().Id
}

func (b *bench) entry() Record {
	b.t.Helper()
	at := int64(1_800_000_001_000)
	found := b.store.Match(b.read(Message{Key: "o1000", Offset: 1000, At: at, Text: testLine}))
	if len(found["o1000"].Records) != 1 {
		b.t.Fatalf("no entry: %+v", found)
	}
	return found["o1000"].Records[0]
}

func TestTheWholeRequestIsReadBack(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	dir := b.folder("one")
	names := KeepPictures(dir, []Picture{{N: 1, Ext: ".png", Data: []byte("a picture")}, {N: 2, Ext: ".svg", Data: []byte("<svg>")}, {N: 0, Ext: ".png", Data: []byte("x")}})
	if len(names) != 1 || names[1] != "pictures/1.png" {
		t.Fatalf("the pictures kept are %v", names)
	}
	id := b.sent(dir, Request{Kind: KindPageComments, Whole: &Detail{Context: "Tidy the page.", Comments: []Comment{{N: 1, Text: "Bigger.", Picture: names[1]}, {N: 2, Text: "Move it.", Picture: "../brief.md"}}}})
	whole, kept, err := b.store.Whole(testBlock, id)
	if err != nil || !kept || whole.Context != "Tidy the page." || len(whole.Comments) != 2 || whole.Line != testLine || !strings.Contains(whole.Brief, "The context.") {
		t.Fatalf("the whole request is %+v, %v, %v", whole, kept, err)
	}
	data, mime, err := b.store.Picture(testBlock, id, 1)
	if err != nil || mime != "image/png" || string(data) != "a picture" {
		t.Fatalf("the picture is %q, %q, %v", data, mime, err)
	}
	for _, n := range []int{0, 2, 3} {
		if _, _, err := b.store.Picture(testBlock, id, n); err == nil {
			t.Fatalf("a picture %d was read", n)
		}
	}
	for _, at := range [][2]string{{otherBlock, id}, {testBlock, "nothing"}, {testBlock, "../" + id}, {"..", id}} {
		if _, _, err := b.store.Whole(at[0], at[1]); err == nil {
			t.Fatalf("the request was read as %v", at)
		}
	}
	// The agent writes in that folder: a brief that is no longer MoltenTerm's text is not shown as its own.
	b.write(filepath.Join(dir, "brief.md"), "Something else.")
	if whole, _, _ = b.store.Whole(testBlock, id); whole.Brief != "" || whole.Line != testLine {
		t.Fatalf("the brief was changed and shows as %q", whole.Brief)
	}
}

// A record no message was tied to is on no screen: nothing of it is served.
func TestAnUntiedRequestIsNotServed(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	b.typed(Request{Kind: KindPlain}, testLine, true)
	id := b.store.books[testBlock].Records[0].Id
	if _, _, err := b.store.Whole(testBlock, id); err == nil {
		t.Fatal("a request with no message was served")
	}
}

func TestAPathOutsideTheDataFolderIsNotKept(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	outside := t.TempDir()
	b.write(filepath.Join(outside, "brief.md"), "a secret")
	b.write(filepath.Join(outside, "outcome.txt"), "done")
	id := b.sent(outside, Request{Kind: KindPlain})
	rec := b.entry()
	whole, _, err := b.store.Whole(testBlock, id)
	if err != nil || rec.Brief != "" || rec.OutcomeFile != "" || rec.Outcome != nil || whole.Brief != "" {
		t.Fatalf("a file outside was kept: %+v, %+v, %v", rec, whole, err)
	}
}

func TestTheOutcomeLine(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	dir := b.folder("one")
	b.sent(dir, Request{Kind: KindPrResume})
	path := filepath.Join(dir, "outcome.txt")
	steps := []struct {
		name string
		text string
		want *Outcome
	}{
		{"nothing written yet", "", nil},
		{"done", "\n  Three points handled.\u202e \nmore\n", &Outcome{State: OutcomeDone, Text: "Three points handled.<U+202E>"}},
		{"needs the developer", "Needs you: the secret `PAY_KEY` is missing.\n", &Outcome{State: OutcomeNeedsYou, Text: "the secret `PAY_KEY` is missing."}},
		{"a line longer than the bound", strings.Repeat("y", 3*maxOutcomeBytes), &Outcome{State: OutcomeDone, Text: strings.Repeat("y", maxOutcomeRunes-1) + "…"}},
	}
	for _, step := range steps {
		if step.text != "" {
			b.write(path, step.text)
		}
		b.clock.at = b.clock.at.Add(outcomeEvery)
		got := b.entry().Outcome
		if (got == nil) != (step.want == nil) || got != nil && *got != *step.want {
			t.Fatalf("%s: the outcome is %+v", step.name, got)
		}
	}
	// The file goes away: the last line read stays.
	os.Remove(path)
	b.clock.at = b.clock.at.Add(outcomeEvery)
	if b.entry().Outcome == nil {
		t.Fatal("the outcome went with its file")
	}
}

// The same request asked again writes its outcome in the same file: the first entry keeps its own.
func TestAnOutcomeIsOfTheLastRequestThatAskedForIt(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	dir := b.folder("one")
	first := b.sent(dir, Request{Kind: KindChecks})
	path := filepath.Join(dir, "outcome.txt")
	b.write(path, "Fixed the first time.\n")
	b.clock.at = b.clock.at.Add(outcomeEvery)
	if out := b.entry().Outcome; out == nil || out.Text != "Fixed the first time." {
		t.Fatalf("the first outcome is %+v", out)
	}
	b.typedIn(otherBlock, Request{Kind: KindChecks, BriefPath: filepath.Join(dir, "brief.md"), OutcomePath: path}, testLine, true)
	b.write(path, "Fixed again.\n")
	b.clock.at = b.clock.at.Add(outcomeEvery)
	if rec := b.entry(); rec.Id != first || rec.Outcome == nil || rec.Outcome.Text != "Fixed the first time." {
		t.Fatalf("the first request took the outcome of the second: %+v", rec.Outcome)
	}
	if rec := b.store.books[otherBlock].Records[0]; rec.OutcomeFile == "" {
		t.Fatal("the last request reads no outcome")
	}
}

// The agent writes in the request's folder: nothing there leads a read out of it, or holds it.
func TestTheOutcomeIsReadInItsFolderOnly(t *testing.T) {
	t.Parallel()
	secret := "a secret\n"
	tests := []struct {
		name string
		make func(b *bench, dir string)
	}{
		{"a link to a file outside", func(b *bench, dir string) {
			target := filepath.Join(b.t.TempDir(), "secret")
			b.write(target, secret)
			b.must(os.Symlink(target, filepath.Join(dir, "outcome.txt")))
		}},
		{"a link to a file inside", func(b *bench, dir string) {
			b.write(filepath.Join(b.store.root, "secret"), secret)
			b.must(os.Symlink("../../secret", filepath.Join(dir, "outcome.txt")))
		}},
		{"the folder replaced by a link", func(b *bench, dir string) {
			target := b.t.TempDir()
			b.write(filepath.Join(target, "outcome.txt"), secret)
			b.must(os.RemoveAll(dir))
			b.must(os.Symlink(target, dir))
		}},
		{"a folder", func(b *bench, dir string) {
			b.must(os.Mkdir(filepath.Join(dir, "outcome.txt"), 0700))
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			wantNoOutcome(t, tt.make)
		})
	}
}

// wantNoOutcome sends a request, puts something in its folder, and wants no outcome from it.
func wantNoOutcome(t *testing.T, put func(b *bench, dir string)) {
	t.Helper()
	b := makeBench(t)
	dir := b.folder("one")
	b.sent(dir, Request{Kind: KindPrResume})
	put(b, dir)
	b.clock.at = b.clock.at.Add(outcomeEvery)
	if out := b.entry().Outcome; out != nil {
		t.Fatalf("the outcome is %+v", out)
	}
}

func (b *bench) must(err error) {
	b.t.Helper()
	if err != nil {
		b.t.Fatal(err)
	}
}

// After Retention the entry stays, with its last outcome, and the whole request is gone from the disk (AC-6).
func TestTheShortFormOutlivesTheRequest(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	dir := b.folder("one")
	id := b.sent(dir, Request{Kind: KindPrResume, Params: map[string]string{"pr": "51"}, Click: true, Whole: &Detail{Asked: "Finish it."}})
	b.write(filepath.Join(dir, "outcome.txt"), "Merged.\n")
	b.clock.at = b.clock.at.Add(Retention)
	rec := b.entry()
	if !rec.Gone || rec.Kind != KindPrResume || rec.Params["pr"] != "51" || rec.Outcome == nil || rec.Outcome.Text != "Merged." {
		t.Fatalf("the short form is %+v", rec)
	}
	if whole, kept, err := b.store.Whole(testBlock, id); err != nil || kept || whole.Line != "" {
		t.Fatalf("the whole request is still served: %+v, %v, %v", whole, kept, err)
	}
	if _, _, err := b.store.Picture(testBlock, id, 1); err == nil {
		t.Fatal("a picture is still served")
	}
	entries, _ := os.ReadDir(b.store.dirOf(testBlock))
	if len(entries) != 1 || entries[0].Name() != bookFileName {
		t.Fatalf("the terminal's folder holds %v", entries)
	}
	data, err := os.ReadFile(filepath.Join(b.store.dirOf(testBlock), bookFileName))
	if err != nil || strings.Contains(string(data), "handoffs") || strings.Contains(string(data), "cart page") {
		t.Fatalf("the short form still holds a path or the line: %s, %v", data, err)
	}
	b.clock.at = b.clock.at.Add(ShortRetention)
	if found := b.store.Match(b.read(b.message(1000, time.Second, testLine))); len(found) != 0 {
		t.Fatalf("the short form is still there: %+v", found)
	}
}

// The sweep cleans the terminals nobody looks at any more.
func TestTheSweepCleansClosedTerminals(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	b.typedIn(otherBlock, Request{Kind: KindPlain}, testLine, true)
	b.store.Forget(otherBlock)
	b.clock.at = b.clock.at.Add(Retention)
	b.typed(Request{Kind: KindPlain}, testLine, true)
	b.store.sweeps.Wait()
	if entries, _ := os.ReadDir(b.store.dirOf(otherBlock)); len(entries) != 1 {
		t.Fatalf("the whole request of a closed terminal is still there: %v", entries)
	}
	b.clock.at = b.clock.at.Add(ShortRetention)
	b.typed(Request{Kind: KindPlain}, testLine, true)
	b.store.sweeps.Wait()
	if _, err := os.Stat(b.store.dirOf(otherBlock)); !os.IsNotExist(err) {
		t.Fatalf("the folder of a closed terminal is still there: %v", err)
	}
}

func TestATerminalKeepsItsLastRequests(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	for range maxRecords + 3 {
		b.typed(Request{Kind: KindPlain}, testLine, true)
	}
	entries, err := os.ReadDir(b.store.dirOf(testBlock))
	if err != nil || len(entries) != maxRecords+1 || len(b.store.books[testBlock].Records) != maxRecords {
		t.Fatalf("%d files, %d records, %v", len(entries), len(b.store.books[testBlock].Records), err)
	}
}

func TestABrokenBookIsAnEmptyOne(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	b.must(os.MkdirAll(b.store.dirOf(testBlock), 0700))
	b.write(filepath.Join(b.store.dirOf(testBlock), bookFileName), `{"version":1,"records":[null,{"id":"../x"},`)
	wantRequests(t, b.store.Match(b.read(b.message(1000, time.Second, testLine))))
	b.typed(Request{Kind: KindPlain}, testLine, true)
	b.entry()
	if err := b.store.Add("../out", Record{}); err == nil {
		t.Fatal("a record was kept under a name that is no terminal's")
	}
}
