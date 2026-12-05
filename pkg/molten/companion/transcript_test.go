// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #2841: one reader per transcript, whoever follows it. The companion of a pane, the checkpoint and Brokk's session
// take the same follower and the same session from the hub.

// eventually polls a condition until it holds; the deadline only bounds a failing run.
func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(time.Minute)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("never happened: %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

const sharedTestSession = "11111111-2222-3333-4444-555555555555"

type sharedFixture struct {
	t       *testing.T
	root    string
	path    string
	adapter Adapter
	env     *fakeEnv
	m       *Manager
}

// makeSharedFixture is a Claude Code session of a pane whose agent runs, in a root of its own.
func makeSharedFixture(t *testing.T) *sharedFixture {
	t.Helper()
	root := t.TempDir()
	cwd := t.TempDir()
	path := filepath.Join(root, "-work-demo", sharedTestSession+".jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	adapter := MakeClaudeAdapter([]string{root})
	resolved, err := ValidateSessionPath(adapter, path)
	if err != nil {
		t.Fatal(err)
	}
	env := &fakeEnv{
		runs:  map[string]molten.AgentRunInfo{"b1": {BlockId: "b1", Agent: "claude", Started: time.Now().Add(-time.Second).UnixMilli(), Running: true}},
		cwds:  map[string]string{"b1": cwd},
		views: map[string]CompanionView{},
	}
	return &sharedFixture{t: t, root: root, path: resolved, adapter: adapter, env: env, m: makeTestManager(env, root)}
}

// openCompanion links the pane to the session by its hook's report and opens its companion.
func (f *sharedFixture) openCompanion() {
	f.t.Helper()
	if err := f.m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Path: f.path}); err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.m.Open("b1", "v"); err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() {
		f.m.Close("b1", "v")
		f.m.running.Wait()
	})
}

func (f *sharedFixture) reader() *SessionReader {
	f.t.Helper()
	r, err := OpenAdapterSessionReader(f.adapter, f.path)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(r.Close)
	return r
}

func (f *sharedFixture) transcript() *transcript {
	f.t.Helper()
	tr := sharedTranscripts.peek(f.adapter, f.path)
	if tr == nil {
		f.t.Fatal("the transcript is not followed")
	}
	return tr
}

func (f *sharedFixture) waitView(ok func(CompanionView) bool) CompanionView {
	f.t.Helper()
	var rtn CompanionView
	eventually(f.t, "the companion's view", func() bool {
		f.env.lock.Lock()
		v, found := f.env.views["b1"]
		f.env.lock.Unlock()
		rtn = v
		return found && ok(v)
	})
	return rtn
}

func answerLine(text string) string {
	return `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":` + fmt.Sprintf("%q", text) +
		`}]},"sessionId":"` + sharedTestSession + `","timestamp":"2026-10-04T10:01:02.000Z"}` + "\n"
}

func handles(tr *transcript) (refs int, fullRefs int) {
	tr.hub.lock.Lock()
	defer tr.hub.lock.Unlock()
	return tr.refs, tr.fullRefs
}

func fileBytes(t *testing.T, path string) int64 {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info.Size()
}

// A transcript followed by the companion, the checkpoint and Brokk is read once per change, by one reader.
func TestSharedTranscriptIsReadOnceByTheCompanionTheCheckpointAndBrokk(t *testing.T) {
	t.Parallel()
	f := makeSharedFixture(t)
	f.openCompanion()
	f.waitView(func(v CompanionView) bool { return v.Status == StatusLive && len(v.Files) == 2 })
	checkpoint, brokk := f.reader(), f.reader()
	if d, err := checkpoint.Poll(); err != nil || len(d.Files) != 2 || len(d.Prompts) != 2 {
		t.Fatalf("the checkpoint reads the session the companion read: %+v %v", d, err)
	}
	if _, err := brokk.Poll(); err != nil {
		t.Fatal(err)
	}
	tr := f.transcript()
	if refs, full := handles(tr); refs != 3 || full != 1 {
		t.Fatalf("one transcript, three handles, one of them the companion's: %d %d", refs, full)
	}
	if st := tr.readStats(); st.Bytes != fileBytes(t, f.path) || st.Opens != 1 {
		t.Fatalf("the transcript was read once, whole: %+v for %d bytes", st, fileBytes(t, f.path))
	}

	appendFile(t, f.path, answerLine("All gone."))
	f.waitView(func(v CompanionView) bool { return v.Latest != nil && v.Latest.Markdown == "All gone." })
	size := fileBytes(t, f.path)
	if st := tr.readStats(); st.Bytes != size {
		t.Fatalf("the appended line was read once, by whoever looked first: %+v for %d bytes", st, size)
	}
	// The others find it read: their looks cost a stat, and they have the answer.
	before := tr.readStats()
	for _, r := range []*SessionReader{checkpoint, brokk} {
		if _, err := r.Poll(); err != nil {
			t.Fatal(err)
		}
		if a, ok := r.LatestAnswer(); !ok || a.Markdown != "All gone." {
			t.Fatalf("the reader has the answer without reading it: %+v %v", a, ok)
		}
	}
	if after := tr.readStats(); after.Bytes != before.Bytes || after.Reads != before.Reads || after.Opens != before.Opens {
		t.Fatalf("nothing is read again: %+v then %+v", before, after)
	}
}

// An unchanged transcript costs no read beyond a stat, however many follow it.
func TestUnchangedTranscriptCostsAStatPerLook(t *testing.T) {
	t.Parallel()
	f := makeSharedFixture(t)
	readers := []*SessionReader{f.reader(), f.reader(), f.reader()}
	for _, r := range readers {
		if _, err := r.Poll(); err != nil {
			t.Fatal(err)
		}
	}
	tr := f.transcript()
	before := tr.readStats()
	if before.Bytes != fileBytes(t, f.path) || before.Opens != 1 {
		t.Fatalf("the first looks read the transcript once: %+v", before)
	}
	const looks = 20
	for i := 0; i < looks; i++ {
		for _, r := range readers {
			if _, err := r.Poll(); err != nil {
				t.Fatal(err)
			}
		}
	}
	after := tr.readStats()
	if after.Bytes != before.Bytes || after.Reads != before.Reads || after.Opens != before.Opens {
		t.Fatalf("an unchanged transcript is not read: %+v then %+v", before, after)
	}
	if got := after.Stats - before.Stats; got != int64(looks*len(readers)) {
		t.Fatalf("a look costs one stat: %d stats for %d looks", got, looks*len(readers))
	}
}

// The session keeps no diff for the checkpoint and Brokk; a companion holding the transcript has them, and frees them
// when it lets go.
func TestTranscriptKeepsTheDiffsOnlyWhileACompanionHoldsIt(t *testing.T) {
	t.Parallel()
	f := makeSharedFixture(t)
	reader := f.reader()
	lean, err := reader.Poll()
	if err != nil {
		t.Fatal(err)
	}
	tr := f.transcript()
	diffBytes := func() int {
		n := 0
		reader.withSession(func(s *Session) { n = s.diffBytes })
		return n
	}
	if diffBytes() != 0 {
		t.Fatal("a reader keeps no diff")
	}
	gen := tr.generation()

	f.openCompanion()
	v := f.waitView(func(v CompanionView) bool { return v.Status == StatusLive && len(v.Files) == 2 })
	if diff, err := f.m.Diff("b1", "/work/demo/hello.go"); err != nil || !strings.HasPrefix(diff.Diff, "@@ -3,2 +3,3 @@") {
		t.Fatalf("the companion shows the diff: %+v %v", diff, err)
	}
	if tr.generation() == gen {
		t.Fatal("the session was read again to keep the diffs")
	}
	if refs, full := handles(tr); refs != 2 || full != 1 {
		t.Fatalf("the reader and the companion share the transcript: %d %d", refs, full)
	}
	if d, err := reader.Poll(); err != nil || len(d.Files) != len(v.Files) || len(d.Prompts) != len(lean.Prompts) || d.Id != lean.Id {
		t.Fatalf("the reader's digest does not change: %+v %v, was %+v", d, err, lean)
	}
	if diffBytes() == 0 {
		t.Fatal("the shared session keeps the diffs while the companion holds it")
	}

	f.m.Close("b1", "v")
	eventually(t, "the companion lets go of the transcript", func() bool {
		refs, full := handles(tr)
		return refs == 1 && full == 0
	})
	if diffBytes() != 0 {
		t.Fatal("the diffs are freed once no companion holds the transcript")
	}
	if d, err := reader.Poll(); err != nil || len(d.Files) != 2 {
		t.Fatalf("the reader goes on: %+v %v", d, err)
	}
}

// A transcript replaced or truncated is read again, once, for everybody.
func TestTruncatedTranscriptIsReadAgainOnceForEveryReader(t *testing.T) {
	t.Parallel()
	f := makeSharedFixture(t)
	first, second := f.reader(), f.reader()
	for _, r := range []*SessionReader{first, second} {
		if d, err := r.Poll(); err != nil || len(d.Prompts) != 2 {
			t.Fatalf("%+v %v", d, err)
		}
	}
	tr := f.transcript()
	oldSize := fileBytes(t, f.path)
	replacement := `{"type":"user","message":{"role":"user","content":"A new session"},"sessionId":"` + sharedTestSession +
		`","timestamp":"2026-10-04T11:00:00.000Z"}` + "\n"
	if err := os.WriteFile(f.path, []byte(replacement), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, r := range []*SessionReader{first, second} {
		d, err := r.Poll()
		if err != nil || len(d.Prompts) != 1 || d.Prompts[0].Text != "A new session" {
			t.Fatalf("the reader reads the new content: %+v %v", d, err)
		}
	}
	if st := tr.readStats(); st.Bytes != oldSize+int64(len(replacement)) {
		t.Fatalf("the new content was read once for both readers: %+v, %d + %d bytes", st, oldSize, len(replacement))
	}
}

// The readers parse into one session, the companion reads it: nothing may race.
func TestTranscriptReadersShareASessionWithoutRacing(t *testing.T) {
	t.Parallel()
	f := makeSharedFixture(t)
	f.openCompanion()
	f.waitView(func(v CompanionView) bool { return v.Status == StatusLive && len(v.Files) == 2 })
	const answers = 150
	last := fmt.Sprintf("answer %d", answers-1)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := os.OpenFile(f.path, os.O_APPEND|os.O_WRONLY, 0)
		if err != nil {
			t.Error(err)
			return
		}
		defer out.Close()
		for i := 0; i < answers; i++ {
			if _, err := out.WriteString(answerLine(fmt.Sprintf("answer %d", i))); err != nil {
				t.Error(err)
				return
			}
		}
	}()
	deadline := time.Now().Add(time.Minute)
	for k := 0; k < 2; k++ {
		r := f.reader()
		wg.Add(1)
		go func() {
			defer wg.Done()
			for time.Now().Before(deadline) {
				if _, err := r.Poll(); err != nil {
					t.Error(err)
					return
				}
				if a, ok := r.LatestAnswer(); ok && strings.HasSuffix(a.Markdown, last) {
					return
				}
				runtime.Gosched()
			}
			t.Error("a reader never saw the last answer")
		}()
	}
	wg.Wait()
	v := f.waitView(func(v CompanionView) bool { return v.Latest != nil && strings.HasSuffix(v.Latest.Markdown, last) })
	tr := f.transcript()
	if st := tr.readStats(); st.Bytes != fileBytes(t, f.path) {
		t.Fatalf("every byte was read once: %+v for %d bytes (view: %+v)", st, fileBytes(t, f.path), v.Status)
	}
}

// A companion that opens on a transcript the checkpoint and Brokk already follow, while it grows, has the session read
// again once for the diffs, swapped in whole: nothing races, and nobody misses a line.
func TestCompanionJoiningALiveTranscriptSwapsInAFullSessionOnce(t *testing.T) {
	t.Parallel()
	f := makeSharedFixture(t)
	const answers = 150
	last := fmt.Sprintf("answer %d", answers-1)
	readers := []*SessionReader{f.reader(), f.reader()}
	for _, r := range readers {
		if _, err := r.Poll(); err != nil {
			t.Fatal(err)
		}
	}
	var wg sync.WaitGroup
	started := make(chan struct{})
	var startOnce sync.Once
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer startOnce.Do(func() { close(started) })
		out, err := os.OpenFile(f.path, os.O_APPEND|os.O_WRONLY, 0)
		if err != nil {
			t.Error(err)
			return
		}
		defer out.Close()
		for i := 0; i < answers; i++ {
			if _, err := out.WriteString(answerLine(fmt.Sprintf("answer %d", i))); err != nil {
				t.Error(err)
				return
			}
			if i == 10 {
				startOnce.Do(func() { close(started) })
			}
		}
	}()
	deadline := time.Now().Add(time.Minute)
	for _, r := range readers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for time.Now().Before(deadline) {
				if _, err := r.Poll(); err != nil {
					t.Error(err)
					return
				}
				if a, ok := r.LatestAnswer(); ok && strings.HasSuffix(a.Markdown, last) {
					return
				}
				runtime.Gosched()
			}
			t.Error("a reader never saw the last answer")
		}()
	}
	<-started
	f.openCompanion()
	wg.Wait()
	f.waitView(func(v CompanionView) bool { return v.Latest != nil && strings.HasSuffix(v.Latest.Markdown, last) })
	if diff, err := f.m.Diff("b1", "/work/demo/hello.go"); err != nil || diff.Diff == "" {
		t.Fatalf("the companion has the diffs: %+v %v", diff, err)
	}
	tr := f.transcript()
	if st := tr.readStats(); st.Opens != 2 || st.Bytes < fileBytes(t, f.path) {
		t.Fatalf("one follower, then the one that read the session again for the diffs: %+v for %d bytes", st, fileBytes(t, f.path))
	}
}

// The last handle closes the transcript, and a transcript nobody follows is not kept.
func TestTranscriptEndsWithItsLastHandle(t *testing.T) {
	t.Parallel()
	f := makeSharedFixture(t)
	a := f.reader()
	b := f.reader()
	tr := f.transcript()
	a.Close()
	a.Close()
	if sharedTranscripts.peek(f.adapter, f.path) != tr {
		t.Fatal("one handle left: the transcript stays")
	}
	b.Close()
	if sharedTranscripts.peek(f.adapter, f.path) != nil {
		t.Fatal("no handle left: the transcript is dropped")
	}
	if _, err := a.Poll(); err == nil {
		t.Fatal("a closed reader does not read")
	}
	again := f.reader()
	if d, err := again.Poll(); err != nil || len(d.Prompts) != 2 {
		t.Fatalf("a transcript followed again is read from its start: %+v %v", d, err)
	}
}

// legacyReader is how a transcript was followed before #2841: a follower and a session of its own for each reader.
type legacyReader struct {
	f       *follower
	s       *Session
	adapter Adapter
	path    string
	full    bool
}

func openLegacyReader(t testing.TB, adapter Adapter, path string, full bool) *legacyReader {
	f, err := openFollower(path)
	if err != nil {
		t.Fatal(err)
	}
	l := &legacyReader{f: f, adapter: adapter, path: path, full: full}
	l.s = newTranscriptSession(adapter, path, full)
	return l
}

func (l *legacyReader) look(chunks int) {
	for i := 0; i < chunks; i++ {
		reset, more, err := l.f.poll(func(line []byte) { parseRecordLine(l.adapter, l.s, line) })
		if err != nil {
			return
		}
		if reset {
			l.s = newTranscriptSession(l.adapter, l.path, l.full)
			continue
		}
		if !more {
			return
		}
	}
}

// lookers is a way to follow transcripts: the companion of each (a look per tick until caught up), the checkpoint of
// each and Brokk's reader of the first.
type lookers interface {
	companion(i int)
	checkpoint(i int)
	brokk()
	stats() ReadStats
	close()
}

type legacyLookers struct {
	companions, checkpoints []*legacyReader
	brokkReader             *legacyReader
}

func openLegacyLookers(t testing.TB, adapter Adapter, paths []string) *legacyLookers {
	l := &legacyLookers{}
	for _, path := range paths {
		l.companions = append(l.companions, openLegacyReader(t, adapter, path, true))
		l.checkpoints = append(l.checkpoints, openLegacyReader(t, adapter, path, false))
	}
	l.brokkReader = openLegacyReader(t, adapter, paths[0], false)
	return l
}

func (l *legacyLookers) companion(i int)  { l.companions[i].look(1 << 20) }
func (l *legacyLookers) checkpoint(i int) { l.checkpoints[i].look(readerMaxChunks) }
func (l *legacyLookers) brokk()           { l.brokkReader.look(readerMaxChunks) }
func (l *legacyLookers) stats() ReadStats {
	var rtn ReadStats
	for _, r := range append(append([]*legacyReader{l.brokkReader}, l.companions...), l.checkpoints...) {
		rtn = rtn.add(r.f.stats)
	}
	return rtn
}
func (l *legacyLookers) close() {
	for _, r := range append(append([]*legacyReader{l.brokkReader}, l.companions...), l.checkpoints...) {
		r.f.close()
	}
}

type sharedLookers struct {
	hub                     *transcriptHub
	adapter                 Adapter
	paths                   []string
	companions, checkpoints []*transcriptHandle
	brokkHandle             *transcriptHandle
}

func openSharedLookers(t testing.TB, adapter Adapter, paths []string) *sharedLookers {
	l := &sharedLookers{hub: makeTranscriptHub(), adapter: adapter, paths: paths}
	acquire := func(path string, full bool) *transcriptHandle {
		h, err := l.hub.acquire(adapter, path, full, false)
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
	for _, path := range paths {
		l.companions = append(l.companions, acquire(path, true))
		l.checkpoints = append(l.checkpoints, acquire(path, false))
	}
	l.brokkHandle = acquire(paths[0], false)
	return l
}

func (l *sharedLookers) companion(i int) {
	for l.companions[i].sync(1).more {
	}
}
func (l *sharedLookers) checkpoint(i int) { l.checkpoints[i].sync(readerMaxChunks) }
func (l *sharedLookers) brokk()           { l.brokkHandle.sync(readerMaxChunks) }
func (l *sharedLookers) stats() ReadStats {
	s := l.hub.stats()
	return s.ReadStats
}
func (l *sharedLookers) close() {
	for _, h := range append(append([]*transcriptHandle{l.brokkHandle}, l.companions...), l.checkpoints...) {
		h.release()
	}
}

// catchUp lets every reader open its transcript and catch up with it: the checkpoint and Brokk read at most eight chunks
// a look, so a big transcript takes them a few.
func catchUp(l lookers, paths []string) {
	for i := range paths {
		l.companion(i)
		for look := 0; look < 4; look++ {
			l.checkpoint(i)
		}
	}
	for look := 0; look < 4; look++ {
		l.brokk()
	}
}

// The ticks of one minute: each second the agents of the first growing transcripts write a bit; the companion of each
// transcript looks four times a second (tickInterval), the checkpoint every five seconds (PollInterval) and Brokk's
// reader once a second.
func runMinute(l lookers, paths []string, growing int, grow func(i int, second int)) {
	for second := 0; second < 60; second++ {
		for i := 0; i < growing; i++ {
			grow(i, second)
		}
		for tick := 0; tick < 4; tick++ {
			for i := range paths {
				l.companion(i)
			}
		}
		if second%5 == 0 {
			for i := range paths {
				l.checkpoint(i)
			}
		}
		l.brokk()
	}
}

// writeBigTranscript writes a transcript of about size bytes: the fixture's records, then answers of 1 KB.
func writeBigTranscript(t testing.TB, path string, size int64) {
	data, err := os.ReadFile(filepath.Join("testdata", "claude-session.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.Write(data); err != nil {
		t.Fatal(err)
	}
	block := strings.Repeat(answerLine(strings.Repeat("y", 1000)), 64)
	for written := int64(len(data)); written < size; written += int64(len(block)) {
		if _, err := f.WriteString(block); err != nil {
			t.Fatal(err)
		}
	}
}

// The numbers of #2841 from a test, no app: bytes the readers asked of the file system over one minute of five growing
// transcripts (2 KB a second each) and a big one, followed by a companion and the checkpoint each, and Brokk's reader on
// the first. Before, each reader had its follower and its session; now one pair per transcript.
func TestSharedTranscriptsReadLessThanSeparateReaders(t *testing.T) {
	t.Parallel()
	const growing = 5
	run := func(open func(t testing.TB, adapter Adapter, paths []string) lookers) ReadStats {
		root := t.TempDir()
		adapter := MakeClaudeAdapter([]string{root})
		var paths []string
		for i := 0; i < growing; i++ {
			path := filepath.Join(root, "-work-demo", fmt.Sprintf("%08d-2222-3333-4444-555555555555.jsonl", i))
			copyFixture(t, "claude-session.jsonl", path)
			paths = append(paths, path)
		}
		big := filepath.Join(root, "-work-demo", "99999999-2222-3333-4444-555555555555.jsonl")
		writeBigTranscript(t, big, 4*1024*1024)
		paths = append(paths, big)
		l := open(t, adapter, paths)
		defer l.close()
		catchUp(l, paths)
		start := l.stats()
		line := answerLine(strings.Repeat("z", 2000))
		runMinute(l, paths, growing, func(i int, second int) { appendFile(t, paths[i], line) })
		end := l.stats()
		return ReadStats{Stats: end.Stats - start.Stats, Reads: end.Reads - start.Reads, Bytes: end.Bytes - start.Bytes, Opens: end.Opens - start.Opens}
	}
	before := run(func(t testing.TB, adapter Adapter, paths []string) lookers {
		return openLegacyLookers(t, adapter, paths)
	})
	after := run(func(t testing.TB, adapter Adapter, paths []string) lookers {
		return openSharedLookers(t, adapter, paths)
	})
	t.Logf("one minute, bytes read: %d before, %d after; reads: %d before, %d after; stats: %d before, %d after",
		before.Bytes, after.Bytes, before.Reads, after.Reads, before.Stats, after.Stats)
	line := int64(len(answerLine(strings.Repeat("z", 2000))))
	grown := growing * 60 * line
	if after.Bytes != grown {
		t.Fatalf("the shared readers read what was appended, once: %d bytes, %d appended", after.Bytes, grown)
	}
	// Each growing transcript has a companion (looking after every append) and a checkpoint (looking at the seconds 0,
	// 5 ... 55, so it has read those of the seconds 0 to 55), and the first has Brokk's reader too (every second).
	if want := (growing*60 + growing*56 + 60) * line; before.Bytes != want {
		t.Fatalf("separate readers read every byte again: %d bytes before, %d expected", before.Bytes, want)
	}
	if after.Opens != 0 {
		t.Fatalf("no transcript is opened again: %+v", after)
	}
}

func scenarioMemory() (mallocs uint64, bytes uint64) {
	var ms runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&ms)
	return ms.Mallocs, ms.TotalAlloc
}

// BenchmarkTranscriptReaders measures the same minute with a transcript of 100 MB among them (the window a follower reads
// of it is its last 32 MB): bytes read and allocations of one minute, before and after sharing. Run it alone, it writes
// 100 MB: go test -run xxx -bench TranscriptReaders -benchtime 1x ./pkg/molten/companion/
func BenchmarkTranscriptReaders(b *testing.B) {
	root := b.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	var paths []string
	const growing = 5
	for i := 0; i < growing; i++ {
		path := filepath.Join(root, "-work-demo", fmt.Sprintf("%08d-2222-3333-4444-555555555555.jsonl", i))
		writeBigTranscript(b, path, 64*1024)
		paths = append(paths, path)
	}
	big := filepath.Join(root, "-work-demo", "99999999-2222-3333-4444-555555555555.jsonl")
	writeBigTranscript(b, big, 100*1024*1024)
	paths = append(paths, big)
	line := answerLine(strings.Repeat("z", 2000))
	scenario := func(b *testing.B, open func(t testing.TB, adapter Adapter, paths []string) lookers) {
		for n := 0; n < b.N; n++ {
			b.StopTimer()
			mallocs0, bytes0 := scenarioMemory()
			l := open(b, adapter, paths)
			catchUp(l, paths)
			setup := l.stats()
			mallocs1, bytes1 := scenarioMemory()
			b.StartTimer()
			runMinute(l, paths, growing, func(i int, second int) { appendFile(b, paths[i], line) })
			b.StopTimer()
			end := l.stats()
			mallocs2, bytes2 := scenarioMemory()
			l.close()
			b.ReportMetric(float64(setup.Bytes), "open-bytes-read")
			b.ReportMetric(float64(mallocs1-mallocs0), "open-allocs")
			b.ReportMetric(float64(bytes1-bytes0), "open-alloc-bytes")
			b.ReportMetric(float64(end.Bytes-setup.Bytes), "minute-bytes-read")
			b.ReportMetric(float64(end.Reads-setup.Reads), "minute-reads")
			b.ReportMetric(float64(end.Stats-setup.Stats), "minute-stats")
			b.ReportMetric(float64(mallocs2-mallocs1), "minute-allocs")
			b.ReportMetric(float64(bytes2-bytes1), "minute-alloc-bytes")
			b.StartTimer()
		}
	}
	b.Run("separate-readers", func(b *testing.B) {
		scenario(b, func(t testing.TB, adapter Adapter, paths []string) lookers {
			return openLegacyLookers(t, adapter, paths)
		})
	})
	b.Run("shared-reader", func(b *testing.B) {
		scenario(b, func(t testing.TB, adapter Adapter, paths []string) lookers {
			return openSharedLookers(t, adapter, paths)
		})
	})
}

// BenchmarkUnchangedLook is what a look costs when nothing was appended: one stat.
func BenchmarkUnchangedLook(b *testing.B) {
	root := b.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	path := filepath.Join(root, "-work-demo", sharedTestSession+".jsonl")
	copyFixture(b, "claude-session.jsonl", path)
	hub := makeTranscriptHub()
	h, err := hub.acquire(adapter, path, false, false)
	if err != nil {
		b.Fatal(err)
	}
	defer h.release()
	h.sync(readerMaxChunks)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		h.sync(readerMaxChunks)
	}
}
