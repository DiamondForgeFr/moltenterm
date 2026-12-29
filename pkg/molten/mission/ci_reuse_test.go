// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #2988: a run on a commit whose tree already passed some lanes runs only the others, lists the green jobs as reused from
// the commit they passed on and posts their local-<job> statuses on the new head; a red job is never reused.

// markRuns counts the lines of mark that name job: one per time the job really ran.
func markRuns(t *testing.T, mark string, job string) int {
	t.Helper()
	data, _ := os.ReadFile(mark)
	return strings.Count(string(data), job+"\n")
}

// reuseFixtureOf makes a project whose jobs are built by jobs(mark, ok, tmp): mark is the file the jobs write their
// name to when they run, ok a file outside the repository a job can test, so it turns green on the same tree.
func reuseFixtureOf(t *testing.T, jobs func(mark string, ok string, tmp string) string) (*Ci, string, string, string, *ghPosts) {
	t.Helper()
	tmp := t.TempDir()
	mark, ok := filepath.Join(tmp, "runs"), filepath.Join(tmp, "ok")
	c, dir := makeCiFixture(t, jobs(mark, ok, tmp))
	gh := &ghPosts{accept: true}
	c.run = gh.run
	return c, dir, mark, ok, gh
}

// reuseFixture: two jobs, each a lane of its own; unit passes only once ok exists.
func reuseFixture(t *testing.T) (*Ci, string, string, string, *ghPosts) {
	return reuseFixtureOf(t, func(mark string, ok string, _ string) string {
		return `{"statuses":"github","jobs":[{"name":"check","run":` + jsonString("echo check >> "+mark) + `},{"name":"unit","run":` + jsonString("echo unit >> "+mark+"; test -f "+ok) + `}]}`
	})
}

func jobRecord(rec CiRunRecord, name string) CiJobRecord {
	for _, job := range rec.Jobs {
		if job.Name == name {
			return job
		}
	}
	return CiJobRecord{}
}

// waitPost waits for a post on sha that holds every one of the words.
func waitPost(t *testing.T, gh *ghPosts, sha string, words ...string) string {
	t.Helper()
	// Generous: it only bounds a failing run.
	deadline := time.Now().Add(time.Minute)
	for {
		for _, post := range gh.on(sha) {
			all := true
			for _, word := range words {
				all = all && strings.Contains(post, word)
			}
			if all {
				return post
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("no post on %s with %v: %v", shortSha(sha), words, gh.on(sha))
		}
		time.Sleep(testPoll)
	}
}

// postOn is the post on sha for a job's status, "" when there is none.
func postOn(gh *ghPosts, sha string, job string) string {
	for _, post := range gh.on(sha) {
		if strings.Contains(post, "context=local-"+job+" ") && !strings.Contains(post, "state=pending") {
			return post
		}
	}
	return ""
}

// emptyCommit makes a commit with the same tree and returns it.
func emptyCommit(t *testing.T, dir string) string {
	t.Helper()
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "same tree")
	return gitIn(t, dir, "rev-parse", "HEAD")
}

// codeCommit makes a commit that changes the code (a new file, name) and returns it.
func codeCommit(t *testing.T, dir string, name string) string {
	t.Helper()
	writeFile(t, filepath.Join(dir, name), name+"\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "new code "+name)
	return gitIn(t, dir, "rev-parse", "HEAD")
}

// AC1, AC3, AC4, L4: same tree, one job green and one red on the first commit.
func TestCiRunReusesTheGreenJobsOfTheSameTree(t *testing.T) {
	t.Parallel()
	c, dir, mark, ok, gh := reuseFixture(t)
	first := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if first.Status != CiStateFailure || jobRecord(first, "check").Reused {
		t.Fatalf("first run: check passes, unit fails, nothing reused: %+v", first)
	}
	writeFile(t, ok, "ok\n")
	rebased := emptyCommit(t, dir)
	res, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err != nil || res.Run == nil {
		t.Fatalf("start: %+v %v", res, err)
	}
	// L4: the reused status is posted, and GitHub answered, before Start returns.
	if post := postOn(gh, rebased, "check"); !strings.Contains(post, "state=success") || !strings.Contains(post, "reused from "+shortSha(first.Sha)+", same tree") {
		t.Fatalf("AC4: local-check is posted on the new head, naming the commit it passed on: %q", post)
	}
	if len(res.Run.Unposted) != 0 {
		t.Fatalf("GitHub took every reused status: %+v", res.Run)
	}
	second := waitCi(t, c, dir, res.Run.Id)
	if second.Sha != rebased || second.Status != CiStateSuccess {
		t.Fatalf("second run on the rebased head: %+v", second)
	}
	check, unit := jobRecord(second, "check"), jobRecord(second, "unit")
	if check.Status != CiStateSuccess || !check.Reused || check.ReusedFrom != first.Sha || check.StartedAt != 0 {
		t.Fatalf("check is reused from the first commit, not run: %+v", check)
	}
	if unit.Status != CiStateSuccess || unit.Reused {
		t.Fatalf("unit, red before, runs again (AC3): %+v", unit)
	}
	if markRuns(t, mark, "check") != 1 || markRuns(t, mark, "unit") != 2 {
		t.Fatalf("check ran once, unit twice: %d %d", markRuns(t, mark, "check"), markRuns(t, mark, "unit"))
	}
	waitPost(t, gh, rebased, "context=local-unit", "state=success")
	if c.readVerdicts(dir, second.Tree)["unit"].Sha != rebased {
		t.Fatalf("a verdict keeps the commit it was made on: %+v", c.readVerdicts(dir, second.Tree))
	}
	// AC1: everything is green on that tree now, so a third commit with it runs nothing.
	emptyCommit(t, dir)
	res, err = c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err != nil || res.Run != nil || res.Carried == nil || len(res.Carried.Jobs) != 2 {
		t.Fatalf("nothing runs on the same tree: %+v %v", res, err)
	}
	// The two verdicts were made on two commits: the carry-over names neither as the source of both.
	if res.Carried.From != "" {
		t.Fatalf("no single source commit: %+v", res.Carried)
	}
	if markRuns(t, mark, "check") != 1 || markRuns(t, mark, "unit") != 2 {
		t.Fatalf("no job ran on the third commit")
	}
}

// AC2: one file changed, every job runs, none is reused.
func TestCiRunOnAChangedFileRunsEveryJob(t *testing.T) {
	t.Parallel()
	c, dir, mark, ok, _ := reuseFixture(t)
	writeFile(t, ok, "ok\n")
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	writeFile(t, filepath.Join(dir, "b.txt"), "b\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "new code")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if rec.Status != CiStateSuccess || len(rec.Jobs) != 2 || jobRecord(rec, "check").Reused || jobRecord(rec, "unit").Reused {
		t.Fatalf("new code runs every job: %+v", rec)
	}
	if markRuns(t, mark, "check") != 2 || markRuns(t, mark, "unit") != 2 {
		t.Fatalf("both jobs ran twice: %d %d", markRuns(t, mark, "check"), markRuns(t, mark, "unit"))
	}
}

// --force reruns a job green on the same tree, and reuses nothing (L8: asserted once the run's own posts are in).
func TestCiForcedRunReusesNothing(t *testing.T) {
	t.Parallel()
	c, dir, mark, ok, gh := reuseFixture(t)
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	writeFile(t, ok, "ok\n")
	rebased := emptyCommit(t, dir)
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop", Force: true})
	if rec.Status != CiStateSuccess || jobRecord(rec, "check").Reused || jobRecord(rec, "check").StartedAt == 0 {
		t.Fatalf("forced, check runs: %+v", rec)
	}
	if markRuns(t, mark, "check") != 2 {
		t.Fatalf("check ran again: %d", markRuns(t, mark, "check"))
	}
	waitPost(t, gh, rebased, "context=local-check", "state=success")
	waitPost(t, gh, rebased, "context=local-unit", "state=success")
	for _, post := range gh.on(rebased) {
		if strings.Contains(post, "reused") || strings.Contains(post, "same tree") || strings.Contains(post, "already green") {
			t.Fatalf("a forced run reuses no status: %s", post)
		}
	}
}

// M2: a lane is reused whole or not at all. build passed and e2e failed on the first commit; on the same tree e2e runs
// again, and build with it, since e2e runs on what build leaves in the lane's worktree.
func TestCiLaneWithAJobToRunRunsWhole(t *testing.T) {
	t.Parallel()
	c, dir, mark, ok, _ := reuseFixtureOf(t, func(mark string, ok string, _ string) string {
		return `{"statuses":"github","jobs":[{"name":"build","lane":"web","run":` + jsonString("echo build >> "+mark) + `},{"name":"e2e","lane":"web","run":` + jsonString("echo e2e >> "+mark+"; test -f "+ok) + `},{"name":"go","run":` + jsonString("echo go >> "+mark) + `}]}`
	})
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	writeFile(t, ok, "ok\n")
	emptyCommit(t, dir)
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if rec.Status != CiStateSuccess || jobRecord(rec, "build").Reused || jobRecord(rec, "e2e").Reused || !jobRecord(rec, "go").Reused {
		t.Fatalf("the web lane runs whole, go is reused: %+v", rec.Jobs)
	}
	if markRuns(t, mark, "build") != 2 || markRuns(t, mark, "e2e") != 2 || markRuns(t, mark, "go") != 1 {
		t.Fatalf("build and e2e ran twice, go once: %d %d %d", markRuns(t, mark, "build"), markRuns(t, mark, "e2e"), markRuns(t, mark, "go"))
	}
}

// changePipeline writes a new pipeline in the project folder (not committed: the tree stays the same) and trusts it.
func changePipeline(t *testing.T, c *Ci, dir string, ci string) {
	t.Helper()
	os.WriteFile(filepath.Join(dir, ".molten", "project.json"), []byte(`{"schema":1,"name":"P","ci":`+ci+`}`), 0644)
	report := molten.ValidatePipeline(dir)
	if !report.Valid {
		t.Fatalf("pipeline: %v", report.Errors)
	}
	if err := c.trust.Trust(dir, CommandsHash(PipelineCommands(report.Pipeline))); err != nil {
		t.Fatal(err)
	}
}

// M3: a job runs on what ci.prepare left, so a verdict made after another preparation is not reused.
func TestCiChangedPrepareRunsTheJobsAgain(t *testing.T) {
	t.Parallel()
	pipeline := func(mark string, prepare string) string {
		return `{"statuses":"github","prepare":{"run":` + jsonString(prepare) + `},"jobs":[{"name":"check","run":` + jsonString("echo check >> "+mark) + `}]}`
	}
	c, dir, mark, _, _ := reuseFixtureOf(t, func(mark string, _ string, _ string) string { return pipeline(mark, "echo one") })
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if res, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"}); err != nil || res.Carried == nil {
		t.Fatalf("the same preparation keeps the verdict: %+v %v", res, err)
	}
	changePipeline(t, c, dir, pipeline(mark, "echo two"))
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if jobRecord(rec, "check").Reused || markRuns(t, mark, "check") != 2 {
		t.Fatalf("another preparation runs check again: %+v %d", rec.Jobs, markRuns(t, mark, "check"))
	}
}

// M3: a job whose command takes {branch} ran on one branch; the same tree on another branch is another command.
func TestCiBranchCommandRunsAgainOnAnotherBranch(t *testing.T) {
	t.Parallel()
	c, dir, mark, _, _ := reuseFixtureOf(t, func(mark string, _ string, _ string) string {
		return `{"statuses":"github","jobs":[{"name":"check","run":` + jsonString("echo check {branch} >> "+mark) + `}]}`
	})
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	gitIn(t, dir, "branch", "fix/1-x")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "fix/1-x"})
	if jobRecord(rec, "check").Reused || markRuns(t, mark, "check fix/1-x") != 1 {
		t.Fatalf("check runs with the other branch: %+v", rec.Jobs)
	}
	if status, err := c.Status(dir, "fix/1-x"); err != nil || status.Status != CiStateSuccess {
		t.Fatalf("the status of the branch reads the verdict of its own command: %+v %v", status, err)
	}
	// A tree keeps one verdict a job: the last one, fix/1-x's, says nothing of develop's command, which runs again.
	if status, err := c.Status(dir, "develop"); err != nil || status.Status == CiStateSuccess {
		t.Fatalf("develop's command has no verdict on this tree any more: %+v %v", status, err)
	}
	rec = startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if jobRecord(rec, "check").Reused || markRuns(t, mark, "check develop") != 2 {
		t.Fatalf("develop runs its own command again: %+v", rec.Jobs)
	}
}

// L5: a rerun on the same commit says the job is already green on it, never "reused from" its own commit.
func TestCiRerunOnTheSameCommitSaysAlreadyGreen(t *testing.T) {
	t.Parallel()
	c, dir, _, ok, gh := reuseFixture(t)
	first := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	writeFile(t, ok, "ok\n")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if !jobRecord(rec, "check").Reused || jobRecord(rec, "check").ReusedFrom != first.Sha {
		t.Fatalf("check is reused on its own commit: %+v", rec.Jobs)
	}
	var reusedPost string
	for _, post := range gh.on(first.Sha) {
		if strings.Contains(post, "context=local-check") && strings.Contains(post, "already green on this commit") {
			reusedPost = post
		}
		if strings.Contains(post, "reused from") {
			t.Fatalf("no commit reused from itself: %s", post)
		}
	}
	if reusedPost == "" {
		t.Fatalf("the reused status says already green on this commit: %v", gh.on(first.Sha))
	}
}

// L6: a verdict kept before it named its commit names none: the tree file's last commit may be the red job's.
func TestCiVerdictWithoutItsCommitNamesNone(t *testing.T) {
	t.Parallel()
	c, dir, _, ok, gh := reuseFixture(t)
	first := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	forget := func() {
		verdict := c.readVerdicts(dir, first.Tree)["check"]
		verdict.Sha = ""
		c.writeVerdict(dir, first.Sha, first.Tree, "check", verdict)
	}
	forget()
	writeFile(t, ok, "ok\n")
	rebased := emptyCommit(t, dir)
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if check := jobRecord(rec, "check"); !check.Reused || check.ReusedFrom != "" {
		t.Fatalf("reused, no commit named: %+v", check)
	}
	if post := postOn(gh, rebased, "check"); !strings.Contains(post, "green on the same tree") || strings.Contains(post, "reused from") {
		t.Fatalf("the description says the tree alone: %q", post)
	}
	// GreenOn, the merge's wait (#2141), says the same.
	forget()
	again := emptyCommit(t, dir)
	if !c.GreenOn(dir, again) {
		t.Fatalf("the tree is green")
	}
	waitPost(t, gh, again, "context=local-check", "green on the same tree")
	if post := postOn(gh, again, "check"); strings.Contains(post, "reused from") {
		t.Fatalf("GreenOn names no commit for it: %q", post)
	}
}

// L8: a reused job stays green when the preparation fails on the new commit.
func TestCiReusedJobStaysGreenWhenPrepareFails(t *testing.T) {
	t.Parallel()
	c, dir, _, ok, _ := reuseFixtureOf(t, func(mark string, ok string, tmp string) string {
		return `{"statuses":"github","prepare":{"run":` + jsonString("test ! -f "+filepath.Join(tmp, "noprep")) + `},"jobs":[{"name":"check","run":` + jsonString("echo check >> "+mark) + `},{"name":"unit","run":` + jsonString("test -f "+ok) + `}]}`
	})
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	writeFile(t, ok, "ok\n")
	writeFile(t, filepath.Join(filepath.Dir(ok), "noprep"), "x\n")
	emptyCommit(t, dir)
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if rec.Status != CiStateFailure || rec.Error == "" {
		t.Fatalf("the preparation failed: %+v", rec)
	}
	if check := jobRecord(rec, "check"); check.Status != CiStateSuccess || !check.Reused {
		t.Fatalf("the reused job keeps its success: %+v", check)
	}
	if unit := jobRecord(rec, "unit"); unit.Status != CiStateCancelled {
		t.Fatalf("the job to run did not run: %+v", unit)
	}
}

// L8: a reused job stays green when the run is cancelled.
func TestCiReusedJobStaysGreenWhenTheRunIsCancelled(t *testing.T) {
	t.Parallel()
	c, dir, _, ok, _ := reuseFixtureOf(t, func(mark string, ok string, tmp string) string {
		hang := filepath.Join(tmp, "hang")
		return `{"statuses":"github","jobs":[{"name":"check","run":` + jsonString("echo check >> "+mark) + `},{"name":"unit","run":` + jsonString("if [ -f "+hang+" ]; then sleep 3600; fi; test -f "+ok) + `}]}`
	})
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	writeFile(t, filepath.Join(filepath.Dir(ok), "hang"), "x\n")
	emptyCommit(t, dir)
	res, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err != nil || res.Run == nil {
		t.Fatalf("start: %+v %v", res, err)
	}
	deadline := time.Now().Add(time.Minute)
	for rec, _ := c.readRecord(dir, res.Run.Id); jobRecord(rec, "unit").Status != CiStateRunning; rec, _ = c.readRecord(dir, res.Run.Id) {
		if time.Now().After(deadline) {
			t.Fatal("unit never ran")
		}
		time.Sleep(testPoll)
	}
	if err := c.Cancel(dir, res.Run.Id); err != nil {
		t.Fatal(err)
	}
	rec := waitCi(t, c, dir, res.Run.Id)
	if rec.Status != CiStateCancelled || jobRecord(rec, "unit").Status != CiStateCancelled {
		t.Fatalf("cancelled: %+v", rec)
	}
	if check := jobRecord(rec, "check"); check.Status != CiStateSuccess || !check.Reused {
		t.Fatalf("the reused job keeps its success: %+v", check)
	}
}

// L4, L8: a reused status GitHub refuses stays on the run's record, with the error.
func TestCiRunKeepsTheReusedStatusesGitHubRefused(t *testing.T) {
	t.Parallel()
	c, dir, _, ok, gh := reuseFixture(t)
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	writeFile(t, ok, "ok\n")
	emptyCommit(t, dir)
	gh.setAccept(false)
	res, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err != nil || res.Run == nil {
		t.Fatalf("start: %+v %v", res, err)
	}
	if !slices.Equal(res.Run.Unposted, []string{"check"}) || res.Run.UnpostedError == "" {
		t.Fatalf("the refused reused status is told: %+v", res.Run)
	}
	rec := waitCi(t, c, dir, res.Run.Id)
	if !slices.Equal(rec.Unposted, []string{"check"}) {
		t.Fatalf("the record keeps it to the end: %+v", rec)
	}
}

// The CI/CD panel's history says which jobs were reused, and from which commit; a reused job adds nothing to the run's usual
// time, and a run whose other jobs are all queued has just started.
func TestCiReusedJobsInTheHistory(t *testing.T) {
	t.Parallel()
	jobs := []CiJobRecord{{Name: "check", Status: CiStateSuccess, Reused: true, ReusedFrom: "abcdef1234"}, {Name: "unit", Status: CiStateQueued}}
	steps := ciJobSteps(jobs, nil)
	if steps[0].Status != CicdStepDone || steps[0].Conclusion != CicdConclusionReused || steps[0].ReusedFrom != "abcdef1234" {
		t.Fatalf("reused step: %+v", steps[0])
	}
	if steps[1].Conclusion != "" || steps[1].ReusedFrom != "" {
		t.Fatalf("queued step: %+v", steps[1])
	}
	if got := ciUsualRunMs(jobs, map[string]int64{"unit": 3000}); got != 3000 {
		t.Fatalf("a reused job has no usual time to add: %d", got)
	}
	if !ciRunJustStarted(CiRunRecord{Status: CiStateRunning, Jobs: jobs}) {
		t.Fatalf("a reused job is no sign of progress")
	}
	if carriedNote("", "b") != "green on the same tree "+ciPublishScopeNote || carriedNote("b", "b") != "already green on this commit "+ciPublishScopeNote {
		t.Fatalf("notes: %q %q", carriedNote("", "b"), carriedNote("b", "b"))
	}
}

// M1a: a verdict left on the tree while the run waited for the project (the run it replaced, one that just ended) counts:
// the jobs are chosen again once the run holds it, and a job green by then is not run.
func TestCiRunChoosesItsJobsAgainOnceItHoldsTheProject(t *testing.T) {
	t.Parallel()
	c, dir, mark, ok, _ := reuseFixture(t)
	writeFile(t, ok, "ok\n")
	first := startCi(t, c, dir, CiRunRequest{Branch: "develop", Only: []string{"check"}})
	pipeline, err := readCiPipeline(dir)
	if err != nil {
		t.Fatal(err)
	}
	unit := pipeline.Ci.Jobs[slices.IndexFunc(pipeline.Ci.Jobs, func(j molten.PipelineJob) bool { return j.Name == "unit" })]
	emptyCommit(t, dir)
	c.setClaimedHook(func(string) {
		c.writeVerdict(dir, first.Sha, first.Tree, "unit", CiVerdict{Status: CiStateSuccess, RunId: "other", Hash: jobHash(unit, nil, ""), Sha: first.Sha})
	})
	res, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err != nil || res.Run != nil || res.Carried == nil || !slices.Equal(res.Carried.Jobs, []string{"check", "unit"}) {
		t.Fatalf("everything is green once the run holds the project: nothing runs, both are carried: %+v %v", res, err)
	}
	if markRuns(t, mark, "unit") != 0 || c.Busy(dir) {
		t.Fatalf("unit did not run, and the project is free: %d %v", markRuns(t, mark, "unit"), c.Busy(dir))
	}
}

// M1c: a run cancelled before it started posts no reused status on its commit.
func TestCiRunCancelledBeforeItStartsPostsNoReusedStatus(t *testing.T) {
	t.Parallel()
	c, dir, _, ok, gh := reuseFixture(t)
	writeFile(t, ok, "ok\n")
	startCi(t, c, dir, CiRunRequest{Branch: "develop", Only: []string{"check"}})
	rebased := emptyCommit(t, dir)
	c.setClaimedHook(func(runId string) {
		if err := c.Cancel(dir, runId); err != nil {
			t.Errorf("cancel: %v", err)
		}
	})
	res, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err != nil || res.Run == nil {
		t.Fatalf("start: %+v %v", res, err)
	}
	if rec := waitCi(t, c, dir, res.Run.Id); rec.Status != CiStateCancelled {
		t.Fatalf("the run is cancelled: %+v", rec)
	}
	if post := postOn(gh, rebased, "check"); post != "" {
		t.Fatalf("no reused status for a cancelled run: %q", post)
	}
}

// M1b: a branch that moves to a head with the same tree (a rebase that changed no file) keeps its run: the run ends, and
// its verdicts serve the new head, which runs nothing.
func TestARunWhoseBranchKeptItsTreeCarriesOn(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	c, dir := makeCiFixture(t, `{"statuses":"github",`+strings.TrimPrefix(gatedJobs(gates, "a"), "{"))
	gh := &ghPosts{accept: true}
	counter := &countingRunner{ref: "refs/heads/develop^{commit}", next: gh.run}
	c.run = counter.run
	c.headEvery = testPoll
	res := startAs(t, c, CiRunRequest{Dir: dir, Branch: "develop"})
	completionPoll(t, func() bool { return isReady(gates, "a") })

	rebased := emptyCommit(t, dir)
	seen := counter.count()
	completionPoll(t, func() bool { return counter.count() >= seen+3 })
	// A start that does not wait (a window, the merge queue's follow) is refused as before; one that waits is told which
	// run it waits for. Neither cancels the run.
	if _, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"}); err == nil || !strings.Contains(err.Error(), "in progress") {
		t.Fatalf("a start on the same tree does not cancel the run: %v", err)
	}
	waiting, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop", WaitSameTree: true})
	if err != nil || waiting.Wait == nil || waiting.Wait.RunId != res.Run.Id || waiting.Run != nil || !strings.Contains(waiting.Wait.Line, "same tree") {
		t.Fatalf("the start waits for the run on the same tree: %+v %v", waiting, err)
	}
	os.Remove(filepath.Join(gates, "a.ready"))
	letGo(t, gates, "a")
	if rec := waitCi(t, c, dir, res.Run.Id); rec.Status != CiStateSuccess || rec.Reason != "" {
		t.Fatalf("the run on the old head of the same tree ran to its end: %+v", rec)
	}
	if status, err := c.Status(dir, rebased); err != nil || status.Status != CiStateSuccess {
		t.Fatalf("its verdicts serve the new head: %+v %v", status, err)
	}
	// Asked again once the run is over (and has let go of the project), the new head runs nothing: its status is reused.
	var again CiRunResult
	completionPoll(t, func() bool {
		again, err = c.Start(CiRunRequest{Dir: dir, Branch: "develop", WaitSameTree: true})
		return err == nil && again.Wait == nil
	})
	if again.Carried == nil || !slices.Equal(again.Carried.Jobs, []string{"a"}) || isReady(gates, "a") {
		t.Fatalf("nothing runs again, a is carried to the new head: %+v", again)
	}
	if post := postOn(gh, rebased, "a"); !strings.Contains(post, "state=success") || !strings.Contains(post, "reused from "+shortSha(res.Run.Sha)+", same tree") {
		t.Fatalf("the new head gets the reused status: %q", post)
	}
}
