// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package proctree

import (
	"os"
	"os/exec"
	"reflect"
	"testing"
	"time"
)

// #2771: the system's own reader, on a process the test started (its own, and a child with a variable of its own).

func TestReadArgsOfTheTestsOwnProcess(t *testing.T) {
	t.Parallel()
	got, ok := ReadArgs(int32(os.Getpid()), "PATH", "MOLTEN_ARGS_TEST_ABSENT")
	if !ok {
		t.Fatal("a process reads its own arguments")
	}
	if !reflect.DeepEqual(got.Argv, os.Args) {
		t.Errorf("arguments: %q, want %q", got.Argv, os.Args)
	}
	if path, has := os.LookupEnv("PATH"); has && got.Env["PATH"] != path {
		t.Errorf("PATH: %q, want %q", got.Env["PATH"], path)
	}
	if _, has := got.Env["MOLTEN_ARGS_TEST_ABSENT"]; has {
		t.Errorf("a variable the process lacks is absent: %v", got.Env)
	}
}

func TestReadArgsOfAChildTellsItsVariable(t *testing.T) {
	t.Parallel()
	self, err := os.Executable()
	if err != nil {
		t.Skipf("no executable to start again: %v", err)
	}
	cmd := exec.Command(self, "run", "./...")
	cmd.Env = append(os.Environ(), helperEnv+"=1", "MOLTEN_SLOT=s9-test", "MOLTEN_ARGS_TEST_SECRET=hunter2")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = stdin.Close()
		_ = cmd.Wait()
	})
	// The system gives a process its arguments a moment after exec returned in its parent (Linux reads none until then):
	// the reader says no and is asked again, as the look for heavy commands does at its next look.
	var got Args
	var ok bool
	for deadline := time.Now().Add(time.Minute); !ok; time.Sleep(time.Millisecond) {
		if got, ok = ReadArgs(int32(cmd.Process.Pid), "MOLTEN_SLOT"); !ok && time.Now().After(deadline) {
			t.Fatal("a child of the test is readable")
		}
	}
	if !reflect.DeepEqual(got.Argv, []string{self, "run", "./..."}) {
		t.Errorf("arguments: %q", got.Argv)
	}
	if !reflect.DeepEqual(got.Env, map[string]string{"MOLTEN_SLOT": "s9-test"}) {
		t.Errorf("the one variable asked for, and no other: %v", got.Env)
	}
}

func TestReadArgsOfAnEndedProcessSaysNo(t *testing.T) {
	t.Parallel()
	cmd := exec.Command("true")
	if err := cmd.Run(); err != nil {
		t.Skipf("no true to run: %v", err)
	}
	if _, ok := ReadArgs(int32(cmd.Process.Pid), "A"); ok {
		t.Errorf("a process that ended and was waited for is no more")
	}
}
