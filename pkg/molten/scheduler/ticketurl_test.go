// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"context"
	"errors"
	"testing"
	"time"
)

func waitingRow(t *testing.T, snap Snapshot, id string) Row {
	t.Helper()
	for _, row := range snap.Waiting {
		if row.Id == id {
			return row
		}
	}
	t.Fatalf("no row %s waits: %+v", id, snap.Waiting)
	return Row{}
}

// AC3: every task of the queue links to its ticket. A heavy run asks the broker for its place with no address, so the page is
// built from the project's repository, read in the background.
func TestAHeavyRunsTicketLinksToItsPageOnceTheProjectsRepositoryIsKnown(t *testing.T) {
	t.Parallel()
	b := makeBench(t, 1)
	asked := make(chan string, 8)
	release := make(chan struct{})
	b.lock.Lock()
	b.repo = func(ctx context.Context, dir string) (string, error) {
		asked <- dir
		<-release
		if dir == projA {
			return "diamondforge/alpha", nil
		}
		return "", errors.New("no origin remote")
	}
	b.lock.Unlock()
	hold, _ := b.enter(b.holder(1, projC, 1))
	waiting, _ := b.enter(b.holder(2, projA, 7))
	noTicket, _ := b.enter(b.holder(3, projA, 0))
	elsewhere, _ := b.enter(b.holder(4, projB, 9))

	first := b.sched.Snapshot()
	if got := waitingRow(t, first, waiting).TicketUrl; got != "" {
		t.Fatalf("the first look cannot know the repository yet, and the row links %q", got)
	}
	seen := map[string]bool{}
	for len(seen) < 2 {
		select {
		case dir := <-asked:
			seen[dir] = true
		case <-time.After(testDeadline):
			t.Fatalf("the repositories of the projects that wait were not asked for: %v", seen)
		}
	}
	// The windows were told of everything so far, so the answer is the next change that sets a timer.
	b.fire()
	for drained := false; !drained; {
		select {
		case <-b.timerSet:
		default:
			drained = true
		}
	}
	close(release)
	select {
	case <-b.timerSet:
	case <-time.After(testDeadline):
		t.Fatal("the repository's answer never told the windows")
	}

	snap := b.sched.Snapshot()
	if got := waitingRow(t, snap, waiting).TicketUrl; got != "https://github.com/diamondforge/alpha/issues/7" {
		t.Errorf("the heavy run's ticket links to %q", got)
	}
	if got := waitingRow(t, snap, noTicket).TicketUrl; got != "" {
		t.Errorf("a run of no ticket links to %q", got)
	}
	if got := waitingRow(t, snap, elsewhere).TicketUrl; got != "" {
		t.Errorf("a project whose repository cannot be read links to %q: no address is guessed", got)
	}
	b.broker.Release(hold)
}

func TestOnlyARepositoryNameIsMadeIntoAnAddress(t *testing.T) {
	t.Parallel()
	for _, good := range []string{"diamondforge/moltenterm", "a-b/c_d.e", "owner/.github"} {
		if !repoName.MatchString(good) {
			t.Errorf("%q is a repository", good)
		}
	}
	for _, bad := range []string{"", "alpha", "a/b/c", "a b/c", "https://evil.example/x", "a/b?x=1", "../x", "a/..", "a/.", "-a/b"} {
		if repoName.MatchString(bad) {
			t.Errorf("%q was made into an address", bad)
		}
	}
}
