// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenteditor

import (
	"os"
	"slices"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/unix"
)

func TestTheParentIsWhereTheSystemSaysIt(t *testing.T) {
	var info unix.KinfoProc
	size, parent := unsafe.Sizeof(info), unsafe.Offsetof(info.Eproc)+unsafe.Offsetof(info.Eproc.Ppid)
	if size != procInfoSize || parent != procInfoParent {
		t.Errorf("the parent is at %d of %d, read at %d of %d", parent, size, procInfoParent, procInfoSize)
	}
}

// What may not be read is no Claude Code, and nothing breaks.
func TestAnotherUsersProcessIsNotRead(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root reads any process")
	}
	if p, ok := readProgram(1); ok {
		t.Errorf("read %+v", p)
	}
	if calledByClaude(1, readProgram) {
		t.Error("the first process of the system is taken for Claude Code")
	}
}

func TestParseProcArgs(t *testing.T) {
	for _, tc := range []struct {
		name string
		data string
		want []string
	}{
		{"nothing", "", nil},
		{"a count alone", "\x02\x00\x00\x00", nil},
		{"the environment is left", "\x02\x00\x00\x00/bin/ed\x00\x00\x00\x00ed\x00file\x00KEY=secret\x00", []string{"ed", "file"}},
		{"empty arguments", "\x03\x00\x00\x00/bin/ed\x00ed\x00\x00\x00KEY=secret\x00", []string{"ed", "", ""}},
		{"cut short", "\x05\x00\x00\x00/bin/ed\x00ed\x00fi", []string{"ed", "fi"}},
		{"a count that is no count", "\xff\xff\xff\xff/bin/ed\x00ed\x00", []string{"ed"}},
	} {
		if got := parseProcArgs([]byte(tc.data)); !slices.Equal(got, tc.want) || strings.Contains(strings.Join(got, " "), "secret") {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}
