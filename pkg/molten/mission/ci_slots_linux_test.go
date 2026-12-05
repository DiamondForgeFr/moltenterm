// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package mission

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2768 on Linux: a job stops with the process that holds its place. The process is this test binary started again as a
// stand-in for wavesrv (ci_slots_helper_test.go); the test kills it the way a crash does and reads the process table until
// the job is gone. macOS has no parent-death signal: its jobs are found and freed by the broker's process sweep instead
// (pkg/molten/resources).

func TestALinuxJobStopsWithTheProcessThatHoldsItsPlace(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	pids := filepath.Join(dir, "job.pid")
	helper := exec.Command(os.Args[0])
	helper.Env = append(os.Environ(), ciHelperEnv+"=1", ciHelperDir+"="+dir, ciHelperPids+"="+pids)
	if err := helper.Start(); err != nil {
		t.Fatal(err)
	}
	pid := int32(readPid(t, pids))
	table, err := proctree.Read()
	if err != nil {
		t.Fatal(err)
	}
	var start int64
	if p := table.Get(pid); p != nil {
		start = p.StartMs
	}
	t.Cleanup(func() {
		// Only the job this test started: a pid that is another process by now is none of the test's.
		if table, err := proctree.Read(); err == nil && table.Same(pid, start) {
			_ = syscall.Kill(int(pid), syscall.SIGKILL)
		}
		_ = helper.Process.Kill()
		_ = helper.Wait()
	})
	if table, err := proctree.Read(); err != nil || !table.Same(pid, start) {
		t.Fatalf("the job runs while its holder does: %v", err)
	}

	if err := helper.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = helper.Wait()
	completionPoll(t, func() bool {
		table, err := proctree.Read()
		return err == nil && !table.Same(pid, start)
	})
}
