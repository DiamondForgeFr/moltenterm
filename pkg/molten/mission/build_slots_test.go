// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2768 (FR-SHELL-161): a build takes one heavy-work place for its verify and its build, and the local CI of its verify runs
// inside it. The fixture is the build-verify one (a gold build that verifies with the local CI), the broker is the real
// one with limits of the test's own, and every wait ends on a file the test writes or on the record's own state.

func gatedCheck(gates string) string {
	return "touch '" + gates + "/check.ready'; while ! test -f '" + gates + "/check.go'; do sleep 0.02; done"
}

// withPlaces gives the build's runs and its local CI the same places, and returns them with what asked for them.
func withPlaces(r *Runs, max int) (*resources.Broker, *spyPlaces) {
	broker, places := placesOf(max, 3)
	r.UseSlots(places)
	r.ci.UseSlots(places)
	return broker, places
}

// buildLogSoFar is what a build wrote so far: nothing before its log exists.
func buildLogSoFar(data string, runId string) string {
	logs, _ := filepath.Glob(filepath.Join(data, "runs", "*", runId, LogFileName))
	if len(logs) != 1 {
		return ""
	}
	text, _ := os.ReadFile(logs[0])
	return string(text)
}

// startBuildAsked starts a request, approving the project's commands first as the developer would.
func startBuildAsked(t *testing.T, r *Runs, dir string, req RunRequest) RunResult {
	t.Helper()
	req.Dir = dir
	res, err := r.Start(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.Untrusted != nil {
		if err := r.GrantTrust(dir, res.Untrusted.Hash); err != nil {
			t.Fatal(err)
		}
		if res, err = r.Start(req); err != nil {
			t.Fatal(err)
		}
	}
	return res
}

func TestABuildTakesOnePlaceForItsVerifyAndItsBuildAndTheCiRunsInsideIt(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	r, dir, _ := makeVerifyFixture(t, gatedCheck(gates))
	broker, places := withPlaces(r, 1)
	rec := trustAndStart(t, r, dir, "gold")

	completionPoll(t, func() bool { return isReady(gates, "check") })
	work := broker.Heavy()
	if len(work.Holders) != 1 || len(work.Queued) != 0 || work.Holders[0].Kind != "build" {
		t.Fatalf("the build holds the one place while its verify runs, and the CI waits for none: %+v", work)
	}
	letGo(t, gates, "check")
	built := waitRun(t, r, dir, rec.Id)
	if built.State != RunStateSuccess {
		t.Fatalf("the build: %+v", built)
	}
	if work := broker.Heavy(); len(work.Holders) != 0 || len(work.Queued) != 0 {
		t.Errorf("the run's end gave its place back: %+v", work)
	}
	if asked := places.asked(); len(asked) != 1 || asked[0].Kind != "build" || asked[0].Developer {
		t.Errorf("one request for the build's verify and its build, an agent's: %+v", asked)
	}
}

func TestABuildWaitsForItsPlaceAndSaysSoInItsLog(t *testing.T) {
	t.Parallel()
	r, dir, data := makeVerifyFixture(t, "true")
	broker, _ := withPlaces(r, 1)
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
	rec := trustAndStart(t, r, dir, "gold")

	completionPoll(t, func() bool { return strings.Contains(buildLogSoFar(data, rec.Id), "waiting for a heavy-work slot") })
	if text := buildLogText(t, data, rec.Id); !strings.Contains(text, "Hilda #2758 vitest") {
		t.Errorf("the log names who holds the places:\n%s", text)
	}
	if work := broker.Heavy(); len(work.Queued) != 1 || work.Queued[0].Kind != "build" {
		t.Fatalf("the build is in the queue: %+v", work)
	}
	broker.Release(holder.Id)
	if built := waitRun(t, r, dir, rec.Id); built.State != RunStateSuccess {
		t.Fatalf("the build went on when the place came back: %+v", built)
	}
}

func TestABuildCancelledWhileItWaitsForAPlaceLeavesTheQueue(t *testing.T) {
	t.Parallel()
	r, dir, data := makeVerifyFixture(t, "true")
	broker, _ := withPlaces(r, 1)
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
	rec := trustAndStart(t, r, dir, "gold")
	completionPoll(t, func() bool { return strings.Contains(buildLogSoFar(data, rec.Id), "waiting for a heavy-work slot") })

	if err := r.Cancel(dir, rec.Id); err != nil {
		t.Fatal(err)
	}
	built := waitRun(t, r, dir, rec.Id)
	if built.State != RunStateCancelled {
		t.Fatalf("the build stopped waiting: %+v", built)
	}
	if work := broker.Heavy(); len(work.Queued) != 0 || len(work.Holders) != 1 || work.Holders[0].Id != holder.Id {
		t.Errorf("it left the queue and holds nothing: %+v", work)
	}
}

func TestTheDevelopersBuildAsksOnceThenRunsAnywayOverTheCeiling(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	r, dir, _ := makeVerifyFixture(t, gatedCheck(gates))
	broker, places := withPlaces(r, 1)
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})

	asked := startBuildAsked(t, r, dir, RunRequest{Kind: RunKindBuild, Id: "gold", Developer: true, Ask: true})
	if asked.Run != nil || asked.Busy == nil || len(asked.Busy.Holders) != 1 || asked.Busy.Holders[0].Agent != "Hilda" {
		t.Fatalf("every place is taken: the window asks and nothing started: %+v", asked)
	}
	if runs := r.List(dir); len(runs) != 0 {
		t.Fatalf("no build was made: %+v", runs)
	}

	res := startBuildAsked(t, r, dir, RunRequest{Kind: RunKindBuild, Id: "gold", Developer: true, Ask: true, Place: SlotAnyway})
	if res.Run == nil {
		t.Fatalf("the developer chose to run anyway: %+v", res)
	}
	completionPoll(t, func() bool { return isReady(gates, "check") })
	work := broker.Heavy()
	if len(work.Holders) != 2 || !work.Holders[1].Over || work.Holders[1].Kind != "build" {
		t.Fatalf("the build holds a place over the ceiling, which `molten resources` marks: %+v", work)
	}
	letGo(t, gates, "check")
	if built := waitRun(t, r, dir, res.Run.Id); built.State != RunStateSuccess {
		t.Fatalf("the build: %+v", built)
	}
	if work := broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Id != holder.Id {
		t.Errorf("the place over the ceiling went back: %+v", work)
	}
	if all := places.asked(); len(all) != 1 || !all[0].Developer || !all[0].Over {
		t.Errorf("one request, the developer's, over the ceiling: %+v", all)
	}
}

func TestTheDevelopersBuildGoesFirstInLineWhenItAnswersSo(t *testing.T) {
	t.Parallel()
	r, dir, _ := makeVerifyFixture(t, "true")
	broker, _ := withPlaces(r, 1)
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
	broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Sven", Ticket: 2761, Kind: "gotest"}})

	res := startBuildAsked(t, r, dir, RunRequest{Kind: RunKindBuild, Id: "gold", Developer: true, Ask: true, Place: SlotFirst})
	if res.Run == nil {
		t.Fatalf("the developer answered: %+v", res)
	}
	completionPoll(t, func() bool { return len(broker.Heavy().Queued) == 2 })
	if queued := broker.Heavy().Queued; queued[0].Kind != "build" || queued[1].Agent != "Sven" {
		t.Fatalf("the build is first in line, ahead of the agent's: %+v", queued)
	}
	broker.Release(holder.Id)
	if built := waitRun(t, r, dir, res.Run.Id); built.State != RunStateSuccess {
		t.Fatalf("the build went first: %+v", built)
	}
}
