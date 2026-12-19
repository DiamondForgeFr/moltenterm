// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// ghPosts records the statuses the local CI posts through gh, and refuses them as gh does in the tests.
type ghPosts struct {
	lock  sync.Mutex
	posts []string
	// accept: GitHub takes the statuses, as for a pushed commit.
	accept bool
}

func (g *ghPosts) run(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	if name != "gh" {
		return plainRunner(ctx, dir, name, args...)
	}
	g.lock.Lock()
	defer g.lock.Unlock()
	g.posts = append(g.posts, strings.Join(args, " "))
	if g.accept {
		return []byte("{}"), nil
	}
	return nil, errors.New("gh: not in tests")
}

func (g *ghPosts) setAccept(accept bool) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.accept = accept
}

func (g *ghPosts) on(sha string) []string {
	g.lock.Lock()
	defer g.lock.Unlock()
	var rtn []string
	for _, p := range g.posts {
		if strings.Contains(p, "statuses/"+sha) {
			rtn = append(rtn, p)
		}
	}
	return rtn
}

// #2141: a head rebased onto the same code (an agent's rebase tested before its push) is green for the local CI, and
// its statuses are posted on it; other code is not.
func TestCiGreenOnTheSameCode(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"statuses":"github","jobs":[{"name":"check","run":"echo ok"},{"name":"unit","run":"echo ok"}]}`)
	gh := &ghPosts{}
	c.run = gh.run
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "rebased")
	rebased := gitIn(t, dir, "rev-parse", "HEAD")
	if c.Busy(dir) {
		t.Fatalf("nothing runs")
	}
	if !c.GreenOn(dir, rebased) {
		t.Fatalf("the same code passed")
	}
	deadline := time.Now().Add(time.Minute)
	for len(gh.on(rebased)) < 2 {
		if time.Now().After(deadline) {
			t.Fatalf("the statuses of both jobs are posted on the rebased head: %v", gh.on(rebased))
		}
		time.Sleep(testPoll)
	}
	posts := gh.on(rebased)
	slices.Sort(posts)
	if !strings.Contains(posts[0], "context=local-check") || !strings.Contains(posts[1], "context=local-unit") || !strings.Contains(posts[0], "state=success") {
		t.Errorf("posts: %v", posts)
	}
	writeFile(t, dir+"/b.txt", "b\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "new code")
	if c.GreenOn(dir, gitIn(t, dir, "rev-parse", "HEAD")) {
		t.Errorf("new code has no verdict yet")
	}
	if c.GreenOn(dir, "not-a-sha") || c.GreenOn(dir, strings.Repeat("f", 40)) {
		t.Errorf("an unknown commit is not green")
	}
}

// #2949 AC1: a rebase that keeps the tested code, then `molten ci run`: no job runs, every local-* status is published
// on the new head, carried over from the commit the code passed on, and the answer is a success, not a refusal.
func TestCiRunCarriesTheGreenStatusesOverToARebasedHead(t *testing.T) {
	t.Parallel()
	mark := filepath.Join(t.TempDir(), "runs")
	c, dir := makeCiFixture(t, `{"statuses":"github","jobs":[{"name":"check","run":`+jsonString("echo check >> "+mark)+`},{"name":"unit","run":`+jsonString("echo unit >> "+mark)+`}]}`)
	gh := &ghPosts{accept: true}
	c.run = gh.run
	startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	tested := gitIn(t, dir, "rev-parse", "HEAD")
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "rebased")
	rebased := gitIn(t, dir, "rev-parse", "HEAD")
	res, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err != nil {
		t.Fatalf("green code is no refusal: %v", err)
	}
	if res.Run != nil || res.Carried == nil {
		t.Fatalf("nothing runs, the verdicts are carried over: %+v", res)
	}
	carried := res.Carried
	if carried.Sha != rebased || carried.From != tested || !slices.Equal(carried.Jobs, []string{"check", "unit"}) || len(carried.Unposted) != 0 {
		t.Fatalf("carried: %+v", carried)
	}
	// Published before Start answers: whoever asked reads them as there.
	posts := gh.on(rebased)
	slices.Sort(posts)
	if len(posts) != 2 || !strings.Contains(posts[0], "context=local-check") || !strings.Contains(posts[1], "context=local-unit") ||
		!strings.Contains(posts[0], "state=success") || !strings.Contains(posts[0], "reused from "+tested[:7]+", same tree") {
		t.Fatalf("posts on the rebased head: %v", posts)
	}
	if data, _ := os.ReadFile(mark); strings.Count(string(data), "\n") != 2 {
		t.Fatalf("no job ran again: %q", data)
	}
}

// #2949: a status GitHub refuses (a commit not pushed yet) is told, so `molten ci run` does not read as done.
func TestCiCarryOverTellsTheStatusesGitHubRefused(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"statuses":"github","jobs":[{"name":"check","run":"true"}]}`)
	gh := &ghPosts{}
	c.run = gh.run
	startCi(t, c, dir, CiRunRequest{})
	res, err := c.Start(CiRunRequest{Dir: dir})
	if err != nil || res.Carried == nil || !slices.Equal(res.Carried.Unposted, []string{"check"}) || len(res.Carried.Jobs) != 0 || res.Carried.Error == "" {
		t.Fatalf("refused: %+v %v", res.Carried, err)
	}
}

// #2949 AC2: a rebase that changes the tested code runs the jobs as before.
func TestCiRunOnAChangedTreeRunsTheJobs(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"statuses":"github","jobs":[{"name":"check","run":"true"}]}`)
	gh := &ghPosts{accept: true}
	c.run = gh.run
	startCi(t, c, dir, CiRunRequest{})
	writeFile(t, filepath.Join(dir, "b.txt"), "b\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "new code")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if rec.Status != CiStateSuccess || len(rec.Jobs) != 1 {
		t.Fatalf("new code runs: %+v", rec)
	}
}

// #2949 AC3: what the merge queue asks once it rebased a PR: the same code gets its statuses carried over, new code a run.
func TestCiFollowHeadCarriesOverOrRuns(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"statuses":"github","jobs":[{"name":"check","run":"true"}]}`)
	gh := &ghPosts{accept: true}
	c.run = gh.run
	startCi(t, c, dir, CiRunRequest{})
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "rebased")
	same := gitIn(t, dir, "rev-parse", "HEAD")
	if got := c.FollowHead(dir, same); got != CiFollowCarried {
		t.Fatalf("same code: %s", got)
	}
	writeFile(t, filepath.Join(dir, "b.txt"), "b\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "new code")
	changed := gitIn(t, dir, "rev-parse", "HEAD")
	if got := c.FollowHead(dir, changed); got != CiFollowStarted {
		t.Fatalf("new code: %s", got)
	}
	// Generous: it only bounds a failing run.
	deadline := time.Now().Add(time.Minute)
	for {
		if status, _ := c.Status(dir, changed); status.Status == CiStateSuccess && !c.Busy(dir) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the run on the new code never ended green")
		}
		time.Sleep(testPoll)
	}
	if c.FollowHead(dir, "not-a-sha") != CiFollowNone {
		t.Fatalf("an unknown head has nothing to follow")
	}
}

// #2949 (review M2): the queue's carry-over waits for GitHub's answers; a refused status is failed, not carried, and
// the next ask posts again instead of being taken as done.
func TestCiFollowHeadTellsARefusedCarryOverAndPostsAgain(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"statuses":"github","jobs":[{"name":"check","run":"true"}]}`)
	gh := &ghPosts{accept: true}
	c.run = gh.run
	startCi(t, c, dir, CiRunRequest{})
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "rebased")
	head := gitIn(t, dir, "rev-parse", "HEAD")
	gh.setAccept(false)
	if got := c.FollowHead(dir, head); got != CiFollowFailed {
		t.Fatalf("a refused status is no carry-over: %s", got)
	}
	gh.setAccept(true)
	if got := c.FollowHead(dir, head); got != CiFollowCarried {
		t.Fatalf("asked again, it posts again: %s", got)
	}
	if posts := gh.on(head); len(posts) != 2 {
		t.Fatalf("one refused post, one taken: %v", posts)
	}
}

func TestCiFollowHeadWithoutAGateDoesNothing(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"check","run":"true"}]}`)
	if got := c.FollowHead(dir, gitIn(t, dir, "rev-parse", "HEAD")); got != CiFollowNone {
		t.Fatalf("a pipeline that posts no status has no gate to feed: %s", got)
	}
	if c.Busy(dir) {
		t.Fatalf("nothing started")
	}
}

// A project whose develop is pushed to a bare origin, and a second clone of it that pushes as the merge queue does.
func makeCiWithOrigin(t *testing.T, dir string) func(file string) string {
	t.Helper()
	origin := filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, dir, "init", "-q", "--bare", origin)
	gitIn(t, dir, "remote", "add", "origin", origin)
	gitIn(t, dir, "push", "-q", "-u", "origin", "develop")
	queue := filepath.Join(t.TempDir(), "queue")
	gitIn(t, dir, "clone", "-q", "-b", "develop", origin, queue)
	return func(file string) string {
		writeFile(t, filepath.Join(queue, file), file+"\n")
		gitIn(t, queue, "add", "-A")
		gitIn(t, queue, "commit", "-q", "-m", "pushed "+file)
		gitIn(t, queue, "push", "-q", "origin", "develop")
		return gitIn(t, queue, "rev-parse", "HEAD")
	}
}

// #2949 main defect: the merge queue pushed a rebase from its own worktree, the local branch stayed at the old commit.
// `molten ci run <branch>` tests the pushed head, never the stale local commit no pull request points to, and says so.
func TestCiRunOnABranchBehindItsRemoteTestsTheRemoteHead(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"check","run":"test -f pushed.txt"}]}`)
	push := makeCiWithOrigin(t, dir)
	stale := gitIn(t, dir, "rev-parse", "develop")
	pushed := push("pushed.txt")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if rec.Sha != pushed || rec.Remote != "origin/develop" || rec.LocalSha != stale || rec.Branch != "develop" {
		t.Fatalf("the run tests origin's head %s, not the local %s: %+v", pushed, stale, rec)
	}
	if rec.Status != CiStateSuccess {
		t.Fatalf("the pushed code has pushed.txt: %+v", rec)
	}
	if got := gitIn(t, dir, "rev-parse", "develop"); got != stale {
		t.Fatalf("the local branch is left as it is: %s", got)
	}
}

// #2949: a local branch ahead of its remote one (not pushed yet) tests its own commit; one diverged from it is refused,
// naming both commits.
func TestCiRunOnABranchAheadOrDivergedFromItsRemote(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"check","run":"true"}]}`)
	push := makeCiWithOrigin(t, dir)
	writeFile(t, filepath.Join(dir, "local.txt"), "local\n")
	gitIn(t, dir, "add", "-A")
	gitIn(t, dir, "commit", "-q", "-m", "local")
	ahead := gitIn(t, dir, "rev-parse", "develop")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "develop"})
	if rec.Sha != ahead || rec.Remote != "" {
		t.Fatalf("a branch ahead tests its own commit: %+v", rec)
	}
	pushed := push("other.txt")
	_, err := c.Start(CiRunRequest{Dir: dir, Branch: "develop"})
	if err == nil || !strings.Contains(err.Error(), "diverged") || !strings.Contains(err.Error(), ahead[:7]) || !strings.Contains(err.Error(), pushed[:7]) {
		t.Fatalf("a diverged branch is refused, naming both commits: %v", err)
	}
}

// #2949 (review H1): an agent's branch made with `git worktree add -b <branch> origin/develop` has origin/develop as its
// upstream until its first push. develop moving on says nothing about the branch: with no commit yet, and with its own
// commits not pushed, the run tests the local branch, never develop's head, and never refuses it as diverged.
func TestCiRunOnABranchTrackingDevelopTestsTheLocalBranch(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"check","run":"true"}]}`)
	push := makeCiWithOrigin(t, dir)
	tree := filepath.Join(t.TempDir(), "agent")
	gitIn(t, dir, "worktree", "add", "-q", "--track", "-b", "fix/1-x", tree, "origin/develop")
	if upstream := gitIn(t, dir, "rev-parse", "--abbrev-ref", "fix/1-x@{upstream}"); upstream != "origin/develop" {
		t.Fatalf("the fixture's branch tracks origin/develop: %s", upstream)
	}
	start := gitIn(t, tree, "rev-parse", "HEAD")
	push("moved.txt")
	gitIn(t, dir, "fetch", "-q", "origin")
	rec := startCi(t, c, dir, CiRunRequest{Branch: "fix/1-x"})
	if rec.Sha != start || rec.Remote != "" {
		t.Fatalf("a branch with no commit yet tests its own commit, not develop's head: %+v", rec)
	}
	writeFile(t, filepath.Join(tree, "mine.txt"), "mine\n")
	gitIn(t, tree, "add", "-A")
	gitIn(t, tree, "commit", "-q", "-m", "mine")
	mine := gitIn(t, tree, "rev-parse", "HEAD")
	rec = startCi(t, c, dir, CiRunRequest{Branch: "fix/1-x"})
	if rec.Sha != mine || rec.Remote != "" {
		t.Fatalf("an unpushed branch whose upstream moved is no divergence: %+v", rec)
	}
	// Once pushed under its own name, its own copy is the one compared.
	gitIn(t, tree, "push", "-q", "-u", "origin", "fix/1-x")
	if upstream := gitIn(t, dir, "rev-parse", "--abbrev-ref", "fix/1-x@{upstream}"); upstream != "origin/fix/1-x" {
		t.Fatalf("pushed with -u: %s", upstream)
	}
}

// FR-REL-007 (#2911): a release line is cut and moved by pushes, and nobody has it checked out: the local CI runs on its
// head on the remote, fetched when the run starts.
func TestCiRunOnAReleaseLineThatOnlyTheRemoteHolds(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"check","run":"test -f line.txt"}]}`)
	makeCiWithOrigin(t, dir)
	queue := filepath.Join(t.TempDir(), "line-clone")
	gitIn(t, dir, "clone", "-q", "-b", "develop", gitIn(t, dir, "remote", "get-url", "origin"), queue)
	gitIn(t, queue, "checkout", "-q", "-b", "rc-1.2.0")
	writeFile(t, filepath.Join(queue, "line.txt"), "line\n")
	gitIn(t, queue, "add", "-A")
	gitIn(t, queue, "commit", "-q", "-m", "fix(#5): on the line")
	gitIn(t, queue, "push", "-q", "origin", "rc-1.2.0")
	head := gitIn(t, queue, "rev-parse", "HEAD")
	if out := gitIn(t, dir, "branch", "--list", "-a", "*rc-1.2.0"); out != "" {
		t.Fatalf("the project knows the line before the run: %s", out)
	}
	rec := startCi(t, c, dir, CiRunRequest{Branch: "rc-1.2.0"})
	if rec.Sha != head || rec.Branch != "rc-1.2.0" || rec.Remote != "" || rec.Status != CiStateSuccess {
		t.Fatalf("the run tests the line's head on the remote: %+v", rec)
	}
	if _, err := c.Start(CiRunRequest{Dir: dir, Branch: "rc-9.9.9"}); err == nil || !strings.Contains(err.Error(), "not a commit") {
		t.Fatalf("a branch nobody holds is still refused: %v", err)
	}
}

// A branch name a remote cannot hold is never fetched: a revision expression (`a..b`), a lock file or a trailing slash is
// no branch (#3008, review).
func TestCiNeverFetchesAWordThatIsNoBranchName(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"jobs":[{"name":"check","run":"true"}]}`)
	makeCiWithOrigin(t, dir)
	var fetches []string
	plain := c.run
	c.run = func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "git" && len(args) > 0 && args[0] == "fetch" {
			fetches = append(fetches, strings.Join(args, " "))
		}
		return plain(ctx, dir, name, args...)
	}
	for _, word := range []string{"rc-1.2.0..develop", "rc-1.2.0.lock", "rc-1.2.0/"} {
		if _, ok, err := c.resolveRemoteOnly(context.Background(), dir, word); ok || err != nil {
			t.Fatalf("%q was read as a branch only the remote holds: %v", word, err)
		}
	}
	if len(fetches) != 0 {
		t.Fatalf("a word that is no branch name was fetched: %v", fetches)
	}
}

// #2949 (review L1): with --only, only the jobs asked for are carried over and named.
func TestCiCarryOverWithOnlyCarriesTheJobsAskedFor(t *testing.T) {
	t.Parallel()
	c, dir := makeCiFixture(t, `{"statuses":"github","jobs":[{"name":"check","run":"true"},{"name":"unit","run":"true"}]}`)
	gh := &ghPosts{accept: true}
	c.run = gh.run
	startCi(t, c, dir, CiRunRequest{Only: []string{"check"}})
	res, err := c.Start(CiRunRequest{Dir: dir, Only: []string{"check"}})
	if err != nil || res.Carried == nil || !slices.Equal(res.Carried.Jobs, []string{"check"}) {
		t.Fatalf("only check, the job asked for: %+v %v", res.Carried, err)
	}
}

func TestCiSameCodeFirstTry(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if !firstTry(dir, "post@x") || firstTry(dir, "post@x") || !firstTry(dir, "fetch@x") {
		t.Fatalf("each thing once per project and commit")
	}
}
