// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenteditor

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func readProgram(pid int) (program, bool) {
	dir := filepath.Join("/proc", strconv.Itoa(pid))
	stat, err := os.ReadFile(filepath.Join(dir, "stat"))
	if err != nil {
		return program{}, false
	}
	// "pid (name) state ppid ...": the name may hold anything.
	fields := strings.Fields(string(stat[strings.LastIndexByte(string(stat), ')')+1:]))
	if len(fields) < 2 {
		return program{}, false
	}
	parent, err := strconv.Atoi(fields[1])
	if err != nil {
		return program{}, false
	}
	line, err := os.ReadFile(filepath.Join(dir, "cmdline"))
	if err != nil || len(line) == 0 {
		return program{}, false
	}
	return program{parent: parent, args: strings.Split(strings.TrimRight(string(line), "\x00"), "\x00")}, true
}
