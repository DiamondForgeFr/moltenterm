// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build linux

package proctree

import (
	"os"
	"path/filepath"
	"strconv"
)

func readArgs(pid int32, env []string) (Args, bool) {
	dir := filepath.Join("/proc", strconv.Itoa(int(pid)))
	data, err := os.ReadFile(filepath.Join(dir, "cmdline"))
	if err != nil {
		return Args{}, false
	}
	args := Args{Argv: parseNulStrings(data)}
	if len(args.Argv) == 0 {
		return Args{}, false
	}
	if len(env) == 0 {
		return args, true
	}
	// The stat is read before the environment: it says whether the environment was all there when it was read (#3060).
	stat, _ := os.ReadFile(filepath.Join(dir, "stat"))
	environ, err := os.ReadFile(filepath.Join(dir, "environ"))
	return withEnviron(args, stat, environ, err == nil, env)
}
