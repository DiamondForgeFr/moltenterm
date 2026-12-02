// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import "github.com/wavetermdev/waveterm/pkg/molten/proctree"

const (
	// ProcessRunning: the process is there, and it is the one that started at that time.
	ProcessRunning = "running"
	// ProcessEnded: no such process, or the pid belongs to another one now.
	ProcessEnded = "ended"
	// ProcessUnknown: the system cannot tell. It never stands for "running" or for "ended": a place is then released by its
	// lease alone.
	ProcessUnknown = "unknown"
)

// Liveness tells whether a process, named by its pid and the time it started (Unix milliseconds, 0 when unknown), still
// runs. A Liveness is one look at the process table: ask a platform for a new one at each sweep.
type Liveness func(pid int32, startMs int64) string

// tableLiveness answers from the process table that read gives: one read, whatever the number of holders. A table that
// cannot be read (a system without one) says unknown for everybody.
func tableLiveness(read func() (*proctree.Table, error)) Liveness {
	table, err := read()
	if err != nil || table == nil {
		return func(int32, int64) string { return ProcessUnknown }
	}
	return func(pid int32, startMs int64) string {
		if pid <= 0 {
			return ProcessUnknown
		}
		if table.Same(pid, startMs) {
			return ProcessRunning
		}
		return ProcessEnded
	}
}
