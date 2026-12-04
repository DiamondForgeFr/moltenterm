// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"errors"
	"os/exec"
	"runtime"
)

// ErrNoPriority: the system has no way to lower a process's priority (or this one was not allowed to).
var ErrNoPriority = errors.New("the priority of this process cannot be lowered here")

// platform is everything that differs from one system to the next, so that a new system is one more file and never a
// rewrite. Each system implements it in its own file (resources_darwin.go, resources_linux.go; what both share is in
// resources_unix.go); a system with no file here gets unknownPlatform (resources_other.go). A reading a system cannot give
// is false or PressureUnknown, never a guess.
type platform interface {
	// name is the system's name, as runtime.GOOS spells it.
	name() string
	// supported tells whether the readings below are good enough to size a budget from. False gives the safe default
	// (SafeSlots, SafeAgents) whatever else could be read.
	supported() bool
	// performanceCores is how many cores are meant for heavy work, 0 when the system has no such notion.
	performanceCores() int
	// loadAverage is the load averages over 1 and 5 minutes.
	loadAverage() (load1 float64, load5 float64, ok bool)
	// cpuTimes is the processors' cumulative time, to tell the busy share between two looks.
	cpuTimes() (cpuTimes, bool)
	// memoryPressure is PressureNormal, PressureWarn, PressureCritical or PressureUnknown.
	memoryPressure() string
	// cpuPressure is the share, 0 to 100, of the last 10 seconds in which some task waited for a processor.
	cpuPressure() (float64, bool)

	// The heavy-work slots (#2767). lowerPriority lowers this process's own priority, so that every command it starts
	// afterwards inherits it. It runs on the thread that then starts the command (Run locks it): a system that keeps the
	// priority per thread would lower no other.
	lowerPriority() error
	// lowerPriorityOf lowers the priority of a process group that already runs (#2768): wavesrv starts its heavy commands
	// itself, in a session of their own, and cannot lower its own priority for them. It is the command's whole group, so
	// that what the command started before the call is as polite as what it starts after. A group that is not one of a
	// command of this process (0, 1) is never touched.
	lowerPriorityOf(pgid int32) error
	// startPolitely arranges, before cmd starts, that it runs at SlotNice from its first instruction, and says whether it
	// did (#2821): lowering a group once it runs races with the command's own start. lowerPriorityOf stays the backstop.
	startPolitely(cmd *exec.Cmd) bool
	// liveness reads the process table once and answers, for a process, whether it is still the one that started at that
	// time (a reused pid is another process): ProcessRunning, ProcessEnded or ProcessUnknown.
	liveness() Liveness
	// stopWithHolder arranges, before cmd starts, that it stops when this process dies, and says whether the system can. A
	// system that cannot leaves the command running: it is listed outside the queue (#2771), never stopped.
	stopWithHolder(cmd *exec.Cmd) bool
}

// cpuTimes are every processor's time added, in seconds: the busy part and the whole.
type cpuTimes struct {
	busy  float64
	total float64
}

// unknownPlatform is a system nobody wrote a file for: it reads nothing but what every system gives (the logical cores
// and, when the memory library reads it, the memory), and the budget takes its safe default. It is a type of every build
// so that the fallback is tested on every system.
type unknownPlatform struct{}

func (unknownPlatform) name() string                          { return runtime.GOOS }
func (unknownPlatform) supported() bool                       { return false }
func (unknownPlatform) performanceCores() int                 { return 0 }
func (unknownPlatform) loadAverage() (float64, float64, bool) { return 0, 0, false }
func (unknownPlatform) cpuTimes() (cpuTimes, bool)            { return cpuTimes{}, false }
func (unknownPlatform) memoryPressure() string                { return PressureUnknown }
func (unknownPlatform) cpuPressure() (float64, bool)          { return 0, false }

// The slots keep working on such a system: the command runs at the priority it has, a holder is released by its lease alone
// (liveness says nothing) and nothing stops a command with its holder.
func (unknownPlatform) lowerPriority() error         { return ErrNoPriority }
func (unknownPlatform) lowerPriorityOf(int32) error  { return ErrNoPriority }
func (unknownPlatform) startPolitely(*exec.Cmd) bool { return false }
func (unknownPlatform) liveness() Liveness {
	return func(int32, int64) string { return ProcessUnknown }
}
func (unknownPlatform) stopWithHolder(cmd *exec.Cmd) bool { return false }
