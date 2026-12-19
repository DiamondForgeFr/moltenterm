// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"path/filepath"
	"strings"
	"testing"
)

// A release line deleted on the remote leaves a stale remote ref on this computer: the fetch fails, and the run tests nothing
// rather than the last head it knew (#3008, second review). A branch nobody ever held is still just unknown.
func TestCiOnAReleaseLineDeletedOnTheRemoteTestsNothing(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"check","run":"true"}]}`)
	makeCiWithOrigin(t, dir)
	origin := gitIn(t, dir, "remote", "get-url", "origin")
	queue := filepath.Join(t.TempDir(), "line-clone")
	gitIn(t, dir, "clone", "-q", "-b", "develop", origin, queue)
	gitIn(t, queue, "checkout", "-q", "-b", "rc-1.2.0")
	gitIn(t, queue, "push", "-q", "origin", "rc-1.2.0")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "rc-1.2.0"})
	if rec.Status != CiStateSuccess {
		t.Fatalf("the line is there: %+v", rec)
	}
	gitIn(t, origin, "update-ref", "-d", "refs/heads/rc-1.2.0")
	if out := gitIn(t, dir, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/rc-1.2.0"); out == "" {
		t.Fatalf("the fixture must leave the stale remote ref behind")
	}

	_, err := c.Start(CiRunRequest{Dir: dir, Branch: "rc-1.2.0"})
	if err == nil || !strings.Contains(err.Error(), "could not be fetched from origin") || !strings.Contains(err.Error(), "is not tested") {
		t.Fatalf("a line deleted on the remote is tested on its stale head: %v", err)
	}
	if _, err := c.Start(CiRunRequest{Dir: dir, Branch: "rc-9.9.9"}); err == nil || !strings.Contains(err.Error(), "not a commit") {
		t.Fatalf("a branch nobody holds is still just unknown: %v", err)
	}
}
