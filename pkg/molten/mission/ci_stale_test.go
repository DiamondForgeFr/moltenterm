// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2989: a local CI run whose branch gets a new head stops, frees its heavy-work place and posts nothing for the old head.
// The jobs are fake long jobs that say they started (name.ready) and write a marker when they are stopped (name.killed);
// every wait polls a file or the run's state, bounded by the package's generous deadline.

// killableJobs is a pipeline that posts statuses, of jobs that run until they are stopped.
func killableJobs(marks string, names ...string) string {
	var jobs []string
	for _, name := range names {
		command := fmt.Sprintf("trap 'touch \"%s/%s.killed\"; exit 143' TERM; touch '%s/%s.ready'; while :; do sleep 0.02; done", marks, name, marks, name)
		jobs = append(jobs, `{"name":"`+name+`","run":`+jsonString(command)+`}`)
	}
	return `{"statuses":"github","jobs":[` + strings.Join(jobs, ",") + `]}`
}

func wasKilled(marks string, name string) bool {
	_, err := os.Stat(filepath.Join(marks, name+".killed"))
	return err == nil
}

// finalPosts are the statuses posted on sha that give a verdict: success or failure, not the pending one a job posts as it starts.
func finalPosts(gh *ghPosts, sha string) []string {
	var rtn []string
	for _, post := range gh.on(sha) {
		if !strings.Contains(post, "state=pending") {
			rtn = append(rtn, post)
		}
	}
	return rtn
}

func staleFixture(t *testing.T, marks string, every time.Duration) (*Ci, string, *ghPosts) {
	t.Helper()
	c, dir := makeCiFixture(t, killableJobs(marks, "slow"))
	gh := &ghPosts{accept: true}
	c.run = gh.run
	c.headEvery = every
	return c, dir, gh
}

// AC1, AC5: a push on the branch stops the run on the old head, frees its place and posts no verdict for it; the run of
// the new head gets the place.
func TestARunWhoseBranchMovedStopsAndGivesItsPlaceToTheNewHead(t *testing.T) {
	t.Parallel()
	marks := t.TempDir()
	c, dir, gh := staleFixture(t, marks, testPoll)
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	old := gitIn(t, dir, "rev-parse", "HEAD")
	res := startAs(t, c, CiRunRequest{Dir: dir, Branch: "develop"})
	completionPoll(t, func() bool { return isReady(marks, "slow") })

	// #2988: new code; a head with the same tree keeps the run (TestARunWhoseBranchKeptItsTreeCarriesOn).
	head := codeCommit(t, dir, "pushed.txt")
	rec := waitCi(t, c, dir, res.Run.Id)
	if rec.Status != CiStateCancelled || jobOf(rec, "slow").Status != CiStateCancelled {
		t.Fatalf("the run on the old head is cancelled: %+v", rec)
	}
	if rec.Reason != "cancelled: the branch moved to "+shortSha(head) || rec.ReasonText == nil || rec.ReasonText.Code != "mission.ci.cancelledBranchMoved" {
		t.Fatalf("the run says why, with the new head: %q %+v", rec.Reason, rec.ReasonText)
	}
	if !wasKilled(marks, "slow") {
		t.Fatalf("the job's process was stopped")
	}
	if work := broker.Heavy(); len(work.Holders) != 0 || len(work.Queued) != 0 {
		t.Fatalf("the old run keeps no place: %+v", work)
	}

	os.Remove(filepath.Join(marks, "slow.ready"))
	next := startAs(t, c, CiRunRequest{Dir: dir, Branch: "develop"})
	completionPoll(t, func() bool { return isReady(marks, "slow") })
	if work := broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Kind != "moltenci" {
		t.Fatalf("the new head's run holds the place: %+v", work)
	}
	if err := c.Cancel(dir, next.Run.Id); err != nil {
		t.Fatal(err)
	}
	waitCi(t, c, dir, next.Run.Id)
	if posts := finalPosts(gh, old); len(posts) != 0 {
		t.Errorf("no verdict is posted for the old head: %v", posts)
	}
}

// AC2: a run whose lane waits for a place, on a head its branch left, leaves the queue.
func TestAQueuedRunOnAStaleHeadLeavesTheQueue(t *testing.T) {
	t.Parallel()
	marks := t.TempDir()
	c, dir, _ := staleFixture(t, marks, testPoll)
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
	res := startAs(t, c, CiRunRequest{Dir: dir, Branch: "develop"})
	completionPoll(t, func() bool { return len(broker.Heavy().Queued) == 1 })

	codeCommit(t, dir, "rebased.txt")
	rec := waitCi(t, c, dir, res.Run.Id)
	if rec.Status != CiStateCancelled || !strings.HasPrefix(rec.Reason, "cancelled: the branch moved to ") {
		t.Fatalf("the queued run is cancelled, saying why: %+v", rec)
	}
	if isReady(marks, "slow") {
		t.Fatalf("the queued job never started")
	}
	if work := broker.Heavy(); len(work.Queued) != 0 || len(work.Holders) != 1 || work.Holders[0].Id != holder.Id {
		t.Fatalf("the run left the queue, the holder keeps its place: %+v", work)
	}
}

// AC1: a new run on the branch's new head does not wait for the old run's next check: the start cancels it and takes
// its place. AC4: the history and the status say why each run stopped.
func TestStartingOnTheNewHeadCancelsTheStaleRunAtOnce(t *testing.T) {
	t.Parallel()
	marks := t.TempDir()
	// The watch never ticks in this test: the start alone must cancel the stale run.
	c, dir, _ := staleFixture(t, marks, time.Hour)
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	old := gitIn(t, dir, "rev-parse", "HEAD")
	first := startAs(t, c, CiRunRequest{Dir: dir, Branch: "develop"})
	completionPoll(t, func() bool { return isReady(marks, "slow") })
	if _, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop", Force: true}); err == nil || !strings.Contains(err.Error(), "in progress") {
		t.Fatalf("a run on its branch's head is never cancelled by another start: %v", err)
	}

	// New code, so that each head's status reads its own run.
	writeFile(t, filepath.Join(dir, "b.txt"), "b\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "pushed")
	head := gitIn(t, dir, "rev-parse", "HEAD")
	os.Remove(filepath.Join(marks, "slow.ready"))
	second := startAs(t, c, CiRunRequest{Dir: dir, Branch: "develop"})
	if second.Run == nil || second.Run.Sha != head {
		t.Fatalf("the new head's run starts: %+v", second)
	}
	if rec, _ := c.readRecord(dir, first.Run.Id); rec.Status != CiStateCancelled || !wasKilled(marks, "slow") {
		t.Fatalf("the stale run was stopped before the new one started: %+v", rec)
	}
	completionPoll(t, func() bool { return isReady(marks, "slow") })
	if work := broker.Heavy(); len(work.Holders) != 1 {
		t.Fatalf("the new run took the place the old one gave back: %+v", work)
	}
	if err := c.Cancel(dir, second.Run.Id); err != nil {
		t.Fatal(err)
	}
	last := waitCi(t, c, dir, second.Run.Id)
	if last.Reason != "cancelled by the developer" || last.ReasonText == nil || last.ReasonText.Code != "mission.ci.cancelledByDeveloper" {
		t.Fatalf("a cancel by hand says so: %+v", last)
	}

	state, err := c.State(dir)
	if err != nil || len(state.Runs) != 2 {
		t.Fatalf("the history keeps both runs: %+v %v", state.Runs, err)
	}
	reasons := map[string]string{}
	for _, run := range state.Runs {
		reasons[run.Id] = run.Reason
	}
	moved := "cancelled: the branch moved to " + shortSha(head)
	if reasons[first.Run.Id] != moved || reasons[second.Run.Id] != "cancelled by the developer" {
		t.Fatalf("the history keeps each cancellation with its reason: %+v", reasons)
	}
	status, err := c.StatusFrom(dir, old, "")
	if err != nil || status.Status != CiStateCancelled || status.RunId != first.Run.Id || status.Reason != moved || status.ReasonText == nil {
		t.Fatalf("the status of the old head says its run was cancelled, and why: %+v %v", status, err)
	}
	if status, _ := c.StatusFrom(dir, head, ""); status.Status != CiStateCancelled || status.Reason != "cancelled by the developer" {
		t.Fatalf("the status of the new head says the developer stopped its run: %+v", status)
	}
}

// countingRunner counts the reads of one ref, so a test can wait for the watch to have looked a few times.
type countingRunner struct {
	lock  sync.Mutex
	ref   string
	reads int
	next  Runner
}

func (r *countingRunner) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	if name == "git" && len(args) > 0 && args[len(args)-1] == r.ref {
		r.lock.Lock()
		r.reads++
		r.lock.Unlock()
	}
	return r.next(ctx, dir, name, args...)
}

func (r *countingRunner) count() int {
	r.lock.Lock()
	defer r.lock.Unlock()
	return r.reads
}

// A run on its branch's head is never cancelled, whatever else moves: another branch, the remote of another.
func TestARunOnItsBranchsHeadIsNeverCancelled(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	c, dir := makeCiFixture(t, gatedJobs(gates, "a"))
	counter := &countingRunner{ref: "refs/heads/develop^{commit}", next: c.run}
	c.run = counter.run
	c.headEvery = testPoll
	res := startAs(t, c, CiRunRequest{Dir: dir, Branch: "develop"})
	completionPoll(t, func() bool { return isReady(gates, "a") })

	gitIn(t, dir, "branch", "other")
	gitIn(t, dir, "update-ref", "refs/remotes/origin/other", gitIn(t, dir, "commit-tree", "-m", "elsewhere", gitIn(t, dir, "rev-parse", "HEAD^{tree}")))
	seen := counter.count()
	completionPoll(t, func() bool { return counter.count() >= seen+3 })
	letGo(t, gates, "a")
	if rec := waitCi(t, c, dir, res.Run.Id); rec.Status != CiStateSuccess || rec.Reason != "" {
		t.Fatalf("the run on the branch's head ran to its end: %+v", rec)
	}
}

// headMoved reads the head as resolveBranch chose it: the local branch, or its remote copy when the local one lagged.
func TestHeadMovedFollowsTheHeadTheRunTested(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":"true"}]}`)
	ctx := context.Background()
	first := gitIn(t, dir, "rev-parse", "HEAD")
	commit := func(parent string, msg string) string {
		return gitIn(t, dir, "commit-tree", "-p", parent, "-m", msg, gitIn(t, dir, "rev-parse", "HEAD^{tree}"))
	}
	check := func(rec CiRunRecord, wantMoved bool, wantHead string) {
		t.Helper()
		rec.Dir = dir
		moved, head := c.headMoved(ctx, rec)
		if moved != wantMoved || head != wantHead {
			t.Fatalf("%+v: moved %v to %q, want %v to %q", rec, moved, head, wantMoved, wantHead)
		}
	}

	check(CiRunRecord{Branch: "develop", Sha: first}, false, "")
	check(CiRunRecord{Branch: first, Sha: first}, false, "")
	check(CiRunRecord{Detached: true, Heads: []string{"develop"}, Sha: first}, false, "")
	check(CiRunRecord{Branch: "gone", Sha: first}, false, "")

	second := commit(first, "second")
	gitIn(t, dir, "update-ref", "refs/heads/develop", second)
	check(CiRunRecord{Branch: "develop", Sha: first}, true, second)
	check(CiRunRecord{Branch: "develop", Sha: second}, false, "")
	// #2988: second has first's tree, so a run that knows its tree carries on; another tree is a move.
	tree := gitIn(t, dir, "rev-parse", first+"^{tree}")
	check(CiRunRecord{Branch: "develop", Sha: first, Tree: tree}, false, "")
	check(CiRunRecord{Branch: "develop", Sha: first, Tree: gitIn(t, dir, "hash-object", "-t", "tree", "/dev/null")}, true, second)

	// The local branch lags at second, the run tested the remote head third; a push to the remote moves it to fourth.
	third := commit(second, "third")
	gitIn(t, dir, "update-ref", "refs/remotes/origin/develop", third)
	remoteRun := CiRunRecord{Branch: "develop", Sha: third, Remote: "origin/develop", LocalSha: second}
	check(remoteRun, false, "")
	fourth := commit(third, "fourth")
	gitIn(t, dir, "update-ref", "refs/remotes/origin/develop", fourth)
	check(remoteRun, true, fourth)
	gitIn(t, dir, "update-ref", "-d", "refs/remotes/origin/develop")
	check(remoteRun, false, "")
}
