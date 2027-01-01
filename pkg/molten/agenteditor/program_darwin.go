// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenteditor

import (
	"bytes"
	"encoding/binary"
	"syscall"
	"unsafe"
)

// From sys/sysctl.h: the standard library, the only one this program may import (imports_test.go of agenthook), names none.
const (
	ctlKern       = 1
	kernProc      = 14
	kernProcPid   = 1
	kernProcArgs2 = 49
	// struct kinfo_proc, and its e_ppid
	procInfoSize   = 648
	procInfoParent = 560
)

// readProgram asks the system itself, never `ps`: the end of a child that reaches this process while the editor replaces it
// (startEditor) can make macOS kill the editor as it starts, and Go's wait returns before that signal came. A process of
// another user says its parent and not its arguments: it is not read.
func readProgram(pid int) (program, bool) {
	info, ok := sysctl(procInfoSize, ctlKern, kernProc, kernProcPid, int32(pid))
	if !ok || len(info) != procInfoSize {
		return program{}, false
	}
	longest, err := syscall.SysctlUint32("kern.argmax")
	if err != nil {
		return program{}, false
	}
	line, ok := sysctl(int(longest), ctlKern, kernProcArgs2, int32(pid))
	args := parseProcArgs(line)
	if !ok || len(args) == 0 {
		return program{}, false
	}
	return program{parent: int(int32(binary.LittleEndian.Uint32(info[procInfoParent:]))), args: args}, true
}

func sysctl(size int, name ...int32) ([]byte, bool) {
	if size <= 0 {
		return nil, false
	}
	answer, got := make([]byte, size), uintptr(size)
	_, _, errno := syscall.Syscall6(syscall.SYS___SYSCTL, uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)),
		uintptr(unsafe.Pointer(&answer[0])), uintptr(unsafe.Pointer(&got)), 0, 0)
	if errno != 0 || got > uintptr(size) {
		return nil, false
	}
	return answer[:got], true
}

// parseProcArgs reads an answer of kern.procargs2: the number of arguments, the path of the program and the NULs that pad it,
// then the arguments, each ended by a NUL. The environment comes after them: it holds secrets, and none of it is returned.
func parseProcArgs(data []byte) []string {
	if len(data) < 4 {
		return nil
	}
	count := int(binary.LittleEndian.Uint32(data))
	_, rest, _ := bytes.Cut(data[4:], []byte{0})
	rest = bytes.TrimLeft(rest, "\x00")
	var args []string
	for len(args) < count && len(rest) > 0 {
		arg, after, _ := bytes.Cut(rest, []byte{0})
		args, rest = append(args, string(arg)), after
	}
	return args
}
