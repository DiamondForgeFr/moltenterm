// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

type logFixture struct {
	r   *Runs
	rec RunRecord
	at  int64
}

func makeLogFixture(t *testing.T) *logFixture {
	t.Helper()
	f := &logFixture{r: MakeRuns(t.TempDir(), nil, nil), at: 1000}
	f.r.now = func() time.Time { return time.UnixMilli(f.at) }
	f.rec = RunRecord{Id: "log", Dir: t.TempDir(), State: RunStateRunning, Phases: []string{}}
	if err := os.MkdirAll(filepath.Dir(f.path()), 0700); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *logFixture) path() string {
	return f.r.logFile(f.rec.storageProject(), f.rec.Id)
}

func (f *logFixture) append(t *testing.T, text string) {
	t.Helper()
	file, err := os.OpenFile(f.path(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.WriteString(text); err != nil {
		t.Fatal(err)
	}
}

// read updates the record and returns whether it changed and how many log bytes the update read.
func (f *logFixture) read() (bool, int64) {
	before := logBytesRead(f.r)
	changed := f.r.readOutput(&f.rec)
	return changed, logBytesRead(f.r) - before
}

func (f *logFixture) cursor() *runLogCursor {
	cursor, ok := f.r.logCursors.Load(f.rec.Id)
	if !ok {
		return nil
	}
	return cursor.(*runLogCursor)
}

func expectPhases(t *testing.T, rec RunRecord, want ...string) {
	t.Helper()
	if want == nil {
		want = []string{}
	}
	if !slices.Equal(rec.Phases, want) || len(rec.PhaseAt) != len(want) {
		t.Fatalf("phases %q at %v, want %q", rec.Phases, rec.PhaseAt, want)
	}
}

func TestRunLogReadsOnlyWhatWasAppended(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	first := strings.Repeat("compiling\n", 100) + "▶ phase: compile\n"
	f.append(t, first)
	changed, read := f.read()
	if !changed || read != f.rec.LogSize || f.rec.LogSize != int64(len(first)) {
		t.Fatalf("first read: changed %v, read %d, size %d", changed, read, f.rec.LogSize)
	}
	expectPhases(t, f.rec, "compile")
	for i := 0; i < 3; i++ {
		if changed, read := f.read(); changed || read != 0 {
			t.Fatalf("an update with no new output read %d bytes (changed %v)", read, changed)
		}
	}
	f.append(t, "linking\n")
	if changed, read := f.read(); !changed || read != 8 || f.rec.LogSize != int64(len(first))+8 {
		t.Fatalf("append: changed %v, read %d, size %d", changed, read, f.rec.LogSize)
	}
	expectPhases(t, f.rec, "compile")
}

func TestRunLogPhaseSplitAcrossWrites(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	marker := "▶ phase: compile\n"
	// Cut inside the three bytes of ▶, then inside the name.
	f.append(t, marker[:1])
	f.read()
	expectPhases(t, f.rec)
	f.append(t, marker[1:10])
	f.read()
	expectPhases(t, f.rec)
	f.append(t, marker[10:]+"output\n▶ phase: pack")
	f.read()
	expectPhases(t, f.rec, "compile", "pack")
	seen := f.rec.PhaseAt[1]
	f.at += 5000
	f.append(t, "age\n")
	if changed, _ := f.read(); !changed {
		t.Fatal("the completed name did not change the record")
	}
	expectPhases(t, f.rec, "compile", "package")
	if f.rec.PhaseAt[1] != seen {
		t.Fatalf("the phase's time moved when its line completed: %d, then %d", seen, f.rec.PhaseAt[1])
	}
	f.append(t, "▶ phase: notarize\r\n  ▶ phase:   sign  \nnot ▶ phase: a marker\n")
	f.read()
	expectPhases(t, f.rec, "compile", "package", "notarize", "sign")
}

func TestRunLogLastLineWithoutNewline(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	f.append(t, "▶ phase: build\nbuilding\n▶ phase: done")
	f.read()
	expectPhases(t, f.rec, "build", "done")
	f.append(t, " and more")
	f.read()
	expectPhases(t, f.rec, "build", "done and more")
	f.append(t, " text\n")
	f.read()
	expectPhases(t, f.rec, "build", "done and more text")
}

func TestRunLogTruncatedReadsFromTheStart(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	f.append(t, "▶ phase: a\n▶ phase: b\nsome output of the first build\n")
	f.read()
	expectPhases(t, f.rec, "a", "b")
	short := "▶ phase: c\n"
	if err := os.WriteFile(f.path(), []byte(short), 0600); err != nil {
		t.Fatal(err)
	}
	changed, read := f.read()
	if !changed || read != int64(len(short)) || f.rec.LogSize != int64(len(short)) {
		t.Fatalf("truncated: changed %v, read %d, size %d", changed, read, f.rec.LogSize)
	}
	expectPhases(t, f.rec, "c")
}

func TestRunLogReplacedReadsFromTheStart(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	f.append(t, "▶ phase: old\n")
	f.read()
	next := f.path() + ".next"
	text := "▶ phase: new\n▶ phase: newer\nlonger than the first log\n"
	if err := os.WriteFile(next, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(next, f.path()); err != nil {
		t.Fatal(err)
	}
	if _, read := f.read(); read != int64(len(text)) {
		t.Fatalf("replaced log: read %d of %d bytes", read, len(text))
	}
	expectPhases(t, f.rec, "new", "newer")
}

func TestRunLogMissingIsEmptyAndRecovers(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	f.append(t, "▶ phase: a\n")
	f.read()
	if err := os.Remove(f.path()); err != nil {
		t.Fatal(err)
	}
	f.read()
	if f.rec.LogSize != 0 || f.rec.State != RunStateRunning {
		t.Fatalf("missing log: %+v", f.rec)
	}
	expectPhases(t, f.rec)
	f.append(t, "▶ phase: b\n")
	f.read()
	expectPhases(t, f.rec, "b")
}

// A cursor starts empty after a restart: it reads the log once, finds the phases the record already holds, then
// reads only what is appended.
func TestRunLogRestartReadsOnceAndKeepsThePhases(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	f.append(t, "▶ phase: a\nout\n▶ phase: b\n")
	f.read()
	at := slices.Clone(f.rec.PhaseAt)
	f.at += 60000
	restarted := MakeRuns(f.r.baseDir, nil, nil)
	restarted.now = f.r.now
	f.r = restarted
	changed, read := f.read()
	if changed || read != f.rec.LogSize {
		t.Fatalf("restart: changed %v, read %d of %d", changed, read, f.rec.LogSize)
	}
	if !slices.Equal(f.rec.PhaseAt, at) {
		t.Fatalf("restart moved the phases' times: %v, then %v", at, f.rec.PhaseAt)
	}
	if _, read := f.read(); read != 0 {
		t.Fatalf("after the restart read, an idle update read %d bytes", read)
	}
}

func TestRunLogCarryIsBounded(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	long := strings.Repeat("x", 3*maxLogCarry)
	for i := 0; i < 3; i++ {
		f.append(t, long)
		f.read()
		if c := f.cursor(); len(c.carry) > maxLogCarry || cap(c.carry) > 2*maxLogCarry {
			t.Fatalf("the cursor holds %d bytes (cap %d) of an unfinished line", len(c.carry), cap(c.carry))
		}
	}
	f.append(t, " ▶ phase: inside the long line\n▶ phase: after\n")
	f.read()
	expectPhases(t, f.rec, "after")
	if c := f.cursor(); c.skipping || len(c.carry) != 0 {
		t.Fatalf("after the newline: skipping %v, carry %d", c.skipping, len(c.carry))
	}
	// A line longer than the bound inside one read is no phase either, and a line just under it is.
	f.append(t, "▶ phase: "+strings.Repeat("y", maxLogCarry)+"\n▶ phase: "+strings.Repeat("z", 100)+"\n")
	f.read()
	expectPhases(t, f.rec, "after", strings.Repeat("z", 100))
}

// The marker straddles the read chunk on the first read of a large log.
func TestRunLogMarkerAcrossReadChunks(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	marker := "▶ phase: middle\n"
	filler := strings.Repeat("a", logReadChunk-5-1) + "\n"
	f.append(t, filler+marker+strings.Repeat("b\n", logReadChunk))
	f.read()
	expectPhases(t, f.rec, "middle")
}

var wholeLogPhaseRegex = regexp.MustCompile(`(?m)^\s*▶ phase:\s*(.+?)\s*$`)

// The cursor finds the phases the whole-log scan it replaces found, however the output is cut into writes and
// updates.
func TestRunLogMatchesTheWholeLogScan(t *testing.T) {
	t.Parallel()
	pieces := []string{"compiling a file\n", "▶ phase: compile\n", "  ▶ phase:  test it  \r\n", "warning: ▶ phase: no\n",
		"▶ phase: été\n", "\n", "▶ phase:x\n", strings.Repeat("o", 300) + "\n"}
	rng := rand.New(rand.NewSource(819))
	for round := 0; round < 40; round++ {
		f := makeLogFixture(t)
		var text strings.Builder
		for i := 0; i < 60; i++ {
			text.WriteString(pieces[rng.Intn(len(pieces))])
		}
		log := text.String()
		for at := 0; at < len(log); {
			next := min(len(log), at+1+rng.Intn(200))
			f.append(t, log[at:next])
			at = next
			if rng.Intn(3) == 0 {
				f.read()
			}
		}
		f.read()
		want := []string{}
		for _, m := range wholeLogPhaseRegex.FindAllStringSubmatch(log, -1) {
			want = append(want, m[1])
		}
		if !slices.Equal(f.rec.Phases, want) {
			t.Fatalf("round %d: cursor %q, whole-log scan %q", round, f.rec.Phases, want)
		}
	}
}

// The watcher, List and a build's updates share one cursor: each sees every phase once, whoever read the bytes.
func TestRunLogConcurrentReadersShareTheCursor(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	want := []string{}
	var wg sync.WaitGroup
	stop := make(chan struct{})
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := f.rec
			for {
				select {
				case <-stop:
					return
				default:
				}
				f.r.readOutput(&rec)
				if len(rec.Phases) != len(rec.PhaseAt) {
					t.Errorf("phases %q at %v", rec.Phases, rec.PhaseAt)
					return
				}
			}
		}()
	}
	for i := 0; i < 200; i++ {
		name := fmt.Sprintf("p%d", i)
		f.append(t, "▶ phase: "+name+"\noutput\n")
		want = append(want, name)
	}
	close(stop)
	wg.Wait()
	_, read := f.read()
	expectPhases(t, f.rec, want...)
	if total := logBytesRead(f.r); total != f.rec.LogSize {
		t.Fatalf("the readers read %d bytes of a %d-byte log, %d in the last update", total, f.rec.LogSize, read)
	}
}

func TestRunLogCursorDroppedWhenTheRunEnds(t *testing.T) {
	t.Parallel()
	f := makeLogFixture(t)
	f.append(t, "▶ phase: a\n")
	f.read()
	if f.cursor() == nil {
		t.Fatal("no cursor while the run goes on")
	}
	f.r.complete(&f.rec, 0)
	if f.cursor() != nil {
		t.Fatal("a finished run kept its cursor")
	}
	lost := makeLogFixture(t)
	lost.append(t, "▶ phase: a\n")
	lost.r.update(&lost.rec)
	if lost.rec.State != RunStateLost || lost.cursor() != nil {
		t.Fatalf("a lost run kept its cursor: %+v", lost.rec)
	}
}
