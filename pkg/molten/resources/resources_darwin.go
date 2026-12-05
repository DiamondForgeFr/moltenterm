// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin

package resources

import (
	"os/exec"

	"golang.org/x/sys/unix"
)

const (
	sysctlPerformanceCores = "hw.perflevel0.physicalcpu"
	sysctlMemoryPressure   = "kern.memorystatus_vm_pressure_level"

	// The values of kern.memorystatus_vm_pressure_level (<sys/kern_memorystatus.h>).
	darwinPressureNormal   = 1
	darwinPressureWarn     = 2
	darwinPressureCritical = 4
)

// darwinPlatform reads what the kernel tells through sysctl, which the tests replace.
type darwinPlatform struct {
	sysctl func(name string) (uint32, error)
}

func systemPlatform() platform {
	return darwinPlatform{sysctl: unix.SysctlUint32}
}

func (darwinPlatform) name() string    { return "darwin" }
func (darwinPlatform) supported() bool { return true }

// The performance cores are those of the first performance level: an Apple silicon chip has it, an Intel one does not
// (the sysctl is absent) and its logical cores stand in.
func (p darwinPlatform) performanceCores() int {
	n, err := p.sysctl(sysctlPerformanceCores)
	if err != nil {
		return 0
	}
	return int(n)
}

func (darwinPlatform) loadAverage() (float64, float64, bool) { return unixLoadAverage() }
func (darwinPlatform) cpuTimes() (cpuTimes, bool)            { return unixCpuTimes() }

// The kernel has no processor pressure.
func (darwinPlatform) cpuPressure() (float64, bool) { return 0, false }

// currentNice is this process's nice value: getpriority gives it as it is.
func currentNice() (int, error) {
	return unix.Getpriority(unix.PRIO_PROCESS, 0)
}

func (darwinPlatform) lowerPriority() error             { return unixLowerPriority() }
func (darwinPlatform) lowerPriorityOf(pgid int32) error { return unixLowerPriorityOf(pgid) }
func (darwinPlatform) startPolitely(cmd *exec.Cmd) bool { return unixStartPolitely(cmd) }
func (darwinPlatform) liveness() Liveness               { return unixLiveness() }

// The kernel has no parent-death signal: a command whose wrapper was killed runs on, with no place held for it. It stays in
// the wrapper's process group, so whoever stops the group (a harness, a terminal) stops it with the wrapper; one left behind
// anyway is listed outside the queue, never stopped (#2771).
func (darwinPlatform) stopWithHolder(*exec.Cmd) bool { return false }

func (p darwinPlatform) memoryPressure() string {
	level, err := p.sysctl(sysctlMemoryPressure)
	if err != nil {
		return PressureUnknown
	}
	return darwinPressureWord(level)
}

func darwinPressureWord(level uint32) string {
	switch level {
	case darwinPressureNormal:
		return PressureNormal
	case darwinPressureWarn:
		return PressureWarn
	case darwinPressureCritical:
		return PressureCritical
	}
	return PressureUnknown
}
