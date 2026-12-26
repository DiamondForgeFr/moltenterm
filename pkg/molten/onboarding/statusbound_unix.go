// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package onboarding

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

// ownSession makes the command the leader of a session and a process group of its own, and has the end of its context kill
// the whole group: killing the command alone leaves what it started (a job of a startup file, a child of the status command)
// running, holding the output, and the run would wait for it.
func ownSession(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Cancel = func() error {
		err := killProcessGroup(cmd.Process.Pid)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
}

// endSession ends what is left of the command's group once its run is over: the command may have exited with a job of its
// own still holding the output.
func endSession(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	killProcessGroup(cmd.Process.Pid)
}
