// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build windows

package onboarding

import "os/exec"

// Windows has no session or process group to give: the status command alone is killed with its context, and the wait for its
// output is bounded by WaitDelay (statusbound.go). The shell run does not exist there (StatusVerdictInShell).
func ownSession(cmd *exec.Cmd) {}

func endSession(cmd *exec.Cmd) {}
