// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2985 (FR-MC-054): the queue of agent launches, its order and its starts, on a fake budget and a fake launcher.

func TestAddReturnsAtOnceWithTheIdAndThePosition(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	first := f.add(proj, 10)
	second := f.add(proj, 11, func(r *AddRequest) { r.Title = "Make the queue durable" })
	if !ValidId(first.Id) || !ValidId(second.Id) || first.Id == second.Id {
		t.Fatalf("ids: %q %q", first.Id, second.Id)
	}
	if first.Position != 1 || second.Position != 2 || second.ProjectPosition != 2 {
		t.Fatalf("positions: %+v %+v", first, second)
	}
	if second.Launch.Branch != "feature/11-make-the-queue-durable" || second.Launch.Priority != PriorityNormal {
		t.Fatalf("defaults: %+v", second.Launch)
	}
	if len(f.launcher.started()) != 0 {
		t.Fatalf("add started an agent: %v", f.launcher.started())
	}
	brief, err := os.ReadFile(f.get(first.Id).BriefFile)
	if err != nil || string(brief) != "Build ticket #10" {
		t.Fatalf("the brief was not kept: %q %v", brief, err)
	}
}

func TestAddChecksWhatItIsGiven(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	proj := f.project("alpha")
	bad := map[string]func(*AddRequest){
		"no ticket":      func(r *AddRequest) { r.Ticket = 0 },
		"provider":       func(r *AddRequest) { r.Provider = "notepad" },
		"route":          func(r *AddRequest) { r.Route = "two words" },
		"branch":         func(r *AddRequest) { r.Branch = "feature/../escape" },
		"dash branch":    func(r *AddRequest) { r.Branch = "-x" },
		"trunk":          func(r *AddRequest) { r.Branch = "develop" },
		"main":           func(r *AddRequest) { r.Branch = "main" },
		"other ticket":   func(r *AddRequest) { r.Branch = "feature/55-other" },
		"prefix ticket":  func(r *AddRequest) { r.Branch = "fix/50-x" },
		"priority":       func(r *AddRequest) { r.Priority = "urgent" },
		"after itself":   func(r *AddRequest) { r.After = r.Ticket },
		"empty brief":    func(r *AddRequest) { r.Brief = "  " },
		"huge brief":     func(r *AddRequest) { r.Brief = strings.Repeat("x", MaxBriefBytes+1) },
		"tier":           func(r *AddRequest) { r.Tier = "Build Tier" },
		"no project dir": func(r *AddRequest) { r.Dir = "" },
	}
	for name, mod := range bad {
		req := AddRequest{Dir: proj, Ticket: 5, Provider: "codex", Route: "r1", Brief: "brief"}
		mod(&req)
		if _, err := f.runner.Add(context.Background(), req); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if got := f.store.List(); len(got) != 0 {
		t.Fatalf("a refused request was kept: %+v", got)
	}
	entries, _ := os.ReadDir(f.briefs)
	if len(entries) != 0 {
		t.Fatalf("a refused request left a brief: %v", entries)
	}
}

func TestATicketIsQueuedOncePerProject(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	first := f.add(f.project("alpha"), 7)
	_, err := f.runner.Add(context.Background(), AddRequest{Dir: f.project("alpha"), Ticket: 7, Provider: "claude", Route: "r", Brief: "b"})
	var dup *DuplicateError
	if !errors.As(err, &dup) || dup.Id != first.Id {
		t.Fatalf("a second launch of #7 was accepted: %v", err)
	}
	f.add(f.project("beta"), 7)
}

func TestTheQueueSurvivesARestartOfMoltenTerm(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonMachineBusy, "")
	a := f.add(f.project("alpha"), 1)
	b := f.add(f.project("alpha"), 2, func(r *AddRequest) { r.Priority = PriorityHigh; r.After = 1 })
	f.open()
	launches := f.store.List()
	if len(launches) != 2 || launches[0].Id != a.Id || launches[1].Id != b.Id {
		t.Fatalf("after a restart: %+v", launches)
	}
	if launches[1].Priority != PriorityHigh || launches[1].After != 1 || launches[1].State != StateWaiting {
		t.Fatalf("what a launch holds was lost: %+v", launches[1])
	}
	c := f.add(f.project("alpha"), 3)
	if f.get(c.Id).Seq <= launches[1].Seq {
		t.Fatalf("arrival numbers start again after a restart: %d then %d", launches[1].Seq, f.get(c.Id).Seq)
	}
}

// The scheduler counts the shares of the priorities over the last starts (#2986): the file keeps them after the launches
// themselves are pruned, so a restart of MoltenTerm does not make every share owed again.
func TestTheLastStartsSurviveARestartOfMoltenTermAndStayBounded(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	total := MaxStartRecords + 3
	f.budget.set(total, "", "")
	alpha, beta := f.project("alpha"), f.project("beta")
	for i := 1; i <= total; i++ {
		proj := alpha
		if i%2 == 0 {
			proj = beta
		}
		f.add(proj, i)
	}
	if got := f.store.Starts(); len(got) != 0 {
		t.Fatalf("nothing started yet, and the file holds starts: %+v", got)
	}
	for pass := 0; pass*maxStartsPerPass < total; pass++ {
		f.tick()
	}
	ids := f.launcher.started()
	if len(ids) != total {
		t.Fatalf("started %d launches, want %d", len(ids), total)
	}
	var want []StartRecord
	for _, id := range ids[total-MaxStartRecords:] {
		l := f.get(id)
		want = append(want, StartRecord{Dir: l.Dir, Ticket: l.Ticket, Milestone: l.Milestone, At: l.StartedAt})
	}
	if got := f.store.Starts(); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("starts = %+v, want the last %d, oldest first: %+v", got, MaxStartRecords, want)
	}
	f.open()
	if got := f.store.Starts(); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("after a restart the starts are %+v, want %+v", got, want)
	}
}

func TestATickStartsAsManyLaunchesAsTheBudgetHasRoomFor(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(2, "", "")
	proj := f.project("alpha")
	a, b, c := f.add(proj, 1), f.add(proj, 2), f.add(proj, 3)
	f.tick()
	if got := f.launcher.started(); len(got) != 2 || got[0] != a.Id || got[1] != b.Id {
		t.Fatalf("started %v, want %s then %s", got, a.Id, b.Id)
	}
	started := f.get(a.Id)
	if started.State != StateStarted || started.BlockId != "block-"+a.Id || started.Worktree == "" || started.StartedAt == 0 {
		t.Fatalf("the start was not recorded: %+v", started)
	}
	if row := f.row(c.Id); row.State != StateWaiting || row.Position != 1 || row.Why != WhyAgentLimit {
		t.Fatalf("the third launch: %+v", row)
	}
}

func TestALaunchJustStartedHoldsItsPlaceUntilTheBudgetCountsItsAgent(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	proj := f.project("alpha")
	a, b := f.add(proj, 1), f.add(proj, 2)
	f.tick()
	f.tick()
	if got := f.launcher.started(); len(got) != 1 || got[0] != a.Id {
		t.Fatalf("one place started %v", got)
	}
	f.launcher.setRunning("block-" + a.Id)
	f.tick()
	if got := f.launcher.started(); len(got) != 2 || got[1] != b.Id {
		t.Fatalf("once the budget counts the first agent, the next starts: %v", got)
	}
}

func TestNothingStartsWhileTheBudgetHasNoRoomAndTheRowsSayWhy(t *testing.T) {
	t.Parallel()
	// A computer of 10 cores and 64 GiB: its floor is 6.4 GiB and its extreme load 100 over 5 minutes.
	cases := []struct {
		name     string
		machine  resources.Machine
		pressure string
		why      string
	}{
		{"a critical memory pressure", computerOf(resources.PressureCritical, 40*resources.GiB, 5), resources.PressureCritical, WhyMemory},
		{"the memory under its floor", computerOf(resources.PressureNormal, 5*resources.GiB, 5), resources.PressureNormal, WhyMemory},
		{"an extreme load", computerOf(resources.PressureNormal, 40*resources.GiB, 100), resources.PressureNormal, WhyLoaded},
	}
	for _, c := range cases {
		f := makeFixture(t)
		f.budget.setMachine(c.machine)
		a := f.add(f.project("alpha"), 1)
		f.tick()
		if len(f.launcher.started()) != 0 {
			t.Fatalf("%s: started %v", c.name, f.launcher.started())
		}
		snap := f.runner.Snapshot("")
		if snap.Reason != c.why || snap.Available != 0 || f.row(a.Id).Why != c.why {
			t.Fatalf("%s: snapshot %+v", c.name, snap)
		}
	}

	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, resources.PressureNormal)
	a := f.add(f.project("alpha"), 1)
	f.tick()
	if snap := f.runner.Snapshot(""); len(f.launcher.started()) != 0 || snap.Reason != WhyAgentLimit || f.row(a.Id).Why != WhyAgentLimit {
		t.Fatalf("the agents fill their places: %+v", snap)
	}
}

// #3066: the computer's state alone holds a launch only when it is a real risk. A warning of the memory, a loaded computer
// and a computer whose memory just clears its floor start the launch as they would an idle one.
func TestTheLaunchQueueStartsUnderAWarningAndALoadAndWaitsOnlyForARealRisk(t *testing.T) {
	t.Parallel()
	loaded := computerOf(resources.PressureNormal, 40*resources.GiB, 30)
	loaded.Loaded = true
	cases := []struct {
		name    string
		machine resources.Machine
		starts  bool
		why     string
	}{
		{"a warning that lasts, 16 GiB available (2026-12-23)", computerOf(resources.PressureWarn, 16*resources.GiB, 18), true, ""},
		{"a warning and no memory figure", computerOf(resources.PressureWarn, -1, -1), true, ""},
		{"a loaded computer", loaded, true, ""},
		{"the memory at its floor", computerOf(resources.PressureNormal, 6871947673, 5), true, ""},
		{"the memory one byte under its floor", computerOf(resources.PressureNormal, 6871947672, 5), false, WhyMemory},
		{"the load just under 10 per core", computerOf(resources.PressureNormal, 40*resources.GiB, 99.9), true, ""},
		{"the load at 10 per core", computerOf(resources.PressureNormal, 40*resources.GiB, 100), false, WhyLoaded},
		{"a critical pressure", computerOf(resources.PressureCritical, 40*resources.GiB, 5), false, WhyMemory},
	}
	for _, c := range cases {
		f := makeFixture(t)
		f.budget.setMachine(c.machine)
		a := f.add(f.project("alpha"), 1)
		f.tick()
		started := f.launcher.started()
		if c.starts && (len(started) != 1 || started[0] != a.Id) {
			t.Fatalf("%s: started %v, want the launch", c.name, started)
		}
		if !c.starts && len(started) != 0 {
			t.Fatalf("%s: started %v, want none", c.name, started)
		}
		if c.why != "" {
			if snap := f.runner.Snapshot(""); snap.Reason != c.why || f.row(a.Id).Why != c.why {
				t.Fatalf("%s: snapshot %+v", c.name, snap)
			}
		}
	}
}

func TestAFailedStartGoesBackToTheHeadThenWaitsForTheDeveloper(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	a, b := f.add(proj, 1), f.add(proj, 2)
	f.launcher.fails[a.Id] = MaxTries
	f.budget.set(1, "", "")
	f.tick()
	if got := f.launcher.started(); len(got) != 2 || got[0] != a.Id || got[1] != b.Id {
		t.Fatalf("a failed start keeps the others going: %v", got)
	}
	failed := f.row(a.Id)
	if failed.State != StateWaiting || failed.Tries != 1 || !strings.Contains(failed.Error, "worktree") || failed.Position != 1 ||
		failed.Why != WhyRetry || failed.RetryAt == 0 {
		t.Fatalf("after one failure: %+v", failed)
	}
	c := f.add(proj, 3)
	if f.row(c.Id).Position != 2 {
		t.Fatalf("the failed launch is not at the head: %+v", f.runner.Snapshot(""))
	}
	f.budget.set(5, "", "")
	f.tick()
	if got := f.get(a.Id); got.Tries != 1 {
		t.Fatalf("a failed launch was tried again before its backoff: %+v", got)
	}
	f.clock.advance(retryFirst + time.Second)
	f.tick()
	if got := f.get(a.Id); got.Tries != 2 || got.RetryAt-f.clock.now().UnixMilli() < (retryFirst*retryFactor).Milliseconds()-1000 {
		t.Fatalf("the second backoff is not longer: %+v", got)
	}
	f.clock.advance(retryFirst*retryFactor + time.Second)
	f.tick()
	held := f.row(a.Id)
	if held.State != StateHeld || held.Tries != MaxTries || held.Why != WhyFailed || held.Position != 0 {
		t.Fatalf("after %d failures: %+v", MaxTries, held)
	}
	calls := 0
	for _, id := range f.launcher.started() {
		if id == a.Id {
			calls++
		}
	}
	if calls != MaxTries {
		t.Fatalf("a held launch was tried again on its own: %d tries", calls)
	}
}

func TestALaunchIsClaimedOnceWhoeverAsks(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	var wg sync.WaitGroup
	var lock sync.Mutex
	wins := 0
	for i := 0; i < 24; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, ok, _ := f.store.Claim(a.Id, false, false); ok {
				lock.Lock()
				wins++
				lock.Unlock()
			}
		}()
	}
	wg.Wait()
	if wins != 1 {
		t.Fatalf("%d claims won", wins)
	}
}

func TestAStartInterruptedByAStopIsSettledWhenMoltenTermStartsAgain(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	opened, lost := f.add(proj, 1), f.add(proj, 2)
	for _, id := range []string{opened.Id, lost.Id} {
		if _, ok, err := f.store.Claim(id, false, false); !ok || err != nil {
			t.Fatalf("claim %s: %v", id, err)
		}
	}
	f.open()
	f.runner.env.Found = func(ctx context.Context, l Launch) (Started, bool) {
		if l.Id == opened.Id {
			return Started{BlockId: "block-found", Worktree: "/trees/found"}, true
		}
		return Started{}, false
	}
	f.tick()
	if got := f.get(opened.Id); got.State != StateStarted || got.BlockId != "block-found" {
		t.Fatalf("a launch whose terminal is there: %+v", got)
	}
	if got := f.get(lost.Id); got.State != StateWaiting || got.Tries != 1 || got.Error != interruptedText {
		t.Fatalf("a launch whose terminal is not there: %+v", got)
	}
	if len(f.launcher.started()) != 0 {
		t.Fatalf("the launcher was called again: %v", f.launcher.started())
	}
}

func TestALauncherThatPanicsIsAFailedStart(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.launcher.panics = true
	a := f.add(f.project("alpha"), 1)
	f.tick()
	if got := f.get(a.Id); got.State != StateWaiting || got.Tries != 1 || !strings.Contains(got.Error, "launcher failed") {
		t.Fatalf("after a panic: %+v", got)
	}
}

func TestPriorityComesBeforeArrival(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	low := f.add(f.project("alpha"), 1, func(r *AddRequest) { r.Priority = PriorityLow })
	normal := f.add(f.project("alpha"), 2)
	high := f.add(f.project("beta"), 3, func(r *AddRequest) { r.Priority = PriorityHigh })
	want := []string{high.Id, normal.Id, low.Id}
	for i, id := range want {
		if f.row(id).Position != i+1 {
			t.Fatalf("order: %+v", f.runner.Snapshot("").Launches)
		}
	}
}

func TestOneProjectsFiftyLaunchesNeverStarveAnothersOne(t *testing.T) {
	t.Parallel()
	var waiting []Launch
	for i := 1; i <= 50; i++ {
		waiting = append(waiting, Launch{Id: "a", Dir: "/a", Ticket: i, Priority: PriorityNormal, Seq: int64(i)})
	}
	waiting = append(waiting, Launch{Id: "b", Dir: "/b", Ticket: 99, Priority: PriorityNormal, Seq: 51})
	order := RoundRobin(waiting, map[string]int64{})
	if order[0].Dir != "/a" || order[1].Dir != "/b" || order[2].Ticket != 2 {
		t.Fatalf("the lone launch of /b is not second: %v %v %v", order[0], order[1], order[2])
	}
	order = RoundRobin(waiting, map[string]int64{"/a": 1000})
	if order[0].Dir != "/b" {
		t.Fatalf("the project that started last goes after the others: %v", order[0])
	}
	if len(order) != len(waiting) {
		t.Fatalf("the order lost launches: %d of %d", len(order), len(waiting))
	}
}

func TestTheRoomIsSharedBetweenProjectsInTurns(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	alpha, beta := f.project("alpha"), f.project("beta")
	a1, a2, a3 := f.add(alpha, 1), f.add(alpha, 2), f.add(alpha, 3)
	b1 := f.add(beta, 4)
	f.budget.set(1, "", "")
	f.tick()
	f.launcher.setRunning("block-" + a1.Id)
	f.tick()
	if got := f.launcher.started(); len(got) != 2 || got[0] != a1.Id || got[1] != b1.Id {
		t.Fatalf("turns: %v, want %s then %s", got, a1.Id, b1.Id)
	}
	if f.row(a2.Id).Position != 1 || f.row(a3.Id).Position != 2 {
		t.Fatalf("alpha's other launches: %+v", f.runner.Snapshot("").Launches)
	}
}

func TestALaunchWaitsForTheMergeOfTheTicketItFollows(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	proj := f.project("alpha")
	follower := f.add(proj, 2, func(r *AddRequest) { r.After = 1 })
	f.tick()
	if len(f.launcher.started()) != 0 {
		t.Fatalf("started before #1 merged: %v", f.launcher.started())
	}
	if row := f.row(follower.Id); row.Why != WhyAfter || row.WaitingFor != 1 || row.Position != 1 {
		t.Fatalf("the row: %+v", row)
	}
	f.setMerged(proj, 1)
	f.tick()
	if len(f.launcher.started()) != 0 || f.askedMerged(proj, 1) != 1 {
		t.Fatalf("the pull request was read again before its time: %d reads", f.askedMerged(proj, 1))
	}
	f.clock.advance(mergedRecheck + time.Second)
	f.tick()
	if got := f.launcher.started(); len(got) != 1 || got[0] != follower.Id {
		t.Fatalf("once #1 merged: %v", got)
	}
}

func TestALaunchWaitsWhileTheTicketItFollowsIsStillQueued(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	f.setMerged(proj, 1)
	first := f.add(proj, 1)
	follower := f.add(proj, 2, func(r *AddRequest) { r.After = 1; r.Priority = PriorityHigh })
	f.budget.set(1, "", "")
	f.tick()
	if got := f.launcher.started(); len(got) != 1 || got[0] != first.Id {
		t.Fatalf("the high follower jumped the ticket it follows: %v", got)
	}
	if f.askedMerged(proj, 1) != 0 {
		t.Fatalf("GitHub was asked about a ticket still in the queue")
	}
	if f.row(follower.Id).Why != WhyAfter {
		t.Fatalf("the follower: %+v", f.row(follower.Id))
	}
}

func TestMoveChangesAWaitingLaunchsPlace(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	proj := f.project("alpha")
	high := f.add(proj, 1, func(r *AddRequest) { r.Priority = PriorityHigh })
	a, b, c := f.add(proj, 2), f.add(proj, 3), f.add(proj, 4)
	positions := func() []string {
		var ids []string
		for _, row := range f.runner.Snapshot(proj).Launches {
			ids = append(ids, row.Id)
		}
		return ids
	}
	expect := func(step string, want ...string) {
		t.Helper()
		got := positions()
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Fatalf("%s: %v, want %v", step, got, want)
		}
	}
	if _, err := f.runner.Move(MoveRequest{Id: c.Id, Where: MoveUp}); err != nil {
		t.Fatal(err)
	}
	expect("c up", high.Id, a.Id, c.Id, b.Id)
	f.runner.Move(MoveRequest{Id: c.Id, Where: MoveTop})
	expect("c top", c.Id, high.Id, a.Id, b.Id)
	if f.get(c.Id).Priority != PriorityHigh {
		t.Fatalf("at the top, c takes the head's priority: %+v", f.get(c.Id))
	}
	f.runner.Move(MoveRequest{Id: high.Id, Where: MoveDown})
	expect("high down", c.Id, a.Id, high.Id, b.Id)
	f.runner.Move(MoveRequest{Id: a.Id, Where: MoveBottom})
	expect("a bottom", c.Id, high.Id, b.Id, a.Id)
	if _, err := f.runner.Move(MoveRequest{Id: a.Id, Where: "sideways"}); err == nil {
		t.Fatalf("an unknown move was accepted")
	}
}

func TestRemoveDropsALaunchAndItsBrief(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	a := f.add(f.project("alpha"), 1)
	brief := f.get(a.Id).BriefFile
	if _, err := f.runner.Remove(IdRequest{Id: a.Id}); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.store.Get(a.Id); ok {
		t.Fatalf("still queued")
	}
	if _, err := os.Stat(brief); !os.IsNotExist(err) {
		t.Fatalf("the brief stayed: %v", err)
	}
	b := f.add(f.project("alpha"), 2)
	f.store.Claim(b.Id, false, false)
	if _, err := f.runner.Remove(IdRequest{Id: b.Id}); !errors.Is(err, ErrStarting) {
		t.Fatalf("a launch being started was removed: %v", err)
	}
	if _, err := f.runner.Remove(IdRequest{Id: "q0000000000"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("an unknown id: %v", err)
	}
}

func TestStartNowAsksBeforeGoingPastTheBudget(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.setMachine(computerOf(resources.PressureNormal, 40*resources.GiB, 100))
	a := f.add(f.project("alpha"), 1)
	answer, err := f.runner.StartNow(context.Background(), StartNowRequest{Id: a.Id})
	if err != nil || answer.Status != StartNowConfirm || answer.Reason != WhyLoaded || !strings.Contains(answer.Message, "loaded") {
		t.Fatalf("without the confirmation: %+v %v", answer, err)
	}
	if len(f.launcher.started()) != 0 {
		t.Fatalf("started without the confirmation")
	}
	answer, err = f.runner.StartNow(context.Background(), StartNowRequest{Id: a.Id, Confirmed: true})
	if err != nil || answer.Status != StartNowStarted || answer.Launch == nil || !answer.Launch.Over || !answer.Launch.ByHand {
		t.Fatalf("confirmed: %+v %v", answer, err)
	}
	if len(f.notices()) != 0 {
		t.Fatalf("the developer's own start was notified: %v", f.notices())
	}
}

// #2985 review, finding 1: start-now admits MoltenTerm's windows only; no terminal, whatever its token or its block, and no
// remote connection gets it, while the other commands stay open to local terminals.
func TestStartNowIsTheWindowsOnly(t *testing.T) {
	t.Parallel()
	policy := routePolicy()
	callers := map[string]localroute.Caller{
		"terminal with a block": {Source: "proc:1", IsLocalTerminal: true, BlockId: "block-1"},
		"token with no block":   {Source: "proc:2", IsLocalTerminal: true},
		"remote or forged":      {},
	}
	for name, caller := range callers {
		if policy.Admits(StartNowCommand, caller) {
			t.Errorf("%s: start-now admitted", name)
		}
	}
	if !policy.Admits(StartNowCommand, localroute.Caller{Source: "tab:t1", IsWindow: true, TabId: "t1"}) {
		t.Errorf("a window is refused start-now")
	}
	terminal := callers["terminal with a block"]
	for _, command := range []string{AddCommand, ListCommand, MoveCommand, RemoveCommand} {
		if !policy.Admits(command, terminal) {
			t.Errorf("%s refused to a local terminal", command)
		}
		if policy.Admits(command, localroute.Caller{}) {
			t.Errorf("%s admitted from a remote connection", command)
		}
	}
	if policy.Refusals[StartNowCommand] != StartNowRefusal || !strings.Contains(StartNowRefusal, "window") {
		t.Errorf("a refused terminal is not told where to start it: %q", policy.Refusals[StartNowCommand])
	}
}

// #2985 review, finding 3: a start-now whose caller gave up while a pass held the queue starts nothing.
func TestStartNowWhoseCallerGaveUpStartsNothing(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := f.runner.StartNow(ctx, StartNowRequest{Id: a.Id, Confirmed: true}); err == nil || err.Error() != busyText {
		t.Fatalf("err %v", err)
	}
	if len(f.launcher.started()) != 0 || f.get(a.Id).State != StateWaiting {
		t.Fatalf("started: %v %+v", f.launcher.started(), f.get(a.Id))
	}
}

func TestStartNowStartsAtOnceWhenThereIsRoom(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	proj := f.project("alpha")
	f.add(proj, 1)
	second := f.add(proj, 2, func(r *AddRequest) { r.After = 1 })
	answer, err := f.runner.StartNow(context.Background(), StartNowRequest{Id: second.Id})
	if err != nil || answer.Status != StartNowStarted || answer.Launch.Over {
		t.Fatalf("start-now within the budget: %+v %v", answer, err)
	}
	if got := f.launcher.started(); len(got) != 1 || got[0] != second.Id {
		t.Fatalf("started %v", got)
	}
}

func TestStartNowTriesAHeldLaunchAgain(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	f.launcher.fails[a.Id] = MaxTries
	for i := 0; i < MaxTries; i++ {
		f.tick()
		f.clock.advance(time.Hour)
	}
	if f.get(a.Id).State != StateHeld {
		t.Fatalf("not held: %+v", f.get(a.Id))
	}
	answer, err := f.runner.StartNow(context.Background(), StartNowRequest{Id: a.Id})
	if err != nil || answer.Status != StartNowStarted {
		t.Fatalf("start-now of a held launch: %+v %v", answer, err)
	}
}

func TestAStartedLaunchLeavesTheQueueAfterAWhileAndItsBriefLater(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	f.tick()
	if f.row(a.Id).State != StateStarted {
		t.Fatalf("not started: %+v", f.row(a.Id))
	}
	f.clock.advance(startedKeep + time.Minute)
	f.tick()
	if _, ok := f.store.Get(a.Id); ok {
		t.Fatalf("a launch started long ago stays in the queue")
	}
	brief := filepath.Join(f.briefs, a.Id+".md")
	if _, err := os.Stat(brief); err != nil {
		t.Fatalf("the brief its agent reads was removed: %v", err)
	}
	// #2985 review, finding 9: a few days after the launch left the queue, its brief goes too.
	f.clock.advance(briefKeep - time.Hour)
	f.tick()
	if _, err := os.Stat(brief); err != nil {
		t.Fatalf("the brief went before its time: %v", err)
	}
	f.clock.advance(2 * time.Hour)
	f.tick()
	if _, err := os.Stat(brief); !os.IsNotExist(err) {
		t.Fatalf("the brief of a launch gone for %s stays: %v", briefKeep, err)
	}
}

// #2985 review, decision 3: a start the queue made on its own is told to the developer.
func TestAnAutomaticStartIsNotified(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	f.tick()
	if got := f.notices(); len(got) != 1 || got[0] != a.Id {
		t.Fatalf("notified %v", got)
	}
}

// #2985 review, finding 3: a launch whose start failed after its terminal opened is found again, never started twice.
func TestAFailedStartWhoseTerminalOpenedIsNotStartedTwice(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	f.launcher.fails[a.Id] = 1
	f.tick()
	if got := f.get(a.Id); got.State != StateWaiting || got.Tries != 1 {
		t.Fatalf("after the failed start: %+v", got)
	}
	f.runner.env.Found = func(ctx context.Context, l Launch) (Started, bool) {
		if l.Id == a.Id {
			return Started{BlockId: "block-late", Worktree: "/trees/late"}, true
		}
		return Started{}, false
	}
	f.clock.advance(retryFirst + time.Second)
	f.tick()
	if got := f.get(a.Id); got.State != StateStarted || got.BlockId != "block-late" {
		t.Fatalf("the late terminal was not taken: %+v", got)
	}
	if calls := f.launcher.started(); len(calls) != 1 {
		t.Fatalf("the launcher was called again: %v", calls)
	}
}

// #2985 review, finding 8: a failure of this computer's setting is tried again later and never holds the launch.
func TestAnEnvironmentFailureIsNotCounted(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	f.launcher.envFails = MaxTries + 2
	for i := 0; i < MaxTries+2; i++ {
		f.tick()
		got := f.get(a.Id)
		if got.State != StateWaiting || got.Tries != 0 || got.RetryAt == 0 || f.row(a.Id).Why != WhyRetry {
			t.Fatalf("after %d environment failures: %+v", i+1, f.row(a.Id))
		}
		f.tick()
		if calls := len(f.launcher.started()); calls != i+1 {
			t.Fatalf("tried again before its backoff: %d calls", calls)
		}
		f.clock.advance(retryEnvironment + time.Second)
	}
	f.tick()
	if got := f.get(a.Id); got.State != StateStarted {
		t.Fatalf("once the setting is fixed: %+v", got)
	}
}

// #2985 review, decision 3: the queue takes 20 launches of a project and 100 in all.
func TestTheQueueHasACap(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(0, resources.ReasonAgentLimit, "")
	for p := 0; p < MaxLaunches/MaxProjectLaunches; p++ {
		proj := f.project(fmt.Sprintf("p%d", p))
		for i := 1; i <= MaxProjectLaunches; i++ {
			f.add(proj, i)
		}
		_, err := f.runner.Add(context.Background(), AddRequest{Dir: proj, Ticket: 999, Provider: "claude", Route: "r", Brief: "b"})
		var full *FullError
		if !errors.As(err, &full) || !full.Project || !strings.Contains(err.Error(), "20") {
			t.Fatalf("the 21st launch of %s: %v", proj, err)
		}
	}
	_, err := f.runner.Add(context.Background(), AddRequest{Dir: f.project("other"), Ticket: 1, Provider: "claude", Route: "r", Brief: "b"})
	var full *FullError
	if !errors.As(err, &full) || full.Project || !strings.Contains(err.Error(), "100") {
		t.Fatalf("the 101st launch: %v", err)
	}
	entries, _ := os.ReadDir(f.briefs)
	if len(entries) != MaxLaunches {
		t.Fatalf("a refused launch left its brief: %d briefs", len(entries))
	}
}

// #2985 review, decision 3: only an open issue of the project's repository is queued and started.
func TestOnlyAnOpenTicketIsQueuedAndStarted(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	proj := f.project("alpha")
	f.setClosed(proj, 5)
	if _, err := f.runner.Add(context.Background(), AddRequest{Dir: proj, Ticket: 5, Provider: "claude", Route: "r", Brief: "b"}); err == nil ||
		!strings.Contains(err.Error(), "not an open issue") {
		t.Fatalf("a closed ticket was queued: %v", err)
	}
	f.budget.set(0, resources.ReasonAgentLimit, "")
	a := f.add(proj, 6)
	f.setClosed(proj, 6)
	f.clock.advance(ticketRecheck + time.Second)
	f.budget.set(1, "", "")
	f.tick()
	if len(f.launcher.started()) != 0 || f.row(a.Id).Why != WhyTicket {
		t.Fatalf("a ticket closed while it waited was started: %v %+v", f.launcher.started(), f.row(a.Id))
	}
	if answer, err := f.runner.StartNow(context.Background(), StartNowRequest{Id: a.Id, Confirmed: true}); err != nil || answer.Status != StartNowFailed {
		t.Fatalf("start-now of a closed ticket: %+v %v", answer, err)
	}
	f.lock.Lock()
	f.ticketErr = errors.New("gh: offline")
	f.lock.Unlock()
	b := f.add(proj, 7)
	f.tick()
	if len(f.launcher.started()) != 0 || f.row(b.Id).Why != WhyTicket {
		t.Fatalf("a ticket GitHub could not be asked about was started: %+v", f.row(b.Id))
	}
}

// #2985 review, finding 6: a slow GitHub never holds the queue: a start-now goes through while a pass waits for gh.
func TestASlowGithubDoesNotHoldStartNow(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	proj := f.project("alpha")
	follower := f.add(proj, 2, func(r *AddRequest) { r.After = 1 })
	other := f.add(proj, 3)
	entered, release := make(chan struct{}), make(chan struct{})
	f.runner.env.Merged = func(ctx context.Context, dir string, ticket int) (bool, error) {
		close(entered)
		<-release
		return false, nil
	}
	f.budget.set(0, resources.ReasonAgentLimit, "")
	ticked := make(chan struct{})
	go func() {
		defer close(ticked)
		f.tick()
	}()
	t.Cleanup(func() { <-ticked })
	awaitClosed(t, entered, "the pass asking GitHub")
	answer, err := f.runner.StartNow(context.Background(), StartNowRequest{Id: other.Id, Confirmed: true})
	close(release)
	if err != nil || answer.Status != StartNowStarted {
		t.Fatalf("start-now while GitHub was slow: %+v %v", answer, err)
	}
	<-ticked
	if f.get(follower.Id).State != StateWaiting {
		t.Fatalf("the follower: %+v", f.get(follower.Id))
	}
}

func awaitClosed(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(time.Minute):
		t.Fatalf("%s never came", what)
	}
}

// #2985 review, finding 4: an unreadable file is kept aside, never overwritten, and the queue goes on empty.
func TestACorruptQueueFileIsKeptAside(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	os.MkdirAll(filepath.Dir(f.file), 0700)
	os.WriteFile(f.file, []byte(`{"seq": 3, "launches": [ {"id": "q01234`), 0600)
	f.open()
	if got := f.store.List(); len(got) != 0 {
		t.Fatalf("launches read from a corrupt file: %+v", got)
	}
	aside, _ := filepath.Glob(f.file + ".corrupt-*")
	if len(aside) != 1 {
		t.Fatalf("the corrupt file was not kept: %v", aside)
	}
	if data, _ := os.ReadFile(aside[0]); !strings.Contains(string(data), `"seq": 3`) {
		t.Fatalf("the kept file is not the corrupt one: %q", data)
	}
	f.add(f.project("alpha"), 1)
	if got := f.store.List(); len(got) != 1 {
		t.Fatalf("the queue does not go on: %+v", got)
	}
}

// #2985 review, finding 4: a launch the file holds that a new one could not be is held, and never started.
func TestALaunchTheFileHoldsIsCheckedAgain(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	proj := f.project("alpha")
	good := f.add(proj, 1)
	f.add(proj, 2)
	f.add(proj, 3)
	f.add(proj, 4)
	data, _ := os.ReadFile(f.file)
	var file queueFile
	json.Unmarshal(data, &file)
	file.Launches[1].Branch = "develop"
	file.Launches[2].BriefFile = filepath.Join(f.dir, "elsewhere.md")
	file.Launches[3].Provider = "notepad"
	file.Launches = append(file.Launches, Launch{Id: "../../x", Dir: proj, Ticket: 9, State: StateWaiting})
	data, _ = json.Marshal(file)
	os.WriteFile(f.file, data, 0600)
	f.open()
	launches := f.store.List()
	if len(launches) != 4 {
		t.Fatalf("a launch with no valid id was kept: %+v", launches)
	}
	for _, l := range launches[1:] {
		if l.State != StateHeld || !strings.Contains(l.Error, "does not trust") {
			t.Fatalf("an untrusted launch: %+v", l)
		}
		if _, ok, _ := f.store.Claim(l.Id, true, true); ok {
			t.Fatalf("an untrusted launch was claimed: %+v", l)
		}
	}
	f.tick()
	if got := f.launcher.started(); len(got) != 1 || got[0] != good.Id {
		t.Fatalf("started %v", got)
	}
}

func TestTheSnapshotIsPublishedAfterEachChange(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	published := make(chan Snapshot, 16)
	f.runner.env.Publish = func(snap Snapshot) { published <- snap }
	f.budget.set(0, resources.ReasonAgentLimit, "")
	a := f.add(f.project("alpha"), 1)
	deadline := time.After(time.Minute)
	for {
		select {
		case snap := <-published:
			if len(snap.Launches) == 1 && snap.Launches[0].Id == a.Id {
				return
			}
		case <-deadline:
			t.Fatalf("no snapshot with the new launch was published")
		}
	}
}

func TestTheProjectIsTheMainCheckoutOfTheFolder(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	main := filepath.Join(dir, "project")
	os.MkdirAll(main, 0755)
	gitIn(t, main, "init", "--quiet", "-b", "develop")
	gitIn(t, main, "commit", "--quiet", "--allow-empty", "-m", "first")
	tree := filepath.Join(dir, "trees", "work-1")
	gitIn(t, main, "worktree", "add", "--quiet", "-b", "feature/1-x", tree)
	root := ProjectRootWith(execRunner)
	want, _ := filepath.EvalSymlinks(main)
	for _, from := range []string{main, tree, filepath.Join(tree, ".")} {
		got, err := root(context.Background(), from)
		real, _ := filepath.EvalSymlinks(got)
		if err != nil || real != want {
			t.Fatalf("from %s: %q %v, want %s", from, got, err, want)
		}
	}
	if _, err := root(context.Background(), "relative/path"); err == nil {
		t.Fatalf("a relative folder was accepted")
	}
	if _, err := root(context.Background(), filepath.Join(dir, "nowhere")); err == nil {
		t.Fatalf("a missing folder was accepted")
	}
	plain := filepath.Join(dir, "plain")
	os.MkdirAll(plain, 0755)
	if _, err := root(context.Background(), plain); err == nil {
		t.Fatalf("a folder outside any repository was accepted")
	}
}

func TestTheDefaultBranchFollowsTheProjectsNaming(t *testing.T) {
	t.Parallel()
	cases := []struct {
		pattern string
		title   string
		want    string
	}{
		{"", "Make the queue durable!", "feature/12-make-the-queue-durable"},
		{"fix/{N}-{description}", "", "fix/12-agent-launch"},
		{"feat/{N}-{description}", "", "feature/12-agent-launch"},
		{"{description}-{N}", "x", "feature/12-x"},
		{"no-ticket-number", "x", "feature/12-x"},
		{"feature/{N}-{description}", "Ça marche ?", "feature/12-a-marche"},
	}
	for _, c := range cases {
		if got := DefaultBranch(c.pattern, 12, c.title); got != c.want {
			t.Errorf("%q %q: %q, want %q", c.pattern, c.title, got, c.want)
		}
	}
}
