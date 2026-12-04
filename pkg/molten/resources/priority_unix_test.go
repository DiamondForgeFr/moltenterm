// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

// #2768 on macOS and Linux: a real command that wavesrv starts in a session of its own is made politer, group and all, by
// the platform. The nice value read back is the system's own (`ps`).

func TestACommandInASessionOfItsOwnIsLoweredWithItsGroup(t *testing.T) {
	t.Parallel()
	cmd := exec.Command("/bin/sh", "-c", "sleep 600 & wait")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		_ = cmd.Wait()
	})
	pid := int32(cmd.Process.Pid)
	before := niceOf(t, pid)
	own := niceOf(t, int32(os.Getpid()))

	err := LowerPriorityOf(pid)
	got := niceOf(t, pid)
	if before < SlotNice {
		if err != nil || got != SlotNice {
			t.Errorf("a command of this process is made politer: nice %d, want %d (%v)", got, SlotNice, err)
		}
	} else if got < SlotNice || (err != nil && got != before) {
		// The slots run the tests themselves at this priority: a command already as polite is never made less so.
		t.Errorf("a command that is polite already stays so: nice %d, was %d (%v)", got, before, err)
	}
	if after := niceOf(t, int32(os.Getpid())); after != own {
		t.Errorf("and nothing else is: the test's own nice went from %d to %d", own, after)
	}
}

// #2821: a command made polite before it starts runs at SlotNice from its first instruction, with no renice racing its start.
func TestACommandStartedPolitelyRunsAtTheSlotPriorityFromItsStart(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "nice")
	cmd := exec.Command("/bin/sh", "-c", "ps -o nice= -p $$ > \"$0\"", file)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	own := niceOf(t, int32(os.Getpid()))
	polite := StartPolitely(cmd)
	if err := cmd.Run(); err != nil {
		t.Fatalf("the command: %v", err)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	got, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil {
		t.Fatalf("the nice value read: %q", data)
	}
	if own < SlotNice {
		if !polite || got != SlotNice {
			t.Errorf("a command starts at the slot priority: nice %d, want %d (polite %v)", got, SlotNice, polite)
		}
	} else if polite || got != own {
		// The slots run the tests themselves at this priority: the command is left as it is, never made less polite.
		t.Errorf("a command of a process polite already is left as it is: nice %d, the test's %d (polite %v)", got, own, polite)
	}
}

func TestNoProcessGroupOfWavesrvsOwnIsEverLowered(t *testing.T) {
	t.Parallel()
	own := niceOf(t, int32(os.Getpid()))
	for _, pgid := range []int32{0, 1, -1} {
		if err := LowerPriorityOf(pgid); !errors.Is(err, ErrNoPriority) {
			t.Errorf("group %d is not a command's: %v", pgid, err)
		}
	}
	if got := niceOf(t, int32(os.Getpid())); got != own {
		t.Errorf("the caller's own priority stayed: %d, was %d", got, own)
	}
}
