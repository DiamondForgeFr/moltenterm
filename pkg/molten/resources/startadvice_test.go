// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"testing"
)

// #2770: whether one more agent may start is a pure function of the budget: tables over the agents at work, below, at
// and above what the computer takes, loaded or not, and on a computer whose reading is unknown.

func TestAgentStartAdviceOfEachShapeOfComputer(t *testing.T) {
	t.Parallel()
	loaded := machineOf(10, 64)
	loaded.Loaded, loaded.PerCore = true, ptr(2.3)
	stalled := machineOf(10, 64)
	stalled.Pressure = PressureWarn
	critical := machineOf(10, 64)
	critical.Pressure = PressureCritical
	extreme := machineOf(10, 64)
	extreme.Load5 = ptr(100.0)
	unknown := Machine{System: "test", Cores: 8, PerfCores: 8, MemTotal: 16 * GiB, Pressure: PressureUnknown}
	small := machineOf(4, 8)

	tests := []struct {
		name    string
		machine Machine
		working int
		want    StartAdvice
	}{
		{name: "nothing at work", machine: machineOf(10, 64), working: 0, want: StartAdvice{Working: 0, Max: 6, Available: 6}},
		{name: "below what it takes", machine: machineOf(10, 64), working: 5, want: StartAdvice{Working: 5, Max: 6, Available: 1}},
		{
			name: "at what it takes", machine: machineOf(10, 64), working: 6,
			want: StartAdvice{Past: true, Reason: ReasonAgentLimit, Working: 6, Max: 6, Available: 0},
		},
		{
			name: "above what it takes", machine: machineOf(10, 64), working: 9,
			want: StartAdvice{Past: true, Reason: ReasonAgentLimit, Working: 9, Max: 6, Available: 0},
		},
		{
			// A loaded computer alone asks nothing (#3066): its heavy runs wait, its agents do not.
			name: "loaded with few at work", machine: loaded, working: 2,
			want: StartAdvice{Working: 2, Max: 6, Available: 4},
		},
		{
			name: "loaded and over", machine: loaded, working: 8,
			want: StartAdvice{Past: true, Reason: ReasonAgentLimit, Working: 8, Max: 6, Available: 0},
		},
		{
			name: "a warning of the memory alone", machine: stalled, working: 0,
			want: StartAdvice{Working: 0, Max: 6, Available: 6},
		},
		{
			// The computer's state refuses whatever the count: the reason is the computer's, and the cause says which.
			name: "memory pressure critical", machine: critical, working: 0,
			want: StartAdvice{Past: true, Reason: ReasonMachineBusy, Cause: CauseMemory, Working: 0, Max: 6, Available: 0},
		},
		{
			name: "an extreme load, over the limit too", machine: extreme, working: 8,
			want: StartAdvice{Past: true, Reason: ReasonMachineBusy, Cause: CauseLoad, Working: 8, Max: 6, Available: 0},
		},
		{
			// The safe default of a computer the system tells too little about: 3 agents.
			name: "unknown computer below the safe default", machine: unknown, working: 2,
			want: StartAdvice{Working: 2, Max: SafeAgents, Available: 1},
		},
		{
			name: "unknown computer at the safe default", machine: unknown, working: 3,
			want: StartAdvice{Past: true, Reason: ReasonAgentLimit, Working: 3, Max: SafeAgents, Available: 0},
		},
		{
			// A small computer still takes one agent, and the second asks.
			name: "a small computer takes one", machine: small, working: 0,
			want: StartAdvice{Working: 0, Max: 1, Available: 1},
		},
		{
			name: "a small computer with one at work", machine: small, working: 1,
			want: StartAdvice{Past: true, Reason: ReasonAgentLimit, Working: 1, Max: 1, Available: 0},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			view := Budget(Inputs{Machine: tt.machine, Agents: AgentSample{Working: tt.working}})
			if got := AgentStartAdvice(view); got != tt.want {
				t.Fatalf("advice = %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestAgentStartAdviceNamesAReasonForAnyViewThatHasNoRoom(t *testing.T) {
	t.Parallel()
	view := View{Agents: Agents{Working: 3, Max: 3, Available: 0}}
	got := AgentStartAdvice(view)
	if !got.Past || got.Reason != ReasonAgentLimit {
		t.Fatalf("advice = %+v, want past for the agent limit", got)
	}
}

func TestAgentStartAdviceJsonIsFixed(t *testing.T) {
	t.Parallel()
	fine, err := json.Marshal(StartAdvice{Working: 2, Max: 6, Available: 4})
	if err != nil {
		t.Fatal(err)
	}
	if string(fine) != `{"past":false,"working":2,"max":6,"available":4}` {
		t.Fatalf("json = %s", fine)
	}
	past, err := json.Marshal(StartAdvice{Past: true, Reason: ReasonMachineBusy, Working: 2, Max: 6})
	if err != nil {
		t.Fatal(err)
	}
	if string(past) != `{"past":true,"reason":"machinebusy","working":2,"max":6,"available":0}` {
		t.Fatalf("json = %s", past)
	}
	caused, err := json.Marshal(StartAdvice{Past: true, Reason: ReasonMachineBusy, Cause: CauseMemory, Working: 2, Max: 6})
	if err != nil {
		t.Fatal(err)
	}
	if string(caused) != `{"past":true,"reason":"machinebusy","cause":"memory","working":2,"max":6,"available":0}` {
		t.Fatalf("json = %s", caused)
	}
}

func TestOverBudgetIsMoreAgentsThanTheComputerTakes(t *testing.T) {
	t.Parallel()
	tests := []struct {
		working int
		want    bool
	}{{0, false}, {5, false}, {6, false}, {7, true}, {12, true}}
	for _, tt := range tests {
		view := Budget(Inputs{Machine: machineOf(10, 64), Agents: AgentSample{Working: tt.working}})
		if got := OverBudget(view); got != tt.want {
			t.Fatalf("%d working of %d: over = %v, want %v", tt.working, view.Agents.Max, got, tt.want)
		}
	}
}

func TestOverBudgetIgnoresALoadedComputer(t *testing.T) {
	t.Parallel()
	loaded := machineOf(10, 64)
	loaded.Loaded = true
	view := Budget(Inputs{Machine: loaded, Agents: AgentSample{Working: 2}})
	if OverBudget(view) {
		t.Fatalf("2 agents of %d are not over the budget, whatever the load", view.Agents.Max)
	}
}
