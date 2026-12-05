// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"syscall"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"golang.org/x/sys/unix"
)

// What both systems do the same way: the load averages and the processors' time through gopsutil, the priority through
// setpriority, and the process table for liveness.

// unixLowerPriority lowers this thread's nice value to SlotNice, so that the commands it starts after it inherit it. A
// thread that is politer than that already keeps its value, which root could otherwise raise to SlotNice; one that is not
// allowed to change it keeps the value it has: the command then runs as politely as the wrapper already was.
//
// Where the scheduler groups tasks by session (Linux with autogroups, most desktop distributions), nice only weighs
// tasks of the same group against each other: the command's session is its terminal's, so it still yields to its own
// terminal's other work, and to nothing in another session. The wrapper does not change the group (a write to
// /proc/self/autogroup would lower the whole terminal, the agent's shell included).
func unixLowerPriority() error {
	return lowerNice(currentNice, func(nice int) error {
		return unix.Setpriority(unix.PRIO_PROCESS, 0, nice)
	})
}

// lowerNice sets the nice value to SlotNice unless the current one is as high already. current and set are the system's,
// or a test's.
func lowerNice(current func() (int, error), set func(nice int) error) error {
	if nice, err := current(); err == nil && nice >= SlotNice {
		return nil
	}
	if err := set(SlotNice); err != nil {
		return fmt.Errorf("%w: %v", ErrNoPriority, err)
	}
	return nil
}

// ForegroundGroupIsOurs tells whether the terminal on fd has this process's group in the foreground: a Ctrl+C there
// reached every process of the group, a command that shares the wrapper's group included. A descriptor that is no
// terminal (a redirected input) or a job in the background is not.
func ForegroundGroupIsOurs(fd uintptr) bool {
	foreground, err := unix.IoctlGetInt(int(fd), unix.TIOCGPGRP)
	return err == nil && foreground == unix.Getpgrp()
}

// Reraise ends this process by sig, as the command that ended by it did. A shell that runs the wrapper in a loop reads that
// as an interrupt and stops the loop, which an exit code 130 does not make it do. It says whether the signal was sent; a
// process that survives it (the signal was ignored at its start) goes on to exit with the command's code.
func Reraise(sig os.Signal) bool {
	s, ok := sig.(syscall.Signal)
	if !ok {
		return false
	}
	signal.Reset(s)
	return syscall.Kill(syscall.Getpid(), s) == nil
}

// unixLowerPriorityOf lowers the nice value of every process of the group pgid, which the caller started in a session of its
// own (so pgid is the command's own pid). The group 0 is the caller's own, and 1 is init's: neither is ever touched. As
// unixLowerPriority, it never raises: a caller that is as polite as SlotNice already (the command inherited its priority)
// leaves the group as it is.
func unixLowerPriorityOf(pgid int32) error {
	if pgid <= 1 {
		return fmt.Errorf("%w: no process group to lower", ErrNoPriority)
	}
	return lowerNice(currentNice, func(nice int) error {
		return unix.Setpriority(unix.PRIO_PGRP, int(pgid), nice)
	})
}

// The nice tool: /usr/bin on macOS and on the Linux systems that merged /usr, /bin on the others.
var niceTools = []string{"/usr/bin/nice", "/bin/nice"}

// unixStartPolitely puts nice in front of cmd, so that the command runs at SlotNice from its first instruction: nice lowers
// its own priority, then execs the command, which keeps the pid and so still leads the process group it was given. Lowering
// the group once the command runs (unixLowerPriorityOf) races with its start: on the macOS runners the job's shell was seen
// keeping its old priority under load (#2821), and a process it forks meanwhile copies the old value. A caller that is as
// polite as SlotNice already, a command that cannot start, or a system with no nice tool leave cmd as it is.
func unixStartPolitely(cmd *exec.Cmd) bool {
	if cmd == nil || cmd.Path == "" || cmd.Err != nil {
		return false
	}
	nice, err := currentNice()
	if err != nil || nice >= SlotNice {
		return false
	}
	tool := niceTool()
	if tool == "" {
		return false
	}
	args := []string{tool, "-n", strconv.Itoa(SlotNice - nice), cmd.Path}
	if len(cmd.Args) > 1 {
		args = append(args, cmd.Args[1:]...)
	}
	cmd.Path, cmd.Args = tool, args
	return true
}

func niceTool() string {
	for _, path := range niceTools {
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 {
			return path
		}
	}
	return ""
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
