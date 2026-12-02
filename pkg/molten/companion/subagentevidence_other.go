// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build !darwin && !linux

package companion

// Windows lists no process's open files (proctree.OpenFiles): a background task's output cannot be told alive, so a
// sub-agent's state follows its files' own rules there until it does (#2783).
const evidenceSupported = false
