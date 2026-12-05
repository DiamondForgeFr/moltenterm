// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package agentlaunch

import "syscall"

func makeFifo(path string) error {
	return syscall.Mkfifo(path, 0644)
}
