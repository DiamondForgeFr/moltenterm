// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2766: the agents at work, and what their process trees take, from a process table the test writes.

func TestWorkingCountsTheAgentsAndTheirSubagents(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		runs []AgentRun
		want int
	}{
		{"nothing", nil, 0},
		{"one agent at work", []AgentRun{{Working: true}}, 1},
		{"a lead and its sub-agents", []AgentRun{{Working: true, Subagents: 3}}, 4},
		{"a lead that ended its turn waits for sub-agents that still work", []AgentRun{{Working: false, Subagents: 2}}, 2},
		{"an agent that waits for the developer is not at work", []AgentRun{{Working: false}}, 0},
		{"several terminals", []AgentRun{{Working: true}, {Working: true, Subagents: 1}, {Working: false, Subagents: 0}}, 3},
		{"a negative count is none", []AgentRun{{Working: true, Subagents: -4}}, 1},
	}
	for _, tc := range tests {
		if got := Working(tc.runs); got != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, got, tc.want)
		}
	}
}

// agentTable is a process table of two agents (pids 100 and 200) with their tools, and a stranger.
func agentTable(starts map[int32]int64) *proctree.Table {
	procs := []proctree.Proc{
		{Pid: 1, Ppid: 0, Name: "launchd"},
		{Pid: 100, Ppid: 1, Name: "claude", StartMs: starts[100]},
		{Pid: 101, Ppid: 100, Name: "node"},
		{Pid: 102, Ppid: 101, Name: "vitest"},
		{Pid: 200, Ppid: 1, Name: "codex", StartMs: starts[200]},
		{Pid: 201, Ppid: 200, Name: "go"},
		{Pid: 300, Ppid: 1, Name: "Safari"},
		{Pid: 301, Ppid: 100, Name: "defunct", Zombie: true},
	}
	return proctree.MakeTable(procs)
}

func agentsComputer(table *proctree.Table, rss map[int32]int64) *fakeComputer {
	c := &fakeComputer{platform: &fakePlatform{supports: true, pressure: PressureNormal}, cores: 10, total: 64 * GiB, available: 30 * GiB, memOk: true, table: table, rss: rss, clock: time.Unix(1_800_000_000, 0)}
	c.reader = makeReader(c.sources())
	return c
}

func TestAnAgentIsWhatItsProcessTreeTakes(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(nil), map[int32]int64{100: 400 * MiB, 101: 600 * MiB, 102: 1 * GiB, 200: 900 * MiB, 201: 100 * MiB, 300: 5 * GiB, 301: 50 * MiB})
	sample := c.reader.SampleAgents([]AgentRun{{Pid: 100, Working: true}, {Pid: 200, Working: true}})
	if sample.Measured != 2 || sample.Working != 2 {
		t.Fatalf("two agents measured: %+v", sample)
	}
	// 100's tree is 100, 101 and 102 (the zombie is no process); 200's is 200 and 201. Safari is no agent.
	first, second := 400*MiB+600*MiB+1*GiB, 900*MiB+100*MiB
	if sample.Mem != first+second {
		t.Errorf("memory of both trees: %d, want %d", sample.Mem, first+second)
	}
	if want := (first + second) / 2; sample.PerAgentMem != want {
		t.Errorf("the median of two trees is their mean: %d, want %d", sample.PerAgentMem, want)
	}
}

func TestAMedianNeedsTwoAgents(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(nil), map[int32]int64{100: 3 * GiB, 101: 1 * GiB})
	sample := c.reader.SampleAgents([]AgentRun{{Pid: 100, Working: true}})
	if sample.Measured != 1 || sample.Mem != 4*GiB || sample.PerAgentMem != 0 {
		t.Errorf("one agent: its memory is counted, no median is told: %+v", sample)
	}
	view := Budget(Inputs{Machine: machineOf(10, 64), Agents: sample})
	if view.Agents.PerMem != DefaultPerAgentMem || view.Agents.Mem == nil || *view.Agents.Mem != 4*GiB {
		t.Errorf("an agent is reckoned at the default until two were measured: %+v", view.Agents)
	}
}

func TestTheMedianOfThreeAgentsIsTheMiddleOne(t *testing.T) {
	t.Parallel()
	if got := median([]int64{9, 1, 5}); got != 5 {
		t.Errorf("median of 9, 1, 5: %d", got)
	}
	if got := median([]int64{4, 8}); got != 6 {
		t.Errorf("median of 4, 8: %d", got)
	}
	if got := median([]int64{7}); got != 7 {
		t.Errorf("median of 7: %d", got)
	}
	values := []int64{3, 1, 2}
	median(values)
	if values[0] != 3 || values[1] != 1 || values[2] != 2 {
		t.Errorf("the values are not sorted in place: %v", values)
	}
}

// A pid that was reused by another process is not the agent: its start time says so.
func TestAReusedPidIsNotTheAgent(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(map[int32]int64{100: 5_000_000, 200: 7_000_000}), map[int32]int64{100: 1 * GiB, 200: 2 * GiB})
	sample := c.reader.SampleAgents([]AgentRun{
		{Pid: 100, PidStartMs: 5_000_400, Working: true},
		{Pid: 200, PidStartMs: 3_000_000, Working: true},
	})
	if sample.Measured != 1 || sample.Mem != 1*GiB {
		t.Errorf("only the first is the agent that started then: %+v", sample)
	}
}

func TestAnAgentWhoseProcessIsUnknownIsCountedButNotMeasured(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(nil), map[int32]int64{100: 1 * GiB})
	sample := c.reader.SampleAgents([]AgentRun{{Pid: 0, Working: true}, {Pid: 999, Working: true}})
	if sample.Working != 2 || sample.Measured != 0 || sample.Mem != 0 {
		t.Errorf("two agents at work, none measured: %+v", sample)
	}
	if c.count("processes") != 1 {
		t.Errorf("the table is read once for the agents with a pid: %d", c.count("processes"))
	}
	if sample := c.reader.SampleAgents([]AgentRun{{Working: true}}); sample.Working != 1 || c.count("processes") != 1 {
		t.Errorf("no pid, no table to read: %+v, %d reads", sample, c.count("processes"))
	}
}

// An agent that runs inside another's tree is counted with the first, never twice.
func TestAProcessIsCountedOnce(t *testing.T) {
	t.Parallel()
	procs := []proctree.Proc{
		{Pid: 1, Ppid: 0},
		{Pid: 100, Ppid: 1, Name: "claude"},
		{Pid: 150, Ppid: 100, Name: "claude"},
		{Pid: 151, Ppid: 150, Name: "node"},
	}
	c := agentsComputer(proctree.MakeTable(procs), map[int32]int64{100: 1 * GiB, 150: 1 * GiB, 151: 1 * GiB})
	sample := c.reader.SampleAgents([]AgentRun{{Pid: 150, Working: true}, {Pid: 100, Working: true}})
	if sample.Mem != 3*GiB || sample.Measured != 1 {
		t.Errorf("the nested agent's tree is the first agent's: %+v", sample)
	}
}

func TestAProcessThatCannotBeReadAddsNothing(t *testing.T) {
	t.Parallel()
	c := agentsComputer(agentTable(nil), map[int32]int64{100: 2 * GiB})
	sample := c.reader.SampleAgents([]AgentRun{{Pid: 100, Working: true}, {Pid: 200, Working: true}})
	if sample.Measured != 1 || sample.Mem != 2*GiB {
		t.Errorf("the tree of 200 could not be read: %+v", sample)
	}
}
