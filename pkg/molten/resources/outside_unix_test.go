// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2771 on macOS and Linux: a real heavy command, found in the real process table, with its arguments, its folder and its
// memory read from the system. The stand-in is the test binary under the name of a runner (a link called vitest, started
// with "run"): the system names the process after the link, as it does a real vitest. Every wait is a poll of what the
// system says, bounded by a deadline that only a failing run reaches.

const (
	outsideDeadline = time.Minute
	// standInAttempts: a stand-in that the system ended before it was looked at is started again this many times. One such
	// was seen on a loaded computer in 500 runs, gone from the process table with nobody having stopped it.
	standInAttempts = 5
)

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

// startOf is when a process started, 0 when it is not in the process table.
func startOf(t *testing.T, pid int32) int64 {
	t.Helper()
	table, err := proctree.Read()
	if err != nil {
		t.Fatal(err)
	}
	if p := table.Get(pid); p != nil {
		return p.StartMs
	}
	return 0
}

// stillRuns reports whether the process that started at startMs is still there.
func stillRuns(pid int32, startMs int64) bool {
	table, err := proctree.Read()
	return err != nil || table.Same(pid, startMs)
}

// freshLook is a look at the real process table that was made from a table that could be read.
func freshLook(t *testing.T, r *Reader, agents []AgentRun) outsideLook {
	t.Helper()
	deadline := time.Now().Add(outsideDeadline)
	for {
		if look := r.outsideRuns(agents, proctree.Read); !look.stale {
			return look
		}
		if time.Now().After(deadline) {
			t.Fatal("the process table could not be read")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// foundOutside polls a look until the row of the process that started at startMs, in the folder whose branch is branch, is
// listed, and returns it; false when the process went away before it was listed. When it is there and is not listed, the
// failure says what the system holds of it. The branch tells it from the other tests' stand-ins, which run under the same
// process and may have started in the same tick of the system's clock (10 ms on Linux).
func foundOutside(t *testing.T, r *Reader, agents []AgentRun, pid int32, startMs int64, branch string) (HeavyRun, bool) {
	t.Helper()
	deadline := time.Now().Add(outsideDeadline)
	for {
		look := freshLook(t, r, agents)
		for _, row := range look.rows {
			if row.Since == startMs && row.Branch == branch {
				return row, true
			}
		}
		if !stillRuns(pid, startMs) {
			return HeavyRun{}, false
		}
		if time.Now().After(deadline) {
			t.Fatalf("a heavy command that started at %d was not found outside the queue: %d rows %+v; %s", startMs, len(look.rows), look.rows, describeProcess(pid))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// lookFor starts a stand-in and looks for it, as many times as the system ends it before it was looked at.
func lookFor(t *testing.T, start func() (int32, int64), find func(pid int32, startMs int64) (HeavyRun, bool)) (int32, int64, HeavyRun) {
	t.Helper()
	for attempt := 0; attempt < standInAttempts; attempt++ {
		pid, startMs := start()
		if startMs == 0 {
			continue
		}
		if row, ok := find(pid, startMs); ok {
			return pid, startMs, row
		}
	}
	t.Fatalf("the stand-in was ended by the system %d times before it was looked at", standInAttempts)
	return 0, 0, HeavyRun{}
}

func describeProcess(pid int32) string {
	table, err := proctree.Read()
	if err != nil {
		return "the process table cannot be read: " + err.Error()
	}
	p := table.Get(pid)
	if p == nil {
		return "pid " + strconv.Itoa(int(pid)) + " is not in the process table"
	}
	args, ok := proctree.ReadArgs(pid, SlotEnvVar, BlockEnvVar)
	kind, heavy := "", false
	if ok {
		kind, heavy = jobline.HeavyProcess(args.Argv)
	}
	return fmt.Sprintf("the process: %+v; its arguments read %v: %q %v; heavy %v %q", *p, ok, args.Argv, args.Env, heavy, kind)
}

// realReader reads this computer. Each of the folders the test runs a stand-in in is a branch of its own, named after the
// test and the folder's place in the list, and every other folder has none: a row is the test's own when its branch says so.
func realReader(t *testing.T, folders ...string) (*Reader, func(folder string) string) {
	t.Helper()
	branchOf := func(folder string) string {
		for i, own := range folders {
			if sameFolder(folder, own) {
				return "feature/2771-" + strings.ToLower(t.Name()) + "-" + strconv.Itoa(i)
			}
		}
		return ""
	}
	r := makeReader(systemSources())
	r.UseOutside(OutsideConfig{
		Branch: branchOf,
		Ticket: func(cwd string, branch string) int {
			if strings.HasPrefix(branch, "feature/2771-") {
				return 2771
			}
			return 0
		},
		Workspace: func(blockId string) string { return "ws-of-" + blockId },
	})
	return r, branchOf
}

// startChild starts the stand-in as a child of the test, in workdir, and says its pid and when it started.
func startChild(t *testing.T, program string, workdir string, env []string, args ...string) (int32, int64) {
	t.Helper()
	var cmd *exec.Cmd
	for attempt := 0; ; attempt++ {
		cmd = exec.Command(program, args...)
		cmd.Dir = workdir
		cmd.Env = append(env, helperEnv+"=sleep")
		err := cmd.Start()
		if err == nil {
			break
		}
		// A copy of the binary that another test's fork inherited while it was written is busy for a moment, as the standard
		// library's own tests know.
		if !errors.Is(err, syscall.ETXTBSY) || attempt >= standInAttempts {
			t.Fatal(err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	pid := int32(cmd.Process.Pid)
	start := startOf(t, pid)
	stopAtEnd(t, pid, start, cmd)
	return pid, start
}

// A heavy command under the process of an agent, with no place above it, is found with the folder it runs in and what it
// takes.
func TestARealHeavyCommandUnderAnAgentIsFound(t *testing.T) {
	t.Parallel()
	program, workdir := standIn(t, "vitest")
	r, branchOf := realReader(t, workdir)
	self := int32(os.Getpid())
	agent := AgentRun{Pid: self, PidStartMs: startOf(t, self), Working: true, Name: "Hilda", BlockId: "block-1"}
	_, _, row := lookFor(t,
		func() (int32, int64) { return startChild(t, program, workdir, os.Environ(), "run", "frontend") },
		func(pid int32, start int64) (HeavyRun, bool) {
			return foundOutside(t, r, []AgentRun{agent}, pid, start, branchOf(workdir))
		})
	if row.Kind != "vitest" || row.Agent != "Hilda" || row.WorkspaceId != "ws-of-block-1" {
		t.Errorf("who and what: %+v", row)
	}
	if row.Ticket != 2771 {
		t.Errorf("the ticket the branch of the folder it runs in names: %+v", row)
	}
	if row.Mem <= 0 {
		t.Errorf("the memory of its tree: %+v", row)
	}
}

// What the test's own stand-in is under the test process is not outside once a place is held by it.
func TestARealHeavyCommandUnderAPlaceIsNotOutside(t *testing.T) {
	t.Parallel()
	program, workdir := standIn(t, "vitest")
	r, branchOf := realReader(t, workdir)
	self := int32(os.Getpid())
	agent := AgentRun{Pid: self, PidStartMs: startOf(t, self), Name: "Hilda", BlockId: "block-1"}
	lookFor(t,
		func() (int32, int64) { return startChild(t, program, workdir, os.Environ(), "run") },
		func(pid int32, start int64) (HeavyRun, bool) {
			return foundOutside(t, r, []AgentRun{agent}, pid, start, branchOf(workdir))
		})

	r.UseHolders(func() []HolderRef { return []HolderRef{{Id: "s1-real", Pid: self, PidStartMs: agent.PidStartMs}} })
	for _, row := range freshLook(t, r, []AgentRun{agent}).rows {
		if row.Branch == branchOf(workdir) {
			t.Errorf("the command runs under the process that holds a place: %+v", row)
		}
	}
}

// The command of a wrapper that was killed runs on, with no wrapper above it: on a system with no parent-death signal that
// is what it does. It is found by the variable that says it ran through a place, wherever it is in the table.
func TestARealCommandLeftBehindByItsWrapperIsFound(t *testing.T) {
	t.Parallel()
	program, workdir := standIn(t, "vitest")
	plainDir := t.TempDir()
	agents := []AgentRun{{Name: "Hilda", BlockId: "block-1"}}
	r, branchOf := realReader(t, workdir, plainDir)
	_, _, row := lookFor(t,
		func() (int32, int64) {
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
			return pid, start
		},
		func(pid int32, start int64) (HeavyRun, bool) {
			return foundOutside(t, r, agents, pid, start, branchOf(workdir))
		})
	if row.Kind != "vitest" || row.Agent != "Hilda" || row.WorkspaceId != "ws-of-block-1" {
		t.Errorf("named by the terminal it ran in: %+v", row)
	}

	// The same command, with no variable that says it had a place, is the developer's own.
	plainPid, plainStart := startChild(t, program, plainDir, envWithout(os.Environ(), SlotEnvVar), "run")
	if plainStart == 0 {
		t.Skip("the stand-in was ended by the system before it was looked at")
	}
	for _, row := range freshLook(t, r, agents).rows {
		if row.Branch == branchOf(plainDir) && stillRuns(plainPid, plainStart) {
			t.Errorf("a command that never had a place, under nobody's agent, is not listed: %+v", row)
		}
	}
}

func sameFolder(a string, b string) bool {
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && ra == rb
}
