// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"fmt"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"golang.org/x/sys/unix"
)

// What both systems do the same way: the load averages and the processors' time through gopsutil, the priority through
// setpriority, and the process table for liveness.

// unixLowerPriority lowers this process's nice value to SlotNice, so that the commands it starts after it inherit it. A
// process that is reniced already, or that is not allowed to, keeps the value it has (setpriority refuses to lower a nice
// value without the right to): the command then runs as politely as the wrapper already was.
func unixLowerPriority() error {
	if err := unix.Setpriority(unix.PRIO_PROCESS, 0, SlotNice); err != nil {
		return fmt.Errorf("%w: %v", ErrNoPriority, err)
	}
	return nil
}

func unixLiveness() Liveness {
	return tableLiveness(proctree.Read)
}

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
