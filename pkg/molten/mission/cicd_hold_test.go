// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"strings"
	"testing"
	"time"
)

func redGhRun(id int64, event string, branch string, ended time.Duration) cicdGhRun {
	return ghRunAt(id, "CI", event, branch, "completed", "failure", cicdAt(ended-10*time.Minute), 10*time.Minute)
}

func endedGhRun(id int64, event string, branch string, conclusion string, ended time.Duration) cicdGhRun {
	return ghRunAt(id, "CI", event, branch, "completed", conclusion, cicdAt(ended-10*time.Minute), 10*time.Minute)
}

// A pull request's run is the Integration card's, whatever its branch is called: a pull request from the trunk (develop
// into main) is not the trunk's red.
func TestCicdPullRequestRunsAreNeverHeld(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	runs := []cicdGhRun{
		redGhRun(1, "pull_request", "develop", -10*time.Minute),
		redGhRun(2, "pull_request_target", "main", -20*time.Minute),
		redGhRun(3, "push", "develop", -3*time.Hour),
	}
	f.gh.set(runs, nil)
	f.setSnapshot(runs, "")
	answer := f.ask()
	waitCicdIdle(t, f.c)
	if want := []string{"gh:3:1"}; !sameStrings(runIds(answer.Runs), want) {
		t.Fatalf("only the push's red run is held: %v, want %v", runIds(answer.Runs), want)
	}
	if want := []string{"gh:1:1", "gh:2:1"}; !sameStrings(runIds(answer.Recent), want) {
		t.Fatalf("the pull requests' red runs are ends: %v, want %v", runIds(answer.Recent), want)
	}
	if answer.Summary.Failed != 1 {
		t.Fatalf("the pill counts one run held: %+v", answer.Summary)
	}
}

// A pull request's run and a push's are not the same kind, whatever branch name they share: a green pull request from
// develop does not answer for the trunk's red.
func TestCicdAPullRequestRunDoesNotAnswerForAPush(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	runs := []cicdGhRun{
		endedGhRun(2, "pull_request", "develop", "success", -10*time.Minute),
		redGhRun(1, "push", "develop", -2*time.Hour),
	}
	f.gh.set(runs, nil)
	f.setSnapshot(runs, "")
	answer := f.ask()
	waitCicdIdle(t, f.c)
	if want := []string{"gh:1:1"}; !sameStrings(runIds(answer.Runs), want) {
		t.Fatalf("the trunk's red stays: %v, want %v", runIds(answer.Runs), want)
	}

	runs = append([]cicdGhRun{endedGhRun(3, "push", "develop", "success", -time.Minute)}, runs...)
	f.gh.set(runs, nil)
	f.setSnapshot(runs, "")
	f.c.SnapshotChanged(f.snap)
	answer = f.waitAnswer("the push that passed", func(a CicdLive) bool { return a.Summary.Failed == 0 })
	if len(answer.Runs) != 0 {
		t.Fatalf("a push that passes ends the hold: %v", runIds(answer.Runs))
	}
}

// Only a run that reached a verdict ends a hold: a cancelled run, a skipped one or one with no verdict says nothing of
// what the red run found.
func TestCicdOnlyAVerdictEndsAHold(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	runs := []cicdGhRun{
		endedGhRun(13, "push", "develop", "neutral", -30*time.Minute),
		endedGhRun(12, "push", "develop", "skipped", -time.Hour),
		endedGhRun(11, "push", "develop", "cancelled", -2*time.Hour),
		redGhRun(10, "push", "develop", -4*time.Hour),
	}
	f.gh.set(runs, nil)
	f.setSnapshot(runs, "")
	answer := f.ask()
	waitCicdIdle(t, f.c)
	if want := []string{"gh:10:1"}; !sameStrings(runIds(answer.Runs), want) {
		t.Fatalf("cancelled, skipped and neutral runs left the red run held: %v, want %v", runIds(answer.Runs), want)
	}
	if _, ok := runById(answer.Recent, "gh:11:1"); !ok {
		t.Fatalf("the cancelled run is an end: %v", runIds(answer.Recent))
	}

	runs = append([]cicdGhRun{endedGhRun(14, "push", "develop", "success", -time.Minute)}, runs...)
	f.gh.set(runs, nil)
	f.setSnapshot(runs, "")
	f.c.SnapshotChanged(f.snap)
	f.waitAnswer("the run that passed", func(a CicdLive) bool { return a.Summary.Failed == 0 })
}

func TestCicdOnlyAVerdictEndsALocalHold(t *testing.T) {
	t.Parallel()
	finished := func(f *cicdFixture, id string, status string, ended time.Duration) CiRunRecord {
		return CiRunRecord{Id: id, Dir: f.dir, Branch: "feature/1-a", Status: status, StartedAt: cicdMs(ended - time.Minute), FinishedAt: cicdMs(ended),
			Jobs: []CiJobRecord{ciJob("lint", "", status, ended-time.Minute, time.Minute)}}
	}
	t.Run("a cancelled run leaves the red one held", func(t *testing.T) {
		t.Parallel()
		f := makeCicdFixture(t)
		f.setCi(finished(f, "ci-2", CiStateCancelled, -10*time.Minute), finished(f, "ci-1", CiStateFailure, -time.Hour))
		if want := []string{"ci:ci-1"}; !sameStrings(runIds(f.ask().Runs), want) {
			t.Fatalf("held: %v", runIds(f.ask().Runs))
		}
	})
	t.Run("a run that was interrupted takes its place", func(t *testing.T) {
		t.Parallel()
		f := makeCicdFixture(t)
		f.setCi(finished(f, "ci-3", CiStateInterrupted, -10*time.Minute), finished(f, "ci-2", CiStateCancelled, -30*time.Minute), finished(f, "ci-1", CiStateFailure, -time.Hour))
		answer := f.ask()
		if want := []string{"ci:ci-3"}; !sameStrings(runIds(answer.Runs), want) {
			t.Fatalf("one hold per kind, the newest verdict's: %v, want %v", runIds(answer.Runs), want)
		}
	})
}

// Dismissing takes a red run only; a run already dismissed stays so, with no second write.
func TestCicdDismissTakesARedRunOnceAndRefusesTheOthers(t *testing.T) {
	t.Parallel()
	f := makeCicdFixture(t)
	f.setPipeline(goldPipeline())
	runs := []cicdGhRun{
		endedGhRun(4, "push", "develop", "cancelled", -10*time.Minute),
		endedGhRun(3, "push", "main", "success", -20*time.Minute),
		redGhRun(2, "push", "develop", -2*time.Hour),
	}
	f.gh.set(runs, nil)
	f.setSnapshot(runs, "")
	f.setRuns(RunRecord{Id: "b-red", Dir: f.dir, Kind: RunKindBuild, StepId: "gold", Title: "Build gold", State: RunStateFailure, StartedAt: cicdMs(-70 * time.Minute), FinishedAt: cicdMs(-60 * time.Minute)})
	f.ask()
	waitCicdIdle(t, f.c)

	for _, id := range []string{"gh:3:1", "gh:4:1"} {
		if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: id}); err == nil || !strings.Contains(err.Error(), "only a red run") {
			t.Fatalf("%s is no red run: %v", id, err)
		}
	}
	if dismissed := f.c.masks.Dismissed(f.dir); len(dismissed) != 0 {
		t.Fatalf("a refusal masks nothing: %v", dismissed)
	}

	for i := 0; i < 2; i++ {
		if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: "gh:2:1"}); err != nil {
			t.Fatalf("dismissing %d: %v", i+1, err)
		}
	}
	if dismissed := f.c.masks.Dismissed(f.dir); len(dismissed) != 1 || !dismissed["gh:2:1"] {
		t.Fatalf("one mask: %v", dismissed)
	}
	for i := 0; i < 2; i++ {
		if err := f.c.Dismiss(CicdDismissRequest{Dir: f.dir, Id: "run:b-red"}); err != nil {
			t.Fatalf("dismissing the build %d: %v", i+1, err)
		}
	}
	if f.closeCalls != 1 {
		t.Fatalf("a build already closed is not closed again: %d", f.closeCalls)
	}
}
