// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package proctree

import (
	"encoding/binary"
	"reflect"
	"strings"
	"testing"
)

// #2771: the arguments of a process, which tell a heavy command from a service, and the one or two variables that say it
// ran through a heavy-work slot. The readers are per system; what they parse is the same on every system.

func procArgs2Of(exec string, argv []string, environ []string, pad int) []byte {
	buf := binary.LittleEndian.AppendUint32(nil, uint32(len(argv)))
	buf = append(buf, exec...)
	buf = append(buf, make([]byte, 1+pad)...)
	for _, arg := range argv {
		buf = append(buf, arg...)
		buf = append(buf, 0)
	}
	for _, entry := range environ {
		buf = append(buf, entry...)
		buf = append(buf, 0)
	}
	return append(buf, 0, 0)
}

func TestProcArgs2IsParsedIntoArgumentsAndTheAskedVariables(t *testing.T) {
	t.Parallel()
	data := procArgs2Of("/usr/local/go/bin/go", []string{"go", "test", "./..."},
		[]string{"HOME=/Users/x", "MOLTEN_SLOT=s3-ab", "SECRET_TOKEN=hunter2", "WAVETERM_BLOCKID=b-1", "EMPTY="}, 5)
	got, ok := parseProcArgs2(data, []string{"MOLTEN_SLOT", "WAVETERM_BLOCKID", "EMPTY", "ABSENT"})
	if !ok {
		t.Fatal("a well-formed answer is read")
	}
	if want := []string{"go", "test", "./..."}; !reflect.DeepEqual(got.Argv, want) {
		t.Errorf("arguments: %q, want %q", got.Argv, want)
	}
	want := map[string]string{"MOLTEN_SLOT": "s3-ab", "WAVETERM_BLOCKID": "b-1", "EMPTY": ""}
	if !reflect.DeepEqual(got.Env, want) {
		t.Errorf("variables: %v, want %v", got.Env, want)
	}
	for name, value := range got.Env {
		if strings.Contains(name+value, "hunter2") {
			t.Errorf("a variable nobody asked for is never kept: %s=%s", name, value)
		}
	}
}

func TestProcArgs2KeepsEmptyArgumentsAndAsksNoEnvironmentWhenNoneIsWanted(t *testing.T) {
	t.Parallel()
	data := procArgs2Of("/bin/x", []string{"x", "", "last"}, []string{"A=1"}, 0)
	got, ok := parseProcArgs2(data, nil)
	if !ok || !reflect.DeepEqual(got.Argv, []string{"x", "", "last"}) {
		t.Errorf("an empty argument is an argument: %q %v", got.Argv, ok)
	}
	if got.Env != nil {
		t.Errorf("no variable asked, none read: %v", got.Env)
	}
}

func TestProcArgs2OfAnythingElseIsRefused(t *testing.T) {
	t.Parallel()
	cases := map[string][]byte{
		"nothing":                    nil,
		"a count and no path":        {2, 0, 0, 0},
		"an empty path":              {1, 0, 0, 0, 0, 'x', 0},
		"no argument after the path": procArgs2Of("/bin/x", nil, nil, 3),
	}
	for name, data := range cases {
		if got, ok := parseProcArgs2(data, []string{"A"}); ok {
			t.Errorf("%s: read %+v", name, got)
		}
	}
	truncated := procArgs2Of("/bin/x", []string{"x", "a", "b"}, nil, 0)
	got, ok := parseProcArgs2(truncated[:len(truncated)-6], nil)
	if !ok || len(got.Argv) == 0 || got.Argv[0] != "x" {
		t.Errorf("an answer cut short keeps what it holds: %q %v", got.Argv, ok)
	}
}

func TestNulStringsAreSplit(t *testing.T) {
	t.Parallel()
	if got := parseNulStrings([]byte("go\x00test\x00./...\x00")); !reflect.DeepEqual(got, []string{"go", "test", "./..."}) {
		t.Errorf("a command line: %q", got)
	}
	if got := parseNulStrings([]byte("a\x00\x00b")); !reflect.DeepEqual(got, []string{"a", "", "b"}) {
		t.Errorf("an empty word stays: %q", got)
	}
	if got := parseNulStrings(nil); got != nil {
		t.Errorf("nothing: %q", got)
	}
}

func TestOnlyTheAskedVariablesArePicked(t *testing.T) {
	t.Parallel()
	environ := []byte("PATH=/bin\x00MOLTEN_SLOT=s1-x\x00MOLTEN_SLOT_OWNER=12:34\x00NOEQUALS\x00")
	got := pickEnv(environ, []string{"MOLTEN_SLOT"})
	if !reflect.DeepEqual(got, map[string]string{"MOLTEN_SLOT": "s1-x"}) {
		t.Errorf("a variable is picked by its whole name: %v", got)
	}
}

func TestReadArgsRefusesNoProcess(t *testing.T) {
	t.Parallel()
	for _, pid := range []int32{0, -1} {
		if _, ok := ReadArgs(pid, "A"); ok {
			t.Errorf("pid %d is no process", pid)
		}
	}
}
