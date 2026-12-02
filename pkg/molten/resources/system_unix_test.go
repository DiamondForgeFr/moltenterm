// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package resources

import (
	"bufio"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2767 on macOS and Linux: real processes. A wrapper is the test binary started again as a helper (helper_test.go), so
// that what it does to its own priority and to the signals it gets is its own, never the test process's. Every wait is a
// read that returns when the helper speaks or dies, or a poll of what the system says, bounded by a deadline that only a
// failing run reaches.

// realWrapper is a running wrapper and the command it started.
type realWrapper struct {
	cmd        *exec.Cmd
	pid        int32
	start      int64
	child      int32
	childStart int64
}

// startWrapper starts a wrapper around the helper command child, with the given width, and returns once the command has
// started. The cleanup stops what is left and waits for it, before the temporary folders go.
func startWrapper(t *testing.T, child string, threads int) *realWrapper {
	t.Helper()
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(envWithout(os.Environ(), EnvGoMaxProcs, EnvVitestMaxWorkers, SlotEnvVar),
		helperEnv+"=wrapper", helperChildEnv+"="+child, helperThreadsEnv+"="+strconv.Itoa(threads))
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	w := &realWrapper{cmd: cmd, pid: int32(cmd.Process.Pid)}
	t.Cleanup(func() {
		// Only the process the wrapper started: a pid that is another process by now is none of the test's.
		if table, err := proctree.Read(); err == nil && w.child > 0 && table.Same(w.child, w.childStart) {
			_ = syscall.Kill(int(w.child), syscall.SIGKILL)
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	line := make(chan string, 1)
	go func() {
		text, _ := bufio.NewReader(out).ReadString('\n')
		line <- text
	}()
	said := settled(t, line)
	pid, ok := strings.CutPrefix(strings.TrimSpace(said), "child ")
	n, err := strconv.Atoi(pid)
	if !ok || err != nil {
		t.Fatalf("the wrapper says the pid of its command: %q", said)
	}
	w.child = int32(n)
	table, err := proctree.Read()
	if err != nil {
		t.Fatal(err)
	}
	if p := table.Get(w.pid); p != nil {
		w.start = p.StartMs
	}
	if p := table.Get(w.child); p != nil {
		w.childStart = p.StartMs
	}
	return w
}

func envWithout(env []string, names ...string) []string {
	var rtn []string
next:
	for _, entry := range env {
		for _, name := range names {
			if strings.HasPrefix(entry, name+"=") {
				continue next
			}
		}
		rtn = append(rtn, entry)
	}
	return rtn
}

// kill stops the wrapper the way a crash does, and reaps it.
func (w *realWrapper) kill(t *testing.T) {
	t.Helper()
	if err := w.cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = w.cmd.Wait()
}

// childRuns tells whether the wrapper's command still runs: a zombie waiting for its parent does not.
func (w *realWrapper) childRuns(t *testing.T) bool {
	t.Helper()
	table, err := proctree.Read()
	if err != nil {
		t.Fatal(err)
	}
	return table.Same(w.child, w.childStart)
}

// niceOf is a process's nice value, as ps says it.
func niceOf(t *testing.T, pid int32) int {
	t.Helper()
	out, err := exec.Command("ps", "-o", "nice=", "-p", strconv.Itoa(int(pid))).Output()
	if err != nil {
		t.Fatalf("ps: %v", err)
	}
	nice, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil {
		t.Fatalf("the nice value of %d: %q", pid, out)
	}
	return nice
}

// freed polls a sweep of the broker until no place is held, bounded by the deadline.
func freed(t *testing.T, b *Broker) {
	t.Helper()
	done := make(chan struct{})
	stop := make(chan struct{})
	t.Cleanup(func() { close(stop) })
	go func() {
		defer close(done)
		for {
			b.Sweep()
			if len(b.Heavy().Holders) == 0 {
				return
			}
			select {
			case <-stop:
				return
			case <-time.After(10 * time.Millisecond):
			}
		}
	}()
	settled(t, done)
}

func TestARealCommandKeepsItsPlaceUntilItsWrapperEnds(t *testing.T) {
	t.Parallel()
	w := startWrapper(t, "sleep", 3)
	b := MakeBroker(BrokerConfig{Liveness: unixLiveness})
	st := b.Enter(SlotRequest{Holder: Holder{Pid: w.pid, PidStartMs: w.start, Agent: "Hilda", Kind: "tests"}})
	if st.State != SlotGranted {
		t.Fatalf("the wrapper holds a place: %+v", st)
	}
	b.Sweep()
	if work := b.Heavy(); len(work.Holders) != 1 {
		t.Fatalf("a wrapper that runs keeps it: %+v", work)
	}

	own := niceOf(t, int32(os.Getpid()))
	child := niceOf(t, w.child)
	if own < SlotNice && child <= own {
		t.Errorf("the command runs politer than the test: nice %d, the test's %d", child, own)
	}
	if child < own {
		t.Errorf("never less polite than its starter: nice %d, the test's %d", child, own)
	}

	w.kill(t)
	freed(t, b)
	if got := b.Status(st.Id); got.State != SlotGone {
		t.Errorf("the place of a wrapper that died is free: %+v", got)
	}
}

func TestARealWrapperNarrowsItsCommandAndPassesItsExitCode(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "env.txt")
	w := startWrapper(t, "env:"+file, 3)
	err := w.cmd.Wait()
	if err != nil {
		t.Fatalf("the command ended well, so does the wrapper: %v", err)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := strings.TrimSpace(string(data)), "GOMAXPROCS=3\nVITEST_MAX_WORKERS=3\nMOLTEN_SLOT=s1-helper"; got != want {
		t.Errorf("the command was told its width and its place:\n%s\nwant\n%s", got, want)
	}

	failing := startWrapper(t, "exit:7", 3)
	if err := failing.cmd.Wait(); err == nil || failing.cmd.ProcessState.ExitCode() != 7 {
		t.Errorf("the command's own exit code is the wrapper's: %v", err)
	}
}

// The priority of a process that is politer than a slot asks for already is not raised to it, which a process allowed to
// (root) would otherwise do.
func TestLoweringThePriorityNeverRaisesIt(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		current int
		err     error
		wantSet bool
	}{
		{"normal", 0, nil, true},
		{"a little polite", 5, nil, true},
		{"as polite as asked", SlotNice, nil, false},
		{"politer than asked", 19, nil, false},
		{"above normal", -5, nil, true},
		{"unreadable: try", 0, errors.New("no"), true},
	} {
		var set []int
		err := lowerNice(func() (int, error) { return tc.current, tc.err }, func(nice int) error {
			set = append(set, nice)
			return nil
		})
		if err != nil || (len(set) == 1) != tc.wantSet || (tc.wantSet && set[0] != SlotNice) {
			t.Errorf("%s: set %v, error %v", tc.name, set, err)
		}
	}
	err := lowerNice(func() (int, error) { return 0, nil }, func(int) error { return syscall.EPERM })
	if !errors.Is(err, ErrNoPriority) {
		t.Errorf("a refused change is told as such: %v", err)
	}
}

func TestTheNiceOfAThreadIsReadAsANiceValue(t *testing.T) {
	t.Parallel()
	nice, err := currentNice()
	if err != nil {
		t.Fatal(err)
	}
	if want := niceOf(t, int32(os.Getpid())); nice != want {
		t.Errorf("what the kernel gives is turned into the nice value ps shows: %d, ps says %d", nice, want)
	}
}

func TestOnlyATerminalOfTheWrappersGroupGotAnInterrupt(t *testing.T) {
	t.Parallel()
	null, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer null.Close()
	if ForegroundGroupIsOurs(null.Fd()) {
		t.Error("a redirected input is no terminal: nothing reached the command with the wrapper")
	}
	if ForegroundGroupIsOurs(^uintptr(0)) {
		t.Error("no such descriptor")
	}
}

// The wrapper ends the way its command did: a shell's loop reads a command that an interrupt ended as a reason to stop.
func TestAWrapperEndsByTheSignalItRaisesAgain(t *testing.T) {
	t.Parallel()
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), helperEnv+"=reraise")
	err := cmd.Run()
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		t.Fatalf("it ended with a signal, not by itself: %v", err)
	}
	status, ok := exitErr.Sys().(syscall.WaitStatus)
	if !ok || !status.Signaled() || status.Signal() != syscall.SIGTERM {
		t.Errorf("ended by the signal, not by an exit code that looks like it: %v", exitErr)
	}
}

func TestASignalSentToTheWrapperReachesItsCommand(t *testing.T) {
	t.Parallel()
	w := startWrapper(t, "sleep", 3)
	if err := w.cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	_ = w.cmd.Wait()
	if code := w.cmd.ProcessState.ExitCode(); code != 128+int(syscall.SIGTERM) {
		t.Errorf("the command ended by the signal it was passed, and the wrapper says so as a shell does: %d", code)
	}
	if w.childRuns(t) {
		t.Error("the command ended")
	}
}
