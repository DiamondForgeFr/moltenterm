// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func runningGold(f *cicdFixture) {
	f.setPipeline(goldPipeline())
	f.setRuns(
		RunRecord{Id: "build-now", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", Title: "Build gold", State: RunStateRunning, StartedAt: cicdMs(-3 * time.Minute),
			Phases: []string{"compile"}, PhaseAt: []int64{cicdMs(-3 * time.Minute)}},
		RunRecord{Id: "build-old", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", Title: "Build gold", State: RunStateSuccess, StartedAt: cicdMs(-4 * time.Hour), FinishedAt: cicdMs(-4*time.Hour + 10*time.Minute)},
	)
}

// The share of the usual time a run has gone through moves with the clock: it is not what makes an answer news, and a
// panel computes it again from the run's start and its usual time.
func TestCicdProgressAloneIsNotNews(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	runningGold(f)

	before := f.c.build(f.dir)
	f.setNow(cicdAt(30 * time.Second))
	after := f.c.build(f.dir)
	pb, pa := before.Lasts["build:gold"].Progress, after.Lasts["build:gold"].Progress
	if pb <= 0 || pa <= pb {
		t.Fatalf("the share of the usual time grows with the clock: %v then %v", pb, pa)
	}
	if cicdSumOf(before) != cicdSumOf(after) {
		t.Fatalf("a progress that only moved with the clock makes the answer news")
	}

	f.ask()
	waitCicdIdle(t, f.c)
	published := f.publishedCount()
	f.setNow(cicdAt(time.Minute))
	f.ask()
	f.c.Changed(f.dir)
	waitCicdIdle(t, f.c)
	if f.publishedCount() != published {
		t.Fatalf("a minute later, with nothing changed, nothing is published: %d, was %d", f.publishedCount(), published)
	}
	if last := f.ask().Lasts["build:gold"]; last.UsualMs != 10*60*1000 || last.StartedAt != cicdMs(-3*time.Minute) {
		t.Fatalf("what a panel needs to compute it: %+v", last)
	}
}

// The local records change as often as every 700 ms while a build runs: the answer is built once for the changes of the
// next 250 ms.
func TestCicdChangesAreBuiltOnceForTheNext250ms(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	runningGold(f)
	var builds atomic.Int32
	reading := f.c.sources.runs
	f.c.sources.runs = func(dir string) []RunRecord {
		builds.Add(1)
		return reading(dir)
	}
	waiting := make(chan time.Time)
	var lock sync.Mutex
	var asked []time.Duration
	f.c.debounce = func(d time.Duration) <-chan time.Time {
		lock.Lock()
		defer lock.Unlock()
		asked = append(asked, d)
		return waiting
	}
	askedCount := func() int {
		lock.Lock()
		defer lock.Unlock()
		return len(asked)
	}

	f.ask()
	waitCicdIdle(t, f.c)
	first := builds.Load()
	for i := 0; i < 5; i++ {
		f.c.Changed(f.dir)
	}
	waitUntil(t, "the change to wait", func() bool { return askedCount() == 1 })
	lock.Lock()
	wait := asked[0]
	lock.Unlock()
	if wait != 250*time.Millisecond || builds.Load() != first {
		t.Fatalf("five changes wait together, 250 ms, and build nothing meanwhile: %v, %d builds after %d", wait, builds.Load(), first)
	}
	waiting <- time.Time{}
	waitCicdIdle(t, f.c)
	if builds.Load() != first+1 {
		t.Fatalf("one build for the five: %d, was %d", builds.Load(), first)
	}

	f.c.Changed(f.dir)
	waitUntil(t, "the next change to wait", func() bool { return askedCount() == 2 })
	waiting <- time.Time{}
	waitCicdIdle(t, f.c)
	if builds.Load() != first+2 {
		t.Fatalf("the next change is built in its turn: %d", builds.Load())
	}
}

// A pull request's run with no pull request of the project is a fork's: the number its branch names is not one of this
// project's tickets. A push on the same branch, or a pull request of the project, may still name it.
func TestCicdAForksPullRequestRunNamesNoTicket(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	runs := []cicdGhRun{
		ghRunAt(1, "CI", "pull_request", "fix/1300-fork", "in_progress", "", cicdAt(-time.Minute), 0),
		ghRunAt(2, "CI", "push", "fix/1300-fork", "in_progress", "", cicdAt(-2*time.Minute), 0),
		ghRunAt(3, "CI", "pull_request", "fix/1500-own", "in_progress", "", cicdAt(-3*time.Minute), 0),
		ghRunAt(4, "CI", "pull_request_target", "fix/1301-other", "in_progress", "", cicdAt(-4*time.Minute), 0),
	}
	f.gh.set(runs, nil)
	f.setSnapshot(runs, `[
	 {"number":1300,"title":"Fork work","headRefName":"fix/1300-fork","isCrossRepository":true,"url":"https://github.com/o/r/pull/1300"},
	 {"number":1550,"title":"Our work","headRefName":"fix/1500-own","isCrossRepository":false,"url":"https://github.com/o/r/pull/1550"}]`)
	answer := f.ask()
	byId := func(id string) CicdRun {
		run, ok := runById(answer.Runs, id)
		if !ok {
			t.Fatalf("%s is not listed: %v", id, runIds(answer.Runs))
		}
		return run
	}
	if fork := byId("gh:1:1"); fork.Ticket != 0 || fork.Pr != nil {
		t.Fatalf("a fork's pull request names no ticket and is no pull request of the project: %+v", fork)
	}
	if other := byId("gh:4:1"); other.Ticket != 0 {
		t.Fatalf("pull_request_target is a pull request's event too: %+v", other)
	}
	if push := byId("gh:2:1"); push.Ticket != 1300 {
		t.Fatalf("a push on the branch names its ticket: %+v", push)
	}
	if own := byId("gh:3:1"); own.Ticket != 1500 || own.Pr == nil || own.Pr.Number != 1550 {
		t.Fatalf("the project's pull request with no linked issue falls back on its branch's number: %+v", own)
	}
}
