// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package mission

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2768 on macOS and Linux: real jobs. The priority read back is the system's own (`ps`), and a process that stops is read
// from the process table, never from a clock.

func niceOfProcess(t *testing.T, pid int) int {
	t.Helper()
	out, err := exec.Command("ps", "-o", "nice=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		t.Fatalf("ps: %v", err)
	}
	nice, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil {
		t.Fatalf("the nice value of %d: %q", pid, out)
	}
	return nice
}

func readPid(t *testing.T, file string) int {
	t.Helper()
	var pid int
	completionPoll(t, func() bool {
		data, err := os.ReadFile(file)
		if err != nil {
			return false
		}
		n, err := strconv.Atoi(strings.TrimSpace(string(data)))
		pid = n
		return err == nil && n > 0
	})
	return pid
}

func TestARealJobRunsPoliterThanTheDevelopersOwnApps(t *testing.T) {
	t.Parallel()
	gates := t.TempDir()
	command := fmt.Sprintf("echo $$ > '%s/a.pid'; touch '%s/a.ready'; while ! test -f '%s/a.go'; do sleep 0.02; done", gates, gates, gates)
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"a","run":`+jsonString(command)+`}]}`)
	_, places := placesOf(1, 3)
	c.UseSlots(places)
	own := niceOfProcess(t, os.Getpid())
	res := startAs(t, c, CiRunRequest{Dir: dir})
	defer letGo(t, gates, "a")
	pid := readPid(t, filepath.Join(gates, "a.pid"))

	got := niceOfProcess(t, pid)
	if own < resources.SlotNice {
		// The job starts at that priority (#2821): its shell wrote its pid, so it already ran politer. Lowering it only once
		// it ran raced with its start, and the macOS runners saw it keep the test's priority.
		if got != resources.SlotNice {
			t.Errorf("a job runs at the slot priority from its start: nice %d, want %d (the test's %d)", got, resources.SlotNice, own)
		}
	} else if got < own {
		// The slots run this test at that priority themselves: a job is never made less polite than the process that starts it.
		t.Errorf("a job is never less polite than the one that starts it: nice %d, the test's %d", got, own)
	}
	letGo(t, gates, "a")
	if rec := waitCi(t, c, dir, res.Run.Id); rec.Status != CiStateSuccess {
		t.Fatalf("the run: %+v", rec)
	}
}
