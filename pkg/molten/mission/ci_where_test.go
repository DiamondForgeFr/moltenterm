// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"reflect"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// #2984 (FR-MC-053): where each job of a local CI run ran, and why. The record keeps the remote jobs that gave a job its
// verdict, a job that came back says so, and the live answer joins a handed-over job to its GitHub run.

const remoteJobPage = "https://github.example/acme/app/actions/runs/42/job/7"

// AC3: a finished run keeps, per job, the remote job that ran it and its page; a job that ran here has none.
func TestARemoteVerdictKeepsTheRemoteJobsThatGaveIt(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.greenRun(42, "success")
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	want := []CiRemoteJob{{File: "ci.yml", Name: "Backend", RunId: 42, Url: remoteJobPage, Status: CicdStepDone, Conclusion: "success"}}
	if job := jobOf(rec, "gotest"); !reflect.DeepEqual(job.Remote, want) || job.Back {
		t.Fatalf("the record names the remote job that ran it: %+v", job)
	}
	if job := jobOf(rec, "lint"); len(job.Remote) != 0 || job.Back {
		t.Fatalf("a job that ran here has no remote job: %+v", job)
	}
	again, err := f.c.readRecord(f.dir, rec.Id)
	if err != nil || !reflect.DeepEqual(jobOf(again, "gotest").Remote, want) {
		t.Fatalf("and the file of the run keeps it for the History: %+v %v", jobOf(again, "gotest"), err)
	}
}

// AC3: a red remote job is kept as the one that failed, with its page.
func TestARedRemoteJobIsKeptAsFailed(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.greenRun(42, "failure")
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	want := []CiRemoteJob{{File: "ci.yml", Name: "Backend", RunId: 42, Url: remoteJobPage, Status: CicdStepFailed, Conclusion: "failure"}}
	if job := jobOf(rec, "gotest"); job.Status != CiStateFailure || !reflect.DeepEqual(job.Remote, want) {
		t.Fatalf("the failed remote job: %+v", job)
	}
}

// AC1, AC3: a remote job seen going is kept going, then done: one job, not two.
func TestARemoteJobSeenGoingBecomesOneJobOnceItIsOver(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(42, "in_progress", "", f.sha)}
		g.jobs[42] = []string{remoteJobJson("Backend", "in_progress", "", f.sha, 42)}
	})
	f.load(t)
	started := f.start(t)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool {
		return len(job.Remote) == 1 && job.Remote[0].Status == CicdStepRunning && job.Where == "github-actions run 42"
	})
	f.greenRun(42, "success")
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	want := []CiRemoteJob{{File: "ci.yml", Name: "Backend", RunId: 42, Url: remoteJobPage, Status: CicdStepDone, Conclusion: "success"}}
	if job := jobOf(rec, "gotest"); !reflect.DeepEqual(job.Remote, want) {
		t.Fatalf("the job that went is the job that ended: %+v", job)
	}
}

// AC1: a job no remote job ran comes back here and says so; the remote jobs it waited for are not its own.
func TestAJobThatCameBackHereSaysSoAndKeepsNoRemoteJob(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(42, "in_progress", "", f.sha)}
		g.jobs[42] = []string{remoteJobJson("Backend", "in_progress", "", f.sha, 42)}
	})
	f.load(t)
	started := f.start(t)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return len(job.Remote) == 1 })
	f.gh.set(func(g *fakeRemoteGh) {
		g.runs = []string{remoteRunJson(42, "completed", "success", f.sha)}
		g.jobs[42] = []string{remoteJobJson("Backend", "completed", "skipped", f.sha, 42)}
	})
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	if job.Place != CiPlaceLocal || !job.Back || len(job.Remote) != 0 || job.Where != "" || !f.ranHere("gotest") {
		t.Fatalf("it ran here, came back, and names no remote job: %+v", job)
	}
	if lint := jobOf(rec, "lint"); lint.Back {
		t.Fatalf("a job that never left did not come back: %+v", lint)
	}
}

// AC1: the remote job that will give a verdict is listed from the moment the local job is handed over, to do and with no run,
// and the job seen later is that one, not a second.
func TestAHandedOverJobListsItsRemoteJobBeforeItsRunStarts(t *testing.T) {
	t.Parallel()
	seeded := []CiRemoteJob{{File: "ci.yml", Name: "Backend", Status: CicdStepTodo}}
	seen := mergeRemoteJobs(seeded, []remoteci.CommitJob{{Path: ".github/workflows/ci.yml", Name: "Backend", RunId: 42, Url: remoteJobPage, Status: "in_progress"}})
	want := []CiRemoteJob{{File: "ci.yml", Name: "Backend", RunId: 42, Url: remoteJobPage, Status: CicdStepRunning}}
	if !reflect.DeepEqual(seen, want) {
		t.Fatalf("the seed becomes the job that was seen: %+v", seen)
	}
	other := mergeRemoteJobs(seeded, []remoteci.CommitJob{{Path: ".github/workflows/ci.yml", Name: "Frontend", RunId: 42, Status: "in_progress"}})
	if len(other) != 2 || other[0] != seeded[0] {
		t.Fatalf("a job the seed does not name is added beside it: %+v", other)
	}
}

func TestAHandedOverJobIsRecordedWithItsRemoteJobsAtOnce(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixture(t, overflowSf, "")
	f.load(t)
	started := f.start(t)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool { return len(job.Remote) > 0 })
	rec, err := f.c.readRecord(f.dir, started.Id)
	if err != nil {
		t.Fatalf("read the record: %v", err)
	}
	got := jobOf(rec, "gotest").Remote
	f.greenRun(42, "success")
	f.unload()
	done := waitCi(t, f.c, f.dir, started.Id)
	if seen := jobOf(done, "gotest").Remote; len(seen) != 1 || seen[0].RunId != 42 || seen[0].Status != CicdStepDone {
		t.Fatalf("the seed is the job seen later, not a second one: %+v", seen)
	}
	if len(got) != 1 || got[0].Name != "Backend" || got[0].File != "ci.yml" || got[0].RunId != 0 || got[0].Status != CicdStepTodo {
		t.Fatalf("its remote job is listed, to do, before its run exists: %+v", got)
	}
}

func remoteStep(name string, status string, where string, remote ...CicdRemote) CicdStep {
	return CicdStep{Id: name, Name: name, Status: status, Place: CiPlaceRemote, Where: where, Remote: remote}
}

// AC1: the live answer follows a handed-over job like a GitHub run: the step of its remote job, on the local run and on the
// GitHub run, which says which jobs of the local CI it serves.
func TestTheLiveAnswerJoinsAHandedOverJobToItsGithubRun(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setCi(CiRunRecord{Id: "ci-now", Dir: f.dir, Sha: "a1b2c3d4", Branch: "fix/1234-export", Status: CiStateRunning, StartedAt: cicdMs(-5 * time.Minute), Jobs: []CiJobRecord{
		{Name: "gotest", Title: "Go tests", Status: CiStateRunning, StartedAt: cicdMs(-4 * time.Minute), Place: CiPlaceRemote, Why: "remote: computer loaded",
			WhyText: uimsg.Make("mission.ci.overflow.loaded"), Where: "github-actions run 101", Url: "https://github.com/o/r/actions/runs/101/job/9",
			Remote: []CiRemoteJob{{File: "ci.yml", Name: "Backend", RunId: 101, Url: "https://github.com/o/r/actions/runs/101/job/9", Status: CicdStepRunning}}},
		{Name: "lint", Title: "Lint", Status: CiStateSuccess, StartedAt: cicdMs(-5 * time.Minute), FinishedAt: cicdMs(-4 * time.Minute), Place: CiPlaceLocal, Why: "local: a heavy-work slot is open"},
	}})
	runs := []cicdGhRun{ghRunAt(101, "CI", "push", "fix/1234-export", "in_progress", "", cicdAt(-4*time.Minute), time.Minute)}
	jobs := map[int64][]cicdGhJob{
		101: {ghJobAt("Backend", "in_progress", "", cicdAt(-3*time.Minute), 0, ghStepAt(1, "Set up", "completed", "success"),
			ghStepAt(2, "go test", "in_progress", ""), ghStepAt(3, "Upload", "queued", ""))},
	}
	f.gh.set(runs, jobs)
	f.setSnapshot(runs, cicdPrs)
	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	answer := f.waitAnswer("the jobs of the remote run", func(a CicdLive) bool {
		run, ok := runById(a.Runs, "gh:101:1")
		return ok && len(run.Steps) == 1
	})
	ci, _ := runById(answer.Runs, "ci:ci-now")
	gotest := ci.Steps[0]
	if gotest.Place != CiPlaceRemote || gotest.Status != CicdStepRunning || gotest.Where != "github-actions run 101" || gotest.Why != "remote: computer loaded" || gotest.WhyText == nil {
		t.Fatalf("the job is handed over, and why: %+v", gotest)
	}
	if len(gotest.Remote) != 1 || gotest.Remote[0].Sub != "go test" || gotest.Remote[0].SubIndex != 2 || gotest.Remote[0].SubTotal != 3 {
		t.Fatalf("the step its remote job is at: %+v", gotest.Remote)
	}
	if ci.Now == nil || ci.Now.Step != "Go tests" || ci.Now.Sub != "go test" || ci.Now.SubIndex != 2 || ci.Now.SubTotal != 3 {
		t.Fatalf("the run is where its remote job is: %+v", ci.Now)
	}
	if lint := ci.Steps[1]; lint.Place != CiPlaceLocal || lint.Why != "local: a heavy-work slot is open" || len(lint.Remote) != 0 || lint.Back {
		t.Fatalf("a job that ran here says so, with its own reason, and names no remote job: %+v", lint)
	}
	gh, _ := runById(answer.Runs, "gh:101:1")
	if !reflect.DeepEqual(gh.Serves, []string{"Go tests"}) {
		t.Fatalf("the GitHub run says which jobs of the local CI it gives a verdict to: %+v", gh.Serves)
	}
}

// AC1: a job whose remote run has not started has begun nowhere: its step is still to do and says what it waits for, which
// is not the developer's turn, and the run says it when nothing else of it runs.
func TestAJobWaitingForItsRemoteRunIsToDoAndSaysWhatItWaitsFor(t *testing.T) {
	t.Parallel()
	waiting := CiJobRecord{Name: "gotest", Status: CiStateRunning, StartedAt: 1, Place: CiPlaceRemote, Wait: "waiting for the remote run of a1b2c3d to start",
		WaitText: uimsg.Make("mission.ci.overflow.waitStart", "sha", "a1b2c3d")}
	steps := ciJobSteps([]CiJobRecord{waiting}, nil)
	if steps[0].Status != CicdStepTodo || steps[0].Wait != waiting.Wait || steps[0].WaitText == nil || steps[0].Where != "" {
		t.Fatalf("the step waits for its run: %+v", steps[0])
	}
	if wait, text := ciWaitOf([]CiJobRecord{waiting}); wait != waiting.Wait || text == nil {
		t.Fatalf("and so does the run: %q %+v", wait, text)
	}
	local := CiJobRecord{Name: "lint", Status: CiStateRunning, StartedAt: 1, Place: CiPlaceLocal}
	if wait, _ := ciWaitOf([]CiJobRecord{waiting, local}); wait != "" {
		t.Fatalf("a run with a job going waits for nothing: %q", wait)
	}
	going := CiJobRecord{Name: "gotest", Status: CiStateRunning, StartedAt: 1, Place: CiPlaceRemote, Where: "github-actions run 7", Wait: "waiting for github-actions run 7"}
	if steps := ciJobSteps([]CiJobRecord{going}, nil); steps[0].Status != CicdStepRunning {
		t.Fatalf("a job whose remote run goes is running: %+v", steps[0])
	}
	if wait, _ := ciWaitOf([]CiJobRecord{going}); wait != "" {
		t.Fatalf("and its run waits for nothing: %q", wait)
	}
}

// AC1: a job that came back here carries the reason it did, a job that never left carries its own, and only the first is
// said to have come back.
func TestAJobThatCameBackSaysSoAndTheOthersDoNot(t *testing.T) {
	t.Parallel()
	back := CiJobRecord{Name: "gotest", Status: CiStateRunning, StartedAt: 1, Place: CiPlaceLocal, Back: true, Why: "local: no remote run ran ci.yml / Backend",
		WhyText: uimsg.Make("mission.ci.overflow.notCovered", "jobs", "ci.yml / Backend", "sha", "a1b2c3d")}
	here := CiJobRecord{Name: "lint", Status: CiStateRunning, StartedAt: 1, Place: CiPlaceLocal, Why: "local: a heavy-work slot is open"}
	steps := ciJobSteps([]CiJobRecord{back, here}, nil)
	if !steps[0].Back || steps[0].Why == "" || steps[0].WhyText == nil || steps[0].Place != CiPlaceLocal {
		t.Fatalf("it came back, and why: %+v", steps[0])
	}
	if steps[1].Back || steps[1].Why != "local: a heavy-work slot is open" || steps[1].Place != CiPlaceLocal {
		t.Fatalf("a job that never left did not come back: %+v", steps[1])
	}
}

// A run red because of a remote job says which one, and why, as its detail.
func TestARunRedBecauseOfARemoteJobSaysWhyAsItsDetail(t *testing.T) {
	t.Parallel()
	why := "the remote job Backend ended in failure in github-actions run 9160"
	rec := CiRunRecord{Id: "r", Status: CiStateFailure, Jobs: []CiJobRecord{
		{Name: "lint", Status: CiStateSuccess, Place: CiPlaceLocal},
		{Name: "gotest", Title: "Go tests", Status: CiStateFailure, Place: CiPlaceRemote, Where: "github-actions run 9160", Why: why,
			WhyText: uimsg.Make("mission.ci.overflow.remoteRed", "job", "Backend", "conclusion", "failure", "run", "9160")},
	}}
	run := ciRunToCicd(rec, nil)
	if run.Failure == nil || run.Failure.Step != "Go tests" || run.Failure.Detail != why || run.Failure.DetailText == nil || run.Failure.DetailText.Code != "mission.ci.overflow.remoteRed" {
		t.Fatalf("the failure names the step and says why: %+v", run.Failure)
	}
	rec.Error = "the worktree failed"
	if run = ciRunToCicd(rec, nil); run.Failure.Detail != rec.Error {
		t.Fatalf("what the run says itself comes first: %+v", run.Failure)
	}
}

// A remote job whose run the answer does not hold (an older one, a read that failed) keeps what the record says.
func TestJoinRemoteLeavesAJobWhoseGithubRunIsNotInTheAnswer(t *testing.T) {
	t.Parallel()
	ci := CicdRun{Id: "ci:1", Source: CicdSourceCi, Steps: []CicdStep{remoteStep("gotest", CicdStepRunning, "github-actions run 9", CicdRemote{Name: "Backend", RunId: 9, Status: CicdStepRunning})}}
	other := CicdRun{Id: "gh:5:1", Source: CicdSourceGithub, Ref: "5", Steps: []CicdStep{{Name: "Backend", Status: CicdStepRunning}}}
	runs := []CicdRun{ci, other}
	joinRemote(runs)
	if remote := runs[0].Steps[0].Remote[0]; remote.Sub != "" || remote.Status != CicdStepRunning {
		t.Fatalf("the record's own state stands: %+v", remote)
	}
	if len(runs[1].Serves) != 0 {
		t.Fatalf("a run no job was handed to serves none: %+v", runs[1].Serves)
	}
}
