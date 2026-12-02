// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2768 (FR-SHELL-161): the local CI takes a heavy-work place for each lane. The broker is the real one with limits of the
// test's own (one place, no machine read), so each wait ends on a file the test writes or on the run's own state, polled
// with the deadline of the package's helpers.

// spyPlaces records what the run asks of the broker.
type spyPlaces struct {
	resources.Places
	lock     sync.Mutex
	requests []resources.SlotRequest
}

func (s *spyPlaces) Enter(req resources.SlotRequest) resources.SlotStatus {
	s.lock.Lock()
	s.requests = append(s.requests, req)
	s.lock.Unlock()
	return s.Places.Enter(req)
}

func (s *spyPlaces) asked() []resources.SlotRequest {
	s.lock.Lock()
	defer s.lock.Unlock()
	return append([]resources.SlotRequest(nil), s.requests...)
}

func placesOf(max int, threads int) (*resources.Broker, *spyPlaces) {
	broker := resources.MakeBroker(resources.BrokerConfig{Limits: func(float64) resources.BrokerLimits {
		return resources.BrokerLimits{Max: max, Ceiling: max, Threads: threads, Open: true}
	}})
	return broker, &spyPlaces{Places: broker}
}

// gatedJobs is a pipeline of jobs that each say they started (name.ready) and wait for the test to let them go (name.go).
func gatedJobs(gates string, names ...string) string {
	var jobs []string
	for _, name := range names {
		command := fmt.Sprintf("touch '%s/%s.ready'; while ! test -f '%s/%s.go'; do sleep 0.02; done", gates, name, gates, name)
		jobs = append(jobs, `{"name":"`+name+`","run":`+jsonString(command)+`}`)
	}
	return `{"jobs":[` + strings.Join(jobs, ",") + `]}`
}

func isReady(gates string, name string) bool {
	_, err := os.Stat(filepath.Join(gates, name+".ready"))
	return err == nil
}

func letGo(t *testing.T, gates string, name string) {
	t.Helper()
	completionWrite(t, filepath.Join(gates, name+".go"), "go")
}

// nextReady waits for one more job to say it started, and returns it: the others have not.
func nextReady(t *testing.T, gates string, names []string, released map[string]bool) string {
	t.Helper()
	var found string
	completionPoll(t, func() bool {
		for _, name := range names {
			if !released[name] && isReady(gates, name) {
				found = name
				return true
			}
		}
		return false
	})
	for _, name := range names {
		if name != found && !released[name] && isReady(gates, name) {
			t.Fatalf("%s runs with %s: one place, one lane", name, found)
		}
	}
	return found
}

func jobOf(rec CiRunRecord, name string) CiJobRecord {
	for _, job := range rec.Jobs {
		if job.Name == name {
			return job
		}
	}
	return CiJobRecord{}
}

func startAs(t *testing.T, c *Ci, req CiRunRequest) CiRunResult {
	t.Helper()
	res, err := c.Start(req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestWithOnePlaceOneLaneRunsAndTheOthersWaitQueuedWithTheReason(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	names := []string{"a", "b", "c"}
	c, dir := makeCiFixture(t, gatedJobs(gates, names...))
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	res := startAs(t, c, CiRunRequest{Dir: dir})
	released := map[string]bool{}

	for range names {
		running := nextReady(t, gates, names, released)
		completionPoll(t, func() bool {
			rec, err := c.readRecord(dir, res.Run.Id)
			if err != nil {
				return false
			}
			for _, name := range names {
				if name == running || released[name] {
					continue
				}
				if job := jobOf(rec, name); job.Status != CiStateQueued || job.Wait == "" {
					return false
				}
			}
			return jobOf(rec, running).Status == CiStateRunning
		})
		rec, _ := c.readRecord(dir, res.Run.Id)
		for _, name := range names {
			if name == running || released[name] {
				continue
			}
			job := jobOf(rec, name)
			if !strings.Contains(job.Wait, "waiting for a heavy-work slot") || job.WaitText == nil || job.WaitText.Code != "mission.slot.wait" {
				t.Fatalf("a lane with no place leaves its jobs queued and says why: %+v", job)
			}
		}
		if work := broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Kind != "moltenci" {
			t.Fatalf("one lane holds the one place, as the local CI: %+v", work)
		}
		released[running] = true
		letGo(t, gates, running)
	}

	rec := waitCi(t, c, dir, res.Run.Id)
	if rec.Status != CiStateSuccess {
		t.Fatalf("every lane ran in its turn: %+v", rec)
	}
	for _, job := range rec.Jobs {
		if job.Wait != "" || job.WaitText != nil {
			t.Errorf("a job that ran no longer says it waits: %+v", job)
		}
	}
	if work := broker.Heavy(); len(work.Holders) != 0 || len(work.Queued) != 0 {
		t.Errorf("the run gave its places back: %+v", work)
	}
	for _, req := range places.asked() {
		if req.Kind != "moltenci" || req.Developer || req.Over {
			t.Errorf("a terminal's run asks as an agent's, for a lane: %+v", req)
		}
	}
}

func TestCancellingARunFreesItsPlaceAndTheLanesThatWait(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	names := []string{"a", "b"}
	c, dir := makeCiFixture(t, gatedJobs(gates, names...))
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	res := startAs(t, c, CiRunRequest{Dir: dir})
	nextReady(t, gates, names, map[string]bool{})
	completionPoll(t, func() bool { return len(broker.Heavy().Queued) == 1 })

	if err := c.Cancel(dir, res.Run.Id); err != nil {
		t.Fatal(err)
	}
	rec := waitCi(t, c, dir, res.Run.Id)
	if rec.Status != CiStateCancelled || jobOf(rec, "a").Status != CiStateCancelled || jobOf(rec, "b").Status != CiStateCancelled {
		t.Fatalf("the lane that waited stops waiting, the one that ran stops: %+v", rec)
	}
	if work := broker.Heavy(); len(work.Holders) != 0 || len(work.Queued) != 0 {
		t.Errorf("a cancelled run keeps no place and leaves the queue: %+v", work)
	}
}

func TestARunThatCannotPrepareGivesBackThePlacesItCarries(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"prepare":{"run":"exit 3"},"jobs":[{"name":"a","run":"true"}]}`)
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	rec := startCi(t, c, dir, CiRunRequest{Developer: true, Place: SlotAnyway})
	if rec.Status != CiStateFailure {
		t.Fatalf("the preparation failed: %+v", rec)
	}
	var over int
	for _, req := range places.asked() {
		if req.Over {
			over++
		}
	}
	if over != 1 {
		t.Fatalf("the run took the place the developer chose to run anyway on: %+v", places.asked())
	}
	if work := broker.Heavy(); len(work.Holders) != 0 {
		t.Errorf("a run that stopped before its lanes keeps no place: %+v", work)
	}
}

func TestARunInsideAPlaceTakesNoSecondOneForItsFirstLane(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	names := []string{"a", "b"}
	c, dir := makeCiFixture(t, gatedJobs(gates, names...))
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	outer := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "moltenci"}})
	if outer.State != resources.SlotGranted {
		t.Fatalf("the wrapper's place: %+v", outer)
	}
	res := startAs(t, c, CiRunRequest{Dir: dir, Nested: outer.Id})
	released := map[string]bool{}

	for range names {
		running := nextReady(t, gates, names, released)
		if work := broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Id != outer.Id {
			t.Fatalf("the lane runs in the place of its wrapper, and takes no second one: %+v", work)
		}
		released[running] = true
		letGo(t, gates, running)
	}
	rec := waitCi(t, c, dir, res.Run.Id)
	if rec.Status != CiStateSuccess {
		t.Fatalf("with one place the second lane ran in the first one's: %+v", rec)
	}
	if st := broker.Status(outer.Id); st.State != resources.SlotGranted {
		t.Errorf("the run never gives back a place that is not its own: %+v", st)
	}
	if work := broker.Heavy(); len(work.Holders) != 1 || len(work.Queued) != 0 {
		t.Errorf("nothing else is held or waits: %+v", work)
	}
}

func TestTheJobsEnvironmentHasThePlacesWidthOnEverySystem(t *testing.T) {
	t.Parallel()
	out := t.TempDir()
	job := func(name string, env string) string {
		command := fmt.Sprintf(`printf '%%s %%s %%s' "$GOMAXPROCS" "$VITEST_MAX_WORKERS" "$MOLTEN_SLOT" > '%s/%s'`, out, name)
		return `{"name":"` + name + `","run":` + jsonString(command) + env + `}`
	}
	c, dir := makeCiFixture(t, `{"jobs":[`+job("wide", "")+`,`+job("narrow", `,"env":{"GOMAXPROCS":"1"}`)+`]}`)
	_, places := placesOf(2, 2)
	c.UseSlots(places)
	rec := startCi(t, c, dir, CiRunRequest{})
	if rec.Status != CiStateSuccess {
		t.Fatalf("the jobs ran: %+v", rec)
	}
	read := func(name string) []string {
		data, err := os.ReadFile(filepath.Join(out, name))
		if err != nil {
			t.Fatal(err)
		}
		return strings.Fields(string(data))
	}
	if got := read("wide"); len(got) != 3 || got[0] != "2" || got[1] != "2" || !strings.HasPrefix(got[2], "s") {
		t.Errorf("a job runs as wide as its place, and knows its place: %v", got)
	}
	if got := read("narrow"); len(got) != 3 || got[0] != "1" || got[1] != "2" {
		t.Errorf("a width the job asked for that is narrower stays: %v", got)
	}
}

func TestTheDevelopersRunAsksOnceWhenEveryPlaceIsTaken(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":"true"}]}`)
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})

	res := startAs(t, c, CiRunRequest{Dir: dir, Developer: true, Ask: true})
	if res.Run != nil || res.Busy == nil || res.Busy.InUse != 1 || res.Busy.Ceiling != 1 || !res.Busy.Open ||
		len(res.Busy.Holders) != 1 || res.Busy.Holders[0].Agent != "Hilda" || res.Busy.Holders[0].Ticket != 2758 {
		t.Fatalf("every place is taken: the window is asked, naming the holders, and nothing started: %+v", res)
	}
	if runs := c.runs(dir); len(runs) != 0 || c.activeRun(dir) != nil {
		t.Fatalf("nothing ran: %+v", runs)
	}

	agent := startAs(t, c, CiRunRequest{Dir: dir, Ask: true})
	if agent.Busy != nil || agent.Run == nil {
		t.Fatalf("a terminal's run is never asked: it queues: %+v", agent)
	}
	completionPoll(t, func() bool { return len(broker.Heavy().Queued) == 1 })
	broker.Release(holder.Id)
	rec := waitCi(t, c, dir, agent.Run.Id)
	if rec.Status != CiStateSuccess {
		t.Fatalf("the agent's run went on when the place came back: %+v", rec)
	}
}

func TestTheDevelopersRunDoesNotAskWhenAPlaceIsFree(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":"true"}]}`)
	_, places := placesOf(1, 3)
	c.UseSlots(places)
	res := startAs(t, c, CiRunRequest{Dir: dir, Developer: true, Ask: true})
	if res.Busy != nil || res.Run == nil {
		t.Fatalf("a free place is no question: %+v", res)
	}
	if rec := waitCi(t, c, dir, res.Run.Id); rec.Status != CiStateSuccess {
		t.Fatalf("the run: %+v", rec)
	}
}

func TestTheDevelopersRunGoesFirstInLineAheadOfTheAgentsOnce(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":"true"}]}`)
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
	waiting := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Sven", Ticket: 2761, Kind: "gotest"}})

	res := startAs(t, c, CiRunRequest{Dir: dir, Developer: true, Ask: true, Place: SlotFirst})
	if res.Run == nil || res.Busy != nil {
		t.Fatalf("the developer answered: it starts: %+v", res)
	}
	completionPoll(t, func() bool { return len(broker.Heavy().Queued) == 2 })
	queued := broker.Heavy().Queued
	if queued[0].Kind != "moltenci" || queued[1].Agent != "Sven" {
		t.Fatalf("the developer's run is first in line, the agent's behind it: %+v", queued)
	}
	broker.Release(holder.Id)
	rec := waitCi(t, c, dir, res.Run.Id)
	if rec.Status != CiStateSuccess {
		t.Fatalf("the developer's run went first: %+v", rec)
	}
	if st := broker.Status(waiting.Id); st.State != resources.SlotGranted {
		t.Errorf("then the agent's turn comes: %+v", st)
	}
}

func TestRunningAnywayTakesAPlaceOverTheCeilingAndMarksIt(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	c, dir := makeCiFixture(t, gatedJobs(gates, "a"))
	broker, places := placesOf(1, 3)
	c.UseSlots(places)
	broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})

	res := startAs(t, c, CiRunRequest{Dir: dir, Developer: true, Ask: true, Place: SlotAnyway})
	if res.Run == nil {
		t.Fatalf("the developer chose to run anyway: %+v", res)
	}
	completionPoll(t, func() bool { return isReady(gates, "a") })
	work := broker.Heavy()
	if len(work.Holders) != 2 || len(work.Queued) != 0 || !work.Holders[1].Over || work.Holders[1].Kind != "moltenci" {
		t.Fatalf("the lane runs now, in a place marked as over the ceiling: %+v", work)
	}
	letGo(t, gates, "a")
	if rec := waitCi(t, c, dir, res.Run.Id); rec.Status != CiStateSuccess {
		t.Fatalf("the run: %+v", rec)
	}
	if work := broker.Heavy(); len(work.Holders) != 1 || work.Holders[0].Agent != "Hilda" {
		t.Errorf("the place over the ceiling went back at the end: %+v", work)
	}
}

func TestAClosedComputerQueuesTheAgentsRunAndAsksTheDeveloper(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":"true"}]}`)
	broker := resources.MakeBroker(resources.BrokerConfig{Limits: func(float64) resources.BrokerLimits {
		return resources.BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: false, Reason: resources.ReasonMachineBusy}
	}})
	c.UseSlots(broker)
	// A busy computer never holds back the first heavy run: the question is about what comes beyond it.
	holder := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}})
	if holder.State != resources.SlotGranted {
		t.Fatalf("the first heavy run: %+v", holder)
	}
	res := startAs(t, c, CiRunRequest{Dir: dir, Developer: true, Ask: true})
	if res.Busy == nil || res.Busy.Open || res.Busy.InUse != 1 {
		t.Fatalf("a busy computer asks once a heavy run holds a place, though the ceiling is not reached: %+v", res)
	}
	res = startAs(t, c, CiRunRequest{Dir: dir, Developer: true, Ask: true, Place: SlotAnyway})
	if res.Run == nil {
		t.Fatalf("run anyway works while the computer is busy: %+v", res)
	}
	if rec := waitCi(t, c, dir, res.Run.Id); rec.Status != CiStateSuccess {
		t.Fatalf("the run: %+v", rec)
	}
}
