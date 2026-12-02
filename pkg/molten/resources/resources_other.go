// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !darwin && !linux

package resources

// Any other system (Windows until its own file exists) reads nothing but the logical cores and the memory, and the budget
// takes its safe default: one heavy command at a time and three agents. Everything keeps working.
func systemPlatform() platform {
	return unknownPlatform{}
}
