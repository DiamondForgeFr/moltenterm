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
	if len(env) > 0 {
		// An environment that cannot be read (another user's) leaves the variables out: the arguments are still told.
		if environ, err := os.ReadFile(filepath.Join(dir, "environ")); err == nil {
			args.Env = pickEnv(environ, env)
		}
	}
	return args, true
}
