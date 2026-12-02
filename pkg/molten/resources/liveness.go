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
	// ProcessUnreadable: the system can tell, but the process table could not be read this time (a failed allocation, a
	// busy kernel). It is no news of any process: a sweep that gets it frees nobody by their lease, since the lease is for
	// the systems that cannot tell at all.
	ProcessUnreadable = "unreadable"
)

// Liveness tells whether a process, named by its pid and the time it started (Unix milliseconds, 0 when unknown), still
// runs. A Liveness is one look at the process table: ask a platform for a new one at each sweep.
type Liveness func(pid int32, startMs int64) string

// tableLiveness answers from the process table that read gives: one read, whatever the number of holders. A table that
// cannot be read, this time, says unreadable for everybody: a platform that has no table at all uses no tableLiveness.
func tableLiveness(read func() (*proctree.Table, error)) Liveness {
	table, err := read()
	if err != nil || table == nil {
		return func(int32, int64) string { return ProcessUnreadable }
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
