// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// prLookupGh answers the head lookups of upcoming_prlookup.go with the pull requests of prs (by head branch) and every
// other gh call with nothing; calls counts the lookups, branches the heads they asked for. fail makes the lookups fail.
type prLookupGh struct {
	lock     sync.Mutex
	prs      map[string]string
	calls    int
	branches []string
	fail     bool
}

func (f *prLookupGh) run(ctx context.Context, d string, name string, args ...string) ([]byte, error) {
	if name != "gh" {
		return plainRunner(context.WithoutCancel(ctx), d, name, args...)
	}
	query := ""
	heads := map[string]string{}
	for _, a := range args {
		if q, ok := strings.CutPrefix(a, "query="); ok {
			query = q
		}
		if len(a) > 1 && a[0] == 'h' {
			if alias, branch, ok := strings.Cut(a, "="); ok {
				heads[alias] = branch
			}
		}
	}
	if !strings.Contains(query, "pullRequests(headRefName:") {
		return []byte(`{"data":{"repository":{}}}`), nil
	}
	f.lock.Lock()
	defer f.lock.Unlock()
	f.calls++
	if f.fail {
		return nil, fmt.Errorf("gh: no network")
	}
	parts := []string{}
	for alias, branch := range heads {
		f.branches = append(f.branches, branch)
		parts = append(parts, fmt.Sprintf(`"b%s":{"nodes":[%s]}`, strings.TrimPrefix(alias, "h"), f.prs[branch]))
	}
	return []byte(`{"data":{"repository":{` + strings.Join(parts, ",") + `}}}`), nil
}

func (f *prLookupGh) counts() (int, []string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.calls, append([]string{}, f.branches...)
}

// squashMergedGone pushes a ticket branch with two commits to origin, squash-merges it into develop as GitHub does,
// deletes it on origin and prunes: only the local branch and its worktree are left, its upstream gone. Its head.
func squashMergedGone(t *testing.T, dir string, branch string, file string) string {
	t.Helper()
	gitRun(t, dir, "checkout", "-q", "-b", branch, "develop")
	commit(t, dir, file, "fix: "+branch)
	commit(t, dir, file+".2", "fix: "+branch+" again")
	gitRun(t, dir, "push", "-q", "-u", "origin", branch)
	head := gitIn(t, dir, "rev-parse", "HEAD")
	gitRun(t, dir, "checkout", "-q", "develop")
	squashInto(t, dir, branch)
	gitRun(t, dir, "push", "-q", "origin", "develop")
	gitRun(t, dir, "push", "-q", "origin", "--delete", branch)
	gitRun(t, dir, "fetch", "-q", "--prune", "origin")
	return head
}

// #2962: a branch whose pull request was squash-merged out of the snapshot's window of closed pull requests, its remote
// deleted, is a leftover found by its head in every state, never Upcoming; one whose upstream is gone with all its code
// on develop is never Upcoming even when GitHub cannot say; unfinished work stays; GitHub is asked once per tip.
func TestUpcomingFindsASquashMergedBranchOutOfTheWindow(t *testing.T) {
	t.Parallel()
	dir := makeGitFlowRepo(t)
	origin := filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, filepath.Dir(origin), "init", "-q", "--bare", "-b", "develop", origin)
	gitRun(t, dir, "remote", "add", "origin", origin)
	gitRun(t, dir, "push", "-q", "origin", "develop", "main")
	merged := squashMergedGone(t, dir, "fix/49-ci-green", "g.txt")
	squashMergedGone(t, dir, "fix/50-no-pr", "n.txt")
	tree := filepath.Join(t.TempDir(), "agent-49")
	gitRun(t, dir, "worktree", "add", "-q", tree, "fix/49-ci-green")
	if track := gitIn(t, dir, "for-each-ref", "--format=%(upstream:track)", "refs/heads/fix/49-ci-green"); !strings.Contains(track, "gone") {
		t.Fatalf("the fixture's upstream is gone: %q", track)
	}

	gh := &prLookupGh{prs: map[string]string{
		"fix/49-ci-green": closedPrJson(52, "fix/49-ci-green", merged, true) + "," +
			`{"number":51,"state":"OPEN","headRefName":"fix/49-ci-green","isCrossRepository":true}`,
	}}
	// The snapshot's closed pull requests are the newest ones only: #52 is not among them.
	snap := Snapshot{Dir: dir, Github: &GithubSnapshot{State: GithubStateOk, Repo: "o/r", Url: "https://github.com/o/r",
		Prs: json.RawMessage("[]"), Merged: json.RawMessage("[" + closedPrJson(60, "feature/60-other", "abcdef1", true) + "]")}}
	var lock sync.Mutex
	now := time.UnixMilli(1_000_000)
	clock := func() time.Time {
		lock.Lock()
		defer lock.Unlock()
		return now
	}
	u := MakeUpcoming(UpcomingEnv{Run: gh.run, Now: clock, Snapshot: func(string) (Snapshot, bool) { return snap, true }})
	get := func() UpcomingAnswer {
		t.Helper()
		answer, err := u.Get(UpcomingRequest{Dir: dir, Force: true})
		if err != nil || answer.Error != "" {
			t.Fatalf("get: %v %s", err, answer.Error)
		}
		return answer
	}
	answer := get()
	upcoming := map[string]UpcomingBranch{}
	for _, b := range answer.Branches {
		upcoming[b.Branch] = b
	}
	for _, branch := range []string{"fix/49-ci-green", "fix/50-no-pr"} {
		if b, ok := upcoming[branch]; ok {
			t.Fatalf("%s: a merged branch is never Upcoming (nor offered Resume): %+v", branch, b)
		}
	}
	if b, ok := upcoming["feature/4-thing"]; !ok || b.Ahead != 1 || b.AfterPr != 0 {
		t.Fatalf("unfinished work without a pull request stays Upcoming: %+v", answer.Branches)
	}
	var leftover *UpcomingLeftover
	for i, l := range answer.Leftovers {
		if l.Branch == "fix/49-ci-green" {
			leftover = &answer.Leftovers[i]
		}
	}
	if leftover == nil || leftover.Pr != 52 || leftover.State != UpcomingAfterMerged || leftover.Worktree != realPath(tree) || !leftover.Local || leftover.Remote {
		t.Fatalf("merged, to clean up: %+v", answer.Leftovers)
	}
	calls, asked := gh.counts()
	if calls != 1 || strings.Contains(strings.Join(asked, " "), "feature/60-other") {
		t.Fatalf("one lookup for the branches the snapshot names no closed pull request for: %d %v", calls, asked)
	}

	// A later answer, the tips unchanged: nothing more is asked.
	lock.Lock()
	now = now.Add(time.Minute)
	lock.Unlock()
	get()
	if calls, _ := gh.counts(); calls != 1 {
		t.Fatalf("the same tips are not looked up again: %d calls", calls)
	}
}

// #2962: GitHub unreachable, a branch whose upstream is gone and whose code is all on develop is still never Upcoming.
func TestUpcomingGoneUpstreamWithoutGithub(t *testing.T) {
	t.Parallel()
	dir := makeGitFlowRepo(t)
	origin := filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, filepath.Dir(origin), "init", "-q", "--bare", "-b", "develop", origin)
	gitRun(t, dir, "remote", "add", "origin", origin)
	gitRun(t, dir, "push", "-q", "origin", "develop")
	squashMergedGone(t, dir, "fix/49-ci-green", "g.txt")
	// Pushed, then deleted on origin without its code reaching develop: still work to finish.
	gitRun(t, dir, "checkout", "-q", "-b", "fix/51-dropped", "develop")
	commit(t, dir, "x.txt", "fix: dropped")
	gitRun(t, dir, "push", "-q", "-u", "origin", "fix/51-dropped")
	gitRun(t, dir, "checkout", "-q", "develop")
	gitRun(t, dir, "push", "-q", "origin", "--delete", "fix/51-dropped")
	gitRun(t, dir, "fetch", "-q", "--prune", "origin")

	gh := &prLookupGh{fail: true}
	snap := Snapshot{Dir: dir, Github: &GithubSnapshot{State: GithubStateOk, Repo: "o/r", Url: "https://github.com/o/r", Prs: json.RawMessage("[]")}}
	u := MakeUpcoming(UpcomingEnv{Run: gh.run, Snapshot: func(string) (Snapshot, bool) { return snap, true }})
	answer, err := u.Get(UpcomingRequest{Dir: dir})
	if err != nil || answer.Error != "" {
		t.Fatalf("get: %v %s", err, answer.Error)
	}
	upcoming := map[string]bool{}
	for _, b := range answer.Branches {
		upcoming[b.Branch] = true
	}
	if upcoming["fix/49-ci-green"] || !upcoming["fix/51-dropped"] || !upcoming["feature/4-thing"] {
		t.Fatalf("gone and on develop: never Upcoming; gone with its own code: Upcoming: %+v", answer.Branches)
	}
}

func TestReadBranchDone(t *testing.T) {
	t.Parallel()
	dir := makeGitFlowRepo(t)
	origin := filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, filepath.Dir(origin), "init", "-q", "--bare", "-b", "develop", origin)
	gitRun(t, dir, "remote", "add", "origin", origin)
	gitRun(t, dir, "push", "-q", "origin", "develop")
	merged := squashMergedGone(t, dir, "fix/49-ci-green", "g.txt")
	gh := &prLookupGh{prs: map[string]string{"fix/49-ci-green": closedPrJson(52, "fix/49-ci-green", merged, true)}}
	target := "refs/remotes/origin/develop"
	if done := ReadBranchDone(context.Background(), gh.run, dir, "fix/49-ci-green", target); !done.Known || done.Pr != 52 || !done.Merged || !done.Leftover {
		t.Fatalf("squash-merged, remote gone: %+v", done)
	}
	gitRun(t, dir, "checkout", "-q", "fix/49-ci-green")
	commit(t, dir, "after.txt", "fix: follow-up")
	gitRun(t, dir, "checkout", "-q", "develop")
	if done := ReadBranchDone(context.Background(), gh.run, dir, "fix/49-ci-green", target); !done.Merged || done.Leftover || done.After != 1 {
		t.Fatalf("follow-up after the merged head: %+v", done)
	}
	if done := ReadBranchDone(context.Background(), gh.run, dir, "feature/4-thing", target); !done.Known || done.Pr != 0 {
		t.Fatalf("no pull request: %+v", done)
	}
	gh.lock.Lock()
	gh.fail = true
	gh.lock.Unlock()
	if done := ReadBranchDone(context.Background(), gh.run, dir, "feature/4-thing", target); done.Known {
		t.Fatalf("GitHub unreachable says nothing: %+v", done)
	}
}
