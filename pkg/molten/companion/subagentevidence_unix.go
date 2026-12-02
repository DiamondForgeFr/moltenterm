// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package companion

// The process tree reads each process's folder and open files on macOS and Linux (proctree): a sub-agent's work is
// settled on evidence there (#2783).
const evidenceSupported = true
