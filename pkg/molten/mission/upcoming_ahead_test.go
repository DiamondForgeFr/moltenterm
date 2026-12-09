// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// #2844. A candidate's commits ahead of the target are counted again only when one of the two commits moved, not at each
// answer (an answer is due every 20 seconds while the view is shown).
func TestUpcomingCountsAheadOncePerPairOfCommits(t *testing.T) {
	t.Parallel()
	dir := makeGitFlowRepo(t)
	for _, branch := range []string{"feature/5-plain", "feature/6-more"} {
		gitRun(t, dir, "checkout", "-q", "-b", branch, "develop")
		commit(t, dir, branch[len("feature/"):]+".txt", "feat: "+branch)
	}
	gitRun(t, dir, "checkout", "-q", "develop")
	snap := Snapshot{Dir: dir, Github: &GithubSnapshot{State: GithubStateOk, Repo: "o/r", Url: "https://github.com/o/r", Prs: json.RawMessage("[]")}}
	calls := &gitCalls{}
	git := calls.runner(plainRunner)
	run := func(ctx context.Context, d string, name string, args ...string) ([]byte, error) {
		if name == "gh" {
			return []byte(`{"data":{"repository":{}}}`), nil
		}
		return git(ctx, d, name, args...)
	}
	now := time.Now()
	u := MakeUpcoming(UpcomingEnv{
		Run:      run,
		Now:      func() time.Time { return now },
		Snapshot: func(string) (Snapshot, bool) { return snap, true },
	})
	ahead := func() map[string]int {
		answer, err := u.Get(UpcomingRequest{Dir: dir})
		if err != nil || answer.Error != "" {
			t.Fatalf("get: %v %s", err, answer.Error)
		}
		rtn := map[string]int{}
		for _, b := range answer.Branches {
			rtn[b.Branch] = b.Ahead
		}
		return rtn
	}
	counts := func() int { return len(calls.matching("rev-list", "--count")) }

	first := ahead()
	if first["feature/4-thing"] != 1 || first["feature/5-plain"] != 1 || first["feature/6-more"] != 1 || counts() != 3 {
		t.Fatalf("first answer: %v (%d counts)", first, counts())
	}
	now = now.Add(2 * upcomingMaxAge)
	if again := ahead(); again["feature/6-more"] != 1 || counts() != 3 {
		t.Fatalf("an answer after no change counts nothing again: %v (%d counts)", again, counts())
	}
	gitRun(t, dir, "checkout", "-q", "feature/6-more")
	commit(t, dir, "6-second.txt", "feat: second commit")
	gitRun(t, dir, "checkout", "-q", "develop")
	now = now.Add(2 * upcomingMaxAge)
	if moved := ahead(); moved["feature/6-more"] != 2 || moved["feature/5-plain"] != 1 || counts() != 4 {
		t.Fatalf("one branch moved, one count: %v (%d counts)", moved, counts())
	}
	// The target moves: every candidate is counted against it again.
	commit(t, dir, "trunk.txt", "feat: on the trunk")
	now = now.Add(2 * upcomingMaxAge)
	if trunk := ahead(); trunk["feature/6-more"] != 2 || counts() != 7 {
		t.Fatalf("the target moved, every count again: %v (%d counts)", trunk, counts())
	}
}

func TestParseBranchRefsReadsTheCommit(t *testing.T) {
	t.Parallel()
	refs := parseBranchRefs([]string{
		"refs/heads/feature/1-a\x001700000000\x00aaaa",
		"refs/remotes/origin/feature/1-a\x001700000100\x00bbbb",
		"refs/remotes/origin/HEAD\x001700000100\x00bbbb",
		"refs/heads/old\x0017",
	})
	if len(refs) != 3 || refs[0].sha != "aaaa" || refs[1].sha != "bbbb" || !refs[1].remote || refs[2].sha != "" {
		t.Fatalf("refs: %+v", refs)
	}
	shas := refShas(refs)
	if shas["refs/heads/feature/1-a"] != "aaaa" || shas["refs/remotes/origin/feature/1-a"] != "bbbb" || len(shas) != 2 {
		t.Fatalf("shas: %v", shas)
	}
	if aheadKey("", "aaaa") != "" || aheadKey("bbbb", "") != "" || aheadKey("bbbb", "aaaa") != "bbbb..aaaa" {
		t.Fatal("a count with an unknown commit has no key")
	}
}
