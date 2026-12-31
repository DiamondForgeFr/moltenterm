// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

// #2946: GitHub cannot rebase a branch that holds a merge commit (canBeRebased false while mergeable is MERGEABLE and
// the merge state CLEAN). Validate reads it before the developer validates, says it, and keeps the two ways out: the
// agent's linear rebase, or another method.

func TestMergePlanFlagsABranchGitHubCannotRebase(t *testing.T) {
	t.Parallel()
	gh := &fakeGh{views: []fakePr{cleanPr()}, repo: allMethodsRepo, rebaseable: "false", mergeCommits: "abc\n"}
	m, dir, _ := testMerger(t, gh)
	plan, err := m.Plan(context.Background(), planReq(dir))
	if err != nil {
		t.Fatal(err)
	}
	if !plan.CannotRebase || !plan.MergeCommit {
		t.Fatalf("the plan does not flag the branch GitHub cannot rebase: %+v", plan)
	}
	check := checkOf(plan, CheckIdRebase)
	if check.State != CheckInfo || check.Code != CheckCodeMergeCommit || check.Base != "develop" {
		t.Errorf("the rebase check says why: %+v", check)
	}
	// The other methods stay: merging with one of them is a way out.
	if !plan.CanMerge || !slices.Contains(plan.Methods, MergeMethodSquash) || !slices.Contains(plan.Methods, "merge") {
		t.Errorf("another method stays open: canmerge %v, methods %v", plan.CanMerge, plan.Methods)
	}
	if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id, Method: MergeMethodRebase}); err == nil || !strings.Contains(err.Error(), MergeErrCannotRebase) {
		t.Fatalf("a rebase merge of that plan is refused before GitHub is asked: %v", err)
	}
	if len(gh.writes()) != 0 {
		t.Fatalf("nothing is sent to GitHub: %v", gh.writes())
	}
	if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id, Method: MergeMethodSquash}); err != nil {
		t.Fatalf("a squash of the same plan goes: %v", err)
	}
	m.wait(testKey)
	state, _ := m.store.Get(testKey)
	if state.Merge == nil || state.Merge.State != MergeMerged {
		t.Fatalf("the squash merged: %+v", state.Merge)
	}
}

func TestMergePlanFlagsNothingWhenGitHubCanRebaseOrDoesNotSay(t *testing.T) {
	t.Parallel()
	for _, answer := range []string{"true", "null", ""} {
		gh := &fakeGh{views: []fakePr{cleanPr()}, repo: allMethodsRepo, rebaseable: answer}
		m, dir, _ := testMerger(t, gh)
		plan, err := m.Plan(context.Background(), planReq(dir))
		if err != nil {
			t.Fatal(err)
		}
		if plan.CannotRebase || checkOf(plan, CheckIdRebase).Id != "" {
			t.Errorf("rebaseable %q flags the plan: %+v", answer, plan)
		}
	}
}

func TestMergeRefusedAsCannotBeRebasedHasItsOwnCode(t *testing.T) {
	t.Parallel()
	gh := &fakeGh{views: []fakePr{cleanPr()}, repo: allMethodsRepo,
		mergeErr: errors.New("GraphQL: This branch can't be rebased (mergePullRequest)")}
	m, dir, _ := testMerger(t, gh)
	plan, err := m.Plan(context.Background(), planReq(dir))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id, Method: MergeMethodRebase}); err != nil {
		t.Fatal(err)
	}
	m.wait(testKey)
	state, _ := m.store.Get(testKey)
	if state.Merge == nil || state.Merge.State != MergeFailed || state.Merge.Code != MergeCodeCannotRebase {
		t.Fatalf("the refusal reads as cannotrebase, not a bare merge error: %+v", state.Merge)
	}
	if !strings.Contains(state.Merge.Error, "can't be rebased") {
		t.Errorf("GitHub's words are kept: %q", state.Merge.Error)
	}
}
