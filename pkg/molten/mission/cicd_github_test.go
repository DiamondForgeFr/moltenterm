// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"testing"
	"time"
)

func TestGhRunStateSaysEveryRunInTheWordsOfEverySource(t *testing.T) {
	t.Parallel()
	cases := []struct {
		status     string
		conclusion string
		want       string
	}{
		{"in_progress", "", CicdStateRunning},
		{"queued", "", CicdStateQueued},
		{"requested", "", CicdStateQueued},
		{"pending", "", CicdStateQueued},
		{"waiting", "", CicdStateWaiting},
		{"completed", "success", CicdStateSuccess},
		{"completed", "failure", CicdStateFailure},
		{"completed", "timed_out", CicdStateFailure},
		{"completed", "startup_failure", CicdStateFailure},
		{"completed", "cancelled", CicdStateCancelled},
		{"completed", "skipped", CicdStateNeutral},
		{"completed", "neutral", CicdStateNeutral},
		{"completed", "action_required", CicdStateWaiting},
	}
	for _, c := range cases {
		if got := cicdGhRunState(cicdGhRun{Status: c.status, Conclusion: c.conclusion}); got != c.want {
			t.Errorf("%s/%s: %s, want %s", c.status, c.conclusion, got, c.want)
		}
	}
}

func TestGhRunToCicdShowsTheJobAndTheStepItIsAt(t *testing.T) {
	t.Parallel()
	run := ghRunAt(101, "CI", "pull_request", "fix/1234-export", "in_progress", "", cicdAt(-3*time.Minute), time.Minute)
	jobs := []cicdGhJob{
		ghJobAt("Lint", "completed", "success", cicdAt(-3*time.Minute), time.Minute),
		ghJobAt("Backend", "in_progress", "", cicdAt(-2*time.Minute), 0,
			ghStepAt(1, "Set up job", "completed", "success"), ghStepAt(2, "Checkout", "completed", "success"), ghStepAt(3, "Build", "completed", "success"),
			ghStepAt(4, "go test", "in_progress", ""), ghStepAt(5, "Upload", "queued", ""), ghStepAt(6, "Cache", "queued", ""), ghStepAt(7, "Complete job", "queued", "")),
		ghJobAt("Frontend", "queued", "", cicdAt(0), 0),
	}
	got := ghRunToCicd(run, jobs, map[string]int64{"Backend": 240000}, 540000)
	if got.Id != "gh:101:1" || got.Source != CicdSourceGithub || got.Place != CicdPlaceGithub || got.State != CicdStateRunning || got.UsualMs != 540000 {
		t.Fatalf("the run: %+v", got)
	}
	statuses := []string{}
	for _, step := range got.Steps {
		statuses = append(statuses, step.Name+":"+step.Status)
	}
	if !sameStrings(statuses, []string{"Lint:done", "Backend:running", "Frontend:todo"}) {
		t.Fatalf("the jobs are the bar's segments: %v", statuses)
	}
	if got.Steps[1].UsualMs != 240000 || len(got.Steps[1].Substeps) != 7 {
		t.Fatalf("the job's usual duration and steps: %+v", got.Steps[1])
	}
	if got.Now == nil || got.Now.Step != "Backend" || got.Now.Sub != "go test" || got.Now.SubIndex != 4 || got.Now.SubTotal != 7 || got.Now.Index != 1 {
		t.Fatalf("where the run is: %+v", got.Now)
	}
	if got.Failure != nil || got.Rerun != nil {
		t.Fatalf("a run going has no failure: %+v", got)
	}
}

func TestGhRunToCicdSaysWhyARedRunFailed(t *testing.T) {
	t.Parallel()
	run := ghRunAt(40, "CI", "push", "develop", "completed", "failure", cicdAt(-time.Hour), 9*time.Minute)
	jobs := []cicdGhJob{
		ghJobAt("Lint", "completed", "success", cicdAt(-time.Hour), time.Minute),
		ghJobAt("Backend", "completed", "failure", cicdAt(-time.Hour), 8*time.Minute, ghStepAt(1, "Set up", "completed", "success"), ghStepAt(2, "go test", "completed", "failure")),
		ghJobAt("Package", "completed", "cancelled", cicdAt(-time.Hour), time.Minute),
	}
	got := ghRunToCicd(run, jobs, nil, 0)
	if got.State != CicdStateFailure || got.FinishedAt != cicdMs(-time.Hour+9*time.Minute) || got.StartedAt != cicdMs(-time.Hour) {
		t.Fatalf("the red run: %+v", got)
	}
	if got.Failure == nil || got.Failure.Step != "Backend" || got.Failure.Sub != "go test" {
		t.Fatalf("why it failed: %+v", got.Failure)
	}
	if got.Rerun == nil || got.Rerun.RunId != 40 || !got.Rerun.Failed {
		t.Fatalf("its failed jobs can run again: %+v", got.Rerun)
	}
	if got.Steps[2].Status != CicdStepTodo || got.Steps[2].Conclusion != "cancelled" {
		t.Fatalf("a cancelled job did not run: %+v", got.Steps[2])
	}
}

func TestGhUsualRunIsTheMedianOfTheLastGreenRunsOfTheSameEvent(t *testing.T) {
	t.Parallel()
	runs := []cicdGhRun{
		ghRunAt(10, "CI", "pull_request", "a", "in_progress", "", cicdAt(-time.Minute), time.Minute),
		ghRunAt(9, "CI", "pull_request", "b", "completed", "success", cicdAt(-time.Hour), 8*time.Minute),
		ghRunAt(8, "CI", "pull_request", "c", "completed", "failure", cicdAt(-2*time.Hour), 30*time.Minute),
		ghRunAt(7, "CI", "push", "develop", "completed", "success", cicdAt(-3*time.Hour), 20*time.Minute),
		ghRunAt(6, "Nightly", "pull_request", "d", "completed", "success", cicdAt(-4*time.Hour), 25*time.Minute),
		ghRunAt(5, "CI", "pull_request", "e", "completed", "success", cicdAt(-5*time.Hour), 10*time.Minute),
		ghRunAt(4, "CI", "pull_request", "f", "completed", "success", cicdAt(-6*time.Hour), 12*time.Minute),
		ghRunAt(3, "CI", "pull_request", "g", "completed", "success", cicdAt(-7*time.Hour), 99*time.Minute),
	}
	if got := ghUsualRunMs(runs, runs[0]); got != 10*60*1000 {
		t.Fatalf("median of the three last green pull request runs of CI (8, 10, 12 min): %d", got)
	}
	if got := ghUsualRunMs(runs[:1], runs[0]); got != 0 {
		t.Fatalf("no earlier green run: %d", got)
	}
}

func TestUsualJobsAreTheMedianOfTheJobsOfEarlierGreenRuns(t *testing.T) {
	t.Parallel()
	earlier := [][]cicdGhJob{
		{ghJobAt("Backend", "completed", "success", cicdAt(0), 4*time.Minute), ghJobAt("Lint", "completed", "failure", cicdAt(0), time.Minute)},
		{ghJobAt("Backend", "completed", "success", cicdAt(0), 6*time.Minute), ghJobAt("Lint", "completed", "success", cicdAt(0), time.Minute)},
		{ghJobAt("Backend", "completed", "success", cicdAt(0), 5*time.Minute)},
	}
	got := usualJobsOf(earlier)
	if got["Backend"] != 5*60*1000 || got["Lint"] != 60*1000 {
		t.Fatalf("usual durations, a failed job counting for nothing: %v", got)
	}
}
