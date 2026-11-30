// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func redJobs(id int64) []cicdGhJob {
	return []cicdGhJob{
		ghJobAt("Lint", "completed", "success", cicdAt(-time.Hour), time.Minute),
		ghJobAt("Backend", "completed", "failure", cicdAt(-time.Hour), 5*time.Minute, ghStepAt(1, "Set up", "completed", "success"), ghStepAt(2, "go test "+strconv.FormatInt(id, 10), "completed", "failure")),
	}
}

// A red run of the trunk, the release branch, a scheduled workflow or a release tag stays in the queue until the developer
// dismisses it or the same workflow passes on the same branch; a red pull request run is the Integration card's.
func TestCicdRedRunsStayUntilDismissedOrTheSameRunPasses(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setPipeline(&molten.Pipeline{Name: "orbit"})
	runs := []cicdGhRun{
		ghRunAt(53, "CI", "pull_request", "fix/9-x", "completed", "failure", cicdAt(-30*time.Minute), 10*time.Minute),
		ghRunAt(50, "CI", "push", "develop", "completed", "failure", cicdAt(-time.Hour), 10*time.Minute),
		ghRunAt(51, "Nightly", "schedule", "develop", "completed", "failure", cicdAt(-2*time.Hour), 10*time.Minute),
		ghRunAt(52, "Release", "push", "v1.0.0-3", "completed", "failure", cicdAt(-3*time.Hour), 10*time.Minute),
		ghRunAt(55, "Lint", "push", "develop", "completed", "success", cicdAt(-4*time.Hour), 10*time.Minute),
		ghRunAt(54, "Lint", "push", "develop", "completed", "failure", cicdAt(-5*time.Hour), 10*time.Minute),
		ghRunAt(56, "CI", "push", "main", "completed", "failure", cicdAt(-6*time.Hour), 10*time.Minute),
	}
	jobs := map[int64][]cicdGhJob{}
	for _, run := range runs {
		jobs[run.DatabaseId] = redJobs(run.DatabaseId)
	}
	f.gh.set(runs, jobs)
	f.setSnapshot(runs, "")

	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	answer := f.waitAnswer("why the red runs failed", func(a CicdLive) bool {
		run, ok := runById(a.Runs, "gh:50:1")
		return ok && run.Failure != nil
	})
	if want := []string{"gh:50:1", "gh:51:1", "gh:52:1", "gh:56:1"}; !sameStrings(runIds(answer.Runs), want) {
		t.Fatalf("held: the trunk's, the scheduled one's, the release tag's and the release branch's, newest first: %v, want %v", runIds(answer.Runs), want)
	}
	for _, run := range answer.Runs {
		if !run.Pinned || run.State != CicdStateFailure || run.Rerun == nil || !run.Rerun.Failed {
			t.Fatalf("a held run is red, held and can run its failed jobs again: %+v", run)
		}
	}
	if failure := answer.Runs[0].Failure; failure.Step != "Backend" || failure.Sub != "go test 50" {
		t.Fatalf("why it failed, from the jobs gh read once: %+v", failure)
	}
	if want := []string{"gh:53:1", "gh:55:1", "gh:54:1"}; !sameStrings(runIds(answer.Recent), want) {
		t.Fatalf("a red pull request run and a red run a later one passed over are only ends: %v, want %v", runIds(answer.Recent), want)
	}
	if answer.Summary.Failed != 4 || answer.Summary.Running != 0 {
		t.Fatalf("the pill counts the runs held: %+v", answer.Summary)
	}
	if f.gh.listCount() != 0 {
		t.Fatalf("no run is active: GitHub keeps the collector's cadence, only the red runs' jobs are read: %d lists", f.gh.listCount())
	}
	if views := f.gh.viewCount(50); views != 1 {
		t.Fatalf("a completed run's jobs are read once: %d", views)
	}

	if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: "gh:50:1"}); err != nil {
		t.Fatal(err)
	}
	answer, _ = f.latest()
	if want := []string{"gh:51:1", "gh:52:1", "gh:56:1"}; !sameStrings(runIds(answer.Runs), want) || answer.Summary.Failed != 3 {
		t.Fatalf("a dismissed run leaves the queue and the pill: %v %+v", runIds(answer.Runs), answer.Summary)
	}
	if _, ok := runById(answer.Recent, "gh:50:1"); ok {
		t.Fatalf("it does not come back among the last ends: %v", runIds(answer.Recent))
	}

	restarted := MakeCicd(nil, nil, nil, f.gh.runner(), f.c.masks, nil)
	restarted.sources = f.c.sources
	restarted.takeSnapshot(f.dir)
	if got := restarted.build(f.dir); !sameStrings(runIds(got.Runs), []string{"gh:51:1", "gh:52:1", "gh:56:1"}) {
		t.Fatalf("the mask is kept with the project, not with the app's run: %v", runIds(got.Runs))
	}

	again := append([]cicdGhRun{ghRunAt(70, "CI", "push", "develop", "completed", "failure", cicdAt(-10*time.Minute), 5*time.Minute)}, runs...)
	f.gh.set(again, jobs)
	f.setSnapshot(again, "")
	f.c.SnapshotChanged(f.snap)
	answer = f.waitAnswer("the next failure", func(a CicdLive) bool { _, ok := runById(a.Runs, "gh:70:1"); return ok })
	if want := []string{"gh:70:1", "gh:51:1", "gh:52:1", "gh:56:1"}; !sameStrings(runIds(answer.Runs), want) {
		t.Fatalf("the next failure of the same workflow on the same branch is another run, and it comes back: %v", runIds(answer.Runs))
	}
}

// The jobs of a red run gh cannot read (the run is gone, GitHub refuses) are not asked for at every ask of every panel.
func TestCicdRedRunWhoseJobsCannotBeReadIsNotAskedAgainAtEveryAsk(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	red := ghRunAt(90, "CI", "push", "develop", "completed", "failure", cicdAt(-time.Hour), 10*time.Minute)
	f.gh.set([]cicdGhRun{red}, nil)
	f.gh.failJobsOf(90, errors.New("HTTP 404"))
	f.setSnapshot([]cicdGhRun{red}, "")

	ask := func() {
		t.Helper()
		if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
			t.Fatal(err)
		}
		waitCicdIdle(t, f.c)
	}
	ask()
	if f.gh.viewCount(90) != 1 {
		t.Fatalf("its jobs are asked for once: %d", f.gh.viewCount(90))
	}
	ask()
	ask()
	if f.gh.viewCount(90) != 1 {
		t.Fatalf("a panel asking every 15 s does not ask GitHub every 15 s: %d", f.gh.viewCount(90))
	}
	answer, _ := f.c.Get(CicdLiveRequest{Dir: f.dir})
	if run, ok := runById(answer.Runs, "gh:90:1"); !ok || run.Failure != nil {
		t.Fatalf("the run is held without the step that failed: %+v", run)
	}

	f.setNow(cicdAt(cicdGhUsualRetry + time.Second))
	f.gh.failJobsOf(90, nil)
	f.gh.set([]cicdGhRun{red}, map[int64][]cicdGhJob{90: redJobs(90)})
	ask()
	answer, _ = f.latest()
	if run, _ := runById(answer.Runs, "gh:90:1"); run.Failure == nil || run.Failure.Sub != "go test 90" {
		t.Fatalf("it is tried again after a while: %+v", run)
	}
}

func TestCicdDismissRefusesWhatIsNotARedRunOfTheQueue(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	running := ghRunAt(80, "CI", "push", "develop", "in_progress", "", cicdAt(-time.Minute), 0)
	f.gh.set([]cicdGhRun{running}, nil)
	f.setSnapshot([]cicdGhRun{running}, "")
	if _, err := f.c.Get(CicdLiveRequest{Dir: f.dir}); err != nil {
		t.Fatal(err)
	}
	if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: "gh:80:1"}); err == nil || !strings.Contains(err.Error(), "still going") {
		t.Fatalf("a run going is cancelled, not dismissed: %v", err)
	}
	if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: "gh:999:1"}); err == nil || !strings.Contains(err.Error(), "not in the project's queue") {
		t.Fatalf("an unknown run: %v", err)
	}
	if err := f.c.Dismiss(CicdDismissRequest{Dir: "relative/dir", Id: "gh:80:1"}); err == nil {
		t.Fatalf("a project folder is an absolute path")
	}
	if dismissed := f.c.masks.Dismissed(f.dir); len(dismissed) != 0 {
		t.Fatalf("a refusal masks nothing: %v", dismissed)
	}
}

// This computer's red runs are held the same way: a build that failed until it is closed (the Project band's rule), the
// local CI's until a later run on the same branch passes.
func TestCicdLocalRedRunsAreHeldLikeTheProjectBandHoldsThem(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setPipeline(goldPipeline())
	finishedCi := func(id string, branch string, status string, ended time.Duration) CiRunRecord {
		return CiRunRecord{Id: id, Dir: f.dir, Branch: branch, Status: status, StartedAt: cicdMs(ended - time.Minute), FinishedAt: cicdMs(ended),
			Jobs: []CiJobRecord{ciJob("lint", "", status, ended-time.Minute, time.Minute)}}
	}
	f.setCi(
		finishedCi("ci-a-green", "feature/1-a", CiStateSuccess, -10*time.Minute),
		finishedCi("ci-b-red", "feature/2-b", CiStateFailure, -20*time.Minute),
		finishedCi("ci-a-red", "feature/1-a", CiStateFailure, -30*time.Minute),
		finishedCi("ci-c-cancelled", "feature/3-c", CiStateCancelled, -40*time.Minute),
		finishedCi("ci-d-interrupted", "feature/4-d", CiStateInterrupted, -50*time.Minute),
	)
	f.setRuns(
		RunRecord{Id: "b-red", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", Title: "Build gold", State: RunStateFailure, StartedAt: cicdMs(-70 * time.Minute), FinishedAt: cicdMs(-60 * time.Minute),
			Phases: []string{"compile", "package"}, PhaseAt: []int64{cicdMs(-70 * time.Minute), cicdMs(-65 * time.Minute)}, Stopped: "the build took too long"},
		RunRecord{Id: "s-lost", Dir: f.dir, Kind: RunKindStep, StepId: "deploy-prod", Title: "Deploy to production", State: RunStateLost, StartedAt: cicdMs(-90 * time.Minute), FinishedAt: cicdMs(-80 * time.Minute)},
	)
	answer, err := f.c.Get(CicdLiveRequest{Dir: f.dir})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"ci:ci-b-red", "ci:ci-d-interrupted", "run:b-red", "run:s-lost"}
	if !sameStrings(runIds(answer.Runs), want) {
		t.Fatalf("held: a red CI nothing passed over (an interrupted one too), a failed build, a lost step: %v, want %v", runIds(answer.Runs), want)
	}
	build, _ := runById(answer.Runs, "run:b-red")
	if build.Failure == nil || build.Failure.Step != "Package" || build.Failure.Detail != "the build took too long" {
		t.Fatalf("a build says where it failed and why it stopped: %+v", build.Failure)
	}
	if lost, _ := runById(answer.Runs, "run:s-lost"); lost.State != CicdStateInterrupted || lost.ActionId != "step:deploy-prod" {
		t.Fatalf("a run whose process is gone is interrupted: %+v", lost)
	}
	if _, ok := runById(answer.Recent, "ci:ci-c-cancelled"); !ok {
		t.Fatalf("a cancelled run is no failure, only an end: %v", runIds(answer.Recent))
	}

	if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: "run:b-red"}); err != nil {
		t.Fatal(err)
	}
	if !f.closed["b-red"] {
		t.Fatalf("a build is dismissed the way the Project band closes it")
	}
	if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: "ci:ci-b-red"}); err != nil {
		t.Fatal(err)
	}
	answer, _ = f.latest()
	if want := []string{"ci:ci-d-interrupted", "run:s-lost"}; !sameStrings(runIds(answer.Runs), want) || answer.Summary.Failed != 2 {
		t.Fatalf("what was dismissed is gone: %v %+v", runIds(answer.Runs), answer.Summary)
	}
}

func TestCicdMasksAreKeptPerProjectAndTheOldestForgotten(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	masks := MakeCicdMasks(dir)
	tick := int64(0)
	masks.now = func() time.Time { tick++; return time.UnixMilli(tick) }
	if err := masks.Dismiss("/p/one", "gh:1:1"); err != nil {
		t.Fatal(err)
	}
	if err := masks.Dismiss("/p/two", "gh:2:1"); err != nil {
		t.Fatal(err)
	}
	reopened := MakeCicdMasks(dir)
	if got := reopened.Dismissed("/p/one"); len(got) != 1 || !got["gh:1:1"] {
		t.Fatalf("a project's masks: %v", got)
	}
	if got := reopened.Dismissed("/p/two"); len(got) != 1 || !got["gh:2:1"] {
		t.Fatalf("another project's: %v", got)
	}
	for i := 0; i < cicdMasksMax+20; i++ {
		if err := masks.Dismiss("/p/one", "gh:"+strconv.Itoa(1000+i)+":1"); err != nil {
			t.Fatal(err)
		}
	}
	kept := MakeCicdMasks(dir).Dismissed("/p/one")
	if len(kept) != cicdMasksMax || kept["gh:1:1"] || !kept["gh:"+strconv.Itoa(1000+cicdMasksMax+19)+":1"] {
		t.Fatalf("the oldest masks are forgotten, the newest kept: %d", len(kept))
	}
	if got := MakeCicdMasks("").Dismissed("/p/one"); len(got) != 0 {
		t.Fatalf("a mask kept nowhere is not shared: %v", got)
	}
}
