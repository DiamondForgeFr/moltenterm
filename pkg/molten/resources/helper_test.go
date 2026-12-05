// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The tests that need a real process start this test binary again with helperEnv set: it is then a heavy command
// (helper "sleep", "exit:N", "env:FILE") or the wrapper around one (helper "wrapper"), and never runs the tests. A real
// wrapper is its own process, so lowering its priority leaves the test process's own alone.
const (
	helperEnv = "MOLTEN_RESOURCES_TEST_HELPER"
	// helperChildEnv is the helper the wrapper's command is, helperThreadsEnv the width the wrapper gives it.
	helperChildEnv   = "MOLTEN_RESOURCES_TEST_CHILD"
	helperThreadsEnv = "MOLTEN_RESOURCES_TEST_THREADS"
)

func TestMain(m *testing.M) {
	if mode := os.Getenv(helperEnv); mode != "" {
		os.Exit(runHelper(mode))
	}
	os.Exit(m.Run())
}

func runHelper(mode string) int {
	switch {
	case mode == "wrapper":
		return runHelperWrapper()
	case mode == "sleep":
		time.Sleep(10 * time.Minute)
		return 0
	case mode == "reraise":
		// A wrapper that caught the signal ends by it all the same.
		signal.Notify(make(chan os.Signal, 1), syscall.SIGTERM)
		if !Reraise(syscall.SIGTERM) {
			return 97
		}
		time.Sleep(time.Minute)
		return 96
	case strings.HasPrefix(mode, "exit:"):
		code, _ := strconv.Atoi(strings.TrimPrefix(mode, "exit:"))
		return code
	case strings.HasPrefix(mode, "env:"):
		var lines []string
		for _, name := range []string{EnvGoMaxProcs, EnvVitestMaxWorkers, SlotEnvVar} {
			lines = append(lines, name+"="+os.Getenv(name))
		}
		if err := os.WriteFile(strings.TrimPrefix(mode, "env:"), []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			return 99
		}
		return 0
	}
	return 98
}

// pidProcs says the pid of the command once it started.
type pidProcs struct {
	Procs
}

func (p pidProcs) Start(cmd *exec.Cmd) (Process, error) {
	proc, err := p.Procs.Start(cmd)
	if err == nil {
		fmt.Printf("child %d\n", cmd.Process.Pid)
	}
	return proc, err
}

// runHelperWrapper is `molten slot run` without the broker: it holds a place it was given, narrows and lowers, runs the
// helper its environment names, says its pid, and exits with the command's code.
func runHelperWrapper() int {
	threads, _ := strconv.Atoi(os.Getenv(helperThreadsEnv))
	signals := make(chan os.Signal, 4)
	signal.Notify(signals, syscall.SIGTERM, os.Interrupt)
	res := Run(pidProcs{Procs: SystemProcs()}, RunSpec{
		Argv:          []string{os.Args[0]},
		Env:           append(os.Environ(), helperEnv+"="+os.Getenv(helperChildEnv)),
		SlotId:        "s1-helper",
		Threads:       threads,
		LowerPriority: true,
	}, signals)
	if res.Err != nil {
		fmt.Fprintf(os.Stderr, "wrapper: %v\n", res.Err)
	}
	return res.Code
}
