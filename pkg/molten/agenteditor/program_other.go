// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !linux && !windows

package agenteditor

import (
	"os/exec"
	"strconv"
	"strings"
)

// readProgram asks ps, which is there on every macOS: the standard library reads no other process. The name comes alone first,
// since it may hold blanks, and the arguments follow it on their line.
func readProgram(pid int) (program, bool) {
	line, ok := askPs(pid, "-o", "ppid=", "-o", "comm=")
	first, name, _ := strings.Cut(line, " ")
	parent, err := strconv.Atoi(first)
	if !ok || err != nil {
		return program{}, false
	}
	name = strings.TrimSpace(name)
	args, _ := askPs(pid, "-o", "args=")
	return program{parent: parent, args: append([]string{name}, strings.Fields(strings.TrimPrefix(args, name))...)}, true
}

func askPs(pid int, columns ...string) (string, bool) {
	out, err := exec.Command("/bin/ps", append([]string{"-ww", "-p", strconv.Itoa(pid)}, columns...)...).Output()
	return strings.TrimSpace(string(out)), err == nil
}
