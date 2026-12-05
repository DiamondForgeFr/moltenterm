// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package resources

import (
	"context"
	"os/exec"
	"syscall"
	"testing"
	"time"
)

// Linux: the kernel stops the command when its wrapper dies (Pdeathsig), however the wrapper died.
func TestARealCommandStopsWhenItsWrapperIsKilled(t *testing.T) {
	t.Parallel()
	w := startWrapper(t, "sleep", 3)
	if !w.childRuns(t) {
		t.Fatal("the command runs")
	}
	w.kill(t)
	ctx, cancel := context.WithTimeout(context.Background(), testDeadline)
	defer cancel()
	for w.childRuns(t) {
		select {
		case <-ctx.Done():
			t.Fatal("the command outlived its wrapper")
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func TestLinuxStopsACommandWithItsHolder(t *testing.T) {
	t.Parallel()
	cmd := exec.Command("x")
	if !(linuxPlatform{}).stopWithHolder(cmd) || cmd.SysProcAttr == nil || cmd.SysProcAttr.Pdeathsig != syscall.SIGTERM {
		t.Errorf("the command gets SIGTERM when its wrapper dies: %+v", cmd.SysProcAttr)
	}
}
