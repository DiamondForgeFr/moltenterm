// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"errors"
	"slices"
	"testing"
)

// FR-REV-037, #3072: a review that asked for changes, a review thread still open and threads nobody could read each stop
// the merge, at the plan and again at the click; unknown is never ready.

const (
	threadsOneOpen   = `{"totalCount":2,"nodes":[{"isResolved":true},{"isResolved":false}]}`
	threadsAllShut   = `{"totalCount":2,"nodes":[{"isResolved":true},{"isResolved":true}]}`
	threadsTruncated = `{"totalCount":300,"nodes":[{"isResolved":true}]}`
	threadsTruncOpen = `{"totalCount":300,"nodes":[{"isResolved":true},{"isResolved":false}]}`
)

func TestMergePlanReviewConditions(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name     string
		change   func(p *fakePr, g *fakeGh)
		blocking string
		code     string
		count    int
	}{
		{"changes requested", func(p *fakePr, g *fakeGh) { p.ReviewDecision = "CHANGES_REQUESTED" }, CheckIdReview, CheckCodeChanges, 0},
		{"a thread still open", func(p *fakePr, g *fakeGh) { g.threads = threadsOneOpen }, CheckIdThreads, CheckCodeThreadsOpen, 1},
		{"threads that cannot be read", func(p *fakePr, g *fakeGh) { g.threadsErr = errors.New("HTTP 403: Resource not accessible") },
			CheckIdThreads, CheckCodeThreadsUnread, 0},
		{"more threads than one read shows, none open among them", func(p *fakePr, g *fakeGh) { g.threads = threadsTruncated },
			CheckIdThreads, CheckCodeThreadsUnread, 0},
		{"more threads than one read shows, one open", func(p *fakePr, g *fakeGh) { g.threads = threadsTruncOpen },
			CheckIdThreads, CheckCodeThreadsOpen, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			pr := cleanPr()
			gh := &fakeGh{}
			tc.change(&pr, gh)
			gh.views = []fakePr{pr}
			m, dir, _ := testMerger(t, gh)
			plan, err := m.Plan(context.Background(), planReq(dir))
			if err != nil {
				t.Fatal(err)
			}
			if plan.CanMerge || plan.CanQueue || plan.Blocking != tc.blocking {
				t.Fatalf("the merge must be held by %s: %+v", tc.blocking, plan)
			}
			if c := checkOf(plan, tc.blocking); c.State != CheckFail || c.Code != tc.code || c.Count != tc.count {
				t.Errorf("check %s: %+v", tc.blocking, c)
			}
			if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id, Override: true}); err == nil {
				t.Errorf("a held plan must not merge, even confirmed")
			}
			if len(gh.writes()) != 0 {
				t.Errorf("nothing written: %v", gh.writes())
			}
		})
	}
}

// Every thread resolved, and a review that approved or did not decide, hold nothing.
func TestMergePlanReviewConditionsMet(t *testing.T) {
	t.Parallel()
	for _, decision := range []string{"", "APPROVED", "REVIEW_REQUIRED"} {
		pr := cleanPr()
		pr.ReviewDecision = decision
		gh := &fakeGh{views: []fakePr{pr}, threads: threadsAllShut}
		m, dir, _ := testMerger(t, gh)
		plan, err := m.Plan(context.Background(), planReq(dir))
		if err != nil {
			t.Fatal(err)
		}
		if !plan.CanMerge || plan.Blocking != "" {
			t.Fatalf("decision %q: nothing holds the merge: %+v", decision, plan)
		}
		if c := checkOf(plan, CheckIdThreads); c.State != CheckOk || c.Code != "" {
			t.Errorf("threads check: %+v", c)
		}
		if c := checkOf(plan, CheckIdReview); c.State != CheckOk {
			t.Errorf("review check: %+v", c)
		}
	}
}

// GitHub not answering is not "no thread open": the plan is not made, and the developer asks again.
func TestMergePlanThreadsReadNeedsGithub(t *testing.T) {
	t.Parallel()
	gh := &fakeGh{views: []fakePr{cleanPr()}, threadsErr: errors.New("HTTP 502: Bad Gateway")}
	m, dir, _ := testMerger(t, gh)
	if plan, err := m.Plan(context.Background(), planReq(dir)); err == nil {
		t.Fatalf("a plan was made while GitHub did not answer: %+v", plan)
	}
}

// The plan is asked for the head the row showed: another head is a failing row, whatever else is green.
func TestMergePlanHeadTheRowShowed(t *testing.T) {
	t.Parallel()
	gh := &fakeGh{views: []fakePr{cleanPr()}}
	m, dir, _ := testMerger(t, gh)
	moved := planReq(dir)
	moved.Head = oidB
	plan, err := m.Plan(context.Background(), moved)
	if err != nil {
		t.Fatal(err)
	}
	if plan.CanMerge || plan.Blocking != CheckIdHead {
		t.Fatalf("a head the row did not show holds the merge: %+v", plan)
	}
	if c := checkOf(plan, CheckIdHead); c.State != CheckFail || c.Code != CheckCodeHeadSince {
		t.Errorf("head check: %+v", c)
	}
	if plan.HeadOid != oidA {
		t.Errorf("the plan says the head GitHub has now: %+v", plan)
	}
	for _, shown := range []string{oidA, ""} {
		req := planReq(dir)
		req.Head = shown
		plan, err := m.Plan(context.Background(), req)
		if err != nil || !plan.CanMerge || checkOf(plan, CheckIdHead).Id != "" {
			t.Fatalf("head %q: the plan holds nothing, and says nothing about the head: %v %+v", shown, err, plan)
		}
	}
}

// A condition lost between the plan and the click stops the merge before it writes anything, and says which.
func TestMergeRefusesAConditionLostAtTheClick(t *testing.T) {
	t.Parallel()
	SetPostMerge(nil)
	changes := cleanPr()
	changes.ReviewDecision = "CHANGES_REQUESTED"
	cases := []struct {
		name     string
		gh       func() *fakeGh
		blocking string
		code     string
	}{
		{"a thread opened", func() *fakeGh {
			return &fakeGh{views: []fakePr{cleanPr()}, threadScript: []string{threadsAllShut, threadsOneOpen}}
		}, CheckIdThreads, CheckCodeThreadsOpen},
		{"the threads cannot be read any more", func() *fakeGh {
			return &fakeGh{views: []fakePr{cleanPr()}, threadScript: []string{threadsAllShut, `null`}}
		}, CheckIdThreads, CheckCodeThreadsUnread},
		{"a review asked for changes", func() *fakeGh {
			return &fakeGh{views: []fakePr{cleanPr(), changes}, threads: threadsAllShut}
		}, CheckIdReview, CheckCodeChanges},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gh := tc.gh()
			m, dir, _ := testMerger(t, gh)
			plan, err := m.Plan(context.Background(), planReq(dir))
			if err != nil || !plan.CanMerge {
				t.Fatalf("the plan starts clean: %v %+v", err, plan)
			}
			if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id}); err != nil {
				t.Fatal(err)
			}
			m.wait(testKey)
			state, _ := m.store.Get(testKey)
			merge := state.Merge
			if merge == nil || merge.State != MergeRefused || merge.Refused != RefusedCheck || merge.Code != MergeCodeCheck {
				t.Fatalf("refused on a check: %+v", merge)
			}
			if merge.Blocking == nil || merge.Blocking.Id != tc.blocking || merge.Blocking.Code != tc.code {
				t.Fatalf("the refusal names %s %s: %+v", tc.blocking, tc.code, merge.Blocking)
			}
			if len(gh.writes()) != 0 {
				t.Errorf("nothing merged: %v", gh.writes())
			}
		})
	}
}

// The developer's own pull request merges on their click without an approval: MoltenTerm never approves it for them
// (GitHub refuses an author's approval) and never claims one.
func TestMergeOfTheDevelopersOwnPrClaimsNoApproval(t *testing.T) {
	t.Parallel()
	SetPostMerge(nil)
	gh := &fakeGh{views: []fakePr{cleanPr()}, threads: threadsAllShut}
	m, dir, _ := testMerger(t, gh)
	plan, err := m.Plan(context.Background(), planReq(dir))
	if err != nil || !plan.CanMerge {
		t.Fatalf("an unapproved own PR with nothing open is mergeable: %v %+v", err, plan)
	}
	if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id}); err != nil {
		t.Fatal(err)
	}
	m.wait(testKey)
	state, _ := m.store.Get(testKey)
	if state.Merge == nil || state.Merge.State != MergeMerged {
		t.Fatalf("merged on the developer's click: %+v", state.Merge)
	}
	for _, write := range gh.writes() {
		if len(write) > 1 && write[0] == "pr" && write[1] != "merge" {
			t.Errorf("only the merge is written, never an approval or a review: %v", write)
		}
	}
}

// AC11: merging one part of a ticket closes nothing but what its own body closes. A part that says "Part of #420" leaves
// the parent ticket where it is, and a part that resolves its own sub-ticket hands the cleanup that sub-ticket alone.
func TestMergeOfAPartMovesNoTicketItDoesNotClose(t *testing.T) {
	serialTest(t, "installs the process-wide post-merge hook")
	cases := []struct {
		name string
		body string
		want []int
	}{
		{"names the parent as its whole", "The cards.\n\nPart of #420", nil},
		{"resolves its own sub-ticket", "The cards.\n\nPart of #420\nResolves #422", []int{422}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			hook := &fakeHook{}
			SetPostMerge(hook)
			defer SetPostMerge(nil)
			pr := cleanPr()
			pr.NoRefs, pr.Body = true, tc.body
			gh := &fakeGh{views: []fakePr{pr}, threads: threadsAllShut}
			m, dir, _ := testMerger(t, gh)
			plan, err := m.Plan(context.Background(), planReq(dir))
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(plan.closing, tc.want) {
				t.Errorf("the plan closes %v, want %v", plan.closing, tc.want)
			}
			if len(tc.want) == 0 && plan.Ticket != 0 {
				t.Errorf("a part that closes nothing names no ticket: %d", plan.Ticket)
			}
			if _, err := m.Merge(MergeRequest{PrKey: testKey, PlanId: plan.Id}); err != nil {
				t.Fatal(err)
			}
			m.wait(testKey)
			if len(hook.runs) != 1 || !slices.Equal(hook.runs[0].Closing, tc.want) {
				t.Errorf("the cleanup gets the issues the body closes, no other: %+v", hook.runs)
			}
		})
	}
}
