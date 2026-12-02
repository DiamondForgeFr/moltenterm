// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2766: the budget reads the agents as the states hold them.

func TestResourceRunsAreTheRunningAgentsAsTheStatesHoldThem(t *testing.T) {
	t.Parallel()
	runs := resourceRuns([]molten.AgentRunInfo{
		{BlockId: "b1", Agent: "claude", Running: true, State: molten.AgentStateWorking, Subagents: 2, Pid: 410, PidStartMs: 1700, FirstName: "Hilda"},
		{BlockId: "b2", Agent: "codex", Running: true, State: molten.AgentStateWaiting},
		{BlockId: "b3", Agent: "claude", Running: true, State: molten.AgentStateIdle, Subagents: 1},
		{BlockId: "b4", Agent: "claude", Running: false, State: molten.AgentStateWorking, Subagents: 3},
	})
	want := []resources.AgentRun{
		{Pid: 410, PidStartMs: 1700, Working: true, Subagents: 2, Name: "Hilda", BlockId: "b1"},
		{Working: false, BlockId: "b2"},
		{Working: false, Subagents: 1, BlockId: "b3"},
	}
	if len(runs) != len(want) {
		t.Fatalf("an agent whose process ended is no agent at work: %+v", runs)
	}
	for i := range want {
		if runs[i] != want[i] {
			t.Errorf("run %d: %+v, want %+v", i, runs[i], want[i])
		}
	}
	if got := resources.Working(runs); got != 4 {
		t.Errorf("a lead at work and its 2 sub-agents, a waiting agent, an idle lead with 1 sub-agent at work: %d, want 4", got)
	}
}

// The budget is read from this computer's windows and terminals: a remote host asks about another computer.
func TestResourcesRouteAnswersLocalCallers(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, agentRoute)
	if err != nil {
		t.Fatal(err)
	}
	routetest.MustRefuse(t, link, e.NonLocal(), molten.ResourcesCommand, nil)
	for _, from := range []routetest.From{e.Window(), e.Electron(), e.Terminal()} {
		answer, errStr := routetest.Ask(t, link, from, molten.ResourcesCommand, nil)
		if errStr != "" {
			t.Errorf("the budget for %s: %s", from.Name, errStr)
			continue
		}
		fields, ok := answer.(map[string]any)
		if !ok {
			t.Errorf("the budget for %s is a view: %T", from.Name, answer)
			continue
		}
		for _, name := range []string{"at", "machine", "reserve", "slots", "agents", "advice"} {
			if _, has := fields[name]; !has {
				t.Errorf("the budget for %s lacks %q: %v", from.Name, name, fields)
			}
		}
	}
}
