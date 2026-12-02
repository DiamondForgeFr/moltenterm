// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
)

// #2767: what a wrapper does around a heavy command, against a Procs the test gives. It records what happened and in which
// order, and the command ends when the test says so: nothing waits on a clock.

type fakeProcs struct {
	lock      sync.Mutex
	events    []string
	lowerErr  error
	startErr  error
	cmd       *exec.Cmd
	process   *fakeProcess
	startedCh chan struct{}
}

type fakeProcess struct {
	exit     chan int
	signaled chan os.Signal
	// endedBy is the signal that ended the command, set before the exit code is fed.
	endedBy os.Signal
}

func (p *fakeProcess) Signaled() os.Signal { return p.endedBy }

func makeFakeProcs() *fakeProcs {
	return &fakeProcs{startedCh: make(chan struct{}), process: &fakeProcess{exit: make(chan int, 1), signaled: make(chan os.Signal, 8)}}
}

func (p *fakeProcs) note(event string) {
	p.lock.Lock()
	defer p.lock.Unlock()
	p.events = append(p.events, event)
}

func (p *fakeProcs) seen() []string {
	p.lock.Lock()
	defer p.lock.Unlock()
	return slices.Clone(p.events)
}

func (p *fakeProcs) LowerPriority() error {
	p.note("lower")
	return p.lowerErr
}

func (p *fakeProcs) Start(cmd *exec.Cmd) (Process, error) {
	p.note("start")
	if p.startErr != nil {
		return nil, p.startErr
	}
	p.lock.Lock()
	p.cmd = cmd
	p.lock.Unlock()
	close(p.startedCh)
	return p.process, nil
}

func (p *fakeProcess) Wait() (int, error) { return <-p.exit, nil }

func (p *fakeProcess) Signal(sig os.Signal) error {
	p.signaled <- sig
	return nil
}

// run starts Run in a goroutine and returns where its result arrives and the channel its signals go through.
func run(procs Procs, spec RunSpec) (<-chan RunResult, chan os.Signal) {
	signals := make(chan os.Signal)
	out := make(chan RunResult, 1)
	go func() { out <- Run(procs, spec, signals) }()
	return out, signals
}

func envOf(cmd *exec.Cmd) map[string]string {
	env := map[string]string{}
	for _, entry := range cmd.Env {
		if name, value, ok := strings.Cut(entry, "="); ok {
			env[name] = value
		}
	}
	return env
}

func TestACommandIsNarrowedAndNamesItsPlace(t *testing.T) {
	t.Parallel()
	procs := makeFakeProcs()
	out, _ := run(procs, RunSpec{
		Argv: []string{"go", "test", "./..."}, Dir: "/work", Env: []string{"PATH=/bin", "HOME=/home/dev"},
		SlotId: "s7-abc", Threads: 3, LowerPriority: true,
	})
	settled(t, procs.startedCh2())
	env := envOf(procs.cmd)
	if env["GOMAXPROCS"] != "3" || env["VITEST_MAX_WORKERS"] != "3" || env[SlotEnvVar] != "s7-abc" || env["PATH"] != "/bin" || env["HOME"] != "/home/dev" {
		t.Errorf("the width and the place are set on the command, the rest of the environment is kept: %v", procs.cmd.Env)
	}
	if procs.cmd.Dir != "/work" || strings.Join(procs.cmd.Args, " ") != "go test ./..." {
		t.Errorf("the command is run as given, without a shell: %v in %q", procs.cmd.Args, procs.cmd.Dir)
	}
	procs.process.exit <- 0
	if res := settled(t, out); res.Code != 0 || res.Err != nil {
		t.Errorf("it ended well: %+v", res)
	}
}

func (p *fakeProcs) startedCh2() <-chan struct{} { return p.startedCh }

func TestWideLeavesTheWidthAloneButNamesThePlace(t *testing.T) {
	t.Parallel()
	procs := makeFakeProcs()
	out, _ := run(procs, RunSpec{Argv: []string{"npx", "vitest", "run"}, Env: []string{"PATH=/bin", "GOMAXPROCS=6"}, SlotId: "s1-x", Threads: 0, LowerPriority: true})
	settled(t, procs.startedCh2())
	env := envOf(procs.cmd)
	if _, ok := env["VITEST_MAX_WORKERS"]; ok || env["GOMAXPROCS"] != "6" || env[SlotEnvVar] != "s1-x" {
		t.Errorf("--wide sets no width and keeps the caller's: %v", procs.cmd.Env)
	}
	procs.process.exit <- 0
	settled(t, out)
	if events := procs.seen(); !slices.Equal(events, []string{"lower", "start"}) {
		t.Errorf("--wide keeps the priority: %v", events)
	}
}

func TestAWidthTheCallerSetIsNeverMadeWider(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		env  []string
		want map[string]string
	}{
		{"narrower stays", []string{"GOMAXPROCS=2"}, map[string]string{"GOMAXPROCS": "2", "VITEST_MAX_WORKERS": "3"}},
		{"as wide stays", []string{"GOMAXPROCS=3", "VITEST_MAX_WORKERS=3"}, map[string]string{"GOMAXPROCS": "3", "VITEST_MAX_WORKERS": "3"}},
		{"wider is narrowed", []string{"GOMAXPROCS=16", "VITEST_MAX_WORKERS=9"}, map[string]string{"GOMAXPROCS": "3", "VITEST_MAX_WORKERS": "3"}},
		{"not a number is replaced", []string{"GOMAXPROCS=all"}, map[string]string{"GOMAXPROCS": "3", "VITEST_MAX_WORKERS": "3"}},
		{"zero is replaced", []string{"GOMAXPROCS=0"}, map[string]string{"GOMAXPROCS": "3", "VITEST_MAX_WORKERS": "3"}},
	} {
		got := RunEnv(append([]string{"PATH=/bin"}, tc.env...), "s2-y", "", 3)
		cmd := &exec.Cmd{Env: got}
		env := envOf(cmd)
		for name, want := range tc.want {
			if env[name] != want {
				t.Errorf("%s: %s = %q, want %q (%v)", tc.name, name, env[name], want, got)
			}
		}
		count := 0
		for _, entry := range got {
			if strings.HasPrefix(entry, "GOMAXPROCS=") {
				count++
			}
		}
		if count != 1 {
			t.Errorf("%s: GOMAXPROCS is set once: %v", tc.name, got)
		}
	}
}

func TestAPlaceNamedByTheCallerIsReplaced(t *testing.T) {
	t.Parallel()
	got := RunEnv([]string{"PATH=/bin", SlotEnvVar + "=s1-old", SlotOwnerEnvVar + "=11:1"}, "s2-new", "22:2", 0)
	if !slices.Equal(got, []string{"PATH=/bin", SlotEnvVar + "=s2-new", SlotOwnerEnvVar + "=22:2"}) {
		t.Errorf("the command runs in the place it was given, held by the wrapper that runs it: %v", got)
	}
	if got := RunEnv([]string{"PATH=/bin", SlotEnvVar + "=s1-old", SlotOwnerEnvVar + "=11:1"}, "", "", 0); !slices.Equal(got, []string{"PATH=/bin"}) {
		t.Errorf("a run that holds no place names none, and no owner either: %v", got)
	}
	if got := RunEnv([]string{"PATH=/bin", SlotEnvVar + "=s1-old", SlotOwnerEnvVar + "=11:1"}, "s1-old", "", 0); !slices.Equal(got, []string{"PATH=/bin", SlotOwnerEnvVar + "=11:1", SlotEnvVar + "=s1-old"}) {
		t.Errorf("a run inside a place its caller holds keeps its owner: %v", got)
	}
}

func TestTheOwnerOfAPlaceSurvivesTheEnvironment(t *testing.T) {
	t.Parallel()
	value := FormatSlotOwner(4242, 1_700_000_000_123)
	if value != "4242:1700000000123" {
		t.Errorf("a pid, a colon, a start time in milliseconds: %q", value)
	}
	if pid, start := ParseSlotOwner(value); pid != 4242 || start != 1_700_000_000_123 {
		t.Errorf("it reads back: %d %d", pid, start)
	}
	for _, bad := range []string{"", "4242", ":5", "x:5", "4242:x", "0:5", "-3:5", "4242:-1", "4242:5:6"} {
		if pid, start := ParseSlotOwner(bad); pid != 0 || start != 0 {
			t.Errorf("%q names no owner: %d %d", bad, pid, start)
		}
	}
	if pid, start := ParseSlotOwner(" 7:0 "); pid != 7 || start != 0 {
		t.Errorf("a start time that is unknown is 0: %d %d", pid, start)
	}
}

func TestThePriorityIsLoweredBeforeTheCommandStarts(t *testing.T) {
	t.Parallel()
	procs := makeFakeProcs()
	out, _ := run(procs, RunSpec{Argv: []string{"go", "test"}, Env: nil, LowerPriority: true, Threads: 3, SlotId: "s1-a"})
	settled(t, procs.startedCh2())
	if events := procs.seen(); !slices.Equal(events, []string{"lower", "start"}) {
		t.Errorf("the command inherits the priority of the process that starts it: %v", events)
	}
	procs.process.exit <- 0
	if res := settled(t, out); !res.PriorityLowered || res.Priority != nil {
		t.Errorf("the run says so: %+v", res)
	}

	plain := makeFakeProcs()
	out, _ = run(plain, RunSpec{Argv: []string{"go", "test"}})
	settled(t, plain.startedCh2())
	plain.process.exit <- 0
	settled(t, out)
	if events := plain.seen(); !slices.Equal(events, []string{"start"}) {
		t.Errorf("a run that holds no place keeps its priority: %v", events)
	}
}

func TestACommandRunsEvenWhenThePriorityCannotBeLowered(t *testing.T) {
	t.Parallel()
	procs := makeFakeProcs()
	procs.lowerErr = ErrNoPriority
	out, _ := run(procs, RunSpec{Argv: []string{"go", "test"}, LowerPriority: true, Threads: 3, SlotId: "s1-a"})
	settled(t, procs.startedCh2())
	procs.process.exit <- 0
	res := settled(t, out)
	if res.PriorityLowered || !errors.Is(res.Priority, ErrNoPriority) || res.Code != 0 || res.Err != nil {
		t.Errorf("it is told, and the command ran: %+v", res)
	}
}

func TestTheCommandsExitCodePassesThrough(t *testing.T) {
	t.Parallel()
	for _, code := range []int{0, 1, 2, 130, 143} {
		procs := makeFakeProcs()
		out, _ := run(procs, RunSpec{Argv: []string{"go", "test"}})
		procs.process.exit <- code
		if res := settled(t, out); res.Code != code {
			t.Errorf("exit %d: %+v", code, res)
		}
	}
}

func TestACommandThatCannotStartExitsLikeAShell(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		err  error
		code int
	}{
		{fmt.Errorf("lookup: %w", exec.ErrNotFound), ExitNotFound},
		{fmt.Errorf("fork/exec: %w", os.ErrNotExist), ExitNotFound},
		{fmt.Errorf("fork/exec: %w", os.ErrPermission), ExitCannotRun},
		{errors.New("something else"), ExitCannotRun},
	} {
		procs := makeFakeProcs()
		procs.startErr = tc.err
		out, _ := run(procs, RunSpec{Argv: []string{"nothing"}})
		res := settled(t, out)
		if res.Code != tc.code || res.Err == nil || !strings.Contains(res.Err.Error(), "nothing") {
			t.Errorf("%v: %+v", tc.err, res)
		}
	}
	if res := Run(makeFakeProcs(), RunSpec{}, nil); res.Code != ExitCannotRun {
		t.Errorf("no command is no command: %+v", res)
	}
}

func TestSignalsReachTheCommandAndNeverStopIt(t *testing.T) {
	t.Parallel()
	procs := makeFakeProcs()
	out, signals := run(procs, RunSpec{Argv: []string{"go", "test"}})
	settled(t, procs.startedCh2())
	signals <- syscall.SIGTERM
	signals <- os.Interrupt
	if got := settled(t, procs.process.signaled); got != syscall.SIGTERM {
		t.Fatalf("SIGTERM is passed on: %v", got)
	}
	if got := settled(t, procs.process.signaled); got != os.Interrupt {
		t.Fatalf("so is an interrupt, from a script or a harness: %v", got)
	}
	select {
	case res := <-out:
		t.Fatalf("a signal never ends the run: only the command does: %+v", res)
	default:
	}
	procs.process.exit <- 143
	if res := settled(t, out); res.Code != 143 {
		t.Errorf("the command's own code: %+v", res)
	}
}

// An interrupt that the terminal drove into the wrapper's whole group reached the command already; one that came any other
// way (a `kill`, a harness, a job in the background, an input that is redirected) did not.
func TestAnInterruptIsPassedOnUnlessTheTerminalsGroupGotIt(t *testing.T) {
	t.Parallel()
	got := make(chan bool, 4)
	procs := makeFakeProcs()
	out, signals := run(procs, RunSpec{Argv: []string{"go", "test"}, GroupGotIt: func() bool { return <-got }})
	settled(t, procs.startedCh2())

	got <- true
	signals <- os.Interrupt
	signals <- syscall.SIGTERM
	if first := settled(t, procs.process.signaled); first != syscall.SIGTERM {
		t.Fatalf("the terminal's Ctrl+C reached the command with the wrapper's group; a terminate is the wrapper's alone: %v", first)
	}
	got <- false
	signals <- os.Interrupt
	if second := settled(t, procs.process.signaled); second != os.Interrupt {
		t.Fatalf("the job moved to the background: an interrupt sent to the wrapper alone is passed on: %v", second)
	}
	if len(procs.process.signaled) != 0 {
		t.Errorf("nothing else was passed on: %d", len(procs.process.signaled))
	}
	procs.process.exit <- 130
	settled(t, out)

	// Without a way to ask, as in a run with no terminal, the interrupt goes through.
	plain := makeFakeProcs()
	out, signals = run(plain, RunSpec{Argv: []string{"go", "test"}})
	settled(t, plain.startedCh2())
	signals <- os.Interrupt
	if only := settled(t, plain.process.signaled); only != os.Interrupt {
		t.Errorf("%v", only)
	}
	plain.process.exit <- 130
	settled(t, out)
}

func TestTheSignalThatEndedTheCommandIsInTheResult(t *testing.T) {
	t.Parallel()
	procs := makeFakeProcs()
	procs.process.endedBy = syscall.SIGINT
	out, _ := run(procs, RunSpec{Argv: []string{"go", "test"}})
	settled(t, procs.startedCh2())
	procs.process.exit <- 130
	if res := settled(t, out); res.Signal != syscall.SIGINT || res.Code != 130 {
		t.Errorf("a command that an interrupt ended says so: %+v", res)
	}
	ended := makeFakeProcs()
	out, _ = run(ended, RunSpec{Argv: []string{"go", "test"}})
	settled(t, ended.startedCh2())
	ended.process.exit <- 130
	if res := settled(t, out); res.Signal != nil {
		t.Errorf("one that exited with 130 by itself did not: %+v", res)
	}
}

// The fallback of a system nobody wrote a file for runs a real command, on every system: no priority change, nothing that
// stops the command with its wrapper.
func TestTheFallbackRunsACommandWithoutChangingAnything(t *testing.T) {
	t.Parallel()
	procs := systemProcs{p: unknownPlatform{}}
	if err := procs.LowerPriority(); !errors.Is(err, ErrNoPriority) {
		t.Errorf("the fallback lowers nothing: %v", err)
	}
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), helperEnv+"=exit:3")
	proc, err := procs.Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if cmd.SysProcAttr != nil {
		t.Errorf("nothing stops the command with its wrapper: %+v", cmd.SysProcAttr)
	}
	if code, err := proc.Wait(); code != 3 || err != nil {
		t.Errorf("a real command ran and its code passed: %d %v", code, err)
	}
	if (unknownPlatform{}).stopWithHolder(exec.Command("x")) {
		t.Error("it cannot")
	}
	if state := (unknownPlatform{}).liveness()(1, 0); state != ProcessUnknown {
		t.Errorf("it cannot tell whether a process runs: %s", state)
	}
}
