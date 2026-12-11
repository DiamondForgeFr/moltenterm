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
	f.t.Helper()
	f.hub.lock.Lock()
	defer f.hub.lock.Unlock()
	head := f.originGit("", "rev-parse", "refs/heads/"+f.hub.prs[number].branch)
	base := f.originGit("", "rev-parse", "refs/heads/develop")
	blob := f.originGit("side\n", "hash-object", "-w", "--stdin")
	sideTree := f.originGit(f.originGit("", "ls-tree", base)+"\n100644 blob "+blob+"\tside.txt\n", "mktree")
	side := f.originGit("", "commit-tree", sideTree, "-p", base, "-m", "side work")
	tree := strings.SplitN(f.originGit("", "merge-tree", "--write-tree", head, side), "\n", 2)[0]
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
	var order []int
	for _, pr := range prs {
		order = append(order, pr.Number)
	}
	if _, err := f.runner.Add(QueueAddRequest{Dir: f.dir, Repo: testRepo, Base: "develop", Method: MergeMethodRebase, Prs: prs,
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
