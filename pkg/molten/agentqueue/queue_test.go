// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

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
	cases := []struct {
		reason   string
		pressure string
		why      string
	}{
		{resources.ReasonMachineBusy, resources.PressureNormal, WhyLoaded},
		{resources.ReasonMachineBusy, resources.PressureWarn, WhyMemory},
		{resources.ReasonMachineBusy, resources.PressureCritical, WhyMemory},
		{resources.ReasonAgentLimit, resources.PressureNormal, WhyAgentLimit},
	}
	for _, c := range cases {
		f := makeFixture(t)
		f.budget.set(0, c.reason, c.pressure)
		a := f.add(f.project("alpha"), 1)
		f.tick()
		if len(f.launcher.started()) != 0 {
			t.Fatalf("%s: started %v", c.why, f.launcher.started())
		}
		snap := f.runner.Snapshot("")
		if snap.Reason != c.why || snap.Available != 0 || f.row(a.Id).Why != c.why {
			t.Fatalf("%s/%s: snapshot %+v", c.reason, c.pressure, snap)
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
	if failed.State != StateWaiting || failed.Tries != 1 || !strings.Contains(failed.Error, "no workspace") || failed.Position != 1 {
		t.Fatalf("after one failure: %+v", failed)
	}
	c := f.add(proj, 3)
	if f.row(c.Id).Position != 2 {
		t.Fatalf("the failed launch is not at the head: %+v", f.runner.Snapshot(""))
	}
	f.budget.set(5, "", "")
	f.tick()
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
	f.budget.set(0, resources.ReasonMachineBusy, "")
	a := f.add(f.project("alpha"), 1)
	answer, err := f.runner.StartNow(context.Background(), "", StartNowRequest{Id: a.Id})
	if err != nil || answer.Status != StartNowConfirm || answer.Reason != WhyLoaded || !strings.Contains(answer.Message, "loaded") {
		t.Fatalf("without the confirmation: %+v %v", answer, err)
	}
	if len(f.launcher.started()) != 0 {
		t.Fatalf("started without the confirmation")
	}
	answer, err = f.runner.StartNow(context.Background(), "", StartNowRequest{Id: a.Id, Confirmed: true})
	if err != nil || answer.Status != StartNowStarted || answer.Launch == nil || !answer.Launch.Over || !answer.Launch.ByHand {
		t.Fatalf("confirmed: %+v %v", answer, err)
	}
}

func TestStartNowStartsAtOnceWhenThereIsRoom(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	proj := f.project("alpha")
	f.add(proj, 1)
	second := f.add(proj, 2, func(r *AddRequest) { r.After = 1 })
	answer, err := f.runner.StartNow(context.Background(), "", StartNowRequest{Id: second.Id})
	if err != nil || answer.Status != StartNowStarted || answer.Launch.Over {
		t.Fatalf("start-now within the budget: %+v %v", answer, err)
	}
	if got := f.launcher.started(); len(got) != 1 || got[0] != second.Id {
		t.Fatalf("started %v", got)
	}
}

func TestAnAgentNeverStartsAQueuedLaunch(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.budget.set(1, "", "")
	a := f.add(f.project("alpha"), 1)
	f.lock.Lock()
	f.agents["block-agent"] = true
	f.lock.Unlock()
	if _, err := f.runner.StartNow(context.Background(), "block-agent", StartNowRequest{Id: a.Id, Confirmed: true}); err == nil {
		t.Fatalf("an agent's terminal started a launch")
	}
	if len(f.launcher.started()) != 0 {
		t.Fatalf("started %v", f.launcher.started())
	}
	if answer, err := f.runner.StartNow(context.Background(), "block-shell", StartNowRequest{Id: a.Id}); err != nil || answer.Status != StartNowStarted {
		t.Fatalf("the developer's shell: %+v %v", answer, err)
	}
}

func TestStartNowTriesAHeldLaunchAgain(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	a := f.add(f.project("alpha"), 1)
	f.launcher.fails[a.Id] = MaxTries
	for i := 0; i < MaxTries; i++ {
		f.tick()
	}
	if f.get(a.Id).State != StateHeld {
		t.Fatalf("not held: %+v", f.get(a.Id))
	}
	answer, err := f.runner.StartNow(context.Background(), "", StartNowRequest{Id: a.Id})
	if err != nil || answer.Status != StartNowStarted {
		t.Fatalf("start-now of a held launch: %+v %v", answer, err)
	}
}

func TestAStartedLaunchLeavesTheQueueAfterAWhile(t *testing.T) {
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
	if _, err := os.Stat(filepath.Join(f.briefs, a.Id+".md")); err != nil {
		t.Fatalf("the brief its agent reads was removed: %v", err)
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
		{"feat/{N}-{description}", "", "feat/12-agent-launch"},
		{"no-ticket-number", "x", "feature/12-x"},
		{"feature/{N}-{description}", "Ça marche ?", "feature/12-a-marche"},
	}
	for _, c := range cases {
		if got := DefaultBranch(c.pattern, 12, c.title); got != c.want {
			t.Errorf("%q %q: %q, want %q", c.pattern, c.title, got, c.want)
		}
	}
}
