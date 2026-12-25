// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filetransfer

import (
	"context"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// destLocks excludes the publications that touch the same part of a file system, whatever engine runs them: an entry is
// published under the lock of the path it takes, and a lock excludes every lock of a path above it or below it ("D/A" and
// "D/A/new" wait for each other, "D/A" and "D/B" do not).
//
// An operation takes exactly one lock, all at once, and waits for nothing else while it holds it, so two operations can
// never wait for each other. The lock covers this process's operations only: what another program or the developer does
// to the same folders is not ordered by it, which is why the undo of a merge (publish.go) is safe without it.
var destLocks = makePathLocks()

type pathLocks struct {
	mu      sync.Mutex
	held    map[string]bool
	changed chan struct{}
}

func makePathLocks() *pathLocks {
	return &pathLocks{held: map[string]bool{}, changed: make(chan struct{})}
}

// foldPath is a path as the lock compares it: case and the Unicode form of a name are not told apart, whatever the volume
// does, because a volume that does not tell them apart would let two operations into one folder.
func foldPath(p string) string {
	// a Caser keeps state between calls, so each call makes its own
	return norm.NFC.String(cases.Fold().String(norm.NFC.String(filepath.Clean(p))))
}

func overlaps(a string, b string) bool {
	sep := string(filepath.Separator)
	return a == b || strings.HasPrefix(a, b+sep) || strings.HasPrefix(b, a+sep)
}

// tryHold takes the lock when no held one overlaps it; otherwise it returns the channel that closes when one is released.
func (l *pathLocks) tryHold(key string) (wait <-chan struct{}, ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for held := range l.held {
		if overlaps(held, key) {
			return l.changed, false
		}
	}
	l.held[key] = true
	return nil, true
}

func (l *pathLocks) release(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.held, key)
	close(l.changed)
	l.changed = make(chan struct{})
}

// acquire waits for the lock of path, calling onWait each time it has to wait, and gives up when ctx ends. The returned
// function releases the lock.
func (l *pathLocks) acquire(ctx context.Context, p string, onWait func()) (func(), error) {
	key := foldPath(p)
	for {
		wait, ok := l.tryHold(key)
		if ok {
			return func() { l.release(key) }, nil
		}
		if onWait != nil {
			onWait()
		}
		select {
		case <-wait:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}
