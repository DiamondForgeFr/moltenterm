// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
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
	pictures := KeepPictures(dir, []Picture{{N: 1, Ext: ".png", Data: []byte("a picture")}, {N: 2, Ext: ".svg", Data: []byte("<svg>")}, {N: 0, Ext: ".png", Data: []byte("x")}})
	if len(pictures) != 1 || pictures[1].Name != "pictures/1.png" {
		t.Fatalf("the pictures kept are %v", pictures)
	}
	id := b.sent(dir, Request{Kind: KindPageComments, Whole: &Detail{Context: "Tidy the page.", Comments: []Comment{
		{N: 1, Text: "Bigger.", Picture: pictures[1].Name, PictureSum: pictures[1].Sum}, {N: 2, Text: "Move it.", Picture: "../brief.md"}}}})
	whole, kept, err := b.store.Whole(testBlock, id)
	if err != nil || !kept || whole.Context != "Tidy the page." || len(whole.Comments) != 2 || whole.Line != testLine || !strings.Contains(whole.Brief, "The context.") {
		t.Fatalf("the whole request is %+v, %v, %v", whole, kept, err)
	}
	if whole.Comments[0].Picture == "" || whole.Comments[0].PictureSum != "" {
		t.Fatalf("the window gets %+v", whole.Comments[0])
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

// The agent writes in the pictures' folder too: under the developer's comment, only the picture they sent is shown.
func TestAPictureReplacedIsNotShown(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	dir := b.folder("one")
	pictures := KeepPictures(dir, []Picture{{N: 1, Ext: ".png", Data: []byte("a picture")}, {N: 2, Ext: ".png", Data: []byte("another")}})
	id := b.sent(dir, Request{Kind: KindPageComments, Whole: &Detail{Comments: []Comment{
		{N: 1, Picture: pictures[1].Name, PictureSum: pictures[1].Sum}, {N: 2, Picture: pictures[2].Name}}}})
	if data, _, err := b.store.Picture(testBlock, id, 1); err != nil || string(data) != "a picture" {
		t.Fatalf("the picture is %q, %v", data, err)
	}
	b.write(filepath.Join(dir, "pictures", "1.png"), "a forgery")
	for _, n := range []int{1, 2} {
		if data, _, err := b.store.Picture(testBlock, id, n); err == nil || data != nil {
			t.Fatalf("the picture %d, replaced or with no sum, is served: %q", n, data)
		}
	}
}

// What is typed about a private page names it: neither the line nor what it holds is on the disk.
func TestAPrivateRequestLeavesNothingOfItsLine(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	line := `The developer shares the page "My medical file" (https://health.example/file?id=42) with you.`
	b.typed(Request{Kind: KindTab, Click: true, Private: true}, line, true)
	found := b.store.Match(b.read(b.message(1000, time.Second, line)))
	wantRequests(t, found, "o1000")
	if whole, kept, err := b.store.Whole(testBlock, found["o1000"].Records[0].Id); err != nil || !kept || whole.Line != "" {
		t.Fatalf("the whole request is %+v, %v, %v", whole, kept, err)
	}
	files := 0
	b.must(filepath.WalkDir(b.store.root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		files++
		data, err := os.ReadFile(path)
		for _, word := range []string{"health.example", "medical", "id=42", "shares the page"} {
			if strings.Contains(string(data), word) {
				t.Errorf("%s holds %q: %s", entry.Name(), word, data)
			}
		}
		return err
	}))
	if files != 2 {
		t.Fatalf("%d files were looked at", files)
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

// The app was started again in between, and nobody opened the first terminal since: its records are on the disk only.
func TestAnOutcomeIsTakenFromATerminalNotOpenedYet(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	dir := b.folder("one & two")
	path := filepath.Join(dir, "outcome.txt")
	first := b.sent(dir, Request{Kind: KindChecks})
	b.write(path, "Fixed the first time.\n")
	b.clock.at = b.clock.at.Add(outcomeEvery)
	b.entry()

	b.store = makeStoreAt(filepath.Dir(b.store.root), b.clock.now)
	b.typedIn(otherBlock, Request{Kind: KindChecks, BriefPath: filepath.Join(dir, "brief.md"), OutcomePath: path}, testLine, true)
	if len(b.store.books) != 1 {
		t.Fatalf("%d terminals are held in memory, want the one typed in", len(b.store.books))
	}
	b.write(path, "Fixed again.\n")
	b.clock.at = b.clock.at.Add(outcomeEvery)
	if rec := b.entry(); rec.Id != first || rec.Outcome == nil || rec.Outcome.Text != "Fixed the first time." {
		t.Fatalf("the first request took the outcome of the second: %+v", rec.Outcome)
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
	b.store.sweep()
	if entries, _ := os.ReadDir(b.store.dirOf(otherBlock)); len(entries) != 1 {
		t.Fatalf("the whole request of a closed terminal is still there: %v", entries)
	}
	b.clock.at = b.clock.at.Add(ShortRetention)
	b.store.sweep()
	if _, err := os.Stat(b.store.dirOf(otherBlock)); !os.IsNotExist(err) {
		t.Fatalf("the folder of a closed terminal is still there: %v", err)
	}
	if len(b.store.books) != 0 {
		t.Fatalf("the sweep holds %d closed terminals in memory", len(b.store.books))
	}
}

// aged gives a file or a folder the age it has on the bench's clock.
func (b *bench) aged(path string, age time.Duration) {
	b.t.Helper()
	at := b.clock.at.Add(-age)
	b.must(os.Chtimes(path, at, at))
}

func (b *bench) wantFiles(dir string, want ...string) {
	b.t.Helper()
	entries, _ := os.ReadDir(dir)
	var got []string
	for _, entry := range entries {
		got = append(got, entry.Name())
	}
	slices.Sort(want)
	if !slices.Equal(got, want) {
		b.t.Fatalf("%s holds %v, want %v", filepath.Base(dir), got, want)
	}
}

// A whole request no record names any more still goes after Retention, and only what the store wrote does.
func TestTheSweepRemovesWhatNoRecordNames(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	b.typed(Request{Kind: KindPlain}, testLine, true)
	named := b.store.books[testBlock].Records[0].Id + ".json"
	dir := b.store.dirOf(testBlock)
	old, fresh := "00112233445566aa.json", "00112233445566bb.json"
	others := []string{"notes.json", "00112233445566AA.txt", "0011.json"}
	for _, name := range append([]string{old, fresh, old + ".tmp", bookFileName + ".tmp"}, others...) {
		b.write(filepath.Join(dir, name), "{}")
		b.aged(filepath.Join(dir, name), Retention)
	}
	b.aged(filepath.Join(dir, fresh), Retention-time.Minute)
	b.aged(filepath.Join(dir, named), Retention)
	b.must(os.Mkdir(filepath.Join(dir, "00112233445566cc.json"), 0700))
	b.aged(filepath.Join(dir, "00112233445566cc.json"), Retention)
	b.store.sweep()
	b.wantFiles(dir, append([]string{bookFileName, named, fresh, "00112233445566cc.json"}, others...)...)
}

// The same when the terminal's records cannot be read at all: the book itself waits as long as a short form is kept.
func TestTheSweepOfATerminalWhoseBookCannotBeRead(t *testing.T) {
	t.Parallel()
	for name, text := range map[string]string{"broken": `{"version":1,"records":[{"id":`, "of a later version": `{"version":99}`} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			b := makeBench(t)
			b.typed(Request{Kind: KindPlain, Whole: &Detail{Asked: "Finish it."}}, testLine, true)
			whole := b.store.books[testBlock].Records[0].Id + ".json"
			b.store.Forget(testBlock)
			dir := b.store.dirOf(testBlock)
			b.write(filepath.Join(dir, bookFileName), text)
			b.aged(filepath.Join(dir, bookFileName), 0)
			b.aged(filepath.Join(dir, whole), 0)
			b.clock.at = b.clock.at.Add(Retention - time.Minute)
			b.store.sweep()
			b.wantFiles(dir, whole, bookFileName)
			b.clock.at = b.clock.at.Add(time.Minute)
			b.store.sweep()
			b.wantFiles(dir, bookFileName)
			b.clock.at = b.clock.at.Add(ShortRetention)
			b.store.sweep()
			if _, err := os.Stat(dir); !os.IsNotExist(err) {
				t.Fatalf("the terminal's folder is still there: %v", err)
			}
		})
	}
}

// The pictures of a request are in its folder: they go after Retention, whether or not another request is written, and
// however late the agent wrote its outcome line there.
func TestTheSweepRemovesTheFoldersOfOldRequests(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	root := filepath.Join(b.store.root, FoldersDirName)
	named := func(age time.Duration, rest string) string {
		return b.clock.at.Add(-age).In(time.Local).Format(FolderTimeLayout) + rest
	}
	old, recent := named(Retention, "-moltenterm-to-jules-aa"), named(Retention-time.Hour, "-moltenterm-to-jules-bb")
	for _, name := range []string{old, recent, "20260101-old", "20260101-fresh"} {
		KeepPictures(b.folder(name), []Picture{{N: 1, Ext: ".png", Data: []byte("a picture")}})
		b.aged(filepath.Join(root, name), time.Minute)
	}
	b.aged(filepath.Join(root, "20260101-old"), Retention)
	b.write(filepath.Join(root, "a-file"), "kept")
	b.aged(filepath.Join(root, "a-file"), 2*Retention)
	outside := t.TempDir()
	b.write(filepath.Join(outside, "theirs"), "kept")
	b.must(os.Symlink(outside, filepath.Join(root, named(2*Retention, "-link"))))
	b.store.sweep()
	b.wantFiles(root, recent, "20260101-fresh", "a-file", named(2*Retention, "-link"))
	b.wantFiles(outside, "theirs")
}

func TestTheSweepComesBack(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	ticks, done := make(chan time.Time), make(chan struct{})
	go func() {
		defer close(done)
		b.store.sweepOn(ticks)
	}()
	ticks <- time.Time{}
	// The first sweep is over: only a later one can remove this.
	name := b.clock.at.Add(-Retention).In(time.Local).Format(FolderTimeLayout) + "-late"
	b.folder(name)
	b.aged(filepath.Join(b.store.root, FoldersDirName, name), 0)
	ticks <- time.Time{}
	close(ticks)
	<-done
	b.wantFiles(filepath.Join(b.store.root, FoldersDirName))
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

// wantUntouched: with a book that cannot be read, nothing is an entry, nothing is written, and no error stays behind.
func wantUntouched(t *testing.T, b *bench) {
	t.Helper()
	b.store.Forget(testBlock)
	before, _ := os.ReadDir(b.store.dirOf(testBlock))
	if err := b.store.Add(testBlock, Record{Request: Request{Kind: KindPlain}, Agent: testAgent, Line: testLine}); err == nil {
		t.Fatal("a request was recorded over a history nobody could read")
	}
	b.store.Reported(testBlock, testAgent, testSession)
	b.store.sweep()
	wantRequests(t, b.store.Match(b.read(b.message(1000, time.Second, testLine))))
	if rev := b.store.Rev(testBlock); rev != 0 || b.store.books[testBlock] != nil {
		t.Fatalf("the terminal is known as empty, at %d", rev)
	}
	if after, _ := os.ReadDir(b.store.dirOf(testBlock)); len(after) != len(before) {
		t.Fatalf("the terminal's folder holds %v, it held %v", after, before)
	}
}

func TestABookOfALaterVersionIsLeftAsItIs(t *testing.T) {
	t.Parallel()
	b := makeBench(t)
	b.typed(Request{Kind: KindPlain}, testLine, true)
	path := filepath.Join(b.store.dirOf(testBlock), bookFileName)
	later := `{"version":2,"records":[],"more":true}`
	b.write(path, later)
	wantUntouched(t, b)
	if data, err := os.ReadFile(path); err != nil || string(data) != later {
		t.Fatalf("the book of a later version is now %s, %v", data, err)
	}
}
