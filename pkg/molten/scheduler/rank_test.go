// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"fmt"
	"math/rand"
	"sort"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
)

func TestPrioritiesGoInStrictOrderAndTheRestComesLast(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0), project(projB, 0))
	tasks := []Task{
		agentT("rest", projC, 1, 1),
		agentT("b1", projB, 2, 2),
		agentT("a1", projA, 3, 3),
	}
	order := RankResource(tasks, prio, History{})
	sameIds(t, order, "a1", "b1", "rest")
	if order[0].Class != 0 || order[0].By != KindProject || order[1].Class != 1 || order[2].By != ByRest || order[2].Class != 2 {
		t.Fatalf("classes = %+v", order)
	}
	if order[2].ClassLabel != "the rest" || order[0].ClassLabel != "project alpha" {
		t.Fatalf("labels = %q, %q", order[2].ClassLabel, order[0].ClassLabel)
	}
}

func TestATicketOrAMilestoneEntryRaisesOnlyItsTasks(t *testing.T) {
	t.Parallel()
	prio := listOf(ticketEntry(projA, 7, 0), milestone(projA, "1.2.0", 0), project(projA, 0))
	tasks := []Task{
		agentT("plain", projA, 3, 1),
		agentT("milestone", projA, 4, 2, inMilestone("1.2.0")),
		agentT("ticket", projA, 7, 3),
	}
	order := RankResource(tasks, prio, History{})
	sameIds(t, order, "ticket", "milestone", "plain")
	if order[0].By != KindTicket || order[1].By != KindMilestone || order[2].By != KindProject {
		t.Fatalf("named by %s, %s, %s", order[0].By, order[1].By, order[2].By)
	}
}

func TestTheProjectsOfARestTakeTurns(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0))
	tasks := []Task{
		agentT("c1", projC, 1, 1),
		agentT("c2", projC, 2, 2),
		agentT("b1", projB, 3, 3),
	}
	order := RankResource(tasks, prio, History{})
	sameIds(t, order, "c1", "b1", "c2")
	for _, r := range order {
		if r.By != ByRest {
			t.Fatalf("%s is named by %s, want the rest", r.Task.Id, r.By)
		}
	}
	later := RankResource(tasks, prio, History{LastStart: map[string]int64{projC: 5}})
	sameIds(t, later, "b1", "c1", "c2")
	if later[0].Why != WhyTurn {
		t.Errorf("why = %q, want %q: several projects share its priority", later[0].Why, WhyTurn)
	}
}

func TestTheDeveloperGoesFirstOfEverything(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0))
	tasks := []Task{
		slotTask("agents-ci", projA, 1, arriving(1)),
		slotTask("own-run", projC, 0, arriving(9), developers()),
		slotTask("own-run-2", projC, 0, arriving(10), developers()),
	}
	order := RankResource(tasks, prio, History{})
	sameIds(t, order, "own-run", "own-run-2", "agents-ci")
	if order[0].Why != WhyDeveloper {
		t.Errorf("why = %q", order[0].Why)
	}
	legacy := RankResource(tasks, Priorities{}, History{})
	sameIds(t, legacy, "own-run", "own-run-2", "agents-ci")
}

func TestInsideAClassThePinThenTheBiasThenFinishingWorkThenTheTurn(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0))
	tasks := []Task{
		agentT("plain", projA, 1, 1),
		agentT("finishes", projA, 2, 2, finishing()),
		agentT("high", projA, 3, 3, biased(-1)),
		agentT("placed", projA, 4, 4, pinned(1)),
		agentT("low", projA, 5, 5, biased(1)),
	}
	order := RankResource(tasks, prio, History{})
	sameIds(t, order, "placed", "high", "finishes", "plain", "low")
	want := map[string]string{"placed": WhyPin, "high": WhyOrder, "finishes": WhyFinishing, "plain": WhyOrder, "low": WhyOrder}
	for _, r := range order {
		if r.Why != want[r.Task.Id] {
			t.Errorf("%s: why = %q, want %q", r.Task.Id, r.Why, want[r.Task.Id])
		}
	}
}

func TestPinsFollowTheirOwnNumbers(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0))
	tasks := []Task{
		agentT("c", projA, 1, 1, pinned(3)),
		agentT("a", projA, 2, 2, pinned(1)),
		agentT("b", projA, 3, 3, pinned(2)),
		agentT("free", projA, 4, 0),
	}
	sameIds(t, RankResource(tasks, prio, History{}), "a", "b", "c", "free")
	sameIds(t, RankResource(tasks, Priorities{}, History{}), "a", "b", "c", "free")
}

func TestATaskThatWaitsForAnotherKeepsItsPlaceAndIsSkipped(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0))
	tasks := []Task{
		agentT("follower", projA, 2, 1, waitingFor(1), held()),
		agentT("ready", projA, 3, 2),
	}
	order := RankResource(tasks, prio, History{})
	sameIds(t, order, "follower", "ready")
	if got := FirstReady(order, nil); got != 1 {
		t.Fatalf("the picker takes %d, want 1: the follower is skipped", got)
	}
	if got := FirstReady(order, func(t Task) bool { return t.Id == "ready" }); got != -1 {
		t.Fatalf("nothing is ready, FirstReady = %d", got)
	}
	if order[0].Position != 1 || order[1].Position != 2 {
		t.Fatalf("a held task keeps a place number: %+v", order)
	}
}

func TestAShareNeverMakesAHeldTaskBlockTheOthers(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 50), project(projB, 0))
	tasks := []Task{
		agentT("a-held", projA, 1, 1, held()),
		agentT("b1", projB, 2, 2),
		agentT("b2", projB, 3, 3),
	}
	sameIds(t, RankResource(tasks, prio, History{}), "b1", "b2", "a-held")
	var hist History
	hist.Note(Start{Dir: projB}, 1)
	with := RankResource(append(tasks, agentT("a2", projA, 4, 4)), prio, hist)
	sameIds(t, with, "a-held", "a2", "b1", "b2")
	if got := FirstReady(with, nil); got != 1 {
		t.Fatalf("the picker takes %d, want 1: project alpha's ready task, since its share is owed", got)
	}
}

// simulate takes n starts from a supply that never runs out: each start is noted in the history the next pick reads.
func simulate(prio Priorities, supply []Task, n int) []Ranked {
	var hist History
	clock := int64(0)
	var picked []Ranked
	for i := 0; i < n; i++ {
		order := RankResource(supply, prio, hist)
		at := FirstReady(order, nil)
		picked = append(picked, order[at])
		clock++
		hist.Note(StartOf(order[at].Task), clock)
	}
	return picked
}

func TestASharePutsItsPartOfTheLastStartsInFrontOfTheStrictOrder(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 60), project(projB, 0))
	supply := []Task{agentT("a", projA, 1, 1), agentT("b", projB, 2, 2), agentT("rest", projC, 3, 3)}
	picked := simulate(prio, supply, 20)
	counts := map[string]int{}
	for _, r := range picked {
		counts[r.Task.Id]++
	}
	if counts["a"] < 11 || counts["a"] > 13 {
		t.Errorf("project alpha took %d of 20 starts, want about 12 (60 %%): %v", counts["a"], counts)
	}
	if counts["rest"] != 0 {
		t.Errorf("the rest took %d starts while project bravo waited: %v", counts["rest"], counts)
	}
	if picked[0].Task.Id != "b" || picked[0].Why == WhyShare || picked[1].Task.Id != "a" || picked[1].Why != WhyShare {
		t.Errorf("a share has earned nothing at the first start, so the strict order goes first, and the second start is owed to the share: %q %q %q %q",
			picked[0].Task.Id, picked[0].Why, picked[1].Task.Id, picked[1].Why)
	}
	if picked[2].Task.Id != "b" || picked[2].Why == WhyShare {
		t.Errorf("the third start goes by the strict order: %q %q", picked[2].Task.Id, picked[2].Why)
	}
}

func TestAClassWithoutWorkLeavesItsShareToTheOthers(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 60), project(projB, 0))
	supply := []Task{agentT("b", projB, 2, 1), agentT("rest", projC, 3, 2)}
	for _, r := range simulate(prio, supply, 10) {
		if r.Task.Id != "b" {
			t.Fatalf("with nothing waiting for project alpha, project bravo goes before the rest: %s", r.Task.Id)
		}
	}
}

func TestTwoSharesAreOwedInTheirOwnProportions(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 50), project(projB, 30))
	supply := []Task{agentT("a", projA, 1, 1), agentT("b", projB, 2, 2), agentT("rest", projC, 3, 3)}
	counts := map[string]int{}
	for _, r := range simulate(prio, supply, 20) {
		counts[r.Task.Id]++
	}
	if counts["a"] < 9 || counts["a"] > 11 || counts["b"] < 5 || counts["b"] > 7 {
		t.Errorf("shares of 50 %% and 30 %% gave %v over 20 starts", counts)
	}
	if counts["rest"] < 2 || counts["rest"] > 6 {
		t.Errorf("the rest keeps what no share takes: %v", counts)
	}
}

func TestWithoutSharesAHigherPriorityNeverWaitsForALowerOne(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0), project(projB, 0))
	supply := []Task{agentT("a", projA, 1, 3), agentT("b", projB, 2, 2), agentT("rest", projC, 3, 1)}
	for _, r := range simulate(prio, supply, 20) {
		if r.Task.Id != "a" {
			t.Fatalf("strict order: %s went before project alpha", r.Task.Id)
		}
	}
}

func TestWithNoPriorityTheOrderIsTheAgentQueuesRoundRobin(t *testing.T) {
	t.Parallel()
	rng := rand.New(rand.NewSource(11))
	dirs := []string{projA, projB, projC, "/work/delta"}
	priorities := []string{agentqueue.PriorityHigh, agentqueue.PriorityNormal, agentqueue.PriorityLow, ""}
	for round := 0; round < 200; round++ {
		var waiting []agentqueue.Launch
		var tasks []Task
		n := 1 + rng.Intn(12)
		for i := 0; i < n; i++ {
			l := agentqueue.Launch{Id: fmt.Sprintf("l%d", i), Dir: dirs[rng.Intn(len(dirs))], Ticket: i + 1, Seq: int64(rng.Intn(50)), Priority: priorities[rng.Intn(len(priorities))]}
			waiting = append(waiting, l)
			tasks = append(tasks, agentTask(l, false))
		}
		lastStart := map[string]int64{}
		for _, dir := range dirs {
			if rng.Intn(2) == 0 {
				lastStart[dir] = int64(rng.Intn(100))
			}
		}
		var want []string
		for _, l := range agentqueue.RoundRobin(waiting, lastStart) {
			want = append(want, l.Id)
		}
		got := ids(RankResource(tasks, Priorities{}, History{LastStart: lastStart}))
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("round %d: order = %v, the agent queue's own = %v (launches %+v, last starts %v)", round, got, want, waiting, lastStart)
		}
	}
}

func TestEveryTaskIsRankedOnceWhateverThePrioritiesAre(t *testing.T) {
	t.Parallel()
	rng := rand.New(rand.NewSource(23))
	dirs := []string{projA, projB, projC, ""}
	for round := 0; round < 300; round++ {
		var prio Priorities
		for i, n := 0, rng.Intn(5); i < n; i++ {
			dir := dirs[rng.Intn(3)]
			switch rng.Intn(3) {
			case 0:
				prio.Entries = append(prio.Entries, project(dir, rng.Intn(3)*10))
			case 1:
				prio.Entries = append(prio.Entries, milestone(dir, fmt.Sprintf("m%d", rng.Intn(2)), 0))
			default:
				prio.Entries = append(prio.Entries, ticketEntry(dir, 1+rng.Intn(6), 0))
			}
		}
		var tasks []Task
		for i, n := 0, 1+rng.Intn(16); i < n; i++ {
			task := Task{Id: fmt.Sprintf("t%d", i), Dir: dirs[rng.Intn(len(dirs))], Ticket: rng.Intn(7), Arrival: int64(rng.Intn(20)),
				Developer: rng.Intn(6) == 0, Finishing: rng.Intn(4) == 0, Held: rng.Intn(5) == 0, Pin: int64(rng.Intn(3)), Bias: rng.Intn(3) - 1}
			if rng.Intn(2) == 0 {
				task.Source, task.Resource, task.Kind = SourceSlot, ResourceSlot, "moltenci"
			} else {
				task.Source, task.Resource, task.Kind = SourceAgentQueue, ResourceAgents, KindAgent
			}
			if rng.Intn(3) == 0 {
				task.Milestone = fmt.Sprintf("m%d", rng.Intn(2))
			}
			tasks = append(tasks, task)
		}
		first := Rank(tasks, prio, Memory{})
		if len(first) != len(tasks) {
			t.Fatalf("round %d: %d ranked of %d tasks", round, len(first), len(tasks))
		}
		seen := map[string]bool{}
		perResource := map[string]int{}
		for i, r := range first {
			if seen[r.Task.Id] {
				t.Fatalf("round %d: %s ranked twice", round, r.Task.Id)
			}
			seen[r.Task.Id] = true
			perResource[r.Task.Resource]++
			if r.Position != perResource[r.Task.Resource] || r.Merged != i+1 {
				t.Fatalf("round %d: %s has position %d and merged %d at index %d", round, r.Task.Id, r.Position, r.Merged, i)
			}
			if r.Class < 0 || r.Class > len(prio.Entries) {
				t.Fatalf("round %d: class %d of %d entries", round, r.Class, len(prio.Entries))
			}
		}
		again := Rank(tasks, prio, Memory{})
		if fmt.Sprint(ids(first)) != fmt.Sprint(ids(again)) {
			t.Fatalf("round %d: the same input gave two orders: %v and %v", round, ids(first), ids(again))
		}
	}
}

func TestTheOneListTakesTheBetterHeadOfTheTwoResources(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0), project(projB, 0))
	tasks := []Task{
		agentT("agent-a", projA, 1, 1),
		agentT("agent-b", projB, 2, 2),
		slotTask("ci-b", projB, 2, arriving(1)),
		slotTask("ci-a-finishing", projA, 1, arriving(2), finishing()),
		slotTask("own", projC, 0, arriving(3), developers()),
	}
	order := Rank(tasks, prio, Memory{})
	sameIds(t, order, "own", "ci-a-finishing", "agent-a", "ci-b", "agent-b")
	for i, r := range order {
		if r.Merged != i+1 {
			t.Fatalf("merged numbers = %+v", order)
		}
	}
}

func TestMergeNeverReordersAResource(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0))
	slots := RankResource([]Task{slotTask("s1", projB, 1, arriving(1)), slotTask("s2", projA, 2, arriving(2))}, prio, History{})
	agents := RankResource([]Task{agentT("a1", projB, 3, 1), agentT("a2", projA, 4, 2)}, prio, History{})
	merged := Merge(slots, agents, prio)
	pick := func(resource string) []string {
		var rtn []string
		for _, r := range merged {
			if r.Task.Resource == resource {
				rtn = append(rtn, r.Task.Id)
			}
		}
		return rtn
	}
	if fmt.Sprint(pick(ResourceSlot)) != fmt.Sprint(ids(slots)) || fmt.Sprint(pick(ResourceAgents)) != fmt.Sprint(ids(agents)) {
		t.Fatalf("merged = %v; slots %v, agents %v", ids(merged), ids(slots), ids(agents))
	}
	sorted := ids(merged)
	sort.Strings(sorted)
	if fmt.Sprint(sorted) != "[a1 a2 s1 s2]" {
		t.Fatalf("a task is lost or doubled: %v", sorted)
	}
}

func TestNothingWaitingRanksNothing(t *testing.T) {
	t.Parallel()
	if got := RankResource(nil, listOf(project(projA, 0)), History{}); len(got) != 0 || got == nil {
		t.Fatalf("an empty queue ranks an empty, non-nil list, got %#v", got)
	}
	if got := Rank(nil, Priorities{}, Memory{}); len(got) != 0 {
		t.Fatalf("rank = %v", got)
	}
}
