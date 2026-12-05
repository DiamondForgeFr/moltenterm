// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

// #2844. A refresh that finds the project as it was neither rewrites the project's cache file nor sends the snapshot to
// the windows, and what follows every refresh (the groups, the reviews, the CI/CD panel) still runs.

type broadcastFixture struct {
	dir        string
	cacheDir   string
	c          *Collector
	broadcasts atomic.Int32
	published  atomic.Int32
	// Seconds since the fixture's start: the collector's clock, which the test moves.
	offset atomic.Int64
	start  time.Time
}

func makeBroadcastFixture(t *testing.T) *broadcastFixture {
	t.Helper()
	f := &broadcastFixture{dir: makeGitFlowRepo(t), cacheDir: t.TempDir(), start: time.Now()}
	f.c = f.collector(t)
	return f
}

func (f *broadcastFixture) collector(t *testing.T) *Collector {
	t.Helper()
	c := testCollector(t, f.cacheDir, withoutGh, func(Snapshot) { f.published.Add(1) })
	c.UseBroadcast(func(Snapshot) { f.broadcasts.Add(1) })
	c.now = func() time.Time { return f.start.Add(time.Duration(f.offset.Load()) * time.Second) }
	return c
}

func (f *broadcastFixture) cacheFile(t *testing.T) []byte {
	t.Helper()
	data, err := os.ReadFile(f.c.cacheFile(f.dir))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

// reread makes the collector read git again, a minute short of GitHub's next read, and waits for it.
func (f *broadcastFixture) reread(t *testing.T, c *Collector, seconds int64) {
	t.Helper()
	f.offset.Add(seconds)
	c.Invalidate(f.dir)
	waitRefreshesIdle(t, c)
}

func (f *broadcastFixture) expect(t *testing.T, step string, broadcasts int32, published int32) {
	t.Helper()
	if got := f.broadcasts.Load(); got != broadcasts {
		t.Fatalf("%s: the windows were sent %d snapshots, want %d", step, got, broadcasts)
	}
	if got := f.published.Load(); got != published {
		t.Fatalf("%s: %d refreshes ended, want %d", step, got, published)
	}
}

func TestCollectorWritesAndBroadcastsOnlyWhatChanged(t *testing.T) {
	t.Parallel()
	f := makeBroadcastFixture(t)

	// A window asks: it is told the project is refreshing, and told when it is not.
	first, err := f.c.Get(f.dir, time.Minute, false)
	if err != nil || !first.Refreshing {
		t.Fatalf("first answer: %+v %v", first, err)
	}
	waitRefreshesIdle(t, f.c)
	f.expect(t, "first read", 1, 1)
	written := f.cacheFile(t)

	f.reread(t, f.c, 10)
	f.expect(t, "a read that finds the same project", 1, 2)
	if !bytes.Equal(f.cacheFile(t), written) {
		t.Fatal("a read that finds the same project rewrote the cache")
	}

	commit(t, f.dir, "e.txt", "feat(#5): more")
	f.reread(t, f.c, 10)
	f.expect(t, "a new commit", 2, 3)
	if bytes.Equal(f.cacheFile(t), written) {
		t.Fatal("a new commit did not reach the cache")
	}
	written = f.cacheFile(t)

	// A window that asked during the refresh shows it as running until it is told it ended, even when nothing changed.
	f.offset.Add(10)
	running, err := f.c.Get(f.dir, 0, true)
	if err != nil || !running.Refreshing {
		t.Fatalf("a forced ask starts a refresh: %+v %v", running, err)
	}
	waitRefreshesIdle(t, f.c)
	f.expect(t, "a refresh a window saw running", 3, 4)
	if !bytes.Equal(f.cacheFile(t), written) {
		t.Fatal("a read that finds the same project rewrote the cache")
	}

	f.reread(t, f.c, 5)
	f.expect(t, "the same project again", 3, 5)
}

// What the cache file held when the app started counts as written: the first read after a restart that finds the same
// project leaves the file as it is.
func TestCollectorTakesTheCacheItLoadedForWhatWasWritten(t *testing.T) {
	t.Parallel()
	f := makeBroadcastFixture(t)
	if _, err := f.c.Get(f.dir, time.Minute, false); err != nil {
		t.Fatal(err)
	}
	waitRefreshesIdle(t, f.c)
	written := f.cacheFile(t)

	restarted := f.collector(t)
	f.reread(t, restarted, 5)
	if !bytes.Equal(f.cacheFile(t), written) {
		t.Fatal("the first read after a restart rewrote a cache that said the same")
	}
	// No window was sent anything by this collector yet: it is sent the first read.
	if got := f.broadcasts.Load(); got != 2 {
		t.Fatalf("the windows were sent %d snapshots, want one by each collector", got)
	}
}
