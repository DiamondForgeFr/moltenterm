// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"bufio"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2771 on macOS and Linux: a real heavy command, found in the real process table, with its arguments, its folder and its
// memory read from the system. The stand-in is the test binary under the name of a runner (a link called vitest, started
// with "run"): the system names the process after the link, as it does a real vitest. Every wait is a poll of what the
// system says, bounded by a deadline that only a failing run reaches.

const outsideDeadline = time.Minute

// standIn is a link to the test binary called name, in a folder of its own, and the folder a command started from it runs in.
func standIn(t *testing.T, name string) (program string, workdir string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	program = filepath.Join(t.TempDir(), name)
	if err := os.Link(self, program); err != nil {
		if err := copyExecutable(self, program); err != nil {
			t.Fatal(err)
		}
	}
	return program, t.TempDir()
}

func copyExecutable(from string, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// stopAtEnd kills the process, if it is still the one that started at startMs, and reaps it when it is the test's own child.
func stopAtEnd(t *testing.T, pid int32, startMs int64, child *exec.Cmd) {
	t.Helper()
	t.Cleanup(func() {
		if table, err := proctree.Read(); err == nil && table.Same(pid, startMs) {
			_ = syscall.Kill(int(pid), syscall.SIGKILL)
		}
		if child != nil {
			_ = child.Wait()
		}
	})
}

func startOf(t *testing.T, pid int32) int64 {
	t.Helper()
	table, err := proctree.Read()
	if err != nil {
		t.Fatal(err)
	}
	p := table.Get(pid)
	if p == nil {
		t.Fatalf("pid %d is not in the process table", pid)
	}
	return p.StartMs
}

// foundOutside polls a look until a row that started at startMs is listed, and returns it.
func foundOutside(t *testing.T, r *Reader, runs []AgentRun, startMs int64) HeavyRun {
	t.Helper()
	deadline := time.Now().Add(outsideDeadline)
	for {
		look := r.outsideRuns(runs, proctree.Read)
		for _, row := range look.rows {
			if row.Since == startMs {
				return row
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("a heavy command that started at %d was not found outside the queue: %d rows %+v", startMs, len(look.rows), look.rows)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// realReader reads this computer, and says which folders it was asked the branch of: the other tests of the package run
// their own stand-ins under the same process, so what was asked is a list.
func realReader(t *testing.T) (*Reader, func(folder string) bool) {
	t.Helper()
	r := makeReader(systemSources())
	var lock sync.Mutex
	var asked []string
	r.UseOutside(OutsideConfig{
		Branch: func(cwd string) string {
			lock.Lock()
			defer lock.Unlock()
			asked = append(asked, cwd)
			return "feature/2771-outside"
		},
		Ticket: func(cwd string, branch string) int {
			n, _ := strconv.Atoi(strings.TrimPrefix(strings.SplitN(branch, "-", 2)[0], "feature/"))
			return n
		},
		Workspace: func(blockId string) string { return "ws-of-" + blockId },
	})
	return r, func(folder string) bool {
		lock.Lock()
		defer lock.Unlock()
		for _, cwd := range asked {
			if sameFolder(cwd, folder) {
				return true
			}
		}
		return false
	}
}

// A heavy command under the process of an agent, with no place above it, is found with the folder it runs in and what it
// takes.
func TestARealHeavyCommandUnderAnAgentIsFound(t *testing.T) {
	t.Parallel()
	program, workdir := standIn(t, "vitest")
	cmd := exec.Command(program, "run", "frontend")
	cmd.Dir = workdir
	cmd.Env = append(os.Environ(), helperEnv+"=sleep")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	pid := int32(cmd.Process.Pid)
	start := startOf(t, pid)
	stopAtEnd(t, pid, start, cmd)

	r, askedBranchOf := realReader(t)
	agent := AgentRun{Pid: int32(os.Getpid()), PidStartMs: startOf(t, int32(os.Getpid())), Working: true, Name: "Hilda", BlockId: "block-1"}
	row := foundOutside(t, r, []AgentRun{agent}, start)
	if row.Kind != "vitest" || row.Agent != "Hilda" || row.WorkspaceId != "ws-of-block-1" {
		t.Errorf("who and what: %+v", row)
	}
	if row.Branch != "feature/2771-outside" || row.Ticket != 2771 {
		t.Errorf("the folder's branch and its ticket: %+v", row)
	}
	if !askedBranchOf(workdir) {
		t.Errorf("the branch was read of the folder the command runs in, %s", workdir)
	}
	if row.Mem <= 0 {
		t.Errorf("the memory of its tree: %+v", row)
	}
}

// What the test's own stand-in is under the test process is not outside once a place is held by it.
func TestARealHeavyCommandUnderAPlaceIsNotOutside(t *testing.T) {
	t.Parallel()
	program, workdir := standIn(t, "vitest")
	cmd := exec.Command(program, "run")
	cmd.Dir = workdir
	cmd.Env = append(os.Environ(), helperEnv+"=sleep")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	pid := int32(cmd.Process.Pid)
	start := startOf(t, pid)
	stopAtEnd(t, pid, start, cmd)

	r, _ := realReader(t)
	self := int32(os.Getpid())
	agent := AgentRun{Pid: self, PidStartMs: startOf(t, self), Name: "Hilda", BlockId: "block-1"}
	foundOutside(t, r, []AgentRun{agent}, start)

	r.UseHolders(func() []HolderRef { return []HolderRef{{Id: "s1-real", Pid: self, PidStartMs: agent.PidStartMs}} })
	for _, row := range r.outsideRuns([]AgentRun{agent}, proctree.Read).rows {
		if row.Since == start {
			t.Errorf("the command runs under the process that holds a place: %+v", row)
		}
	}
}

// The command of a wrapper that was killed runs on, with no wrapper above it: on a system with no parent-death signal that
// is what it does. It is found by the variable that says it ran through a place, wherever it is in the table.
func TestARealCommandLeftBehindByItsWrapperIsFound(t *testing.T) {
	t.Parallel()
	program, workdir := standIn(t, "vitest")
	// The shell starts the command in the background, says its pid and ends: the command is left with no parent of its own.
	sh := exec.Command("sh", "-c", `"$0" run >/dev/null 2>&1 </dev/null & echo $!`, program)
	sh.Dir = workdir
	sh.Env = append(os.Environ(), helperEnv+"=sleep", SlotEnvVar+"=s7-killed", BlockEnvVar+"=block-1")
	out, err := sh.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := sh.Start(); err != nil {
		t.Fatal(err)
	}
	said, _ := bufio.NewReader(out).ReadString('\n')
	_ = sh.Wait()
	n, err := strconv.Atoi(strings.TrimSpace(said))
	if err != nil {
		t.Fatalf("the shell says the pid of what it started: %q", said)
	}
	pid := int32(n)
	start := startOf(t, pid)
	stopAtEnd(t, pid, start, nil)

	r, _ := realReader(t)
	row := foundOutside(t, r, []AgentRun{{Name: "Hilda", BlockId: "block-1"}}, start)
	if row.Kind != "vitest" || row.Agent != "Hilda" || row.WorkspaceId != "ws-of-block-1" {
		t.Errorf("named by the terminal it ran in: %+v", row)
	}

	// The same command, with no variable that says it had a place, is the developer's own.
	plain := exec.Command(program, "run")
	plain.Dir = workdir
	plain.Env = append(envWithout(os.Environ(), SlotEnvVar), helperEnv+"=sleep")
	if err := plain.Start(); err != nil {
		t.Fatal(err)
	}
	plainPid := int32(plain.Process.Pid)
	plainStart := startOf(t, plainPid)
	stopAtEnd(t, plainPid, plainStart, plain)
	for _, row := range r.outsideRuns([]AgentRun{{Name: "Hilda", BlockId: "block-1"}}, proctree.Read).rows {
		if row.Since == plainStart {
			t.Errorf("a command that never had a place, under nobody's agent, is not listed: %+v", row)
		}
	}
}

func sameFolder(a string, b string) bool {
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && ra == rb
}
