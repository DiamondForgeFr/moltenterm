// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"reflect"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
)

// #2984 (FR-MC-053), AC-3: a run keeps, per job, the remote jobs that served it, and none of them is left "going" once the
// local job is settled: a red sibling, a wait that ran out, a cancel and an interrupted run all give the remote jobs that were
// not over a final state ("stopped"), and the jobs that were over keep theirs.

// twoRemoteJobs: gotest, run by two jobs of ci.yml, Backend and Frontend.
func twoRemoteJobs(marks string) string {
	return `{"name":"gotest","run":` + jsonString("touch '"+marks+"/gotest'") + `,"remotejobs":["` + remoteJobName("Backend") + `","` + remoteJobName("Frontend") + `"]}`
}

func remoteStatuses(jobs []CiRemoteJob) map[string]string {
	rtn := map[string]string{}
	for _, job := range jobs {
		rtn[job.Name] = job.Status
	}
	return rtn
}

func TestAnUnfinishedRemoteJobIsStoppedAndAFinishedOneKeepsItsState(t *testing.T) {
	t.Parallel()
	jobs := []CiRemoteJob{
		{Name: "Backend", Status: CicdStepDone, Conclusion: "success"},
		{Name: "Lint", Status: CicdStepFailed, Conclusion: "failure"},
		{Name: "Frontend", Status: CicdStepRunning},
		{Name: "Docs", Status: CicdStepTodo},
		{Name: "Deploy", Status: CicdStepWaiting},
	}
	before := append([]CiRemoteJob(nil), jobs...)
	got := remoteStatuses(stopRemote(jobs))
	want := map[string]string{"Backend": CicdStepDone, "Lint": CicdStepFailed, "Frontend": CiRemoteStopped, "Docs": CiRemoteStopped, "Deploy": CiRemoteStopped}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("every job that was not over is stopped, the others keep theirs: %+v", got)
	}
	if !reflect.DeepEqual(jobs, before) {
		t.Fatalf("the record the follower reads is not changed in place: %+v", jobs)
	}
	over := []CiRemoteJob{{Name: "Backend", Status: CicdStepDone}, {Name: "Frontend", Status: CiRemoteStopped}}
	if again := stopRemote(over); !reflect.DeepEqual(again, over) {
		t.Fatalf("stopping what is over changes nothing: %+v", again)
	}
	if stopRemote(nil) != nil {
		t.Fatal("a job with no remote job has none after")
	}
}

// GitHub ends a job with no verdict of its own (cancelled, stale): it is over, and is not "to do" for ever.
func TestARemoteJobGitHubEndedWithNoVerdictIsStopped(t *testing.T) {
	t.Parallel()
	for _, conclusion := range []string{"cancelled", "stale", ""} {
		job := remoteJobOf(remoteci.CommitJob{Path: ".github/workflows/ci.yml", Name: "Backend", RunId: 7, Status: "completed", Conclusion: conclusion})
		if job.Status != CiRemoteStopped || !job.over() {
			t.Fatalf("completed with %q: %+v", conclusion, job)
		}
	}
	queued := remoteJobOf(remoteci.CommitJob{Path: ".github/workflows/ci.yml", Name: "Backend", RunId: 7, Status: "queued"})
	if queued.Status != CicdStepTodo || queued.over() {
		t.Fatalf("a queued job is still to do: %+v", queued)
	}
}

// A red remote job ends the local job: its sibling that is still going on GitHub is not listed as going in the record.
func TestARedRemoteJobStopsItsSiblingsThatAreNotOver(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixtureOf(t, overflowSf, twoRemoteJobs, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(42, "in_progress", "", f.sha)}
		g.jobs[42] = []string{
			remoteJobJson("Backend", "completed", "failure", f.sha, 42),
			remoteJobJson("Frontend", "in_progress", "", f.sha, 42),
		}
	})
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	want := map[string]string{"Backend": CicdStepFailed, "Frontend": CiRemoteStopped}
	if job.Status != CiStateFailure || !reflect.DeepEqual(remoteStatuses(job.Remote), want) {
		t.Fatalf("red because of Backend, and Frontend is no longer going: %+v", job)
	}
}

// A wait that ran out is red, and the remote job that was still going is stopped, not "running" in the History for ever.
func TestAJobPastItsLimitStopsItsRemoteJobsThatAreNotOver(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixtureOf(t, overflowSf, twoRemoteJobs, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(44, "in_progress", "", f.sha)}
		g.jobs[44] = []string{
			remoteJobJson("Backend", "completed", "success", f.sha, 44),
			remoteJobJson("Frontend", "in_progress", "", f.sha, 44),
		}
	})
	f.c.remote.limit = time.Millisecond
	f.load(t)
	started := f.start(t)
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	want := map[string]string{"Backend": CicdStepDone, "Frontend": CiRemoteStopped}
	if job.Status != CiStateFailure || !reflect.DeepEqual(remoteStatuses(job.Remote), want) {
		t.Fatalf("red at the limit, Frontend stopped, Backend as it ended: %+v", job)
	}
}

// A run cancelled while its remote jobs are queued or going leaves none of them going.
func TestCancellingARunStopsItsRemoteJobs(t *testing.T) {
	t.Parallel()
	f := makeOverflowFixtureOf(t, overflowSf, twoRemoteJobs, "")
	f.gh.set(func(g *fakeRemoteGh) {
		g.pushed = true
		g.runs = []string{remoteRunJson(45, "in_progress", "", f.sha)}
		g.jobs[45] = []string{
			remoteJobJson("Backend", "in_progress", "", f.sha, 45),
			remoteJobJson("Frontend", "queued", "", f.sha, 45),
		}
	})
	f.load(t)
	started := f.start(t)
	f.waitJob(t, started.Id, "gotest", func(job CiJobRecord) bool {
		got := remoteStatuses(job.Remote)
		return got["Backend"] == CicdStepRunning && got["Frontend"] == CicdStepTodo
	})
	if err := f.c.Cancel(f.dir, started.Id); err != nil {
		t.Fatal(err)
	}
	f.unload()
	rec := waitCi(t, f.c, f.dir, started.Id)
	job := jobOf(rec, "gotest")
	want := map[string]string{"Backend": CiRemoteStopped, "Frontend": CiRemoteStopped}
	if job.Status != CiStateCancelled || !reflect.DeepEqual(remoteStatuses(job.Remote), want) {
		t.Fatalf("cancelled, and no remote job left going: %+v", job)
	}
}

// A run left running by a MoltenTerm that stopped reads as interrupted, and its remote jobs with it.
func TestARunLeftRunningStopsItsRemoteJobsToo(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":"true"}]}`)
	remote := []CiRemoteJob{
		{File: "ci.yml", Name: "Backend", RunId: 9, Status: CicdStepRunning},
		{File: "ci.yml", Name: "Frontend", RunId: 9, Status: CicdStepDone, Conclusion: "success"},
	}
	c.writeRecord(CiRunRecord{Id: "20260101-000000-bbbbbb", Dir: dir, Status: CiStateRunning, StartedAt: 1,
		Jobs: []CiJobRecord{{Name: "a", Status: CiStateRunning, Place: CiPlaceRemote, Remote: remote}}})
	runs := c.runs(dir)
	if len(runs) != 1 || runs[0].Jobs[0].Status != CiStateInterrupted {
		t.Fatalf("interrupted: %+v", runs)
	}
	want := map[string]string{"Backend": CiRemoteStopped, "Frontend": CicdStepDone}
	if got := remoteStatuses(runs[0].Jobs[0].Remote); !reflect.DeepEqual(got, want) {
		t.Fatalf("Backend is not going any more, Frontend keeps its end: %+v", got)
	}
}
