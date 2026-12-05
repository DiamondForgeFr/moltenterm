// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !darwin && !linux

package proctree

// Windows and the BSDs: the arguments live in the process's own memory (the PEB), which is no cheap read; no process table
// is read here either (proctree_other.go), so nothing asks.
func readArgs(pid int32, env []string) (Args, bool) {
	return Args{}, false
}
