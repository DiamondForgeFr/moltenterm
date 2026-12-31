// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"slices"
	"strings"
	"testing"
)

// #2946: a rebase merge of a branch holding a merge commit. GitHub cannot rebase it (canBeRebased false while the PR
// is MERGEABLE and CLEAN) and refuses the merge with 405 "This branch can't be rebased"; the queue used to read only
// mergeable and mergeStateStatus, tried the merge and stopped on a bare "mergefailed" whose only way out was Try again.
// The second PR of the incident was stacked on the first and was ordered before it.

const allMethodsRepo = `{"allow_merge_commit":true,"allow_squash_merge":true,"allow_rebase_merge":true}`

func (f *batchFixture) originGit(input string, args ...string) string {
	f.t.Helper()
	out, err := forecastTestGit(context.Background(), []byte(input), nil, append([]string{"--git-dir", f.hub.origin}, args...)...)
	if err != nil {
		f.t.Fatalf("git %v: %v", args, err)
	}
	return strings.TrimSpace(string(out))
}

// setHead moves PR number's branch on origin to head, whose checks passed, and binds the PR to it.
func (f *batchFixture) setHead(number int, head string) {
	f.t.Helper()
	old := f.originGit("", "rev-parse", "refs/heads/"+f.hub.prs[number].branch)
	f.originGit("", "update-ref", "refs/heads/"+f.hub.prs[number].branch, head, old)
	f.hub.initial[head] = true
	pr := f.prs[number]
	pr.HeadOid = head
	f.prs[number] = pr
}

// withMergeCommit gives PR number's branch a merge commit, as when another line of work was merged into it to resolve
// a conflict: a side commit develop lacks, merged into the branch.
func (f *batchFixture) withMergeCommit(number int) string {
	return f.mergeInto(number, false)
}

// withEvilMerge: the same, but the merge commit also adds a file of its own (an edit made while merging, a conflict
// resolution): a straight line of the branch's other commits loses it.
func (f *batchFixture) withEvilMerge(number int) string {
	return f.mergeInto(number, true)
}

func (f *batchFixture) addFile(tree string, name string, content string) string {
	blob := f.originGit(content, "hash-object", "-w", "--stdin")
	return f.originGit(f.originGit("", "ls-tree", tree)+"\n100644 blob "+blob+"\t"+name+"\n", "mktree")
}

func (f *batchFixture) mergeInto(number int, evil bool) string {
	f.t.Helper()
	f.hub.lock.Lock()
	defer f.hub.lock.Unlock()
	head := f.originGit("", "rev-parse", "refs/heads/"+f.hub.prs[number].branch)
	base := f.originGit("", "rev-parse", "refs/heads/develop")
	side := f.originGit("", "commit-tree", f.addFile(base, "side.txt", "side\n"), "-p", base, "-m", "side work")
	tree := strings.SplitN(f.originGit("", "merge-tree", "--write-tree", head, side), "\n", 2)[0]
	if evil {
		tree = f.addFile(tree, "evil.txt", "made in the merge\n")
	}
	merge := f.originGit("", "commit-tree", tree, "-p", head, "-p", side, "-m", "Merge side work into the branch")
	f.setHead(number, merge)
	return merge
}

// stackOn rebuilds PR top's branch on PR bottom's head: top's change in one commit over bottom's.
func (f *batchFixture) stackOn(top int, bottom int) string {
	f.t.Helper()
	f.hub.lock.Lock()
	defer f.hub.lock.Unlock()
	under := f.originGit("", "rev-parse", "refs/heads/"+f.hub.prs[bottom].branch)
	over := f.originGit("", "rev-parse", "refs/heads/"+f.hub.prs[top].branch)
	tree := strings.SplitN(f.originGit("", "merge-tree", "--write-tree", under, over), "\n", 2)[0]
	head := f.originGit("", "commit-tree", tree, "-p", under, "-m", "stacked on the other PR")
	f.setHead(top, head)
	return head
}

func (f *batchFixture) startRebase(prs ...BatchPr) {
	f.t.Helper()
	f.startWith(MergeMethodRebase, prs...)
}

func (f *batchFixture) startWith(method string, prs ...BatchPr) {
	f.t.Helper()
	var order []int
	for _, pr := range prs {
		order = append(order, pr.Number)
	}
	if _, err := f.runner.Add(QueueAddRequest{Dir: f.dir, Repo: testRepo, Base: "develop", Method: method, Prs: prs,
		Source: BatchSourceBatch, Order: order, WorkspaceId: "ws"}); err != nil {
		f.t.Fatal(err)
	}
}

func TestBatchRebaseRefusedOnAMergeCommitStopsWithItsOwnReason(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	f.hub.repo = allMethodsRepo
	f.withMergeCommit(1)
	f.startRebase(f.prs[1])
	run := f.waitEnd()
	one := itemOf(run, 1)
	if one.State != BatchItemStopped || one.Reason != BatchReasonCannotRebase {
		t.Fatalf("#1 ended %s (%s), want stopped on cannotrebase, not mergefailed: %+v", one.State, one.Reason, one)
	}
	if english, msg := batchReasonText(one, "develop"); !one.MergeCommit || !strings.Contains(english, "merge commit") || msg.Code != "notif.review.batch.why.cannotrebase" {
		t.Errorf("the merge commit is the cause: %v, %q %+v", one.MergeCommit, english, msg)
	}
	if !strings.Contains(one.Detail, "can't be rebased") {
		t.Errorf("Details keeps GitHub's words: %q", one.Detail)
	}
	if len(f.hub.merged()) != 0 {
		t.Errorf("nothing merges: %v", f.hub.merged())
	}
}

func TestBatchChecksCanBeRebasedBeforeTheMerge(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[1].tellsRebaseable = true })
	f.hub.repo = allMethodsRepo
	f.withMergeCommit(1)
	f.startRebase(f.prs[1])
	run := f.waitEnd()
	one := itemOf(run, 1)
	if one.State != BatchItemStopped || one.Reason != BatchReasonCannotRebase {
		t.Fatalf("#1 ended %s (%s), want stopped on cannotrebase: %+v", one.State, one.Reason, one)
	}
	if one.Detail != "" {
		t.Errorf("stopped before the merge, so GitHub refused nothing: %q", one.Detail)
	}
}

func TestBatchRebaseWithTheAgentMakesTheBranchLinearThenMergesIt(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[1].tellsRebaseable = true })
	f.hub.repo = allMethodsRepo
	f.withMergeCommit(1)
	f.startRebase(f.prs[1])
	if one := itemOf(f.waitEnd(), 1); one.Reason != BatchReasonCannotRebase {
		t.Fatalf("#1 stopped on %s, want cannotrebase", one.Reason)
	}
	// Rebase with the agent, from the stopped row: the PR goes back alone, made a straight line first.
	pr := f.prs[1]
	pr.Linear = true
	f.startRebase(pr)
	run := f.waitEnd()
	one := itemOf(run, 1)
	if one.State != BatchItemMerged {
		t.Fatalf("#1 ended %s (%s), want merged once rebased: %+v", one.State, one.Reason, one)
	}
	if one.Linear || one.Rebases != 1 || f.agent.started != 1 {
		t.Errorf("the agent rebased it once: linear %v, %d rebases, agent started %d times", one.Linear, one.Rebases, f.agent.started)
	}
	if f.hub.methods[1] != MergeMethodRebase {
		t.Errorf("merged with %q, want the rebase it was validated with", f.hub.methods[1])
	}
	if f.hub.checksAtMerge[1] != hubCheckSuccess {
		t.Errorf("merged while its checks were %s", f.hub.checksAtMerge[1])
	}
}

// Review M1: dropping the merge commit drops what was made in it, with no conflict to say so. The queue compares the
// straight line with the old head merged on the same base and stops instead of merging a tree nobody validated.
func TestBatchStopsAStraightLineThatLostWhatTheMergeCommitMade(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	f.hub.repo = allMethodsRepo
	f.withEvilMerge(1)
	pr := f.prs[1]
	pr.Linear = true
	f.startRebase(pr)
	run := f.waitEnd()
	one := itemOf(run, 1)
	if one.State != BatchItemStopped || one.Reason != BatchReasonLinearChanged || !slices.Equal(one.Names, []string{batchLinearTree}) {
		t.Fatalf("#1 ended %s (%s %v), want stopped: the line lost evil.txt", one.State, one.Reason, one.Names)
	}
	if len(f.hub.merged()) != 0 {
		t.Fatalf("merged a tree nobody validated: %v", f.hub.merged())
	}
	if one.Valid != f.prs[1].HeadOid {
		t.Errorf("the validation moved to the unchecked push: %s", one.Valid)
	}
	// The row's restore command needs the head before the push and the commit pushed.
	f.hub.lock.Lock()
	pushed := f.hub.mustGit("rev-parse", "refs/heads/"+f.hub.prs[1].branch)
	f.hub.lock.Unlock()
	if one.Head != f.prs[1].HeadOid || one.Detail != pushed || pushed == one.Head {
		t.Errorf("head %s and detail %s, want the original head and the pushed %s", one.Head, one.Detail, pushed)
	}
}

// Re-review (3): the agent force-pushes the branch the queue was sent only while GitHub still names it for the PR.
func TestBatchDoesNotForcePushABranchGitHubNoLongerNames(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	three := f.prs[3]
	three.HeadRef = "feature/3-sent"
	f.prs[3] = three
	f.start(2, 3)
	run := f.waitEnd()
	got := itemOf(run, 3)
	if got.State != BatchItemStopped || got.Reason != BatchReasonBranchMismatch || !slices.Equal(got.Names, []string{"feature/3-three"}) {
		t.Fatalf("#3 ended %s (%s %v), want stopped on the branch GitHub names", got.State, got.Reason, got.Names)
	}
	if f.agent.started != 0 {
		t.Fatalf("the agent was handed a branch GitHub no longer names")
	}
}

func TestLinearChangedRefusesAPushThatStillHoldsAMergeCommit(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	merge := f.withMergeCommit(1)
	fgit(t, f.dir, "fetch", "-q", "origin")
	run := BatchRun{Dir: f.dir, Repo: testRepo, Base: "develop"}
	if got := f.runner.linearChanged(run, merge, merge); got != batchLinearMerges {
		t.Fatalf("a push holding a merge commit reads %q, want merges", got)
	}
	if got := f.runner.linearChanged(run, merge, strings.Repeat("e", 40)); got != batchLinearTree {
		t.Fatalf("a push git cannot find reads %q, want a stop", got)
	}
}

// Security: a fork's author chooses the branch name, which the agent's brief pastes into shell commands.
func TestBatchNeverHandsTheAgentABranchNameAShellWouldRun(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	// A name git and the queue's own ref check both take: no space, but a backtick and a $( a shell would run.
	evil := "feature/3-`id`$(id)"
	f.hub.lock.Lock()
	head := f.hub.mustGit("rev-parse", "refs/heads/"+f.hub.prs[3].branch)
	f.hub.mustGit("update-ref", "refs/heads/"+evil, head)
	f.hub.prs[3].branch = evil
	f.hub.lock.Unlock()
	three := f.prs[3]
	three.HeadRef = evil
	f.prs[3] = three
	f.start(2, 3)
	run := f.waitEnd()
	if got := itemOf(run, 3); got.State != BatchItemStopped || got.Reason != BatchReasonUnsafeBranch {
		t.Fatalf("#3 ended %s (%s), want stopped on its branch name", got.State, got.Reason)
	}
	if f.agent.started != 0 {
		t.Fatalf("the agent was handed the branch name")
	}
	for _, name := range []string{"feature/1-x", "fix/2946-merge-queue", "release/v1.0.0"} {
		if !safeBranchName(name) {
			t.Errorf("%q is refused", name)
		}
	}
	for _, name := range []string{"a`b`", "a$(b)", "a;b", "a b", "-x", "a..b", "a'b", "a\"b", "a|b", ""} {
		if safeBranchName(name) {
			t.Errorf("%q is taken", name)
		}
	}
}

// Review L2: the agent cannot push to a fork; the queue says so instead of starting it.
func TestBatchDoesNotStartTheAgentForAFork(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, func(prs map[int]*hubPr) { prs[3].fork = true })
	f.start(2, 3)
	run := f.waitEnd()
	got := itemOf(run, 3)
	if got.State != BatchItemStopped || got.Reason != BatchReasonFork || !got.Fork {
		t.Fatalf("#3 ended %s (%s, fork %v), want stopped as a fork", got.State, got.Reason, got.Fork)
	}
	if f.agent.started != 0 {
		t.Fatalf("the agent was started for a fork")
	}
}

// Review M4: a base that left the queue, or was never in it, is read again on GitHub before the stacked PR stops.
func TestBatchStackedPrGoesOnOnceItsBaseIsMergedOnGitHub(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	f.stackOn(4, 1)
	four := f.prs[4]
	four.On = []int{1}
	f.startWith("merge", four)
	if got := itemOf(f.waitEnd(), 4); got.Reason != BatchReasonStacked || !slices.Equal(got.Names, []string{"1"}) {
		t.Fatalf("#4 ended %s (%s %v), want stopped while #1 is open", got.State, got.Reason, got.Names)
	}
	f.hub.lock.Lock()
	head := f.hub.mustGit("rev-parse", "refs/heads/"+f.hub.prs[1].branch)
	if err := f.hub.merge(1, []string{"--merge", "--match-head-commit", head}); err != nil {
		t.Fatal(err)
	}
	f.hub.lock.Unlock()
	f.startWith("merge", four)
	run := f.waitEnd()
	if got := itemOf(run, 4); got.State != BatchItemMerged {
		t.Fatalf("#4 ended %s (%s), want merged now #1 is", got.State, got.Reason)
	}
}

func TestBatchNeverMergesAStackedPrBeforeItsBase(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	f.stackOn(4, 1)
	four := f.prs[4]
	four.On = []int{1}
	// The order sent puts the stacked PR first, as the incident's did: the queue still merges its base first.
	if _, err := f.runner.Add(QueueAddRequest{Dir: f.dir, Repo: testRepo, Base: "develop", Method: "merge", Prs: []BatchPr{four, f.prs[1]},
		Source: BatchSourceBatch, Order: []int{4, 1}, WorkspaceId: "ws"}); err != nil {
		t.Fatal(err)
	}
	run := f.waitEnd()
	if got := f.hub.merged(); !slices.Equal(got, []int{1, 4}) {
		t.Fatalf("merged %v, want 1 then the PR stacked on it: %+v", got, run)
	}
}

func TestBatchStopsAStackedPrWhoseBaseWasNotMerged(t *testing.T) {
	t.Parallel()
	f := newBatchFixture(t, nil)
	f.hub.repo = allMethodsRepo
	f.withMergeCommit(1)
	f.stackOn(4, 1)
	four := f.prs[4]
	four.On = []int{1}
	f.startRebase(f.prs[1], four)
	run := f.waitEnd()
	if one := itemOf(run, 1); one.Reason != BatchReasonCannotRebase {
		t.Fatalf("#1 stopped on %s, want cannotrebase", one.Reason)
	}
	got := itemOf(run, 4)
	if got.State != BatchItemStopped || got.Reason != BatchReasonStacked || !slices.Equal(got.Names, []string{"1"}) {
		t.Fatalf("#4 ended %s (%s %v), want stopped as stacked on #1", got.State, got.Reason, got.Names)
	}
	if len(f.hub.merged()) != 0 {
		t.Errorf("nothing merges: %v", f.hub.merged())
	}
}
