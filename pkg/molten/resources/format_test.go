// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"strings"
	"testing"
)

// #2766: the words of `molten resources` stay English and name no system.

func TestAdviceSaysWhatASessionMayDo(t *testing.T) {
	t.Parallel()
	loaded := machineOf(10, 64)
	loaded.Loaded, loaded.PerCore = true, ptr(2.34)
	short := machineOf(10, 64)
	short.Pressure = PressureCritical
	both := machineOf(10, 64)
	both.Loaded, both.Pressure = true, PressureWarn
	unknown := Machine{System: "test", Cores: 8, PerfCores: 8, MemTotal: 16 * GiB, Pressure: PressureUnknown}
	outside := machineOf(10, 64)
	outside.CpuBusy = ptr(0.6)
	warnWithRoom := machineOf(10, 64)
	warnWithRoom.Pressure, warnWithRoom.MemAvailable = PressureWarn, ptr(16*GiB)
	warnWithoutRoom := machineOf(10, 64)
	warnWithoutRoom.Pressure, warnWithoutRoom.MemAvailable = PressureWarn, ptr(8*GiB)
	underFloor := machineOf(10, 64)
	underFloor.MemAvailable = ptr(5 * GiB)
	extremeLoad := machineOf(10, 64)
	extremeLoad.Load5 = ptr(100.0)

	tests := []struct {
		name  string
		input Inputs
		want  []string
	}{
		{"room", Inputs{Machine: machineOf(10, 64), Agents: AgentSample{Working: 4}},
			[]string{"You can start 2 more agents (4 working of 6).", "at most 2 heavy commands at once", "at most 3 threads wide"}},
		{"room for one", Inputs{Machine: machineOf(10, 64), Agents: AgentSample{Working: 5}},
			[]string{"You can start 1 more agent (5 working of 6)."}},
		{"the agents fill their places", Inputs{Machine: machineOf(10, 64), Agents: AgentSample{Working: 6}},
			[]string{"Do not start another agent: 6 are working and this computer takes 6."}},
		{"loaded: no agent is refused, a second heavy run waits", Inputs{Machine: loaded, Agents: AgentSample{Working: 2}},
			[]string{"You can start 4 more agents (2 working of 6).", "Run one heavy command at a time for now, since this computer is loaded (2.3 per core)"}},
		{"short of memory", Inputs{Machine: short},
			[]string{"Do not start another agent now: its memory pressure is critical.", "nothing is stopped"}},
		{"loaded and under a memory warning", Inputs{Machine: both},
			[]string{"You can start 6 more agents", "since this computer is loaded and its memory is under pressure (warn)", "Its memory is under pressure (warn): that refuses no agent."}},
		{"a memory warning with room for a second run", Inputs{Machine: warnWithRoom},
			[]string{"You can start 6 more agents", "at most 2 heavy commands at once", "Its memory is under pressure (warn): that refuses no agent. There is memory for a second heavy command."}},
		{"a memory warning without room for a second run", Inputs{Machine: warnWithoutRoom},
			[]string{"You can start 6 more agents", "since its memory is under pressure (warn) and 8.0 GiB is available, short of the 9.4 GiB that one more run needs above the floor", "that refuses no agent."}},
		{"the memory under its floor", Inputs{Machine: underFloor},
			[]string{"Do not start another agent now: only 5.0 GiB of memory is available, under the 6.4 GiB it keeps free."}},
		{"an extreme load", Inputs{Machine: extremeLoad},
			[]string{"Do not start another agent now: its load over 5 minutes is 10.0 per core, at 10 or more."}},
		{"other work takes the cores", Inputs{Machine: outside},
			[]string{"Other work takes the computer: run at most 1 heavy command at once"}},
		{"a system that tells too little", Inputs{Machine: unknown, Agents: AgentSample{Working: 1}},
			[]string{"cannot be read well enough", "the safe default applies: 1 heavy command at a time, at most 3 agents (1 working)", "You can start 2 more agents."}},
	}
	for _, tc := range tests {
		advice := Budget(tc.input).Advice
		for _, want := range tc.want {
			if !strings.Contains(advice, want) {
				t.Errorf("%s: %q lacks %q", tc.name, advice, want)
			}
		}
		if advice != Advice(Budget(tc.input)) {
			t.Errorf("%s: the view's advice is Advice's", tc.name)
		}
	}
}

func TestTheWordsNameNoSystem(t *testing.T) {
	t.Parallel()
	unknown := Machine{System: "darwin", Cores: 8, PerfCores: 4, MemTotal: 16 * GiB, Pressure: PressureUnknown}
	for _, view := range []View{
		Budget(Inputs{Machine: machineOf(10, 64)}),
		Budget(Inputs{Machine: unknown}),
		Budget(Inputs{Machine: Machine{System: "linux", Known: true, Cores: 4, PerfCores: 4, MemTotal: 8 * GiB, Loaded: true, Pressure: PressureWarn}}),
	} {
		words := strings.ToLower(view.Advice + "\n" + strings.Join(Lines(view), "\n"))
		for _, name := range []string{"macos", "macbook", "darwin", "linux", "windows", "finder", "apple", "ubuntu"} {
			if strings.Contains(words, name) {
				t.Errorf("the words name %q: %s", name, words)
			}
		}
	}
}

func TestLinesAreOneFactEach(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	m.PerfCores, m.Load1, m.Load5, m.PerCore, m.CpuBusy = 8, ptr(7.8), ptr(6.1), ptr(0.78), ptr(0.21)
	m.MemAvailable, m.SwapUsed = ptr(28*GiB), ptr(int64(0))
	view := Budget(Inputs{Machine: m, Agents: AgentSample{Working: 4}})
	lines := Lines(view)
	want := []string{
		"cores: 10 (8 for heavy work)",
		"load: 0.78 per core (7.80 over 1 minute), 6.10 over 5 minutes",
		"cpu busy: 21%",
		"memory: 64.0 GiB, 28.0 GiB available, pressure normal",
		"loaded: no",
		"kept for the developer: 3 cores, 12.8 GiB",
		"heavy places: 2, ceiling 2 now, 0 in use, 3 threads each, open",
		"heavy commands: 0 waiting, 0 outside the queue",
		"agents: 4 working, at most 6, 2 may start now",
	}
	if len(lines) != len(want)+1 {
		t.Fatalf("%d lines:\n%s", len(lines), strings.Join(lines, "\n"))
	}
	for i, line := range want {
		if lines[i] != line {
			t.Errorf("line %d: %q, want %q", i, lines[i], line)
		}
	}
	if !strings.HasPrefix(lines[len(lines)-1], "advice: You can start 2 more agents") {
		t.Errorf("the last line is the advice: %q", lines[len(lines)-1])
	}
	for _, line := range lines {
		if strings.Contains(line, "\n") || !strings.Contains(line, ": ") {
			t.Errorf("one fact a line, as name: value: %q", line)
		}
	}
}

func TestLinesSayWhatIsUnknown(t *testing.T) {
	t.Parallel()
	view := Budget(Inputs{Machine: Machine{System: "test", Cores: 4, PerfCores: 4, Pressure: PressureUnknown}})
	text := strings.Join(Lines(view), "\n")
	for _, want := range []string{"load: unknown", "cpu busy: unknown", "memory: unknown", "agents: 0 working, at most 3, 3 may start now"} {
		if !strings.Contains(text, want) {
			t.Errorf("lacks %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "cpu pressure") {
		t.Errorf("a pressure nobody gave is not printed:\n%s", text)
	}
}

func TestLinesSayWhyNothingStarts(t *testing.T) {
	t.Parallel()
	m := machineOf(10, 64)
	m.Loaded, m.CpuPressure = true, ptr(61.0)
	text := strings.Join(Lines(Budget(Inputs{Machine: m, Agents: AgentSample{Working: 2}})), "\n")
	for _, want := range []string{"cpu pressure: 61% of the last 10 s waited for a processor", "loaded: yes", "closed (machinebusy)", "agents: 2 working, at most 6, 4 may start now"} {
		if !strings.Contains(text, want) {
			t.Errorf("lacks %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "agents: 2 working, at most 6, 4 may start now (") {
		t.Errorf("a loaded computer refuses no agent:\n%s", text)
	}

	m.Loaded, m.CpuPressure, m.Pressure = false, nil, PressureCritical
	text = strings.Join(Lines(Budget(Inputs{Machine: m, Agents: AgentSample{Working: 2}})), "\n")
	if want := "agents: 2 working, at most 6, 0 may start now (machinebusy: memory)"; !strings.Contains(text, want) {
		t.Errorf("lacks %q:\n%s", want, text)
	}
}
