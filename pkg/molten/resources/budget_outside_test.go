// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"strings"
	"testing"
)

// #2771: a heavy command outside the queue is a heavy run that holds no place, and the ceiling counts it. A table, no clock,
// no system.

func TestTheCeilingCountsTheCommandsOutsideTheQueue(t *testing.T) {
	t.Parallel()
	busy := func(cores int, mem int64, share float64) Machine {
		m := machineOf(cores, mem)
		m.CpuBusy = ptr(share)
		return m
	}
	tests := []struct {
		name    string
		machine Machine
		heavy   HeavyWork
		ceiling int
	}{
		{"10 cores, nothing outside", machineOf(10, 64), HeavyWork{}, 2},
		{
			// 3 threads a place: one command that took no place is a place gone.
			name: "a command whose cores are not measured yet takes a place's width", machine: machineOf(10, 64),
			heavy: HeavyWork{Outside: []HeavyRun{{Agent: "Ingrid", Kind: "gotest"}}}, ceiling: 1,
		},
		{
			name: "a narrow command still takes a place's width", machine: machineOf(10, 64),
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "vitest", Cores: 0.4}}}, ceiling: 1,
		},
		{
			name: "a wide command takes what it uses, and never the last place", machine: machineOf(10, 64),
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "gotest", Cores: 9.5}}}, ceiling: 1,
		},
		{
			name: "two commands outside, one place stays", machine: machineOf(10, 64),
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "gotest"}, {Kind: "vitest"}}}, ceiling: 1,
		},
		{
			// 20 cores: 5 kept, 5 places of 3 threads.
			name: "a big computer loses a place for a command, not all", machine: machineOf(20, 64),
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "gotest", Cores: 3}}}, ceiling: 4,
		},
		{
			name: "a big computer, two commands, two places", machine: machineOf(20, 64),
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "gotest", Cores: 3}, {Kind: "vitest", Cores: 3}}}, ceiling: 3,
		},
		{
			// The command is in the busy processors already (8 cores of 20, 3 of them its own): the other work is 5 cores,
			// which the reserve of 5 absorbs. Counted twice, it would have taken one place more.
			name: "the command is counted once, in the busy processors and in the places", machine: busy(20, 64, 0.4),
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "gotest", Cores: 3}}}, ceiling: 4,
		},
		{
			// 13 cores busy of 20, 3 of them the command's: 10 of other work, 5 over the reserve; 15 - 5 - 3 = 7 cores, 2 places.
			// A computer as busy with no command outside the queue named gives the same ceiling.
			name: "the developer's own work beyond the reserve takes places as before", machine: busy(20, 64, 0.65),
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "gotest", Cores: 3}}}, ceiling: 2,
		},
		{
			name: "the places' own cores are not outside work", machine: busy(20, 64, 0.4),
			heavy: HeavyWork{Cores: 8, Holders: []HeavyRun{{Id: "s1"}}, Outside: []HeavyRun{{Kind: "gotest", Cores: 0}}}, ceiling: 4,
		},
		{
			name: "a computer the system could not read well keeps its one place", machine: Machine{System: "test", Cores: 8, PerfCores: 8, MemTotal: 16 * GiB, Pressure: PressureUnknown},
			heavy: HeavyWork{Outside: []HeavyRun{{Kind: "gotest"}}}, ceiling: 1,
		},
	}
	for _, tc := range tests {
		view := Budget(Inputs{Machine: tc.machine, Heavy: tc.heavy})
		if view.Slots.Ceiling != tc.ceiling {
			t.Errorf("%s: ceiling %d, want %d (max %d, threads %d)", tc.name, view.Slots.Ceiling, tc.ceiling, view.Slots.Max, view.Slots.Threads)
		}
		if view.Slots.Ceiling < 1 || view.Slots.Ceiling > view.Slots.Max {
			t.Errorf("%s: the ceiling is between 1 and the places: %+v", tc.name, view.Slots)
		}
	}
}

// What outside the queue costs the ceiling is not what a command that holds a place costs: the places count on their own.
func TestTheRowsOutsideTheQueueAreListedAsTheyAre(t *testing.T) {
	t.Parallel()
	rows := []HeavyRun{{Agent: "Ingrid", Ticket: 2770, Kind: "build", WorkspaceId: "ws-1", Cores: 1.6, Mem: GiB, Since: 1764673000000}}
	view := Budget(Inputs{Machine: machineOf(10, 64), Heavy: HeavyWork{Outside: rows}})
	if len(view.Slots.Outside) != 1 || view.Slots.Outside[0] != rows[0] || view.Slots.InUse != 0 {
		t.Errorf("a command outside the queue is a row, not a place in use: %+v", view.Slots)
	}
	if view.Slots.OutsideUnavailable {
		t.Errorf("the table was read")
	}
}

func TestTheAdviceNamesTheCommandsOutsideTheQueue(t *testing.T) {
	t.Parallel()
	view := Budget(Inputs{
		Machine: machineOf(10, 64),
		Heavy:   HeavyWork{Outside: []HeavyRun{{Agent: "Ingrid", Ticket: 2770, Kind: "gotest"}, {Kind: "vitest"}}},
	})
	if !strings.Contains(view.Advice, "Outside the queue now: Ingrid #2770 go test, vitest.") || !strings.Contains(view.Advice, "nothing is stopped") {
		t.Errorf("the advice: %s", view.Advice)
	}
	if calm := Budget(Inputs{Machine: machineOf(10, 64)}); strings.Contains(calm.Advice, "Outside the queue") {
		t.Errorf("nothing outside, nothing said: %s", calm.Advice)
	}
	lines := strings.Join(Lines(view), "\n")
	for _, want := range []string{"heavy commands: 0 waiting, 2 outside the queue", "outside the queue: Ingrid #2770 go test", "outside the queue: vitest"} {
		if !strings.Contains(lines, want) {
			t.Errorf("the lines lack %q:\n%s", want, lines)
		}
	}
	if strings.Contains(lines, "not looked for") {
		t.Errorf("the table was read:\n%s", lines)
	}
}
