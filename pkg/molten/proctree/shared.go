// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package proctree

import (
	"errors"
	"sync"
	"time"
)

// The shared read of the process table (#2845). A read copies every process of the computer (a sysctl on macOS, one file
// per process on Linux), and wavesrv's loops each made their own: the agent watch, keep-awake, the companion's process
// links, the sessions list and the views built on request. A caller now says how old a table it can do with (Cached), and
// a read that young serves it; a caller that needs the table as it is now asks for a new one (Read), which the others
// then share in turn.

const (
	// MaxAgeLoop is how old a table a background loop, or a view built on request, takes from the shared read. Each loop
	// that uses it reads the table at most once every 1.5 s (keep-awake's first resample is the shortest), so a loop never
	// works from a table older than its own previous look: what a table this young lacks, a process that started in the
	// last second, the next look finds.
	MaxAgeLoop = time.Second

	// readsWindow is the span ReadStats.LastMinute counts over; it is counted by the second.
	readsWindow = time.Minute
	readSlots   = int(readsWindow / time.Second)
)

// ReadStats says how often the process table was read from the system.
type ReadStats struct {
	// Total counts the reads since the start.
	Total uint64
	// LastMinute counts the reads of the last minute.
	LastMinute int
}

type readSlot struct {
	sec int64
	n   int
}

// readLog counts reads by the second over the last minute.
type readLog struct {
	slots [readSlots]readSlot
}

func (l *readLog) note(at time.Time) {
	sec := at.Unix()
	idx := int(sec % int64(readSlots))
	if idx < 0 {
		idx += readSlots
	}
	slot := &l.slots[idx]
	if slot.sec != sec {
		*slot = readSlot{sec: sec}
	}
	slot.n++
}

func (l *readLog) since(now time.Time) int {
	sec := now.Unix()
	total := 0
	for _, slot := range l.slots {
		if slot.sec > sec-int64(readSlots) && slot.sec <= sec {
			total += slot.n
		}
	}
	return total
}

// Cache keeps the last table read and hands it to every caller that takes a table that young. The system's own is the
// package's (Cached, Read); tests give one a reader and a clock.
type Cache struct {
	lock  sync.Mutex
	read  func() (*Table, error)
	now   func() time.Time
	table *Table
	// at is when the read of table started: the table is as old as that.
	at    time.Time
	total uint64
	log   readLog
}

// MakeCache is a cache over read, which reads the table from wherever it lives; now is its clock.
func MakeCache(read func() (*Table, error), now func() time.Time) *Cache {
	return &Cache{read: read, now: now}
}

// Cached is the table as it was at most maxAge ago, read from the system when the last one is older (or maxAge is not
// positive). Callers that ask while a read runs wait for it and take it when it is young enough: the table is read once,
// not once per caller. The table is shared, so a caller never changes it or the processes it lists.
func (c *Cache) Cached(maxAge time.Duration) (*Table, error) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.table != nil && maxAge > 0 {
		if age := c.now().Sub(c.at); age >= 0 && age <= maxAge {
			return c.table, nil
		}
	}
	return c.readLocked()
}

// Fresh reads the table now, whatever the age of the last one, and keeps it for the callers of Cached.
func (c *Cache) Fresh() (*Table, error) {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.readLocked()
}

// Stats says how often the system's table was read through this cache.
func (c *Cache) Stats() ReadStats {
	c.lock.Lock()
	defer c.lock.Unlock()
	return ReadStats{Total: c.total, LastMinute: c.log.since(c.now())}
}

func (c *Cache) readLocked() (*Table, error) {
	at := c.now()
	table, err := c.read()
	if errors.Is(err, ErrUnsupported) {
		return nil, err
	}
	c.total++
	c.log.note(at)
	if err != nil {
		// A failed read is kept nowhere: the next caller tries again.
		return nil, err
	}
	c.table, c.at = table, at
	return table, nil
}

// systemTable reads the system's table, without the cache.
func systemTable() (*Table, error) {
	list, err := readProcs()
	if err != nil {
		return nil, err
	}
	return MakeTable(list), nil
}

var shared = MakeCache(systemTable, time.Now)

// Cached is the process table as it was at most maxAge ago, shared by every caller of the process: wavesrv's loops and
// views use it with MaxAgeLoop. Read is the table now.
func Cached(maxAge time.Duration) (*Table, error) {
	return shared.Cached(maxAge)
}

// CachedReader is Cached as a function, for the sources that take a reader of the table.
func CachedReader(maxAge time.Duration) func() (*Table, error) {
	return func() (*Table, error) { return shared.Cached(maxAge) }
}

// Stats says how often this process read the system's process table.
func Stats() ReadStats {
	return shared.Stats()
}
