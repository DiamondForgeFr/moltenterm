// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

// What `molten slot run` does once it holds a place: it narrows the command, lowers the priority of this process (so that
// the command and everything it starts inherit it) and runs the command as a child, in the wrapper's own process group:
// whoever stops the wrapper's group (the terminal's Ctrl+C, a harness that ends a tool call) stops the command with it,
// on every system. The wrapper stays until the command ends, so it can give the place back, and passes on the signals it
// is sent. It never stops a command by itself: a command that ignores them runs on, and the place with it.

const (
	// The exit codes a shell gives a command it cannot run.
	ExitCannotRun = 126
	ExitNotFound  = 127

	// The variables that set how wide a Go test run and a vitest run are (vitest 4.1 reads the second).
	EnvGoMaxProcs       = "GOMAXPROCS"
	EnvVitestMaxWorkers = "VITEST_MAX_WORKERS"
)

// Process is a command that started.
type Process interface {
	// Wait returns the command's exit code, 128 plus the signal's number when a signal ended it. It returns once.
	Wait() (int, error)
	// Signaled is the signal that ended the command, nil when it ended by itself. It is asked after Wait.
	Signaled() os.Signal
	// Signal passes a signal to the command, not to its children.
	Signal(sig os.Signal) error
}

// Procs is what acts on processes: this computer's (SystemProcs), or a test's, which records what happened and in which
// order.
type Procs interface {
	// LowerPriority lowers this process's priority. It is called before the command starts, so that the command inherits it.
	LowerPriority() error
	// Start starts cmd, arranged first to stop with this process where the system can.
	Start(cmd *exec.Cmd) (Process, error)
}

type systemProcs struct {
	p platform
}

// SystemProcs acts on processes the way this system allows.
func SystemProcs() Procs {
	return systemProcs{p: systemPlatform()}
}

func (s systemProcs) LowerPriority() error {
	return s.p.lowerPriority()
}

func (s systemProcs) Start(cmd *exec.Cmd) (Process, error) {
	s.p.stopWithHolder(cmd)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &cmdProcess{cmd: cmd}, nil
}

type cmdProcess struct {
	cmd    *exec.Cmd
	signal os.Signal
}

func (p *cmdProcess) Signal(sig os.Signal) error {
	return p.cmd.Process.Signal(sig)
}

func (p *cmdProcess) Signaled() os.Signal {
	return p.signal
}

func (p *cmdProcess) Wait() (int, error) {
	err := p.cmd.Wait()
	if err == nil {
		return 0, nil
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if status, ok := exitErr.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			p.signal = status.Signal()
			return 128 + int(status.Signal()), nil
		}
		return exitErr.ExitCode(), nil
	}
	return 1, err
}

// RunSpec is a heavy command, ready to run.
type RunSpec struct {
	Argv []string
	Dir  string
	// Env is the environment of the wrapper, which the command gets with the width and the place added.
	Env    []string
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
	// SlotId is the place the command runs in (SlotEnvVar), "" for none. SlotOwner is the process that holds it
	// (SlotOwnerEnvVar), "" to leave what the environment says: a run inside a place its caller holds keeps the owner it was
	// given.
	SlotId    string
	SlotOwner string
	// Threads is the width of the command: 0 leaves it as it is (`--wide`, or no place).
	Threads int
	// LowerPriority: lower the wrapper's priority first. False for a command that runs with no place of its own.
	LowerPriority bool
	// GroupGotIt tells, when an interrupt arrives, whether it reached the command with the wrapper: the wrapper's input is
	// a terminal whose foreground group is the wrapper's, so its Ctrl+C went to every process of the group, the command's
	// too. The interrupt is then not passed on a second time. Nil: it did not (a harness, a `kill`, a run in the
	// background), and the interrupt is passed on.
	GroupGotIt func() bool
}

// RunResult says how the run went.
type RunResult struct {
	// Code is the command's exit code, or what a shell gives a command it cannot run.
	Code int
	// Signal is the signal that ended the command, nil when it ended by itself: a wrapper that ends the same way tells its
	// own parent that the command was interrupted, which a shell's loop reads to stop.
	Signal os.Signal
	// PriorityLowered: the wrapper's priority was lowered before the command started. When it was not, Priority says why
	// (a system with no such notion, or not allowed to): the command runs all the same.
	PriorityLowered bool
	Priority        error
	// Err: the command did not start, or its end could not be read.
	Err error
}

// RunEnv is the environment of a heavy command: the one given, narrowed to threads when it is above 0, and naming its
// place and the process that holds it. A width the caller set already and that is narrower stays: a run is never made
// wider. With no place, the command is told of none, a leftover included.
func RunEnv(env []string, slotId string, owner string, threads int) []string {
	rtn := slicesWithout(env, SlotEnvVar)
	if slotId == "" {
		rtn = slicesWithout(rtn, SlotOwnerEnvVar)
	} else {
		rtn = append(rtn, SlotEnvVar+"="+slotId)
		if owner != "" {
			rtn = append(slicesWithout(rtn, SlotOwnerEnvVar), SlotOwnerEnvVar+"="+owner)
		}
	}
	if threads <= 0 {
		return rtn
	}
	for _, name := range []string{EnvGoMaxProcs, EnvVitestMaxWorkers} {
		if current, ok := envValue(rtn, name); ok {
			if n, err := strconv.Atoi(strings.TrimSpace(current)); err == nil && n > 0 && n <= threads {
				continue
			}
			rtn = slicesWithout(rtn, name)
		}
		rtn = append(rtn, name+"="+strconv.Itoa(threads))
	}
	return rtn
}

func envValue(env []string, name string) (string, bool) {
	for i := len(env) - 1; i >= 0; i-- {
		if value, ok := strings.CutPrefix(env[i], name+"="); ok {
			return value, true
		}
	}
	return "", false
}

func slicesWithout(env []string, name string) []string {
	rtn := make([]string, 0, len(env)+3)
	for _, entry := range env {
		if !strings.HasPrefix(entry, name+"=") {
			rtn = append(rtn, entry)
		}
	}
	return rtn
}

// Run runs the command and returns when it ended. signals are the ones the wrapper was sent (the caller asks the system for
// them): each is passed to the command, which this never stops by itself.
//
// The goroutine that runs it stays on one operating-system thread until Run returns: Linux keeps the priority and the
// parent-death signal per thread, so the one that lowers the first and starts the command must be the same.
func Run(procs Procs, spec RunSpec, signals <-chan os.Signal) RunResult {
	runtime.LockOSThread()
	var res RunResult
	if len(spec.Argv) == 0 {
		res.Code = ExitCannotRun
		return res
	}
	cmd := exec.Command(spec.Argv[0], spec.Argv[1:]...)
	cmd.Dir = spec.Dir
	cmd.Env = RunEnv(spec.Env, spec.SlotId, spec.SlotOwner, spec.Threads)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = spec.Stdin, spec.Stdout, spec.Stderr
	if spec.LowerPriority {
		res.Priority = procs.LowerPriority()
		res.PriorityLowered = res.Priority == nil
	}
	proc, err := procs.Start(cmd)
	if err != nil {
		res.Code = codeOfStartError(err)
		res.Err = fmt.Errorf("cannot run %s: %w", spec.Argv[0], err)
		return res
	}
	done := make(chan struct{})
	go func() {
		res.Code, res.Err = proc.Wait()
		res.Signal = proc.Signaled()
		close(done)
	}()
	for {
		select {
		case <-done:
			return res
		case sig := <-signals:
			if sig == os.Interrupt && spec.GroupGotIt != nil && spec.GroupGotIt() {
				continue
			}
			_ = proc.Signal(sig)
		}
	}
}

// codeOfStartError is what a shell answers for a command it did not start: 127 when it is not there, 126 otherwise.
func codeOfStartError(err error) int {
	if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
		return ExitNotFound
	}
	return ExitCannotRun
}
