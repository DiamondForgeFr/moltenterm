// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/load"
)

// What both systems read the same way, through gopsutil: the load averages and the processors' time.

func unixLoadAverage() (float64, float64, bool) {
	stat, err := load.Avg()
	if err != nil || stat == nil {
		return 0, 0, false
	}
	return stat.Load1, stat.Load5, true
}

func unixCpuTimes() (cpuTimes, bool) {
	stats, err := cpu.Times(false)
	if err != nil || len(stats) == 0 {
		return cpuTimes{}, false
	}
	return busyOf(stats[0]), true
}

// busyOf adds a processor's time up. Guest time is already in the user time of the system that counts it, so it is not
// added twice.
func busyOf(t cpu.TimesStat) cpuTimes {
	total := t.User + t.System + t.Idle + t.Nice + t.Iowait + t.Irq + t.Softirq + t.Steal
	return cpuTimes{busy: total - t.Idle - t.Iowait, total: total}
}
