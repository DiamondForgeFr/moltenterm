// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentqueue"
)

// The shares are counted over the last starts of the agent room. A restart of wavesrv must not forget them, or every share
// would count as owed again and go ahead of what the developer put first (#2986).

// queueAfterStarts is the agent queue of a wavesrv that starts again: its file holds the last starts, and no launch waits.
func queueAfterStarts(t *testing.T, starts []agentqueue.StartRecord) *agentqueue.Runner {
	t.Helper()
	dir := t.TempDir()
	file := filepath.Join(dir, "agentqueue.json")
	raw, err := json.Marshal(map[string]any{"seq": 0, "starts": starts, "launches": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	return agentqueue.MakeRunner(agentqueue.Env{Store: agentqueue.MakeStore(file, filepath.Join(dir, "briefs"))})
}

func startsOf(dir string, n int, from int64) []agentqueue.StartRecord {
	rtn := make([]agentqueue.StartRecord, 0, n)
	for i := 0; i < n; i++ {
		rtn = append(rtn, agentqueue.StartRecord{Dir: dir, Ticket: 100 + i, At: from + int64(i)})
	}
	return rtn
}

// Priorities: project alpha first, then project bravo with a share of 10 %.
var firstThenTenPercent = listOf(project(projA, 0), project(projB, 10))

func waitingOfBoth() []agentqueue.Launch {
	return []agentqueue.Launch{launch("y1", projB, 1, 1), launch("x1", projA, 2, 2)}
}

func TestAShareHasNoStartOwedBeforeItHasEarnedAWholeOne(t *testing.T) {
	t.Parallel()
	supply := []Task{agentT("y", projB, 1, 1), agentT("x", projA, 2, 2)}
	for _, share := range []int{10, 60, MaxSharePercent} {
		prio := listOf(project(projA, 0), project(projB, share))
		sameIds(t, RankResource(supply, prio, History{}), "x", "y")
	}
	prio := listOf(project(projA, 0), project(projB, 60))
	var hist History
	hist.Note(Start{Dir: projA}, 1)
	if got := RankResource(supply, prio, hist); got[0].Task.Id != "y" || got[0].Why != WhyShare {
		t.Fatalf("a share of 60 %% has earned a start after one start of the others: %+v", got[0])
	}
}

func TestAfterARestartThePriorityPutFirstStartsFirst(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	b.setPriorities(firstThenTenPercent)

	// The fresh scheduler remembers nothing: project bravo's 10 % is not owed a start yet.
	got := launchIds(b.sched.Order(waitingOfBoth(), nil, nil))
	equalIds(t, got, "x1", "y1")

	// Project bravo had its tenth of the last twenty starts: still nothing owed after a restart that recalls them.
	starts := append(startsOf(projA, 18, 1000), startsOf(projB, 2, 2000)...)
	runner := queueAfterStarts(t, starts)
	b.sched.UseAgents(runner)
	got = launchIds(b.sched.Order(waitingOfBoth(), runner.LastStart(), nil))
	equalIds(t, got, "x1", "y1")
}

func TestARestartRecallsWhatEachPriorityHad(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	b.setPriorities(firstThenTenPercent)

	// Twenty starts went to project alpha and none to bravo: bravo is owed, as it was before the restart.
	runner := queueAfterStarts(t, startsOf(projA, MaxHistory, 1000))
	forgetful := launchIds(b.sched.Order(waitingOfBoth(), runner.LastStart(), nil))
	equalIds(t, forgetful, "x1", "y1")

	b.sched.UseAgents(runner)
	got := b.sched.Order(waitingOfBoth(), runner.LastStart(), nil)
	equalIds(t, launchIds(got), "y1", "x1")
	row := RankResource([]Task{agentT("y", projB, 1, 1), agentT("x", projA, 2, 2)}, firstThenTenPercent, b.sched.agentMemory(runner.LastStart()))
	if row[0].Task.Id != "y" || row[0].Why != WhyShare {
		t.Fatalf("the recalled starts say project bravo's share is owed: %+v", row[0])
	}
}

func TestTheStartsAreRecalledOnceAndKeepTheirOrder(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	starts := []agentqueue.StartRecord{{Dir: projA, Ticket: 1, At: 1}, {Dir: projB, Ticket: 2, At: 2}, {Dir: projC, Ticket: 3, At: 3}}
	runner := queueAfterStarts(t, starts)
	b.sched.UseAgents(runner)
	b.sched.UseAgents(runner)
	b.sched.lock.Lock()
	got := append([]Start{}, b.sched.agents.Starts...)
	b.sched.lock.Unlock()
	want := []Start{{Dir: projA, Ticket: 1}, {Dir: projB, Ticket: 2}, {Dir: projC, Ticket: 3}}
	if len(got) != len(want) {
		t.Fatalf("recalled %v, want %v: asking twice counts a start twice", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("recalled %v, want %v", got, want)
		}
	}
	b.sched.Started(launch("z", projA, 9, 9))
	b.sched.lock.Lock()
	n := len(b.sched.agents.Starts)
	b.sched.lock.Unlock()
	if n != 4 {
		t.Fatalf("a start after the restart is counted after the recalled ones: %d starts", n)
	}
}
