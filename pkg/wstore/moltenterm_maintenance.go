// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wstore

import (
	"context"
	"fmt"
)

// SQLite's auto_vacuum values (PRAGMA auto_vacuum).
const (
	AutoVacuumNone        = 0
	AutoVacuumFull        = 1
	AutoVacuumIncremental = 2
)

// DBSpace is how much of the database file holds pages, and how many of them are free (#2758).
type DBSpace struct {
	PageSize   int64
	PageCount  int64
	FreePages  int64
	AutoVacuum int
}

func (s DBSpace) Bytes() int64 {
	return s.PageSize * s.PageCount
}

func (s DBSpace) FreeBytes() int64 {
	return s.PageSize * s.FreePages
}

func GetDBSpace(ctx context.Context) (DBSpace, error) {
	var s DBSpace
	pragmas := []struct {
		name string
		dest any
	}{
		{"page_size", &s.PageSize},
		{"page_count", &s.PageCount},
		{"freelist_count", &s.FreePages},
		{"auto_vacuum", &s.AutoVacuum},
	}
	for _, p := range pragmas {
		if err := globalDB.GetContext(ctx, p.dest, "PRAGMA "+p.name); err != nil {
			return s, fmt.Errorf("reading %s: %w", p.name, err)
		}
	}
	return s, nil
}

// ReclaimDBSpace gives the free pages back to the file system. A database created without incremental auto_vacuum
// (Wave's default, so every existing one) is switched to it by one VACUUM, which rewrites the live pages and holds
// the database while it runs: call it once the free pages are worth it, off the startup path. Afterwards a reclaim
// is an incremental_vacuum, which only moves free pages and never blocks for long.
func ReclaimDBSpace(ctx context.Context) error {
	s, err := GetDBSpace(ctx)
	if err != nil {
		return err
	}
	if s.AutoVacuum == AutoVacuumIncremental {
		if err := incrementalVacuum(ctx); err != nil {
			return fmt.Errorf("incremental_vacuum: %w", err)
		}
	} else {
		if _, err := globalDB.ExecContext(ctx, "PRAGMA auto_vacuum = INCREMENTAL"); err != nil {
			return fmt.Errorf("setting auto_vacuum: %w", err)
		}
		if _, err := globalDB.ExecContext(ctx, "VACUUM"); err != nil {
			return fmt.Errorf("vacuum: %w", err)
		}
	}
	// in WAL mode the pages freed by a vacuum leave the main file only at a checkpoint
	if _, err := globalDB.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return fmt.Errorf("wal_checkpoint: %w", err)
	}
	return nil
}

// incrementalVacuum steps the pragma to its end: it frees one page per step, so an Exec, which steps once, would
// free a single page.
func incrementalVacuum(ctx context.Context) error {
	rows, err := globalDB.QueryContext(ctx, "PRAGMA incremental_vacuum")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
	}
	return rows.Err()
}
