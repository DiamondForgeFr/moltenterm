// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mission"
)

// #3002: a failed launch of the queue's agent belongs to its attempt. An agent at work on the PR since, or a later Ask
// for a rebase that handed it over, clears the stop in the kept queue, so it does not come back after a restart.

const takeoverBranch = "fix/1435-ledger"

type takeoverFixture struct {
	data   string
	dir    string
	agents []mission.BranchAgent
	runs   map[string]molten.AgentRunInfo
}

func makeTakeoverFixture(t *testing.T) *takeoverFixture {
	return &takeoverFixture{data: t.TempDir(), dir: t.TempDir(), runs: map[string]molten.AgentRunInfo{}}
}

// runner is a wavesrv started afresh on the same data folder, its index reading the fixture's agents.
func (f *takeoverFixture) runner() *BatchRunner {
	restarter := MakeRestarter(nil, RestartEnv{
		BranchAgents: func(ctx context.Context, dir string) ([]mission.BranchAgent, bool) { return f.agents, true },
		AgentRun: func(blockId string) (molten.AgentRunInfo, bool) {
			run, ok := f.runs[blockId]
			return run, ok
		},
	})
	return MakeBatchRunner(BatchEnv{DataDir: f.data, Agents: restarter})
}

func (f *takeoverFixture) keep(items ...BatchItem) {
	f.runner().save(BatchRun{Id: "q1", Dir: f.dir, Repo: "acme/app", Base: "develop", State: BatchDone, Current: -1, Items: items,
		BlockId: "queue-block"})
}

func (f *takeoverFixture) item(t *testing.T, number int) BatchItem {
	t.Helper()
	run, err := f.runner().Get(BatchRequest{Dir: f.dir, Base: "develop"})
	if err != nil || run == nil {
		t.Fatalf("the kept queue should be read: %v", err)
	}
	for _, it := range run.Items {
		if it.Number == number {
			return it
		}
	}
	t.Fatalf("#%d is not in the queue", number)
	return BatchItem{}
}

func launchFailed(number int, branch string) BatchItem {
	return BatchItem{BatchPr: BatchPr{Number: number, HeadRef: branch, HeadOid: "c0ffee"}, State: BatchItemStopped,
		Reason: BatchReasonAgentStart, Detail: "the terminal showed no prompt"}
}

func (f *takeoverFixture) panel(blockId string, branch string, state string) {
	f.agents = append(f.agents, mission.BranchAgent{Branch: branch, Worktree: "/w/" + blockId, Kind: mission.UpcomingAgentPanel, BlockId: blockId})
	f.runs[blockId] = molten.AgentRunInfo{Agent: molten.AgentIdClaude, Running: true, State: state}
}

func TestAnAgentAtWorkClearsAFailedLaunchInTheKeptQueue(t *testing.T) {
	t.Parallel()
	f := makeTakeoverFixture(t)
	f.keep(launchFailed(1435, takeoverBranch), launchFailed(1436, "fix/1436-other"))
	f.panel("rebase-block", takeoverBranch, molten.AgentStateWorking)
	if it := f.item(t, 1435); !it.Superseded || it.State != BatchItemStopped || it.Reason != BatchReasonAgentStart {
		t.Fatalf("AC1: the agent at work on the branch should take the failed launch over: %+v", it)
	}
	if it := f.item(t, 1436); it.Superseded {
		t.Fatalf("AC2: a PR no agent works on keeps its stop: %+v", it)
	}
	// AC3: the agent is gone after the restart; the stop it answered does not come back.
	f.agents, f.runs = nil, map[string]molten.AgentRunInfo{}
	if it := f.item(t, 1435); !it.Superseded {
		t.Fatalf("AC3: the kept queue should remember the takeover: %+v", it)
	}
}

func TestOnlyAnAgentAtWorkOnEvidenceTakesALaunchOver(t *testing.T) {
	t.Parallel()
	for name, add := range map[string]func(f *takeoverFixture){
		"idle panel": func(f *takeoverFixture) { f.panel("idle", takeoverBranch, molten.AgentStateIdle) },
		"queue's own terminal": func(f *takeoverFixture) {
			f.panel("queue-block", takeoverBranch, molten.AgentStateWorking)
		},
		"background guess": func(f *takeoverFixture) {
			f.agents = append(f.agents, mission.BranchAgent{Branch: takeoverBranch, Worktree: "/w/bg", Kind: mission.UpcomingAgentBackground})
		},
		"another branch": func(f *takeoverFixture) { f.panel("other", "fix/9-else", molten.AgentStateWorking) },
	} {
		f := makeTakeoverFixture(t)
		f.keep(launchFailed(1435, takeoverBranch))
		add(f)
		if it := f.item(t, 1435); it.Superseded {
			t.Fatalf("%s: AC2 the failed launch should stay the developer's: %+v", name, it)
		}
	}
}

func TestAWaitingAgentAndASubagentTakeALaunchOver(t *testing.T) {
	t.Parallel()
	waiting := makeTakeoverFixture(t)
	waiting.keep(launchFailed(1435, takeoverBranch))
	waiting.panel("asks", takeoverBranch, molten.AgentStateWaiting)
	if it := waiting.item(t, 1435); !it.Superseded {
		t.Fatalf("a panel waiting for the developer runs the work: %+v", it)
	}
	sub := makeTakeoverFixture(t)
	sub.keep(launchFailed(1435, takeoverBranch))
	sub.agents = []mission.BranchAgent{{Branch: takeoverBranch, Worktree: "/w/sub", Kind: mission.UpcomingAgentSubagent}}
	if it := sub.item(t, 1435); !it.Superseded {
		t.Fatalf("a running sub-agent on the branch runs the work: %+v", it)
	}
}

// #3095: a sub-agent whose turn ended and that waits only on its own background commands does no work on the PR, as
// launchTakenOver in reviews-card-model.ts reads it.
func TestASubagentWaitingOnItsCommandsTakesNoLaunchOver(t *testing.T) {
	t.Parallel()
	f := makeTakeoverFixture(t)
	f.keep(launchFailed(1435, takeoverBranch))
	f.agents = []mission.BranchAgent{{Branch: takeoverBranch, Worktree: "/w/sub", Kind: mission.UpcomingAgentSubagent, Waiting: true}}
	if it := f.item(t, 1435); it.Superseded {
		t.Fatalf("a sub-agent waiting on its own command leaves the failed launch the developer's: %+v", it)
	}
}

func TestOtherStopsStayWhateverRunsOnTheBranch(t *testing.T) {
	t.Parallel()
	f := makeTakeoverFixture(t)
	blocked := BatchItem{BatchPr: BatchPr{Number: 1435, HeadRef: takeoverBranch}, State: BatchItemStopped, Reason: BatchReasonBlocked}
	failing := BatchItem{BatchPr: BatchPr{Number: 1437, HeadRef: takeoverBranch}, State: BatchItemFailed, Reason: BatchReasonFailing}
	f.keep(blocked, failing)
	f.panel("rebase-block", takeoverBranch, molten.AgentStateWorking)
	if it := f.item(t, 1435); it.Superseded {
		t.Fatalf("a stop GitHub made is not an attempt's: %+v", it)
	}
	if it := f.item(t, 1437); it.Superseded {
		t.Fatalf("a failing check is not an attempt's: %+v", it)
	}
}

func TestARebaseHandedOverClearsTheFailedLaunch(t *testing.T) {
	t.Parallel()
	for status, want := range map[string]bool{
		RestartStarted: true, RestartSent: true, RestartBusy: true,
		RestartTyped: false, RestartOffer: false, RestartFailed: false, RestartNoAgent: false,
	} {
		if got := rebaseTookOver(RestartResult{Status: status}); got != want {
			t.Fatalf("%s: took over %v, want %v", status, got, want)
		}
	}
	f := makeTakeoverFixture(t)
	f.keep(launchFailed(1435, takeoverBranch), launchFailed(1436, "fix/1436-other"))
	f.runner().TakeOver(f.dir, "develop", 1435)
	if it := f.item(t, 1435); !it.Superseded {
		t.Fatalf("AC1, AC3: the agent handed the rebase answers the failed launch, in the kept queue: %+v", it)
	}
	if it := f.item(t, 1436); it.Superseded {
		t.Fatalf("only the PR handed over changes: %+v", it)
	}
	f.runner().TakeOver(f.dir, "main", 1436)
	if it := f.item(t, 1436); it.Superseded {
		t.Fatalf("a queue of another base is not this one: %+v", it)
	}
}
