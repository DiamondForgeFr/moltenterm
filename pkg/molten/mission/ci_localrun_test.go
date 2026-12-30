// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"testing"
	"time"
)

// #3169: a card said "Nothing runs" while the local CI waited or worked on the pull request's head. The list tells the
// run of the head it shows, or of the commit just pushed that GitHub's last read does not have yet, and no other.

const localRunId = "20260101-000000-dddddd"

func localRunRecord(dir string, sha string, jobs ...string) CiRunRecord {
	rec := CiRunRecord{Id: localRunId, Dir: dir, Sha: sha, Branch: "fix/41-thing", Status: CiStateRunning, StartedAt: 1000}
	for _, status := range jobs {
		rec.Jobs = append(rec.Jobs, CiJobRecord{Name: "a", Status: status})
	}
	return rec
}

func TestReviewListTellsTheLocalRunOfTheHead(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":"true"}]}`)
	old := gitIn(t, dir, "rev-parse", "HEAD")
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "seen by GitHub")
	head := gitIn(t, dir, "rev-parse", "HEAD")
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "just pushed")
	pushed := gitIn(t, dir, "rev-parse", "HEAD")
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "not pushed")
	unpushed := gitIn(t, dir, "rev-parse", "HEAD")
	gitIn(t, dir, "update-ref", "refs/remotes/origin/fix/41-thing", pushed)
	if err := c.claim(dir, localRunId); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.release(dir, localRunId) })
	read := func(rec CiRunRecord, headOid string, branch string) *ReviewLocalRun {
		t.Helper()
		c.writeRecord(rec)
		answer := ReviewsAnswer{Dir: dir, Drafts: []ReviewPr{{Number: 7, Branch: branch, HeadOid: headOid, Draft: true}}}
		reconcileAnswerLocalCi(c, &answer, time.Now())
		return answer.Drafts[0].LocalRun
	}
	const branch = "fix/41-thing"

	if run := read(localRunRecord(dir, head, CiStateQueued), head, branch); run == nil || !run.Queued || run.Id != localRunId || run.StartedAt != 1000 {
		t.Errorf("queued on the head: %+v", run)
	}
	if run := read(localRunRecord(dir, head, CiStateSuccess, CiStateQueued), head, branch); run == nil || run.Queued {
		t.Errorf("running on the head: %+v", run)
	}
	if run := read(localRunRecord(dir, pushed, CiStateRunning), head, branch); run == nil || run.Queued {
		t.Errorf("running on the commit just pushed: %+v", run)
	}
	if run := read(localRunRecord(dir, old, CiStateRunning), head, branch); run != nil {
		t.Errorf("a run on an older head is not work on this one: %+v", run)
	}
	if run := read(localRunRecord(dir, unpushed, CiStateRunning), head, branch); run != nil {
		t.Errorf("a commit never pushed is no head of the pull request: %+v", run)
	}
	if run := read(localRunRecord(dir, pushed, CiStateRunning), "00000000000000000000000000000000000000aa", branch); run != nil {
		t.Errorf("a head pushed from elsewhere: nothing says the run is on a newer one: %+v", run)
	}
	if run := read(localRunRecord(dir, pushed, CiStateRunning), head, "fix/42-other"); run != nil {
		t.Errorf("another pull request's run: %+v", run)
	}
	ended := localRunRecord(dir, head, CiStateSuccess)
	ended.Status = CiStateSuccess
	if run := read(ended, head, branch); run != nil {
		t.Errorf("a run that ended still holds the project a moment, it does not run: %+v", run)
	}
}

// A kept answer read again once the run ended no longer says it runs.
func TestReviewListForgetsTheLocalRunThatEnded(t *testing.T) {
	t.Parallel()
	pr := ReviewPr{HeadOid: stalledHead, LocalRun: &ReviewLocalRun{Id: localRunId}}
	reconcileLocalCi(&pr, localCiFacts{}, time.Now())
	if pr.LocalRun != nil {
		t.Fatalf("nothing runs: %+v", pr.LocalRun)
	}
}

// The windows are told when a run starts to wait, when its first job starts and when it ends, not at each job or beat.
func TestCiPhasesTellWhatTheCardsShow(t *testing.T) {
	t.Parallel()
	p := &ciPhases{}
	dir := "/p"
	step := func(want bool, what string, rec CiRunRecord) {
		t.Helper()
		if got := p.changed(rec); got != want {
			t.Errorf("%s: changed %v, want %v", what, got, want)
		}
	}
	step(true, "queued", localRunRecord(dir, "a", CiStateQueued, CiStateQueued))
	step(false, "still queued", localRunRecord(dir, "a", CiStateQueued, CiStateQueued))
	step(true, "first job started", localRunRecord(dir, "a", CiStateRunning, CiStateQueued))
	step(false, "next job", localRunRecord(dir, "a", CiStateSuccess, CiStateRunning))
	step(true, "another project", localRunRecord("/q", "a", CiStateQueued))
	ended := localRunRecord(dir, "a", CiStateSuccess, CiStateSuccess)
	ended.Status = CiStateSuccess
	step(true, "ended", ended)
	step(true, "started again", localRunRecord(dir, "a", CiStateQueued))
}
