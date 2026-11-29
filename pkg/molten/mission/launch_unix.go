// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package mission

import (
	"context"
	"os/exec"
	"regexp"
	"syscall"
	"time"
)

// killProcessesNaming is `pkill -9 -f <dir>`: every process whose command line names an app instance's data folder,
// such as the helpers an app started in sessions of their own.
func killProcessesNaming(dir string) {
	if dir == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	exec.CommandContext(ctx, "pkill", "-9", "-f", regexp.QuoteMeta(dir)).Run()
}

// processGroupOf tells which launch server a port's listener belongs to: each server leads a session of its own.
func processGroupOf(pid int) int {
	pgid, err := syscall.Getpgid(pid)
	if err != nil {
		return 0
	}
	return pgid
}

// A foreign port holder is stopped alone, never its group: it may share a group with the developer's shell.
func stopProcess(pid int) error {
	if pid <= 0 {
		return nil
	}
	return syscall.Kill(pid, syscall.SIGTERM)
}

func killProcess(pid int) error {
	if pid <= 0 {
		return nil
	}
	return syscall.Kill(pid, syscall.SIGKILL)
}
