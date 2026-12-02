// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"reflect"
	"testing"
)

// #2766: the budget is a pure function of one look at the machine: tables, no clock, no system.

func ptr[T any](v T) *T {
	return &v
}

// machineOf is a computer the system read completely: normal memory pressure, the load not heavy.
func machineOf(cores int, memGiB int64) Machine {
	return Machine{System: "test", Known: true, Cores: cores, PerfCores: cores, MemTotal: memGiB * GiB, Pressure: PressureNormal}
}

type wantBudget struct {
	reserveCores int
	reserveMem   int64
	slots        int
	ceiling      int
	threads      int
	open         bool
	reason       string
	agentsMax    int
	available    int
	agentsReason string
}

func (v View) want() wantBudget {
	return wantBudget{v.Reserve.Cores, v.Reserve.Mem, v.Slots.Max, v.Slots.Ceiling, v.Slots.Threads, v.Slots.Open, v.Slots.Reason, v.Agents.Max, v.Agents.Available, v.Agents.Reason}
}

func TestBudgetOfEachShapeOfComputer(t *testing.T) {
	t.Parallel()
	loaded := machineOf(10, 64)
	loaded.Loaded, loaded.PerCore = true, ptr(2.3)
	warn := machineOf(10, 64)
	warn.Pressure = PressureWarn
	critical := machineOf(10, 64)
	critical.Pressure = PressureCritical
	unreadable := machineOf(10, 64)
	unreadable.Pressure = PressureUnknown
	stalled := machineOf(10, 64)
	stalled.Loaded, stalled.CpuPressure = true, ptr(80.0)
	busy := func(share float64) Machine {
		m := machineOf(10, 64)
		m.CpuBusy = ptr(share)
		return m
	}
	unknown := Machine{System: "test", Cores: 8, PerfCores: 8, MemTotal: 16 * GiB, Pressure: PressureUnknown}

	tests := []struct {
		name     string
		machine  Machine
		agents   AgentSample
		heavy    HeavyWork
		settings Settings
		want     wantBudget
	}{
		{
			// The developer's computer: 3 cores kept, 2 places of 3 threads, 6 agents.
			name: "10 cores and 64 GiB", machine: machineOf(10, 64), agents: AgentSample{Working: 4},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 2, ""},
		},
		{
			name: "10 cores and 64 GiB with nothing at work", machine: machineOf(10, 64),
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
		{
			// Never zero: work does not stop for good on a small computer.
			name: "4 cores and 8 GiB", machine: machineOf(4, 8),
			want: wantBudget{2, 4 * GiB, 1, 1, 2, true, "", 1, 1, ""},
		},
		{
			name: "1 core and 2 GiB", machine: machineOf(1, 2),
			want: wantBudget{2, 4 * GiB, 1, 1, 2, true, "", 1, 1, ""},
		},
		{
			name: "24 cores and 64 GiB", machine: machineOf(24, 64),
			want: wantBudget{6, 13743895347, 6, 6, 3, true, "", 18, 18, ""},
		},
		{
			// The places stop at 8, and so do the agents they serve (3 each).
			name: "64 cores and 256 GiB", machine: machineOf(64, 256),
			want: wantBudget{16, 54975581388, 8, 8, 6, true, "", 24, 24, ""},
		},
		{
			// The memory binds, not the cores: 12 GiB over the reserve is 4 places, and nothing is left for agents but one.
			name: "32 cores and 16 GiB", machine: machineOf(32, 16),
			want: wantBudget{8, 4 * GiB, 4, 4, 6, true, "", 1, 1, ""},
		},
		{
			name: "the agents fill their places", machine: machineOf(10, 64), agents: AgentSample{Working: 6},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 0, ReasonAgentLimit},
		},
		{
			name: "more agents than the computer takes", machine: machineOf(10, 64), agents: AgentSample{Working: 9},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 0, ReasonAgentLimit},
		},
		{
			name: "a negative count is none", machine: machineOf(10, 64), agents: AgentSample{Working: -2},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
		{
			// A held place is never taken back and the places stay: only what may start changes.
			name: "loaded", machine: loaded, agents: AgentSample{Working: 2},
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 0, ReasonMachineBusy},
		},
		{
			name: "memory pressure warn", machine: warn,
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 0, ReasonMachineBusy},
		},
		{
			name: "memory pressure critical", machine: critical,
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 0, ReasonMachineBusy},
		},
		{
			// A pressure nobody could read is not a pressure.
			name: "memory pressure unknown", machine: unreadable,
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
		{
			name: "processor pressure of a loaded Linux", machine: stalled,
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 0, ReasonMachineBusy},
		},
		{
			name: "busy and at the limit, the busy computer is the reason", machine: loaded, agents: AgentSample{Working: 6},
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 0, ReasonMachineBusy},
		},
		{
			// The reserve of 3 cores stands for the developer's own work: 2 busy cores take nothing from heavy runs.
			name: "outside work inside the reserve", machine: busy(0.2),
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
		{
			// 5 cores busy, 3 reserved: 2 of the 7 are taken, 5 are left, one run of 3 threads fits.
			name: "outside work beyond the reserve", machine: busy(0.5),
			want: wantBudget{3, 13743895347, 2, 1, 3, true, "", 6, 6, ""},
		},
		{
			name: "outside work the places account for", machine: busy(0.5), heavy: HeavyWork{Cores: 4, Holders: []HeavyRun{{Id: "s1"}}},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
		{
			// Never below one place: the work goes on.
			name: "every core busy", machine: busy(1.0),
			want: wantBudget{3, 13743895347, 2, 1, 3, true, "", 6, 6, ""},
		},
		{
			// A system that tells too little: one heavy command at a time, three agents, whatever else was read.
			name: "a system that tells too little", machine: unknown, agents: AgentSample{Working: 1},
			want: wantBudget{2, 4 * GiB, 1, 1, 6, true, "", 3, 2, ""},
		},
		{
			name: "a system that tells too little, agents at the limit", machine: unknown, agents: AgentSample{Working: 3},
			want: wantBudget{2, 4 * GiB, 1, 1, 6, true, "", 3, 0, ReasonAgentLimit},
		},
		{
			name: "no memory read at all", machine: Machine{System: "test", Cores: 4, PerfCores: 4, Pressure: PressureUnknown},
			want: wantBudget{2, 4 * GiB, 1, 1, 2, true, "", 3, 3, ""},
		},
		{
			// An agent's memory is measured once two were: the median says 20 GiB, which leaves room for 2.
			name: "agents that take a lot", machine: machineOf(10, 64), agents: AgentSample{Measured: 3, PerAgentMem: 20 * GiB},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 2, 2, ""},
		},
		{
			name: "one agent measured is not a median", machine: machineOf(10, 64), agents: AgentSample{Measured: 1, PerAgentMem: 20 * GiB},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
		{
			// A tree that has just started says nothing of what an agent takes.
			name: "agents measured too small", machine: machineOf(10, 64), agents: AgentSample{Measured: 2, PerAgentMem: 10 * MiB},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
		{
			name: "settings: a bigger reserve", machine: machineOf(10, 64), settings: Settings{ReserveCores: 5, ReserveMem: 20 * GiB},
			want: wantBudget{5, 20 * GiB, 1, 1, 5, true, "", 3, 3, ""},
		},
		{
			name: "settings: a number of places wins", machine: machineOf(10, 64), settings: Settings{Slots: 4},
			want: wantBudget{3, 13743895347, 4, 4, 2, true, "", 12, 12, ""},
		},
		{
			name: "settings: a number of agents wins", machine: machineOf(10, 64), agents: AgentSample{Working: 3}, settings: Settings{Agents: 3},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 3, 0, ReasonAgentLimit},
		},
		{
			name: "settings: they apply to a system that tells too little", machine: unknown, settings: Settings{Slots: 2, Agents: 5},
			want: wantBudget{2, 4 * GiB, 2, 2, 3, true, "", 5, 5, ""},
		},
		{
			name: "settings: zero is automatic", machine: machineOf(10, 64), settings: Settings{},
			want: wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			view := Budget(Inputs{At: 1764673200000, Machine: tc.machine, Agents: tc.agents, Heavy: tc.heavy, Settings: tc.settings})
			if got := view.want(); got != tc.want {
				t.Errorf("budget\n got %+v\nwant %+v", got, tc.want)
			}
			if view.At != 1764673200000 || !reflect.DeepEqual(view.Machine, tc.machine) {
				t.Errorf("the view carries the look it was worked out from: %+v", view)
			}
			if view.Advice == "" {
				t.Error("every view says what to do")
			}
		})
	}
}

func TestBudgetCarriesWhatTheMeasuredAgentsTake(t *testing.T) {
	t.Parallel()
	view := Budget(Inputs{Machine: machineOf(10, 64), Agents: AgentSample{Working: 4, Measured: 3, Mem: 9 * GiB, PerAgentMem: 3 * GiB}})
	if view.Agents.Mem == nil || *view.Agents.Mem != 9*GiB || view.Agents.Measured != 3 || view.Agents.PerMem != 3*GiB || view.Agents.PerSlot != AgentsPerSlot {
		t.Errorf("the agents' memory: %+v", view.Agents)
	}
	view = Budget(Inputs{Machine: machineOf(10, 64), Agents: AgentSample{Working: 4}})
	if view.Agents.Mem != nil || view.Agents.PerMem != DefaultPerAgentMem {
		t.Errorf("nothing measured, nothing said, the default per agent: %+v", view.Agents)
	}
}

func TestBudgetCountsWhatHoldsAPlace(t *testing.T) {
	t.Parallel()
	heavy := HeavyWork{
		Holders: []HeavyRun{{Id: "s1", Agent: "Hilda", Ticket: 2758, Kind: "vitest"}},
		Queued:  []HeavyRun{{Agent: "Sven", Ticket: 2761, Kind: "gotest", Position: 1}},
		Outside: []HeavyRun{{Agent: "Ingrid", Ticket: 2770, Kind: "build"}},
	}
	view := Budget(Inputs{Machine: machineOf(10, 64), Heavy: heavy})
	if view.Slots.InUse != 1 || len(view.Slots.Holders) != 1 || view.Slots.Queued[0].Position != 1 || view.Slots.Outside[0].Agent != "Ingrid" {
		t.Errorf("the places: %+v", view.Slots)
	}
	heavy.Holders[0].Agent = "changed"
	if view.Slots.Holders[0].Agent != "Hilda" {
		t.Error("the view keeps its own copy of the rows")
	}
}

// Whatever the shape of the computer, the numbers hold their bounds: a place is never missing, a run is never one thread
// wide, no count is negative.
func TestBudgetKeepsItsBoundsOnEveryShape(t *testing.T) {
	t.Parallel()
	for cores := 1; cores <= 128; cores++ {
		for _, memGiB := range []int64{1, 2, 4, 8, 16, 32, 64, 128, 256, 1024} {
			for _, share := range []float64{0, 0.3, 0.7, 1} {
				for _, working := range []int{0, 1, 5, 40} {
					m := machineOf(cores, memGiB)
					m.CpuBusy = ptr(share)
					v := Budget(Inputs{Machine: m, Agents: AgentSample{Working: working}})
					switch {
					case v.Slots.Max < 1 || v.Slots.Max > MaxSlots:
						t.Fatalf("%d cores, %d GiB: %d places", cores, memGiB, v.Slots.Max)
					case v.Slots.Ceiling < 1 || v.Slots.Ceiling > v.Slots.Max:
						t.Fatalf("%d cores, %d GiB, busy %.1f: ceiling %d of %d places", cores, memGiB, share, v.Slots.Ceiling, v.Slots.Max)
					case v.Slots.Threads < MinThreads:
						t.Fatalf("%d cores, %d GiB: %d threads", cores, memGiB, v.Slots.Threads)
					case v.Agents.Max < 1 || v.Agents.Max > v.Slots.Max*AgentsPerSlot:
						t.Fatalf("%d cores, %d GiB: %d agents for %d places", cores, memGiB, v.Agents.Max, v.Slots.Max)
					case v.Agents.Available < 0 || v.Agents.Available > v.Agents.Max:
						t.Fatalf("%d cores, %d GiB: %d of %d agents may start", cores, memGiB, v.Agents.Available, v.Agents.Max)
					case v.Reserve.Cores < MinReserveCores || v.Reserve.Mem < MinReserveMem:
						t.Fatalf("%d cores, %d GiB: reserve %+v", cores, memGiB, v.Reserve)
					}
				}
			}
		}
	}
}
