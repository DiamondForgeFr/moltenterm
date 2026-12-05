// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"errors"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2845: a lock's holder is found running in the shared process table, which may be a second old. A holder that table lacks
// may have started after it was read: it is called ended only by a table read now.
func TestAHolderTheSharedTableLacksIsConfirmedByATableReadNow(t *testing.T) {
	t.Parallel()
	older := proctree.MakeTable([]proctree.Proc{{Pid: 10, Ppid: 1, StartMs: 1_000}})
	newer := proctree.MakeTable([]proctree.Proc{{Pid: 10, Ppid: 1, StartMs: 1_000}, {Pid: 20, Ppid: 10, StartMs: 90_000}})
	broken := errors.New("cannot allocate memory")
	cases := []struct {
		name        string
		shared      func() (*proctree.Table, error)
		current     func() (*proctree.Table, error)
		pid         int32
		startMs     int64
		runs        bool
		currentRead bool
	}{
		{"found in the shared table: no other read", func() (*proctree.Table, error) { return older, nil }, nil, 10, 1_000, true, false},
		{"started after the shared table was read", func() (*proctree.Table, error) { return older, nil }, func() (*proctree.Table, error) { return newer, nil }, 20, 90_000, true, true},
		{"gone from both tables", func() (*proctree.Table, error) { return older, nil }, func() (*proctree.Table, error) { return older, nil }, 20, 90_000, false, true},
		{"the pid is another process by now", func() (*proctree.Table, error) { return newer, nil }, func() (*proctree.Table, error) { return newer, nil }, 20, 5_000, false, true},
		{"the shared table cannot be read", func() (*proctree.Table, error) { return nil, broken }, nil, 20, 90_000, true, false},
		{"the table of now cannot be read", func() (*proctree.Table, error) { return older, nil }, func() (*proctree.Table, error) { return nil, broken }, 20, 90_000, true, true},
	}
	for _, c := range cases {
		reads := 0
		current := func() (*proctree.Table, error) {
			reads++
			if c.current == nil {
				t.Errorf("%s: the table of now is read for nothing", c.name)
				return nil, broken
			}
			return c.current()
		}
		if got := runsInTable(c.shared, current, c.pid, c.startMs); got != c.runs {
			t.Errorf("%s: the holder runs: %v, want %v", c.name, got, c.runs)
		}
		if (reads > 0) != c.currentRead {
			t.Errorf("%s: the table of now was read %d times, want read: %v", c.name, reads, c.currentRead)
		}
	}
}
