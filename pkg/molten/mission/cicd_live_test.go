// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"errors"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func ciJob(name string, lane string, status string, started time.Duration, took time.Duration) CiJobRecord {
	job := CiJobRecord{Name: name, Lane: lane, Status: status}
	if status != CiStateQueued {
		job.StartedAt = cicdMs(started)
	}
	if status == CiStateSuccess || status == CiStateFailure {
		job.FinishedAt = cicdMs(started + took)
	}
	return job
}

func goldPipeline() *molten.Pipeline {
	return &molten.Pipeline{Name: "orbit", Builds: []molten.PipelineBuild{{Id: "gold", Title: "Build gold", Phases: []molten.PipelinePhase{
		{Id: "compile", Title: "Compile"}, {Id: "package", Title: "Package", Text: "Packing the app"}, {Id: "notarize", Title: "Notarize"}}}}}
}

const cicdPrs = `[
 {"number":1234,"title":"Export to CSV","headRefName":"fix/1234-export","baseRefName":"develop","isCrossRepository":false,"url":"https://github.com/o/r/pull/1234","closingIssuesReferences":[{"number":1200}]},
 {"number":1300,"title":"Fork work","headRefName":"fix/1300-fork","baseRefName":"develop","isCrossRepository":true,"url":"https://github.com/o/r/pull/1300"}
]`

// The queue holds what runs on this computer and on GitHub, in one answer: the local CI at its job, a build at its phase,
// a GitHub run at the step of its job, what waits and the last four ends, whichever place they ended in.
func TestCicdLiveMergesLocalAndGithubRuns(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setPipeline(goldPipeline())

	earlierCi := func(id string, started time.Duration, lint time.Duration, test time.Duration) CiRunRecord {
		return CiRunRecord{Id: id, Dir: f.dir, Branch: "fix/1234-export", Status: CiStateSuccess, StartedAt: cicdMs(started), FinishedAt: cicdMs(started + lint + test),
			Jobs: []CiJobRecord{ciJob("lint", "web", CiStateSuccess, started, lint), ciJob("vitest", "web", CiStateSuccess, started+lint, test)}}
	}
	f.setCi(
		CiRunRecord{Id: "ci-now", Dir: f.dir, Sha: "a1b2c3d4", Branch: "fix/1234-export", Status: CiStateRunning, StartedAt: cicdMs(-5 * time.Minute), Jobs: []CiJobRecord{
			ciJob("lint", "web", CiStateSuccess, -5*time.Minute, 2*time.Minute), ciJob("vitest", "web", CiStateRunning, -3*time.Minute, 0), ciJob("gotest", "go", CiStateQueued, 0, 0)}},
		earlierCi("ci-old-1", -2*time.Hour, time.Minute, 4*time.Minute),
		earlierCi("ci-old-2", -3*time.Hour, 3*time.Minute, 6*time.Minute),
	)
	f.setRuns(RunRecord{Id: "build-now", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", Title: "Build gold", Commit: "feedbeef", State: RunStateRunning, StartedAt: cicdMs(-3 * time.Minute),
		Phases: []string{"compile", "package"}, PhaseAt: []int64{cicdMs(-3 * time.Minute), cicdMs(-time.Minute)}},
		RunRecord{Id: "build-old", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", Title: "Build gold", State: RunStateSuccess, StartedAt: cicdMs(-4 * time.Hour), FinishedAt: cicdMs(-4*time.Hour + 10*time.Minute),
			Phases: []string{"compile", "package", "notarize"}, PhaseAt: []int64{cicdMs(-4 * time.Hour), cicdMs(-4*time.Hour + 4*time.Minute), cicdMs(-4*time.Hour + 7*time.Minute)}})

	runs := []cicdGhRun{
		ghRunAt(101, "CI", "pull_request", "fix/1234-export", "in_progress", "", cicdAt(-2*time.Minute), time.Minute),
		ghRunAt(102, "CI", "push", "develop", "queued", "", cicdAt(-time.Minute), 0),
		ghRunAt(95, "CI", "pull_request", "fix/1100-a", "completed", "success", cicdAt(-5*time.Hour), 8*time.Minute),
		ghRunAt(96, "CI", "pull_request", "fix/1101-b", "completed", "success", cicdAt(-6*time.Hour), 9*time.Minute),
		ghRunAt(97, "CI", "pull_request", "fix/1102-c", "completed", "success", cicdAt(-7*time.Hour), 10*time.Minute),
		ghRunAt(98, "CI", "push", "develop", "completed", "success", cicdAt(-9*time.Hour), 7*time.Minute),
	}
	jobs := map[int64][]cicdGhJob{
		101: {ghJobAt("Lint", "completed", "success", cicdAt(-2*time.Minute), time.Minute),
			ghJobAt("Backend", "in_progress", "", cicdAt(-time.Minute), 0, ghStepAt(1, "Set up", "completed", "success"), ghStepAt(2, "go test", "in_progress", ""), ghStepAt(3, "Upload", "queued", ""))},
		95: {ghJobAt("Backend", "completed", "success", cicdAt(-5*time.Hour), 4*time.Minute)},
		96: {ghJobAt("Backend", "completed", "success", cicdAt(-6*time.Hour), 6*time.Minute)},
		97: {ghJobAt("Backend", "completed", "success", cicdAt(-7*time.Hour), 5*time.Minute)},
	}
	f.gh.set(runs, jobs)
	f.setSnapshot(runs, cicdPrs)

	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	answer := f.waitAnswer("the jobs of the run in progress", func(a CicdLive) bool {
		run, ok := runById(a.Runs, "gh:101:1")
		return ok && len(run.Steps) == 2 && run.Steps[1].UsualMs > 0
	})

	if !sameStrings(runIds(answer.Runs), []string{"ci:ci-now", "run:build-now", "gh:101:1"}) {
		t.Fatalf("what runs, the longest first: %v", runIds(answer.Runs))
	}
	if !sameStrings(runIds(answer.Queued), []string{"gh:102:1"}) || answer.Queued[0].State != CicdStateQueued {
		t.Fatalf("what waits: %v", runIds(answer.Queued))
	}
	if answer.Summary.Running != 3 || answer.Summary.Queued != 1 || answer.Summary.Failed != 0 {
		t.Fatalf("the summary counts what the lists hold: %+v", answer.Summary)
	}
	if wanted := []string{"ci:ci-old-1", "ci:ci-old-2", "run:build-old", "gh:95:1"}; !sameStrings(runIds(answer.Recent), wanted) {
		t.Fatalf("the last four ends, newest first, whichever place they ended in: %v, want %v", runIds(answer.Recent), wanted)
	}

	ci, _ := runById(answer.Runs, "ci:ci-now")
	if ci.Place != CicdPlaceLocal || ci.Source != CicdSourceCi || ci.Branch != "fix/1234-export" || !ci.Cancel || ci.ActionId != "ci" {
		t.Fatalf("the local CI run: %+v", ci)
	}
	if len(ci.Steps) != 3 || ci.Steps[0].Status != CicdStepDone || ci.Steps[1].Status != CicdStepRunning || ci.Steps[2].Status != CicdStepTodo || ci.Steps[1].Lane != "web" {
		t.Fatalf("the CI's jobs are the bar's segments: %+v", ci.Steps)
	}
	if ci.Now == nil || ci.Now.Step != "vitest" || ci.Now.Index != 1 {
		t.Fatalf("the CI's running job: %+v", ci.Now)
	}
	if ci.Steps[0].UsualMs != 120000 || ci.Steps[1].UsualMs != 300000 {
		t.Fatalf("a job's usual duration is the median of its green runs (lint 1, 2 and 3 min, vitest 4 and 6 min): %+v", ci.Steps)
	}
	if ci.Ticket != 1200 || ci.Pr == nil || ci.Pr.Number != 1234 {
		t.Fatalf("a run on a pull request's branch is the pull request's, its ticket the linked issue's and not the branch's number: %+v", ci)
	}

	build, _ := runById(answer.Runs, "run:build-now")
	if build.Source != CicdSourceBuild || build.ActionId != "build:gold" || build.Name != "Build gold" || build.UsualMs != 10*60*1000 {
		t.Fatalf("the build, measured against the build before: %+v", build)
	}
	phases := []string{}
	for _, step := range build.Steps {
		phases = append(phases, step.Id+":"+step.Status)
	}
	if !sameStrings(phases, []string{"compile:done", "package:running", "notarize:todo"}) || build.Steps[1].Text != "Packing the app" || build.Steps[0].UsualMs != 4*60*1000 {
		t.Fatalf("the declared phases all show from the start: %v %+v", phases, build.Steps)
	}
	if build.Now == nil || build.Now.Step != "Package" {
		t.Fatalf("the build's phase: %+v", build.Now)
	}

	gh, _ := runById(answer.Runs, "gh:101:1")
	if gh.Place != CicdPlaceGithub || gh.Name != "CI" || gh.Event != "pull_request" || gh.UsualMs != 9*60*1000 {
		t.Fatalf("the GitHub run, measured against its last green runs (8, 9 and 10 min): %+v", gh)
	}
	if gh.Now == nil || gh.Now.Step != "Backend" || gh.Now.Sub != "go test" || gh.Now.SubIndex != 2 || gh.Now.SubTotal != 3 {
		t.Fatalf("the step the GitHub job is at: %+v", gh.Now)
	}
	if gh.Steps[1].UsualMs != 5*60*1000 || gh.Ticket != 1200 || gh.Pr == nil || gh.Pr.Title != "Export to CSV" {
		t.Fatalf("the job's usual duration, the pull request and its ticket: %+v", gh)
	}
	if !answer.GithubLive || answer.GithubState != GithubStateOk || answer.Repo != "o/r" {
		t.Fatalf("GitHub is read live: %+v", answer)
	}
	for _, key := range []string{"ci", "build:gold", "workflow:ci.yml"} {
		if _, ok := answer.Lasts[key]; !ok {
			t.Fatalf("the last run of %s is missing: %v", key, answer.Lasts)
		}
	}
	if last := answer.Lasts["build:gold"]; last.State != CicdStateRunning || last.Step != "Package" || last.Progress <= 0 || last.Progress >= 1 {
		t.Fatalf("the build's last run is the one going, with its progress: %+v", last)
	}
	if last := answer.Lasts["workflow:ci.yml"]; last.RunId != "gh:101:1" || last.State != CicdStateRunning {
		t.Fatalf("a workflow's last run, found by its name: %+v", last)
	}
}

// A branch the fork opened is no pull request of the project: its number is not read as a ticket either.
func TestCicdLiveTicketFallsBackOnTheBranchNumber(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	runs := []cicdGhRun{
		ghRunAt(1, "CI", "push", "feature/77-thing", "in_progress", "", cicdAt(-time.Minute), 0),
		ghRunAt(2, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0),
	}
	f.gh.set(runs, nil)
	f.setSnapshot(runs, cicdPrs)
	answer, err := f.c.Get(CicdLiveRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	branch, _ := runById(answer.Runs, "gh:1:1")
	trunk, _ := runById(answer.Runs, "gh:2:1")
	if branch.Ticket != 77 || branch.Pr != nil {
		t.Fatalf("no pull request: the ticket is the one the branch names: %+v", branch)
	}
	if trunk.Ticket != 0 {
		t.Fatalf("the trunk names no ticket: %+v", trunk)
	}
}

// NFR-MC-009: GitHub's active runs are read every 20 s while a panel shows the project and a run is active, and the
// collector's cadence holds the rest of the time.
func TestCicdGithubReaderReadsEvery20sWhileAPanelShowsAnActiveRun(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := ghRunAt(201, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
	f.gh.set([]cicdGhRun{running}, map[int64][]cicdGhJob{201: {ghJobAt("Backend", "in_progress", "", cicdAt(-time.Minute), 0, ghStepAt(1, "go test", "in_progress", ""))}})
	f.setSnapshot([]cicdGhRun{running}, "")

	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the first read and the wait for the next", func() bool { return f.waitCount() == 1 })
	if waits := f.waited(); waits[0] != 20*time.Second || f.gh.listCount() != 1 {
		t.Fatalf("one read, then 20 s: %v, %d lists", waits, f.gh.listCount())
	}

	f.tick()
	waitUntil(t, "the second read", func() bool { return f.gh.listCount() == 2 && f.waitCount() == 2 })
	if waits := f.waited(); waits[1] != 20*time.Second || f.gh.viewCount(201) != 2 {
		t.Fatalf("a running run's jobs are read at each read: %v, %d views", waits, f.gh.viewCount(201))
	}

	done := ghRunAt(201, "CI", "push", "develop", "completed", "success", cicdAt(-time.Minute), 3*time.Minute)
	f.gh.set([]cicdGhRun{done}, map[int64][]cicdGhJob{201: {ghJobAt("Backend", "completed", "success", cicdAt(-time.Minute), 3*time.Minute)}})
	f.tick()
	waitCicdIdle(t, f.c)
	if f.gh.listCount() != 3 || f.waitCount() != 2 {
		t.Fatalf("nothing runs any more: the reader stops, and the collector's cadence holds: %d lists, %v", f.gh.listCount(), f.waited())
	}
	answer, _ := f.latest()
	if len(answer.Runs) != 0 || len(answer.Recent) == 0 || answer.Recent[0].Id != "gh:201:1" || answer.Recent[0].State != CicdStateSuccess {
		t.Fatalf("the run that ended is the last end: %+v", answer)
	}
	if len(answer.Recent[0].Steps) != 1 || answer.Recent[0].Steps[0].Status != CicdStepDone {
		t.Fatalf("its jobs are read as they ended: %+v", answer.Recent[0].Steps)
	}

	calls := f.gh.callCount()
	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	waitCicdIdle(t, f.c)
	if f.gh.callCount() != calls {
		t.Fatalf("with nothing running, a panel's ask reads nothing of GitHub: %d calls, was %d", f.gh.callCount(), calls)
	}
}

func TestCicdGithubReaderStopsWhenNoPanelShowsTheProject(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := ghRunAt(301, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the first read and the wait for the next", func() bool { return f.waitCount() == 1 })

	f.setNow(cicdAt(cicdWatchWindow + time.Second))
	f.tick()
	waitCicdIdle(t, f.c)
	if f.gh.listCount() != 1 {
		t.Fatalf("a run is still active but nobody shows the project: GitHub is not read again: %d lists", f.gh.listCount())
	}
}

func TestCicdPassiveAskReadsNothingOfGithubAndShowsNothing(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := ghRunAt(401, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	answer, err := f.c.Get(CicdLiveRequest{Dir: f.dir, Passive: true})
	if err != nil {
		t.Fatal(err)
	}
	waitCicdIdle(t, f.c)
	if f.gh.callCount() != 0 || f.c.projects[f.dir].watched(f.c.now()) {
		t.Fatalf("an agent asking is no panel showing: %d gh calls", f.gh.callCount())
	}
	if _, ok := runById(answer.Runs, "gh:401:1"); !ok || answer.GithubLive {
		t.Fatalf("it reads what the collector knows: %+v", answer)
	}
}

func TestCicdSnapshotOfAShownProjectStartsTheReaderAndAnUnshownOneOnlyMarksItStale(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setSnapshot(nil, "")
	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	waitCicdIdle(t, f.c)
	if f.gh.callCount() != 0 {
		t.Fatalf("nothing runs: %d gh calls", f.gh.callCount())
	}

	running := ghRunAt(501, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.c.SnapshotChanged(f.snap)
	waitUntil(t, "the reader to start on the collector's news", func() bool { return f.gh.listCount() == 1 })
	f.waitAnswer("the run that began", func(a CicdLive) bool { _, ok := runById(a.Runs, "gh:501:1"); return ok })
	waitUntil(t, "the reader to wait for its next read", func() bool { return f.waitCount() == 1 })

	f.setNow(cicdAt(time.Hour))
	f.tick()
	waitCicdIdle(t, f.c)
	before := f.publishedCount()
	finished := ghRunAt(501, "CI", "push", "develop", "completed", "success", cicdAt(-time.Minute), time.Minute)
	f.setSnapshot([]cicdGhRun{finished}, "")
	f.setSnapshotAt(cicdMs(time.Hour + time.Minute))
	f.c.SnapshotChanged(f.snap)
	waitCicdIdle(t, f.c)
	if f.publishedCount() != before {
		t.Fatalf("nobody shows the project: nothing is built or published for it")
	}
	answer, err := f.c.Get(CicdLiveRequest{Dir: f.dir, Passive: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, running := runById(answer.Runs, "gh:501:1"); running || len(answer.Recent) == 0 || answer.Recent[0].Id != "gh:501:1" {
		t.Fatalf("the next ask builds what the collector read meanwhile: %+v", answer)
	}
}

func TestCicdLiveSaysWhenGithubCannotBeRead(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.lock.Lock()
	f.snap = Snapshot{Dir: f.dir, GithubAt: cicdMs(0), Github: &GithubSnapshot{State: GithubStateNoGh, Message: "gh is not installed"}}
	f.haveSnap = true
	f.lock.Unlock()
	f.setCi(CiRunRecord{Id: "ci-1", Dir: f.dir, Branch: "feature/2-x", Status: CiStateRunning, StartedAt: cicdMs(-time.Minute), Jobs: []CiJobRecord{ciJob("lint", "", CiStateRunning, -time.Minute, 0)}})
	answer, err := f.c.Get(CicdLiveRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	waitCicdIdle(t, f.c)
	if answer.GithubState != GithubStateNoGh || answer.GithubMessage != "gh is not installed" || answer.GithubLive {
		t.Fatalf("the reason GitHub's rows are missing: %+v", answer)
	}
	if !sameStrings(runIds(answer.Runs), []string{"ci:ci-1"}) || f.gh.callCount() != 0 {
		t.Fatalf("the local runs still show, and gh is not called: %v, %d calls", runIds(answer.Runs), f.gh.callCount())
	}
}

func TestCicdReaderGivesUpAfterFailedReadsAndLeavesGithubToTheCollector(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := ghRunAt(601, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
	f.setSnapshot([]cicdGhRun{running}, "")
	f.gh.lock.Lock()
	f.gh.err = errors.New("HTTP 502")
	f.gh.lock.Unlock()
	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < cicdReadFailuresMax-1; i++ {
		waitUntil(t, "the reader to wait", func() bool { return f.waitCount() == i+1 })
		f.tick()
	}
	waitCicdIdle(t, f.c)
	if f.gh.listCount() != 0 || f.waitCount() != cicdReadFailuresMax-1 {
		t.Fatalf("the reader stops after %d failed reads: %d waits", cicdReadFailuresMax, f.waitCount())
	}
	answer, _ := f.latest()
	if answer.GithubMessage != "HTTP 502" {
		t.Fatalf("the failure is said: %q", answer.GithubMessage)
	}
	if _, ok := runById(answer.Runs, "gh:601:1"); !ok {
		t.Fatalf("what the collector knew stays: %v", runIds(answer.Runs))
	}
}

func TestCicdChangedRebuildsOnlyWhenAnythingChanged(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setCi(CiRunRecord{Id: "ci-1", Dir: f.dir, Branch: "feature/2-x", Status: CiStateRunning, StartedAt: cicdMs(-time.Minute), Jobs: []CiJobRecord{ciJob("lint", "", CiStateRunning, -time.Minute, 0)}})
	first, err := f.c.Get(CicdLiveRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	waitCicdIdle(t, f.c)
	before := f.publishedCount()
	f.c.Changed(f.dir)
	waitCicdIdle(t, f.c)
	if f.publishedCount() != before {
		t.Fatalf("a change that leaves the answer as it was publishes nothing: %d, was %d", f.publishedCount(), before)
	}

	f.setCi(CiRunRecord{Id: "ci-1", Dir: f.dir, Branch: "feature/2-x", Status: CiStateSuccess, StartedAt: cicdMs(-time.Minute), FinishedAt: cicdMs(0), Jobs: []CiJobRecord{ciJob("lint", "", CiStateSuccess, -time.Minute, time.Minute)}})
	f.c.Changed(f.dir)
	second := f.waitAnswer("the CI's end", func(a CicdLive) bool { return len(a.Runs) == 0 })
	if second.Rev <= first.Rev || len(second.Recent) != 1 || second.Recent[0].State != CicdStateSuccess {
		t.Fatalf("a change is one new revision: %d then %d, %+v", first.Rev, second.Rev, second.Recent)
	}
	if got, _ := f.c.Get(CicdLiveRequest{Dir: f.dir}); got.Rev != second.Rev {
		t.Fatalf("a panel that asks reads the answer the event carried: %d, was %d", got.Rev, second.Rev)
	}
}
