// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin

package proctree

import "golang.org/x/sys/unix"

// kern.procargs2 gives the arguments and the environment from the kernel in one call, with no process started: gopsutil
// would run ps for them.
func readArgs(pid int32, env []string) (Args, bool) {
	data, err := unix.SysctlRaw("kern.procargs2", int(pid))
	if err != nil {
		return Args{}, false
	}
	return parseProcArgs2(data, env)
}
