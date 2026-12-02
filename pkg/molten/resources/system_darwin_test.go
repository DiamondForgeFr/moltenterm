// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin

package resources

import (
	"os/exec"
	"testing"
)

// macOS has no parent-death signal: the command of a wrapper that was killed keeps running. It is reported here, and
// listed outside the queue by #2771; the test's cleanup stops it.
func TestARealCommandKeepsRunningWhenItsWrapperIsKilled(t *testing.T) {
	t.Parallel()
	w := startWrapper(t, "sleep", 3)
	if !w.childRuns(t) {
		t.Fatal("the command runs")
	}
	w.kill(t)
	if !w.childRuns(t) {
		t.Error("macOS stops nothing with a killed wrapper: the command runs on, and is never stopped by MoltenTerm")
	}
}

func TestMacOSHasNoWayToStopACommandWithItsHolder(t *testing.T) {
	t.Parallel()
	cmd := exec.Command("x")
	if (darwinPlatform{}).stopWithHolder(cmd) || cmd.SysProcAttr != nil {
		t.Errorf("nothing is arranged: %+v", cmd.SysProcAttr)
	}
}
