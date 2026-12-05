// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"strconv"
	"strings"
)

// The pressure-stall text of a kernel that has it (/proc/pressure/*) is plain text: it is read here, in a file of every
// build, so that it is tested on every system, and only the Linux platform reads the files.

const (
	// A task that waits for memory a tenth of the last 10 seconds is felt; four tenths is thrashing. The kernel has no
	// level of its own, so these are ours.
	memoryStallWarnPercent     = 10.0
	memoryStallCriticalPercent = 40.0
)

// parsePressure reads the `some` line of a pressure file, `some avg10=1.25 avg60=0.80 avg300=0.40 total=123456`, and
// answers its avg10 in percent.
func parsePressure(text string) (float64, bool) {
	for _, line := range strings.Split(text, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 || fields[0] != "some" {
			continue
		}
		for _, field := range fields[1:] {
			value, ok := strings.CutPrefix(field, "avg10=")
			if !ok {
				continue
			}
			avg, err := strconv.ParseFloat(value, 64)
			if err != nil || avg < 0 || avg > 100 {
				return 0, false
			}
			return avg, true
		}
	}
	return 0, false
}

// memoryPressureOf is the level of a memory stall share: the percent of the last 10 seconds in which some task waited for
// memory.
func memoryPressureOf(some float64) string {
	switch {
	case some >= memoryStallCriticalPercent:
		return PressureCritical
	case some >= memoryStallWarnPercent:
		return PressureWarn
	}
	return PressureNormal
}
