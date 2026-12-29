// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"strings"
	"testing"
)

// #3066: the limits of the computer's state exist so that the app does not crash, never to slow work down. Every limit is
// tested on each side of its edge, on a computer of 10 cores and 64 GiB whose floor is a tenth of its memory, and nothing
// here reads a clock or a system: the budget is a function of one look.

const (
	// The floor of a computer of 64 GiB: a tenth of its memory, truncated to the byte.
	floor64 = int64(6871947673)
	// What one more heavy run needs above it.
	roomFor64 = floor64 + MemPerSlot
)

// readComputer is a computer of 10 cores and 64 GiB the system read completely, with the memory available and the load
// over 5 minutes the test gives (a nil is a value the system did not give).
func readComputer(pressure string, available *int64, load5 *float64) Machine {
	m := machineOf(10, 64)
	m.Pressure, m.MemAvailable, m.Load5 = pressure, available, load5
	return m
}

func TestMemoryFloorIsATenthOfTheMemoryAndAtLeastTwoGiB(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		total int64
		want  int64
	}{
		{0, 2 * GiB},
		{4 * GiB, 2 * GiB},
		{16 * GiB, 2 * GiB},
		{20 * GiB, 2 * GiB},
		{20*GiB + 10, 2*GiB + 1},
		{64 * GiB, floor64},
		{256 * GiB, 256 * GiB / 10},
	} {
		if got := MemoryFloor(tc.total); got != tc.want {
			t.Errorf("%d bytes: the floor is %d, want %d", tc.total, got, tc.want)
		}
	}
}

func TestAnAgentIsRefusedForTheComputersStateOnlyWhenThereIsARealRisk(t *testing.T) {
	t.Parallel()
	// A computer of 16 GiB: its floor is the minimum of 2 GiB, not a tenth of its memory.
	small := machineOf(10, 16)
	small.MemAvailable = ptr(2*GiB - 1)
	smallEdge := machineOf(10, 16)
	smallEdge.MemAvailable = ptr(2 * GiB)
	// A system that tells too little: the safe default of 3 agents holds, whatever else it read.
	unknownComputer := Machine{System: "test", Cores: 10, PerfCores: 10, MemTotal: 64 * GiB, Pressure: PressureCritical, Loaded: true,
		MemAvailable: ptr(GiB), Load5: ptr(1000.0)}
	loadedAlone := readComputer(PressureNormal, ptr(40*GiB), ptr(30.0))
	loadedAlone.Loaded, loadedAlone.PerCore = true, ptr(3.0)

	tests := []struct {
		name    string
		machine Machine
		cause   string
	}{
		{
			// Seen on 2026-12-23: load 1.8 per core, 16 GiB available of 64, a warning that lasts for hours on a computer
			// that swaps.
			name: "a warning that lasts, with 16 GiB available", machine: readComputer(PressureWarn, ptr(16*GiB), ptr(18.0)),
		},
		{name: "a warning alone, nothing else read", machine: readComputer(PressureWarn, nil, nil)},
		{name: "a warning with the memory at the floor", machine: readComputer(PressureWarn, ptr(floor64), nil)},
		{name: "a loaded computer alone", machine: loadedAlone},
		{name: "a critical pressure", machine: readComputer(PressureCritical, ptr(40*GiB), nil), cause: CauseMemory},
		{name: "a normal pressure", machine: readComputer(PressureNormal, ptr(40*GiB), nil)},
		{name: "the memory one byte under the floor", machine: readComputer(PressureNormal, ptr(floor64-1), nil), cause: CauseMemory},
		{name: "the memory at the floor", machine: readComputer(PressureNormal, ptr(floor64), nil)},
		{
			// Above the minimum of 2 GiB and under the tenth of 64 GiB: the tenth is the floor.
			name: "3 GiB available of 64", machine: readComputer(PressureNormal, ptr(3*GiB), nil), cause: CauseMemory,
		},
		{name: "one byte under 2 GiB on a computer of 16 GiB", machine: small, cause: CauseMemory},
		{name: "2 GiB on a computer of 16 GiB", machine: smallEdge},
		{name: "the load just under 10 per core", machine: readComputer(PressureNormal, nil, ptr(99.9))},
		{name: "the load at 10 per core", machine: readComputer(PressureNormal, nil, ptr(100.0)), cause: CauseLoad},
		{name: "the load far above", machine: readComputer(PressureNormal, nil, ptr(187.0)), cause: CauseLoad},
		{name: "the memory and the load both", machine: readComputer(PressureNormal, ptr(floor64-1), ptr(100.0)), cause: CauseMemory},
		{name: "no value given at all", machine: readComputer(PressureUnknown, nil, nil)},
		{
			// Linux without /proc/pressure: the memory and the load still say.
			name: "Linux without its pressure files, the memory under the floor", machine: readComputer(PressureUnknown, ptr(floor64-1), nil), cause: CauseMemory,
		},
		{name: "Linux without its pressure files, the memory above it", machine: readComputer(PressureUnknown, ptr(floor64), nil)},
		{name: "Linux with its pressure files, a warning", machine: readComputer(PressureWarn, ptr(20*GiB), ptr(5.0))},
		{name: "Linux with its pressure files, critical", machine: readComputer(PressureCritical, ptr(20*GiB), ptr(5.0)), cause: CauseMemory},
		{name: "a system that tells too little", machine: unknownComputer},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			view := Budget(Inputs{Machine: tt.machine, Agents: AgentSample{Working: 1}})
			a := view.Agents
			if tt.cause == "" {
				if a.Available != a.Max-1 || a.Available <= 0 || a.Reason != "" || a.Cause != "" {
					t.Fatalf("agents = %+v: nothing refuses, so every place but the one at work is open", a)
				}
				return
			}
			if a.Available != 0 || a.Reason != ReasonMachineBusy || a.Cause != tt.cause {
				t.Fatalf("agents = %+v, want none available, reason %q, cause %q", a, ReasonMachineBusy, tt.cause)
			}
		})
	}
}

func TestAnUnknownSystemKeepsItsSafeDefaultOfAgents(t *testing.T) {
	t.Parallel()
	unknown := Machine{System: "test", Cores: 10, PerfCores: 10, MemTotal: 64 * GiB, Pressure: PressureCritical, MemAvailable: ptr(GiB), Load5: ptr(1000.0)}
	view := Budget(Inputs{Machine: unknown, Agents: AgentSample{Working: 2}})
	if view.Agents.Max != SafeAgents || view.Agents.Available != 1 || view.Agents.Reason != "" {
		t.Fatalf("agents = %+v: 3 at most, 2 at work, and no reading refuses on a system whose readings are not trusted", view.Agents)
	}
	view = Budget(Inputs{Machine: unknown, Agents: AgentSample{Working: 3}})
	if view.Agents.Available != 0 || view.Agents.Reason != ReasonAgentLimit {
		t.Fatalf("agents = %+v: the safe default is a limit", view.Agents)
	}
}

func TestTheAgentsMaximumStaysWhateverTheComputersStateIs(t *testing.T) {
	t.Parallel()
	warn := readComputer(PressureWarn, ptr(16*GiB), nil)
	atLimit := Budget(Inputs{Machine: warn, Agents: AgentSample{Working: 6}})
	if atLimit.Agents.Max != 6 || atLimit.Agents.Available != 0 || atLimit.Agents.Reason != ReasonAgentLimit || atLimit.Agents.Cause != "" {
		t.Errorf("a warning alone does not change the limit nor its reason: %+v", atLimit.Agents)
	}
	critical := Budget(Inputs{Machine: readComputer(PressureCritical, nil, nil), Agents: AgentSample{Working: 6}})
	if critical.Agents.Max != 6 || critical.Agents.Reason != ReasonMachineBusy || critical.Agents.Cause != CauseMemory {
		t.Errorf("at the limit and critical, the computer's state is the reason: %+v", critical.Agents)
	}
	set := Budget(Inputs{Machine: warn, Settings: Settings{Agents: 2}, Agents: AgentSample{Working: 2}})
	if set.Agents.Max != 2 || set.Agents.Available != 0 || set.Agents.Reason != ReasonAgentLimit {
		t.Errorf("the developer's number of agents holds: %+v", set.Agents)
	}
}

func TestASecondHeavyRunWaitsForTheLoadACriticalPressureOrAWarningWithNoRoom(t *testing.T) {
	t.Parallel()
	loaded := readComputer(PressureNormal, ptr(40*GiB), nil)
	loaded.Loaded = true
	loadedWarn := readComputer(PressureWarn, ptr(40*GiB), nil)
	loadedWarn.Loaded = true
	tests := []struct {
		name    string
		machine Machine
		open    bool
	}{
		{name: "nothing to say", machine: readComputer(PressureNormal, ptr(40*GiB), nil), open: true},
		{name: "a pressure nobody could read", machine: readComputer(PressureUnknown, nil, nil), open: true},
		{name: "a loaded computer", machine: loaded},
		{name: "a loaded computer with a warning and plenty of memory", machine: loadedWarn},
		{name: "a critical pressure, with plenty of memory", machine: readComputer(PressureCritical, ptr(40*GiB), nil)},
		{name: "a warning, the memory covering one more run above the floor", machine: readComputer(PressureWarn, ptr(roomFor64), nil), open: true},
		{name: "a warning, the memory one byte short of it", machine: readComputer(PressureWarn, ptr(roomFor64-1), nil)},
		{name: "a warning with 16 GiB of 64 available", machine: readComputer(PressureWarn, ptr(16*GiB), nil), open: true},
		{name: "a warning with 8 GiB of 64 available", machine: readComputer(PressureWarn, ptr(8*GiB), nil)},
		{name: "a warning and no memory figure: nothing proves the room", machine: readComputer(PressureWarn, nil, nil)},
		{
			// Only a warning is weighed against the room: the memory under its floor refuses agents, and the places keep
			// their own rule.
			name: "a normal pressure with little memory", machine: readComputer(PressureNormal, ptr(GiB), nil), open: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			view := Budget(Inputs{Machine: tt.machine})
			if view.Slots.Open != tt.open || HeavyOpen(tt.machine) != tt.open {
				t.Fatalf("slots.open = %v, want %v (%+v)", view.Slots.Open, tt.open, view.Slots)
			}
			wantReason := ""
			if !tt.open {
				wantReason = ReasonMachineBusy
			}
			if view.Slots.Reason != wantReason {
				t.Fatalf("slots = %+v, want reason %q", view.Slots, wantReason)
			}
			if view.Slots.Max != 2 || view.Slots.Ceiling != 2 {
				t.Fatalf("the places themselves stay: %+v", view.Slots)
			}
		})
	}
}

// The first heavy run always starts, and a second one follows the computer's state: through the broker, as `molten slot run`
// asks for them.
func TestTheBrokerStartsTheFirstHeavyRunWhateverAndTheSecondFollowsTheState(t *testing.T) {
	t.Parallel()
	loaded := readComputer(PressureNormal, ptr(40*GiB), nil)
	loaded.Loaded = true
	for _, tc := range []struct {
		name       string
		machine    Machine
		wantSecond string
	}{
		{"a warning with the memory for one more run", readComputer(PressureWarn, ptr(roomFor64), nil), SlotGranted},
		{"a warning with less", readComputer(PressureWarn, ptr(roomFor64-1), nil), SlotWaiting},
		{"a critical pressure", readComputer(PressureCritical, ptr(40*GiB), nil), SlotWaiting},
		{"a loaded computer", loaded, SlotWaiting},
		{"a computer at ease", readComputer(PressureNormal, ptr(40*GiB), nil), SlotGranted},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			view := Budget(Inputs{Machine: tc.machine})
			l := makeLab(t, view.Slots.Ceiling)
			l.setLimits(BrokerLimits{Max: view.Slots.Max, Ceiling: view.Slots.Ceiling, Threads: view.Slots.Threads, Open: view.Slots.Open, Reason: view.Slots.Reason})
			if first := l.broker.Enter(request("Hilda", 101, 1, "vitest")); first.State != SlotGranted {
				t.Fatalf("the first heavy run always starts: %+v", first)
			}
			if second := l.broker.Enter(request("Sven", 102, 2, "gotest")); second.State != tc.wantSecond {
				t.Fatalf("the second heavy run: %+v, want %s", second, tc.wantSecond)
			}
		})
	}
}

func TestTheJsonOfTheAgentsSaysTheCauseOnlyWhenTheStateRefuses(t *testing.T) {
	t.Parallel()
	refused := Budget(Inputs{Machine: readComputer(PressureCritical, nil, nil)})
	raw, err := json.Marshal(refused.Agents)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"reason":"machinebusy","cause":"memory"`) {
		t.Errorf("a refused agent says why: %s", raw)
	}
	fine := Budget(Inputs{Machine: readComputer(PressureWarn, ptr(16*GiB), nil)})
	raw, err = json.Marshal(fine.Agents)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "cause") || strings.Contains(string(raw), "reason") {
		t.Errorf("an agent that may start says nothing of a cause: %s", raw)
	}
}

// What the reader gives the budget: a computer whose system has its pressure files, one whose system has none, and a load.
func TestAReadComputerGivesTheBudgetItsPressureItsMemoryAndItsLoad(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name      string
		pressure  string
		available int64
		load5     float64
		want      string
	}{
		{"a warning that lasts, 16 GiB available", PressureWarn, 16 * GiB, 18, ""},
		{"no pressure files, the memory under the floor", PressureUnknown, 5 * GiB, 18, CauseMemory},
		{"no pressure files, the memory above it", PressureUnknown, 16 * GiB, 18, ""},
		{"pressure files that say critical", PressureCritical, 16 * GiB, 18, CauseMemory},
		{"an extreme load", PressureNormal, 16 * GiB, 120, CauseLoad},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			c, platform := developersComputer()
			platform.pressure, platform.load1, platform.load5 = tc.pressure, tc.load5, tc.load5
			c.available = tc.available
			m := c.reader.Machine()
			view := Budget(Inputs{Machine: m, Agents: AgentSample{Working: 2}})
			if view.Agents.Cause != tc.want {
				t.Fatalf("cause = %q, want %q (machine %+v)", view.Agents.Cause, tc.want, m)
			}
			if (tc.want == "") != (view.Agents.Available == 4) {
				t.Fatalf("agents = %+v", view.Agents)
			}
		})
	}
}
