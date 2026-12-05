// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !darwin && !linux

package resources

import "os"

// Any other system (Windows until its own file exists) reads nothing but the logical cores and the memory, and the budget
// takes its safe default: one heavy command at a time and three agents. Everything keeps working: a heavy command still
// waits its turn through `molten slot run`, but runs at the priority it has, nothing says when its wrapper ends (its place
// is released by its lease, which `molten slot run` renews) and `molten slot acquire` is refused, since nothing could free
// the place it holds for a script.
//
// Windows, later (no ticket now): the below-normal priority class (SetPriorityClass), a job object with kill-on-close for
// the command's tree (the command then stops with its wrapper), and liveness from OpenProcess and the creation time. Each
// is one method of the platform interface, in a resources_windows.go of its own.
func systemPlatform() platform {
	return unknownPlatform{}
}

// ForegroundGroupIsOurs: no system here tells which group a terminal has in the foreground, so an interrupt is always
// passed on to the command.
func ForegroundGroupIsOurs(uintptr) bool { return false }

// Reraise: no system here ends a process by the signal that ended a command, so the wrapper exits with the command's code.
func Reraise(os.Signal) bool { return false }
