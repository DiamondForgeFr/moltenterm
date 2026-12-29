// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"reflect"
	"strings"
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
			// A held place is never taken back and the places stay: a second heavy run waits, the agents do not (#3066).
			name: "loaded", machine: loaded, agents: AgentSample{Working: 2},
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 4, ""},
		},
		{
			// A pressure of the memory that is read and warns, with no memory figure to cover a second run: it refuses no agent.
			name: "memory pressure warn", machine: warn,
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 6, ""},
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
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 6, ""},
		},
		{
			name: "loaded and at the limit, the agents' limit is the reason", machine: loaded, agents: AgentSample{Working: 6},
			want: wantBudget{3, 13743895347, 2, 2, 3, false, ReasonMachineBusy, 6, 0, ReasonAgentLimit},
		},
		{
			name: "critical and at the limit, the busy computer is the reason", machine: critical, agents: AgentSample{Working: 6},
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

// #2773: the developer's numbers. A number wins over the formula, a value out of its range is automatic, and the places
// never go below one, whatever is set.

func TestEachSettingOverridesTheFormula(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	tests := []struct {
		name     string
		settings Settings
		want     wantBudget
	}{
		{"nothing set", Settings{}, wantBudget{3, 13743895347, 2, 2, 3, true, "", 6, 6, ""}},
		{"the cores kept for the developer", Settings{ReserveCores: 4}, wantBudget{4, 13743895347, 2, 2, 3, true, "", 6, 6, ""}},
		{"the cores kept, enough to leave one place", Settings{ReserveCores: 6}, wantBudget{6, 13743895347, 1, 1, 4, true, "", 3, 3, ""}},
		{"the memory kept for the developer", Settings{ReserveMem: 40 * GiB}, wantBudget{3, 40 * GiB, 2, 2, 3, true, "", 6, 6, ""}},
		{"the places", Settings{Slots: 5}, wantBudget{3, 13743895347, 5, 5, 2, true, "", 15, 15, ""}},
		{"the agents", Settings{Agents: 9}, wantBudget{3, 13743895347, 2, 2, 3, true, "", 9, 9, ""}},
		{"the agents, fewer than the formula", Settings{Agents: 2}, wantBudget{3, 13743895347, 2, 2, 3, true, "", 2, 2, ""}},
		{"the places and the agents together", Settings{Slots: 1, Agents: 20}, wantBudget{3, 13743895347, 1, 1, 7, true, "", 20, 20, ""}},
		{"everything", Settings{ReserveCores: 2, ReserveMem: 8 * GiB, Slots: 3, Agents: 7}, wantBudget{2, 8 * GiB, 3, 3, 2, true, "", 7, 7, ""}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := Budget(Inputs{Machine: m, Settings: tc.settings}).want(); got != tc.want {
				t.Errorf("budget\n got %+v\nwant %+v", got, tc.want)
			}
		})
	}
}

// A setting the formula cannot honour on this computer is automatic: a reserve that takes every core, or all the memory.
func TestASettingThatTakesTheWholeComputerIsAutomatic(t *testing.T) {
	t.Parallel()
	auto := Budget(Inputs{Machine: machineOf(10, 64)}).want()
	for name, settings := range map[string]Settings{
		"as many cores kept as there are": {ReserveCores: 10},
		"more cores kept than there are":  {ReserveCores: 11},
		"all the memory kept":             {ReserveMem: 64 * GiB},
		"more memory kept than there is":  {ReserveMem: 80 * GiB},
		"both":                            {ReserveCores: 12, ReserveMem: 100 * GiB},
	} {
		if got := Budget(Inputs{Machine: machineOf(10, 64), Settings: settings}).want(); got != auto {
			t.Errorf("%s: %+v, want the automatic budget %+v", name, got, auto)
		}
	}
	// One core short of the computer is a reserve: the places never go below one.
	view := Budget(Inputs{Machine: machineOf(10, 64), Settings: Settings{ReserveCores: 9}})
	if view.Reserve.Cores != 9 || view.Slots.Max != 1 || view.Slots.Ceiling != 1 || view.Slots.Threads != MinThreads {
		t.Errorf("a reserve that leaves one core: %+v %+v", view.Reserve, view.Slots)
	}
}

func TestOutOfRangeValuesReadAsAutomatic(t *testing.T) {
	t.Parallel()
	n := func(v int64) *int64 { return &v }
	tests := []struct {
		name string
		raw  RawSettings
		want Settings
	}{
		{"nothing", RawSettings{}, Settings{}},
		{"each number in its range", RawSettings{ReserveCores: n(4), ReserveMemGiB: n(16), Slots: n(3), Agents: n(12)}, Settings{ReserveCores: 4, ReserveMem: 16 * GiB, Slots: 3, Agents: 12}},
		{"the ends of the ranges", RawSettings{ReserveCores: n(32), ReserveMemGiB: n(512), Slots: n(8), Agents: n(32)}, Settings{ReserveCores: 32, ReserveMem: 512 * GiB, Slots: 8, Agents: 32}},
		{"the other ends", RawSettings{ReserveCores: n(1), ReserveMemGiB: n(1), Slots: n(1), Agents: n(1)}, Settings{ReserveCores: 1, ReserveMem: GiB, Slots: 1, Agents: 1}},
		{"zero", RawSettings{ReserveCores: n(0), ReserveMemGiB: n(0), Slots: n(0), Agents: n(0)}, Settings{}},
		{"negative", RawSettings{ReserveCores: n(-2), ReserveMemGiB: n(-1), Slots: n(-8), Agents: n(-1)}, Settings{}},
		{"too many places and agents", RawSettings{Slots: n(9), Agents: n(33)}, Settings{}},
		{"too much kept", RawSettings{ReserveCores: n(33), ReserveMemGiB: n(513)}, Settings{}},
		{"huge", RawSettings{ReserveCores: n(1 << 40), ReserveMemGiB: n(1 << 40), Slots: n(1 << 40), Agents: n(1 << 40)}, Settings{}},
		{"one valid among the others", RawSettings{ReserveCores: n(99), Slots: n(4), Agents: n(-3)}, Settings{Slots: 4}},
	}
	for _, tc := range tests {
		if got := SettingsOf(tc.raw); got != tc.want {
			t.Errorf("%s: %+v, want %+v", tc.name, got, tc.want)
		}
	}
}

// Whatever is set, on any computer, the places never go below one and the other bounds hold.
func TestTheSettingsNeverTakeThePlacesBelowOne(t *testing.T) {
	t.Parallel()
	n := func(v int64) *int64 { return &v }
	for cores := 1; cores <= 40; cores++ {
		for _, memGiB := range []int64{1, 4, 16, 64, 512} {
			for _, reserve := range []int64{-1, 0, 1, 7, 32, 99} {
				for _, slots := range []int64{-1, 0, 1, 8, 9} {
					raw := RawSettings{ReserveCores: n(reserve), ReserveMemGiB: n(reserve * 3), Slots: n(slots), Agents: n(slots * 2)}
					v := Budget(Inputs{Machine: machineOf(cores, memGiB), Settings: SettingsOf(raw)})
					switch {
					case v.Slots.Max < 1 || v.Slots.Max > MaxSlots:
						t.Fatalf("%d cores, %d GiB, %+v: %d places", cores, memGiB, raw, v.Slots.Max)
					case v.Slots.Ceiling < 1 || v.Slots.Ceiling > v.Slots.Max:
						t.Fatalf("%d cores, %d GiB: ceiling %d of %d places", cores, memGiB, v.Slots.Ceiling, v.Slots.Max)
					case v.Slots.Threads < MinThreads:
						t.Fatalf("%d cores, %d GiB: %d threads", cores, memGiB, v.Slots.Threads)
					case v.Agents.Max < 1:
						t.Fatalf("%d cores, %d GiB: %d agents", cores, memGiB, v.Agents.Max)
					}
				}
			}
		}
	}
}

// The view says, for each number, whether it is in force and what automatic would give with the others as they are.
func TestTheViewSaysWhatEachSettingIsWorthAndWhatAutomaticGives(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	view := Budget(Inputs{Machine: m})
	want := SettingsView{
		ReserveCores: Setting{Value: 3, Auto: 3},
		ReserveMem:   Setting{Value: 13743895347, Auto: 13743895347},
		Slots:        Setting{Value: 2, Auto: 2},
		Agents:       Setting{Value: 6, Auto: 6},
		FreeIdle:     Switch{Value: true, Auto: true},
	}
	if view.Settings != want {
		t.Errorf("nothing set:\n got %+v\nwant %+v", view.Settings, want)
	}

	view = Budget(Inputs{Machine: m, Settings: Settings{Slots: 4}})
	if got, want := view.Settings.Slots, (Setting{Set: true, Value: 4, Auto: 2}); got != want {
		t.Errorf("places set: %+v, want %+v", got, want)
	}
	// The agents follow the places in force: with 4 places the formula gives 12 agents, which is what automatic says.
	if got, want := view.Settings.Agents, (Setting{Value: 12, Auto: 12}); got != want {
		t.Errorf("agents left automatic follow the places set: %+v, want %+v", got, want)
	}

	view = Budget(Inputs{Machine: m, Settings: Settings{ReserveCores: 6, Agents: 20}})
	if got, want := view.Settings.ReserveCores, (Setting{Set: true, Value: 6, Auto: 3}); got != want {
		t.Errorf("cores kept: %+v, want %+v", got, want)
	}
	// With 6 cores kept the formula gives one place, so automatic is 3 agents.
	if got, want := view.Settings.Slots, (Setting{Value: 1, Auto: 1}); got != want {
		t.Errorf("places follow the cores kept: %+v, want %+v", got, want)
	}
	if got, want := view.Settings.Agents, (Setting{Set: true, Value: 20, Auto: 3}); got != want {
		t.Errorf("agents set: %+v, want %+v", got, want)
	}

	// A setting out of what this computer has is not in force.
	view = Budget(Inputs{Machine: m, Settings: Settings{ReserveCores: 10}})
	if view.Settings.ReserveCores.Set || view.Settings.ReserveCores.Value != 3 {
		t.Errorf("a reserve of every core is automatic: %+v", view.Settings.ReserveCores)
	}
}

// A computer that tells too little takes the settings all the same: the developer's number is the one thing it can trust.
func TestTheSettingsAlsoApplyToAComputerThatTellsTooLittle(t *testing.T) {
	t.Parallel()
	unknown := Machine{System: "test", Cores: 8, PerfCores: 8, MemTotal: 16 * GiB, Pressure: PressureUnknown}
	view := Budget(Inputs{Machine: unknown, Settings: Settings{Slots: 3, Agents: 4}})
	if view.Slots.Max != 3 || view.Agents.Max != 4 || !view.Settings.Slots.Set || view.Settings.Slots.Auto != SafeSlots || view.Settings.Agents.Auto != SafeAgents {
		t.Errorf("the safe default is what automatic gives: %+v %+v %+v", view.Slots, view.Agents, view.Settings)
	}
}

// #2773: what this computer learned of its own agents replaces the defaults, and the agents at work now win over it.
func TestLearnedSharesReplaceTheDefaults(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	learned := Shares{PerAgentMem: 8 * GiB, MemLooks: 20, MemSince: 1764000000000, AgentsPerSlot: 4, HeavyShare: 0.25, ShareSince: 1763900000000}
	view := Budget(Inputs{Machine: m, Shares: learned})
	// 64 GiB less 12.8 reserved and 6 for the two places leaves 45.2: five agents at 8 GiB, under the 2 x 4 the places serve.
	if a := view.Agents; a.Max != 5 || a.PerMem != 8*GiB || a.PerMemFrom != FromLearned || a.PerMemSince != 1764000000000 || a.PerSlot != 4 || a.PerSlotFrom != FromLearned || a.PerSlotSince != 1763900000000 {
		t.Errorf("learned shares: %+v", a)
	}

	view = Budget(Inputs{Machine: m, Shares: Shares{AgentsPerSlot: 5}})
	if a := view.Agents; a.Max != 10 || a.PerSlot != 5 || a.PerSlotFrom != FromLearned || a.PerMemFrom != FromDefault || a.PerMemSince != 0 {
		t.Errorf("five agents to a place: %+v", a)
	}

	// The agents measured now are the freshest word: a learned memory does not override them.
	view = Budget(Inputs{Machine: m, Agents: AgentSample{Measured: 3, PerAgentMem: 2 * GiB}, Shares: learned})
	if a := view.Agents; a.PerMem != 2*GiB || a.PerMemFrom != FromMeasured || a.PerMemSince != 0 {
		t.Errorf("measured over learned: %+v", a)
	}

	// Nothing learned is the defaults, and says so.
	view = Budget(Inputs{Machine: m})
	if a := view.Agents; a.PerMem != DefaultPerAgentMem || a.PerMemFrom != FromDefault || a.PerSlot != AgentsPerSlot || a.PerSlotFrom != FromDefault {
		t.Errorf("defaults: %+v", a)
	}

	// A share nobody could trust is not used: a places-per-agent count out of its bounds.
	for _, perSlot := range []int{-1, 0, 1, 6, 40} {
		view = Budget(Inputs{Machine: m, Shares: Shares{AgentsPerSlot: perSlot}})
		if view.Agents.PerSlot != AgentsPerSlot || view.Agents.PerSlotFrom != FromDefault {
			t.Errorf("%d agents to a place is out of bounds: %+v", perSlot, view.Agents)
		}
	}
}

// A number set by the developer wins over what was learned.
func TestASettingWinsOverWhatWasLearned(t *testing.T) {
	t.Parallel()
	view := Budget(Inputs{Machine: machineOf(10, 64), Shares: Shares{PerAgentMem: 8 * GiB, AgentsPerSlot: 2}, Settings: Settings{Agents: 9}})
	if view.Agents.Max != 9 || view.Settings.Agents.Auto != 4 {
		t.Errorf("agents set over what was learned: %+v %+v", view.Agents, view.Settings.Agents)
	}
}

func TestADiskShortOfSpaceIsToldAndNeverStopsAnything(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	short := Budget(Inputs{Machine: m, Disk: Disk{Data: &Volume{Free: 3 * GiB, Total: 500 * GiB}}})
	if !short.Disk.Low || short.Disk.Data == nil || short.Disk.Data.Free != 3*GiB {
		t.Errorf("3 GiB free is short: %+v", short.Disk)
	}
	if !short.Slots.Open || short.Agents.Available != short.Agents.Max {
		t.Errorf("a short disk stops nothing: %+v %+v", short.Slots, short.Agents)
	}
	if !strings.Contains(short.Advice, "3.0 GiB are free") {
		t.Errorf("the advice says it: %q", short.Advice)
	}
	for _, free := range []int64{5 * GiB, 6 * GiB, 400 * GiB} {
		if v := Budget(Inputs{Machine: m, Disk: Disk{Data: &Volume{Free: free, Total: 500 * GiB}}}); v.Disk.Low {
			t.Errorf("%d GiB free is enough", free/GiB)
		}
	}
	if v := Budget(Inputs{Machine: m}); v.Disk.Low || v.Disk.Data != nil || strings.Contains(v.Advice, "free on the volume") {
		t.Errorf("a disk nobody read is not told: %+v %q", v.Disk, v.Advice)
	}
	// A caller that says it is low is not believed: the budget judges the numbers itself.
	if v := Budget(Inputs{Machine: m, Disk: Disk{Low: true}}); v.Disk.Low {
		t.Errorf("no volume, no verdict: %+v", v.Disk)
	}
}
