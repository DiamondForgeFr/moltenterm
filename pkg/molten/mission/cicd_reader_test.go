// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func activeRun(id int64) cicdGhRun {
	return ghRunAt(id, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
}

func (f *cicdFixture) ask() CicdLive {
	f.t.Helper()
	answer, err := f.c.Get(CicdLiveRequest{Dir: f.dir})
	if err != nil {
		f.t.Fatal(err)
	}
	return answer
}

func (f *cicdFixture) ghState() string {
	state := ""
	f.withState(func(p *cicdProject) { state = p.ghState })
	return state
}

// After five failed reads the reader gives up, and an ask of a panel (every 15 s) does not start it again: it reads again
// only when its back-off ends, each wait twice the one before, and a read that works starts it over.
func TestCicdReaderBacksOffAndAnAskAfterTheGiveUpReadsNothing(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := activeRun(1001)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.gh.setErr(errors.New("HTTP 502"))

	f.ask()
	for i := 0; i < cicdReadFailuresMax-1; i++ {
		waitUntil(t, "the reader to wait", func() bool { return f.waitCount() == i+1 })
		f.tick()
	}
	waitCicdIdle(t, f.c)
	want := []time.Duration{20 * time.Second, 40 * time.Second, 80 * time.Second, 160 * time.Second}
	if waits := f.waited(); fmt.Sprint(waits) != fmt.Sprint(want) {
		t.Fatalf("each wait is twice the one before: %v, want %v", waits, want)
	}
	if f.gh.callCount() != cicdReadFailuresMax || f.retryIn() != 320*time.Second {
		t.Fatalf("five reads, then 320 s of rest: %d calls, %v", f.gh.callCount(), f.retryIn())
	}

	for i := 0; i < 3; i++ {
		f.ask()
	}
	f.setNow(cicdAt(319 * time.Second))
	f.ask()
	waitCicdIdle(t, f.c)
	if f.gh.callCount() != cicdReadFailuresMax {
		t.Fatalf("asking again after the give-up calls gh: %d calls", f.gh.callCount())
	}

	f.setNow(cicdAt(321 * time.Second))
	f.ask()
	waitCicdIdle(t, f.c)
	if f.gh.callCount() != cicdReadFailuresMax+1 || f.retryIn() != cicdBackoffMax {
		t.Fatalf("one read once the rest is over, and a longer rest, capped: %d calls, %v", f.gh.callCount(), f.retryIn())
	}

	f.gh.setErr(nil)
	f.setNow(cicdAt(321*time.Second + cicdBackoffMax + time.Second))
	f.ask()
	waitUntil(t, "a read that works", func() bool {
		worked := false
		f.withState(func(p *cicdProject) { worked = p.failures == 0 && p.retryAt.IsZero() && p.readError == "" })
		return worked
	})
}

func TestCicdReaderWaitsOutAGithubRateLimit(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		message string
		reset   time.Duration
		want    time.Duration
	}{
		{"Retry-After", "HTTP 403: API rate limit exceeded for user (Retry-After: 120)", 0, 120 * time.Second},
		{"a time to try again", "HTTP 403: You have exceeded a secondary rate limit. Please try again in 3 minutes.", 0, 3 * time.Minute},
		{"the reset time GitHub names", "HTTP 403: API rate limit exceeded for user", 90 * time.Second, 90 * time.Second},
		{"nothing said", "HTTP 429", 0, cicdRateLimitPause},
		{"a limit longer than the maximum", "HTTP 403: API rate limit exceeded (Retry-After: 99999)", 0, cicdRateLimitMax},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			f := makeCicdFixture(t)
			running := activeRun(1101)
			f.gh.set([]cicdGhRun{running}, nil)
			f.setSnapshot([]cicdGhRun{running}, "")
			if c.reset > 0 {
				f.gh.setRateReset(cicdAt(c.reset).Unix())
			}
			f.gh.setErr(errors.New(c.message))
			f.ask()
			waitUntil(t, "the reader to wait", func() bool { return f.waitCount() == 1 })
			if waits := f.waited(); waits[0] != c.want || f.retryIn() != c.want {
				t.Fatalf("the reader waits for what GitHub says: %v, rest %v, want %v", waits, f.retryIn(), c.want)
			}
			if limited := strings.Contains(strings.Join(f.gh.callsCopy(), "\n"), "api rate_limit"); limited != (c.reset > 0 || c.want == cicdRateLimitPause) {
				t.Fatalf("the reset time is asked for only when the message names none: %v", f.gh.callsCopy())
			}
			f.c.Stop()
			waitCicdIdle(t, f.c)
			loop, _ := f.c.claimReads(f.dir)
			if loop {
				t.Fatalf("a panel's ask starts the reader during the pause")
			}
			f.setNow(cicdAt(c.want + time.Second))
			f.ask()
			waitCicdIdle(t, f.c)
			lists := 0
			for _, call := range f.gh.callsCopy() {
				if strings.HasPrefix(call, "run list") {
					lists++
				}
			}
			if lists != 2 {
				t.Fatalf("it reads again when the pause is over: %d reads of the runs", lists)
			}
		})
	}
}

// What the reader found of gh (signed out, missing) stands until the collector reads GitHub after it: the snapshot it
// already knew does not say ok again, and a newer one that says ok clears the old failure's message.
func TestCicdReaderFindingGhSignedOutIsNotUndoneByAnOlderSnapshot(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := activeRun(1201)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.gh.setErr(errors.New("To get started with GitHub CLI, please run:  gh auth login"))

	f.ask()
	waitCicdIdle(t, f.c)
	if f.ghState() != GithubStateLoggedOut || f.gh.callCount() != 1 {
		t.Fatalf("the reader found gh signed out: %q, %d calls", f.ghState(), f.gh.callCount())
	}
	answer := f.ask()
	waitCicdIdle(t, f.c)
	if answer.GithubState != GithubStateLoggedOut || !strings.Contains(answer.GithubMessage, "gh auth login") || f.gh.callCount() != 1 {
		t.Fatalf("the snapshot it already knew does not undo it: %+v, %d calls", answer, f.gh.callCount())
	}

	f.setSnapshot([]cicdGhRun{running}, "")
	f.setSnapshotAt(cicdMs(time.Minute))
	answer = f.ask()
	waitCicdIdle(t, f.c)
	if answer.GithubState != GithubStateOk || answer.GithubMessage != "" {
		t.Fatalf("the collector read GitHub after the reader: it is signed in, the old message goes: %+v", answer)
	}
	if f.gh.callCount() != 1 {
		t.Fatalf("the back-off still holds: %d calls", f.gh.callCount())
	}
	f.setNow(cicdAt(cicdGithubEvery + time.Second))
	f.ask()
	waitCicdIdle(t, f.c)
	if f.gh.callCount() != 2 {
		t.Fatalf("it reads again when the back-off ends: %d calls", f.gh.callCount())
	}
}

func busyGh(t *testing.T, f *cicdFakeGh) (cicdRead, cicdGh) {
	t.Helper()
	known := map[int64]bool{}
	for i := 0; i < 12; i++ {
		known[int64(4000+i)] = true
	}
	return cicdRead{jobs: map[string]cicdJobsEntry{}, usual: map[string]cicdUsualEntry{}, known: known, tried: map[string]time.Time{}, now: cicdBase},
		cicdGh{run: f.runner(), repoRef: "o/r", dir: "/p"}
}

func viewsOf(g *cicdFakeGh, from int64, count int) int {
	total := 0
	for i := 0; i < count; i++ {
		total += g.viewCount(from + int64(i))
	}
	return total
}

// A call that fails is a call spent: twelve runs going whose jobs gh cannot show, twelve runs that left the list and ten
// red runs whose jobs it cannot read are not thirty-four calls.
func TestCicdReadSpendsACallEvenWhenItFails(t *testing.T) {
	t.Parallel()
	g := makeCicdFakeGh()
	var runs []cicdGhRun
	for i := 0; i < 12; i++ {
		id := int64(2000 + i)
		runs = append(runs, ghRunAt(id, fmt.Sprintf("W%d", i), "push", "develop", "in_progress", "", cicdAt(-time.Duration(i+1)*time.Minute), 0))
		g.failViewOf(id, errors.New("HTTP 502"))
	}
	for i := 0; i < 10; i++ {
		id := int64(3000 + i)
		runs = append(runs, ghRunAt(id, "Red", "push", "develop", "completed", "failure", cicdAt(-time.Duration(60+i)*time.Minute), time.Minute))
		g.failJobsOf(id, errors.New("HTTP 502"))
	}
	g.set(runs, nil)
	read, gh := busyGh(t, g)

	if err := read.fetch(context.Background(), gh, true); err != nil {
		t.Fatal(err)
	}
	active, settled, reds := viewsOf(g, 2000, 12), viewsOf(g, 4000, 12), viewsOf(g, 3000, 10)
	if active != cicdGhActiveJobsMax || settled != cicdGhSettleMax || reds != cicdGhFailureJobsMax {
		t.Fatalf("each phase stops at its cap, failures counted: %d running, %d settled, %d red", active, settled, reds)
	}
	if read.calls != active+settled+reds || read.failed != read.calls || !read.allFailed() || read.calls > cicdGhCallsMax {
		t.Fatalf("every call failed and every call was counted: %d calls, %d failed", read.calls, read.failed)
	}
}

// One read makes cicdGhCallsMax calls besides the list, whichever phase asks, and each call has a deadline of its own.
func TestCicdReadHasABudgetAndEachCallItsOwnDeadline(t *testing.T) {
	t.Parallel()
	g := makeCicdFakeGh()
	var runs []cicdGhRun
	for i := 0; i < 12; i++ {
		workflow := fmt.Sprintf("W%d", i)
		runs = append(runs, ghRunAt(int64(5000+i), workflow, "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0))
		for j := 0; j < cicdGhUsualRuns; j++ {
			runs = append(runs, ghRunAt(int64(6000+i*10+j), workflow, "push", "develop", "completed", "success", cicdAt(-time.Duration(j+2)*time.Hour), time.Minute))
		}
	}
	g.set(runs, nil)
	read, gh := busyGh(t, g)
	read.known = map[int64]bool{}

	if err := read.fetch(context.Background(), gh, true); err != nil {
		t.Fatal(err)
	}
	if read.calls != cicdGhCallsMax || read.failed != 0 || read.allFailed() {
		t.Fatalf("the budget is spent, and nothing failed: %d calls, %d failed", read.calls, read.failed)
	}
	if g.listCount() != 1 || g.callCount() != cicdGhCallsMax+1 {
		t.Fatalf("the list and the budget's calls, no more: %d calls", g.callCount())
	}
	for i, left := range g.deadlinesLeft() {
		if left <= 0 || left > cicdGhCallTimeout {
			t.Fatalf("call %d had %v left: each call has a deadline of its own, at most %v", i, left, cicdGhCallTimeout)
		}
	}
}

// A read whose list worked but whose every other call failed is a failed read: the reader backs off. One failed call
// among calls that worked is not.
func TestCicdAReadWhoseEveryCallFailedIsAFailedRead(t *testing.T) {
	t.Parallel()
	t.Run("every call failed", func(t *testing.T) {
		t.Parallel()
		f := makeCicdFixture(t)
		running := activeRun(7001)
		f.gh.set([]cicdGhRun{running}, nil)
		f.gh.failViewOf(7001, errors.New("HTTP 502"))
		f.setSnapshot([]cicdGhRun{running}, "")
		f.ask()
		waitUntil(t, "the reader to wait", func() bool { return f.waitCount() == 1 })
		var failures int
		f.withState(func(p *cicdProject) { failures = p.failures })
		if failures != 1 || f.retryIn() != cicdGithubEvery {
			t.Fatalf("a failed read: %d failures, rest %v", failures, f.retryIn())
		}
		answer, _ := f.latest()
		if answer.GithubMessage != "HTTP 502" {
			t.Fatalf("the failure is said: %q", answer.GithubMessage)
		}
		if _, ok := runById(answer.Runs, "gh:7001:1"); !ok {
			t.Fatalf("the list that worked is kept: %v", runIds(answer.Runs))
		}
	})
	t.Run("one call failed", func(t *testing.T) {
		t.Parallel()
		f := makeCicdFixture(t)
		first, second := activeRun(7101), activeRun(7102)
		f.gh.set([]cicdGhRun{first, second}, nil)
		f.gh.failViewOf(7101, errors.New("HTTP 404"))
		f.setSnapshot([]cicdGhRun{first, second}, "")
		f.ask()
		waitUntil(t, "the reader to wait", func() bool { return f.waitCount() == 1 })
		var failures int
		f.withState(func(p *cicdProject) { failures = p.failures })
		if failures != 0 || f.retryIn() > 0 {
			t.Fatalf("one failed call among two is no failed read: %d failures, rest %v", failures, f.retryIn())
		}
	})
}

// A snapshot the collector took after the reader started its read is as new as what the read finds: the read keeps its
// jobs but does not put its older runs over it.
func TestCicdAReadDoesNotOverwriteASnapshotThatCameMeanwhile(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := activeRun(8001)
	ended := ghRunAt(8001, "CI", "push", "develop", "completed", "success", cicdAt(-time.Minute), time.Minute)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.gh.setBeforeList(func() {
		f.setSnapshot([]cicdGhRun{ended}, "")
		f.setSnapshotAt(cicdMs(5 * time.Second))
		f.c.takeSnapshot(f.dir)
	})
	f.ask()
	waitCicdIdle(t, f.c)
	answer, _ := f.latest()
	if len(answer.Runs) != 0 || len(answer.Recent) != 1 || answer.Recent[0].State != CicdStateSuccess {
		t.Fatalf("the newer snapshot stands: %+v", answer)
	}
}

// The answer stops saying GitHub is read live when it no longer is: when the reader ends, and when the lease of its last
// read lapses, the rows it shows are the collector's.
func TestCicdTheAnswerStopsSayingGithubIsLiveWhenItIsNot(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := activeRun(8101)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.ask()
	waitUntil(t, "the reader to wait", func() bool { return f.waitCount() == 1 })
	if answer, _ := f.latest(); !answer.GithubLive {
		t.Fatalf("read live: %+v", answer)
	}

	f.setNow(cicdAt(cicdLiveLease + time.Second))
	if answer := f.ask(); answer.GithubLive {
		t.Fatalf("the lease of the last read lapsed, and a panel's ask says so: %+v", answer)
	}

	f.setNow(cicdAt(2 * cicdLiveLease))
	f.tick()
	waitCicdIdle(t, f.c)
}

func TestCicdTheReaderEndingTellsThePanelsItsRowsAreNotLive(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := activeRun(8201)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.ask()
	waitUntil(t, "the reader to wait", func() bool { return f.waitCount() == 1 })
	if answer, _ := f.latest(); !answer.GithubLive {
		t.Fatalf("read live: %+v", answer)
	}

	f.setNow(cicdAt(cicdWatchWindow + time.Second))
	f.tick()
	waitCicdIdle(t, f.c)
	answer, _ := f.latest()
	if answer.GithubLive {
		t.Fatalf("nobody shows the project, the reader ended: its rows are the collector's again: %+v", answer)
	}
	if _, ok := runById(answer.Runs, "gh:8201:1"); !ok {
		t.Fatalf("what it read stays until the collector says otherwise: %v", runIds(answer.Runs))
	}
}

// A panic in a build or in a read leaves the project able to build and to read again.
func TestCicdABuildThatPanicsDoesNotStopTheNextOne(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setCi(CiRunRecord{Id: "ci-1", Dir: f.dir, Branch: "feature/2-x", Status: CiStateRunning, StartedAt: cicdMs(-time.Minute), Jobs: []CiJobRecord{ciJob("lint", "", CiStateRunning, -time.Minute, 0)}})
	f.ask()
	waitCicdIdle(t, f.c)

	read := f.c.sources.ciRuns
	panicking := true
	f.c.sources.ciRuns = func(dir string) []CiRunRecord {
		if panicking {
			panic("the CI's records cannot be read")
		}
		return read(dir)
	}
	f.c.Changed(f.dir)
	waitCicdIdle(t, f.c)
	building := true
	f.withState(func(p *cicdProject) { building = p.building })
	if building {
		t.Fatalf("a build that panicked is still said to run: the project would never build again")
	}

	panicking = false
	f.setCi(CiRunRecord{Id: "ci-1", Dir: f.dir, Branch: "feature/2-x", Status: CiStateSuccess, StartedAt: cicdMs(-time.Minute), FinishedAt: cicdMs(0), Jobs: []CiJobRecord{ciJob("lint", "", CiStateSuccess, -time.Minute, time.Minute)}})
	f.c.Changed(f.dir)
	f.waitAnswer("the next change to be built", func(a CicdLive) bool { return len(a.Runs) == 0 && len(a.Recent) == 1 })
}

func TestCicdAReaderThatPanicsCanBeStartedAgain(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := activeRun(8301)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.gh.setBeforeList(func() { panic("gh went wrong") })
	f.ask()
	waitCicdIdle(t, f.c)
	looping := true
	f.withState(func(p *cicdProject) { looping = p.looping })
	if looping {
		t.Fatalf("a reader that panicked is still said to run: nothing would read GitHub again")
	}

	f.gh.setBeforeList(nil)
	f.ask()
	waitUntil(t, "the reader to read again", func() bool { return f.gh.listCount() == 1 })
}
