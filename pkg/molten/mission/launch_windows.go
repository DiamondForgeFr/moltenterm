// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build windows

package mission

// Windows has no pkill: an app instance's processes end with its server's process tree (stopRunGroup).
func killProcessesNaming(dir string) {}

func processGroupOf(pid int) int {
	return 0
}

func stopProcess(pid int) error {
	return stopRunGroup(pid)
}

func killProcess(pid int) error {
	return stopRunGroup(pid)
}
