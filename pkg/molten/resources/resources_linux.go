// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package resources

import (
	"os"
	"os/exec"
	"syscall"

	"golang.org/x/sys/unix"
)

const (
	pressureMemoryFile = "/proc/pressure/memory"
	pressureCpuFile    = "/proc/pressure/cpu"
)

// linuxPlatform reads the pressure-stall files, which the tests replace.
type linuxPlatform struct {
	read func(path string) ([]byte, error)
}

func systemPlatform() platform {
	return linuxPlatform{read: os.ReadFile}
}

func (linuxPlatform) name() string    { return "linux" }
func (linuxPlatform) supported() bool { return true }

// The kernel's scheduler has no performance cores: every logical core is as good as another.
func (linuxPlatform) performanceCores() int { return 0 }

func (linuxPlatform) loadAverage() (float64, float64, bool) { return unixLoadAverage() }
func (linuxPlatform) cpuTimes() (cpuTimes, bool)            { return unixCpuTimes() }

// memoryPressure comes from the pressure-stall information of the kernel (PSI): the share of the last 10 seconds in which
// some task waited for memory. A kernel without it (or booted with psi=0) says unknown, never normal.
func (p linuxPlatform) memoryPressure() string {
	some, ok := p.stallOf(pressureMemoryFile)
	if !ok {
		return PressureUnknown
	}
	return memoryPressureOf(some)
}

// currentNice is the nice value of the thread that asks: the system call gives 20 minus it (1 to 40), which the library of
// the system turns back and x/sys does not.
func currentNice() (int, error) {
	prio, err := unix.Getpriority(unix.PRIO_PROCESS, 0)
	return 20 - prio, err
}

func (linuxPlatform) lowerPriority() error             { return unixLowerPriority() }
func (linuxPlatform) lowerPriorityOf(pgid int32) error { return unixLowerPriorityOf(pgid) }
func (linuxPlatform) startPolitely(cmd *exec.Cmd) bool { return unixStartPolitely(cmd) }
func (linuxPlatform) liveness() Liveness               { return unixLiveness() }

// stopWithHolder asks the kernel to send the command SIGTERM when its parent dies. The kernel ties the signal to the
// thread that started the command, not to the process: Run keeps its goroutine on one thread, and starts the command from
// it.
func (linuxPlatform) stopWithHolder(cmd *exec.Cmd) bool {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Pdeathsig = syscall.SIGTERM
	return true
}

func (p linuxPlatform) cpuPressure() (float64, bool) {
	return p.stallOf(pressureCpuFile)
}

func (p linuxPlatform) stallOf(path string) (float64, bool) {
	data, err := p.read(path)
	if err != nil {
		return 0, false
	}
	return parsePressure(string(data))
}
