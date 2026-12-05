// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import "testing"

// #2766: the pressure-stall text of a kernel that has it, read on every system.

func TestPressureIsReadFromTheSomeLine(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		text string
		want float64
		ok   bool
	}{
		{"memory with both lines", "some avg10=1.25 avg60=0.80 avg300=0.40 total=123456\nfull avg10=0.50 avg60=0.30 avg300=0.10 total=654321\n", 1.25, true},
		{"processor with its one line", "some avg10=63.00 avg60=40.12 avg300=20.00 total=99\n", 63, true},
		{"no trailing newline", "some avg10=0.00 avg60=0.00 avg300=0.00 total=0", 0, true},
		{"the full line first", "full avg10=9.00 avg60=0.30 avg300=0.10 total=1\nsome avg10=4.00 avg60=0.80 avg300=0.40 total=2\n", 4, true},
		{"empty", "", 0, false},
		{"no some line", "full avg10=9.00 avg60=0.30 avg300=0.10 total=1\n", 0, false},
		{"no avg10", "some avg60=0.80 avg300=0.40 total=123456\n", 0, false},
		{"not a number", "some avg10=lots avg60=0.80 avg300=0.40 total=1\n", 0, false},
		{"a negative share", "some avg10=-1.00 avg60=0.80 avg300=0.40 total=1\n", 0, false},
		{"more than all of the time", "some avg10=140.00 avg60=0.80 avg300=0.40 total=1\n", 0, false},
		{"another text", "Permission denied\n", 0, false},
	}
	for _, tc := range tests {
		got, ok := parsePressure(tc.text)
		if got != tc.want || ok != tc.ok {
			t.Errorf("%s: %v %v, want %v %v", tc.name, got, ok, tc.want, tc.ok)
		}
	}
}

func TestMemoryPressureLevels(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		some float64
		want string
	}{
		{0, PressureNormal},
		{9.99, PressureNormal},
		{memoryStallWarnPercent, PressureWarn},
		{25, PressureWarn},
		{39.9, PressureWarn},
		{memoryStallCriticalPercent, PressureCritical},
		{100, PressureCritical},
	} {
		if got := memoryPressureOf(tc.some); got != tc.want {
			t.Errorf("a task waits for memory %.2f%% of the time: %q, want %q", tc.some, got, tc.want)
		}
	}
}
