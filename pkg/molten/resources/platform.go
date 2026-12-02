// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import "runtime"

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
