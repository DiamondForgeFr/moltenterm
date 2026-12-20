// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// The open release line in the snapshot (FR-REL-010): the collector reads it for every window, keeps the answer while the
// branches it was read from have not moved, and costs a project with no line one local git read. The projects are the
// release line builds': a bare origin and a checkout in the test's temporary folder, no GitHub.

type lineCalls struct {
	listRcRefs atomic.Int32
	lsRemote   atomic.Int32
}

func (c *lineCalls) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	if name == "git" && len(args) > 0 {
		switch {
		case args[0] == "for-each-ref" && strings.Contains(strings.Join(args, " "), "refs/remotes/origin/rc-"):
			c.listRcRefs.Add(1)
		case args[0] == "ls-remote" && strings.Contains(strings.Join(args, " "), "refs/molten/freeze/"):
			c.lsRemote.Add(1)
		}
	}
	return withoutGh(ctx, dir, name, args...)
}

type lineCollector struct {
	*Collector
	calls  *lineCalls
	start  time.Time
	offset atomic.Int64
}

func makeLineCollector(t *testing.T) *lineCollector {
	t.Helper()
	lc := &lineCollector{calls: &lineCalls{}, start: time.Now()}
	lc.Collector = testCollector(t, t.TempDir(), lc.calls.run, nil)
	lc.now = func() time.Time { return lc.start.Add(time.Duration(lc.offset.Load()) * time.Second) }
	return lc
}

// read makes the collector read the project again and waits for it.
func (lc *lineCollector) read(t *testing.T, dir string) Snapshot {
	t.Helper()
	lc.Invalidate(dir)
	if _, err := lc.Get(dir, time.Hour, false); err != nil {
		t.Fatal(err)
	}
	waitRefreshesIdle(t, lc.Collector)
	snap, err := lc.Get(dir, time.Hour, false)
	if err != nil {
		t.Fatal(err)
	}
	waitRefreshesIdle(t, lc.Collector)
	return snap
}

func TestCollectorHandsTheOpenReleaseLineToTheSnapshot(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	cut, head := l.openLine(t)
	lc := makeLineCollector(t)

	snap := lc.read(t, l.dir)
	line := snap.Line
	if line == nil {
		t.Fatalf("no line in the snapshot: %+v", snap)
	}
	if line.Name != "rc-1.2.0" || line.Version != "1.2.0" || line.Trunk != "develop" || line.Cut != cut || line.Commit != head {
		t.Fatalf("the line read: %+v, want rc-1.2.0 cut at %s, at %s", line, cut, head)
	}
	if len(line.Fixes) != 1 || line.Fixes[0].Ticket != 31 || line.Fixes[0].Sha != head {
		t.Fatalf("the fix the line took since the freeze: %+v", line.Fixes)
	}
}

func TestCollectorKeepsTheLineItReadWhileTheBranchesHaveNotMoved(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.openLine(t)
	lc := makeLineCollector(t)

	lc.read(t, l.dir)
	first := lc.calls.lsRemote.Load()
	if first == 0 {
		t.Fatalf("the first read asked origin for the freezes")
	}
	again := lc.read(t, l.dir)
	if again.Line == nil || lc.calls.lsRemote.Load() != first {
		t.Fatalf("a refresh that finds the same refs a moment later keeps the answer: %d reads of origin, was %d", lc.calls.lsRemote.Load(), first)
	}
	lc.offset.Add(int64(lineReadEvery/time.Second) + 5)
	lc.read(t, l.dir)
	if lc.calls.lsRemote.Load() == first {
		t.Fatalf("a carry pull request changes on GitHub without moving a ref: the line is read again after %s", lineReadEvery)
	}
}

func TestCollectorReadsTheLineAgainWhenTheLineMoved(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.openLine(t)
	lc := makeLineCollector(t)
	lc.read(t, l.dir)

	head := l.commitOn(t, "rc-1.2.0", "second.txt", "fix(#33): another fix")
	snap := lc.read(t, l.dir)
	if snap.Line == nil || snap.Line.Commit != head || len(snap.Line.Fixes) != 2 {
		t.Fatalf("the line moved to %s and took a second fix: %+v", head, snap.Line)
	}
}

func TestCollectorDropsTheLineOnceItsBranchIsGone(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.openLine(t)
	lc := makeLineCollector(t)
	if lc.read(t, l.dir).Line == nil {
		t.Fatal("the line is open")
	}

	gitIn(t, l.origin, "update-ref", "-d", "refs/molten/freeze/1.2.0")
	gitIn(t, l.origin, "update-ref", "-d", "refs/heads/rc-1.2.0")
	gitIn(t, l.dir, "fetch", "-q", "--prune", "origin")
	if line := lc.read(t, l.dir).Line; line != nil {
		t.Fatalf("the line was abandoned: %+v", line)
	}
}

func TestCollectorKeepsAnAnswerOfNoLineForALeftoverRcBranch(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	// An rc branch with no record of a freeze: a branch someone made by hand, which is no line.
	l.cutBranchWithoutFreezeRecord(t)
	lc := makeLineCollector(t)

	if line := lc.read(t, l.dir).Line; line != nil {
		t.Fatalf("an rc branch with no freeze record is no line: %+v", line)
	}
	first := lc.calls.lsRemote.Load()
	if first == 0 {
		t.Fatalf("the first read asked origin for the freezes")
	}
	for i := 0; i < 3; i++ {
		if line := lc.read(t, l.dir).Line; line != nil {
			t.Fatalf("still no line: %+v", line)
		}
	}
	if got := lc.calls.lsRemote.Load(); got != first {
		t.Fatalf("refreshes that find the same refs keep the answer of no line: %d reads of origin, was %d", got, first)
	}
	lc.offset.Add(int64(lineReadEvery/time.Second) + 5)
	lc.read(t, l.dir)
	if lc.calls.lsRemote.Load() == first {
		t.Fatalf("the answer of no line is read again after %s", lineReadEvery)
	}
}

func TestCollectorReadsTheLineAgainAfterACarryFromThePanel(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	l.openLine(t)
	lc := makeLineCollector(t)
	lc.read(t, l.dir)
	first := lc.calls.lsRemote.Load()

	// The carry pull request moves no ref the memo is keyed on: the offers of the line are read again all the same.
	lc.ForgetLine(l.dir)
	if line := lc.read(t, l.dir).Line; line == nil {
		t.Fatalf("the line is still open")
	}
	if lc.calls.lsRemote.Load() == first {
		t.Fatalf("a carry from the panel makes the line be read again at once, not after %s", lineReadEvery)
	}
}

func TestCollectorCostsAProjectWithNoLineOneLocalRead(t *testing.T) {
	t.Parallel()
	l := makeLineBuild(t)
	lc := makeLineCollector(t)

	snap := lc.read(t, l.dir)
	if snap.Line != nil {
		t.Fatalf("no rc branch, no line: %+v", snap.Line)
	}
	if lc.calls.listRcRefs.Load() == 0 {
		t.Fatalf("the project's refs were not looked at for a line")
	}
	if got := lc.calls.lsRemote.Load(); got != 0 {
		t.Fatalf("a project that holds no rc branch never asks origin for freezes: %d reads", got)
	}
}
