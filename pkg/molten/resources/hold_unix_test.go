// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"os/exec"
	"syscall"
	"testing"
)

// #2768 on macOS and Linux: the place of a job that wavesrv started itself ends with the job, which the process table says
// (macOS has no parent-death signal, so the sweep is what frees a place whose holder forgot to give it back).

func TestARealJobThatEndedFreesItsPlaceEvenIfNobodyGaveItBack(t *testing.T) {
	t.Parallel()
	b := MakeBroker(BrokerConfig{Liveness: unixLiveness})
	held, err := Take(t.Context(), b, SlotRequest{Holder: Holder{Kind: "moltenci"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Release()

	cmd := exec.Command("/bin/sh", "-c", "exec sleep 600")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		_ = cmd.Wait()
	})
	held.AttachProcess(int32(cmd.Process.Pid))
	b.Sweep()
	if work := b.Heavy(); len(work.Holders) != 1 {
		t.Fatalf("a job that runs keeps its place: %+v", work)
	}

	_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	_ = cmd.Wait()
	freed(t, b)
}
