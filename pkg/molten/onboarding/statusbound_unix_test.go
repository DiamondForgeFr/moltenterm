// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !windows

package onboarding

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
)

// FR-BOSS-018, review of #3109 (proof 3): a message of Brokk waits for the status runs, so each one ends with its context and
// leaves nothing behind, whatever the developer's startup files or the status command keep running. What these tests start
// only ends when it is killed (sleep 1000): no test reads the clock, a run that waits for it hangs until the deadline that
// bounds a failing run, and what is left running is checked gone.

// failingRunDeadline only bounds a run that does not end: it is far longer than any run that does.
const failingRunDeadline = time.Minute

func waitForFile(path string) bool {
	deadline := time.Now().Add(failingRunDeadline)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(path); err == nil {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return false
}

func pidInFile(t *testing.T, path string) int {
	t.Helper()
	if !waitForFile(path) {
		t.Fatalf("%s was never written", filepath.Base(path))
	}
	// The pid is written before the file is complete only when the shell is slow: read until it parses.
	deadline := time.Now().Add(failingRunDeadline)
	for time.Now().Before(deadline) {
		raw, _ := os.ReadFile(path)
		if pid, err := strconv.Atoi(strings.TrimSpace(string(raw))); err == nil {
			t.Cleanup(func() { syscall.Kill(pid, syscall.SIGKILL) })
			return pid
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("%s holds no pid", filepath.Base(path))
	return 0
}

// goneProcess polls until the process is not there any more (a zombie that nobody reaped yet is gone for this).
func goneProcess(pid int) bool {
	deadline := time.Now().Add(failingRunDeadline)
	for time.Now().Before(deadline) {
		out, _ := exec.Command("ps", "-o", "stat=", "-p", strconv.Itoa(pid)).Output()
		state := strings.TrimSpace(string(out))
		if state == "" || strings.HasPrefix(state, "Z") {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return false
}

// verdictWithin runs a status run that must end, and fails the test when it does not.
func verdictWithin(t *testing.T, run func() string) string {
	t.Helper()
	done := make(chan string, 1)
	go func() { done <- run() }()
	select {
	case got := <-done:
		return got
	case <-time.After(failingRunDeadline):
		t.Fatal("the status run did not end: it waits for what its command left running")
		return ""
	}
}

func shellRun(ctx context.Context) func() string {
	return func() string {
		return StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{})
	}
}

func plainRun(ctx context.Context) func() string {
	return func() string {
		return StatusVerdict(ctx, "claude-code", "", agentaccounts.EnvChange{})
	}
}

// A job a startup file left, or a child the status command left, holds the output after the command has ended: the run is
// over once the command is, with the verdict of the command, and the job is ended with it.
func TestStatusRunsEndWhenWhatTheyStartedHoldsTheOutput(t *testing.T) {
	left := "sleep 1000 &\necho $! > \"$HOME/job.pid\"\n"
	cases := []struct {
		name    string
		run     func(ctx context.Context) func() string
		startup string
		status  string
		want    string
	}{
		{"the shell run, a job of a startup file, signed out", shellRun, left, "echo '{\"loggedIn\":false}'\nexit 1\n", SignInVerdictSignedOut},
		{"the shell run, a job of a startup file, signed in", shellRun, left, "echo '{\"loggedIn\":true}'\n", SignInVerdictSignedIn},
		{"the shell run, a child of the status command, signed out", shellRun, "# nothing\n", left + "echo '{\"loggedIn\":false}'\nexit 1\n", SignInVerdictSignedOut},
		{"the plain run, a child of the status command, signed out", plainRun, "# nothing\n", left + "echo '{\"loggedIn\":false}'\nexit 1\n", SignInVerdictSignedOut},
		{"the plain run, a child of the status command, signed in", plainRun, "# nothing\n", left + "echo '{\"loggedIn\":true}'\n", SignInVerdictSignedIn},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rig := makeShellRig(t, "zsh", tc.startup)
			rig.status(t, "claude-code", tc.status)
			got := verdictWithin(t, tc.run(context.Background()))
			if got != tc.want {
				t.Errorf("verdict %q, want %q: the command ended and its verdict stands, whatever holds its output", got, tc.want)
			}
			if pid := pidInFile(t, filepath.Join(rig.home, "job.pid")); !goneProcess(pid) {
				t.Errorf("process %d, left by the run, is still there", pid)
			}
		})
	}
}

// The end of the context ends the run and everything it started, the status command's children included.
func TestStatusRunsEndWithTheirContextAndTheirChildren(t *testing.T) {
	stuck := "sleep 1000 &\necho $! > \"$HOME/child.pid\"\necho $$ > \"$HOME/status.pid\"\n: > \"$HOME/started\"\nwait\n"
	for _, tc := range []struct {
		name string
		run  func(ctx context.Context) func() string
	}{
		{"the shell run", shellRun},
		{"the plain run", plainRun},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rig := makeShellRig(t, "zsh", "# nothing\n")
			rig.status(t, "claude-code", stuck)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			// The status command runs until it is killed; the context ends once it has started.
			go func() {
				if waitForFile(filepath.Join(rig.home, "started")) {
					cancel()
				}
			}()
			if got := verdictWithin(t, tc.run(ctx)); got != "" {
				t.Errorf("verdict %q: a run its context ended says nothing", got)
			}
			for _, name := range []string{"status.pid", "child.pid"} {
				if pid := pidInFile(t, filepath.Join(rig.home, name)); !goneProcess(pid) {
					t.Errorf("%s: process %d outlived the run", name, pid)
				}
			}
		})
	}
}

// A startup file that makes the account's variable read-only ends the run before its marker and its command: the status is
// never asked about another account than the one named, and nothing is said.
func TestStatusInShellNeverAnswersForAnotherAccountThanTheOneNamed(t *testing.T) {
	rig := makeShellRig(t, "zsh", "readonly CLAUDE_CONFIG_DIR=/the/dotfile/folder\n")
	rig.status(t, "claude-code", ": > \"$HOME/ran\"\necho '{\"loggedIn\":false}'\nexit 1\n")
	got := verdictWithin(t, func() string {
		return StatusVerdictInShell(context.Background(), "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{Set: map[string]string{"CLAUDE_CONFIG_DIR": "/the/pro/folder"}})
	})
	if got != "" {
		t.Errorf("verdict %q: the variable could not be put back, the run says nothing", got)
	}
	if _, err := os.Stat(filepath.Join(rig.home, "ran")); err == nil {
		t.Errorf("the status command ran on the startup file's folder, which is not the account's")
	}
}
