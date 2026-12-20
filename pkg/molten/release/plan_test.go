// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"strings"
	"testing"
)

// The board of #416: v1.0.0 released, milestone v1.0.1 finished and untagged, milestone v1.1.0 with open issues, and a
// feat commit since v1.0.0.
const board416 = `[
    {"number": 8, "title": "v1.1.0", "html_url": "https://m/8", "open_issues": 15},
    {"number": 7, "title": "v1.0.1", "html_url": "https://m/7", "open_issues": 0}
]`

func makeReleasedFixture(t *testing.T) *fixture {
	t.Helper()
	f := makeFixture(t)
	gitIn(t, f.checkout, "tag", "v1.0.0")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "v1.0.0")
	f.commitOnDevelop(t, "fix(#880): a crash")
	f.commitOnDevelop(t, "feat(#883): a feature")
	return f
}

func TestPlanProposesTheFinishedMilestone(t *testing.T) {
	t.Parallel()
	f := makeReleasedFixture(t)
	f.gh.milestones = board416
	reports, err := f.env().Plan(context.Background(), []string{"rc", "public"}, "")
	mustRun(t, f, "plan", err)
	rc, public := reports[0], reports[1]
	if public.Tag != "v1.0.1" || public.How != HowMilestone || public.CommitsSuggest != "1.1.0" {
		t.Fatalf("public plan: %+v", public)
	}
	if !strings.Contains(public.Mismatch, "suggest 1.1.0 (a minor version); milestone v1.0.1 declares 1.0.1") {
		t.Fatalf("mismatch: %q", public.Mismatch)
	}
	if public.Milestone == nil || public.Milestone.Title != "v1.0.1" || len(public.Milestone.Issues) != 0 {
		t.Fatalf("public milestone: %+v", public.Milestone)
	}
	if rc.Tag != "v1.0.1-1" || rc.How != HowMilestone {
		t.Fatalf("rc plan: %+v", rc)
	}
	if public.Reason != "Milestone v1.0.1 is finished and not tagged yet." {
		t.Fatalf("reason: %q", public.Reason)
	}
}

func TestPlanProposesTheMilestoneEvenWithOpenIssuesAndSaysNothingWhenTheCommitsAgree(t *testing.T) {
	t.Parallel()
	f := makeReleasedFixture(t)
	f.gh.milestones = `[{"number": 8, "title": "v1.1.0", "html_url": "https://m/8", "open_issues": 15}]`
	reports, err := f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	if reports[0].Tag != "v1.1.0" || reports[0].How != HowMilestone || reports[0].Source != "v1.1.0" || reports[0].Mismatch != "" || reports[0].CommitsSuggest != "" {
		t.Fatalf("the next milestone is the proposal, and the commits that agree say nothing: %+v", reports[0])
	}

	f.gh.milestones = `[]`
	reports, err = f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	if reports[0].Tag != "v1.1.0" || reports[0].How == HowMilestone {
		t.Fatalf("without milestones, the commit-derived version: %+v", reports[0])
	}

	// An explicit version is never replaced, and a milestone already tagged is not proposed again.
	f.gh.milestones = board416
	reports, err = f.env().Plan(context.Background(), []string{"public"}, "2.0.0")
	mustRun(t, f, "plan --version", err)
	if reports[0].Tag != "v2.0.0" || reports[0].How == HowMilestone {
		t.Fatalf("explicit version: %+v", reports[0])
	}
	gitIn(t, f.checkout, "tag", "v1.0.1")
	reports, err = f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan after v1.0.1", err)
	if reports[0].Tag != "v1.1.0" || reports[0].Source != "v1.1.0" {
		t.Fatalf("a tagged milestone was proposed again: %+v", reports[0])
	}
}

// The board of #2971 (SaaSFoundryAI on develop): v1.5.0 released, fixes only since, milestone v1.6.0 open and due
// 2026-12-31 with 35 open issues, v1.7.0 undated and empty, and a "next" bucket.
const board2971 = `[
    {"number": 14, "title": "next", "html_url": "https://m/14", "open_issues": 3, "due_on": null},
    {"number": 13, "title": "v1.7.0", "html_url": "https://m/13", "open_issues": 0, "due_on": null},
    {"number": 12, "title": "v1.6.0", "html_url": "https://m/12", "open_issues": 35, "due_on": "2026-12-31T08:00:00Z"}
]`

func makeFixesOnlyFixture(t *testing.T, subjects ...string) *fixture {
	t.Helper()
	f := makeFixture(t)
	gitIn(t, f.checkout, "tag", "v1.5.0")
	gitIn(t, f.checkout, "push", "--quiet", "origin", "v1.5.0")
	for _, subject := range subjects {
		f.commitOnDevelop(t, subject)
	}
	return f
}

func TestPlanProposesTheOpenDatedMilestoneOverAPatch(t *testing.T) {
	t.Parallel()
	f := makeFixesOnlyFixture(t, "fix(#2960): a crash", "fix(#2961): a typo")
	f.gh.milestones = board2971
	reports, err := f.env().Plan(context.Background(), []string{"rc", "public"}, "")
	mustRun(t, f, "plan", err)
	rc, public := reports[0], reports[1]
	if public.Tag != "v1.6.0" || public.How != HowMilestone || public.CommitsSuggest != "1.5.1" {
		t.Fatalf("public plan: %+v", public)
	}
	if public.Reason != "Milestone v1.6.0 is open and due 2026-12-31 (35 open issue(s))." {
		t.Fatalf("reason: %q", public.Reason)
	}
	if public.Mismatch != "the commits since v1.5.0 suggest 1.5.1 (a patch version); milestone v1.6.0 declares 1.6.0" {
		t.Fatalf("both numbers must be said: %q", public.Mismatch)
	}
	if public.Milestone == nil || public.Milestone.Title != "v1.6.0" {
		t.Fatalf("the plan must ship the dated milestone: %+v", public.Milestone)
	}
	if rc.Tag != "v1.6.0-1" || rc.How != HowMilestone {
		t.Fatalf("rc plan: %+v", rc)
	}
}

func TestPlanNamesTheOpenDatedMilestoneWhenTheCommitsJustifyNothing(t *testing.T) {
	t.Parallel()
	f := makeFixesOnlyFixture(t, "chore(#2962): bump dependencies")
	f.gh.milestones = board2971
	reports, err := f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	r := reports[0]
	if r.Tag != "v1.6.0" || r.How != HowMilestone || r.CommitsSuggest != "" || r.Mismatch != "" {
		t.Fatalf("public plan: %+v", r)
	}
	if r.Reason != "Milestone v1.6.0 is open and due 2026-12-31 (35 open issue(s)) (the commits alone justify no release)." {
		t.Fatalf("reason: %q", r.Reason)
	}
}

func TestPlanSaysBothWhenTheCommitsNeedMoreThanTheMilestone(t *testing.T) {
	t.Parallel()
	f := makeFixesOnlyFixture(t, "fix(#2963): a crash", "feat(#2964)!: drop the old settings")
	f.gh.milestones = `[{"number": 12, "title": "v1.5.1", "html_url": "https://m/12", "open_issues": 2, "due_on": "2026-12-24T00:00:00Z"}]`
	reports, err := f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	r := reports[0]
	if r.Tag != "v1.5.1" || r.How != HowMilestone || r.CommitsSuggest != "2.0.0" {
		t.Fatalf("public plan: %+v", r)
	}
	want := "the commits since v1.5.0 suggest 2.0.0 (a major version); milestone v1.5.1 declares 1.5.1, which understates the changes: release with --version 2.0.0 to follow the commits"
	if r.Mismatch != want {
		t.Fatalf("mismatch:\n got %q\nwant %q", r.Mismatch, want)
	}
}

// The order of #2971 and #2976, as `molten release plan` says it: a due date never lets a higher version jump over the lowest
// one, an open milestone without a due date is still the proposal when none is finished, and a finished one above it takes
// its place.
func TestPlanProposesTheNextMilestoneInTheOrderOfTheSharedRule(t *testing.T) {
	t.Parallel()
	f := makeFixesOnlyFixture(t, "fix(#2965): a crash")
	f.gh.milestones = `[
        {"number": 12, "title": "v1.5.1", "html_url": "https://m/12", "open_issues": 4, "due_on": null},
        {"number": 13, "title": "v1.6.0", "html_url": "https://m/13", "open_issues": 9, "due_on": "2026-12-31T00:00:00Z"}
    ]`
	reports, err := f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	if reports[0].Tag != "v1.5.1" || reports[0].How != HowMilestone || reports[0].Mismatch != "" {
		t.Fatalf("the undated next milestone, which the commits agree with: %+v", reports[0])
	}

	f.gh.milestones = `[{"number": 13, "title": "v1.6.0", "html_url": "https://m/13", "open_issues": 9, "due_on": null}]`
	reports, err = f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	if reports[0].Tag != "v1.6.0" || reports[0].How != HowMilestone || reports[0].CommitsSuggest != "1.5.1" ||
		reports[0].Reason != "Milestone v1.6.0 is open (9 open issue(s))." {
		t.Fatalf("an undated open milestone is the proposal, the commits a note: %+v", reports[0])
	}

	f.gh.milestones = `[
        {"number": 13, "title": "v1.6.0", "html_url": "https://m/13", "open_issues": 9, "due_on": null},
        {"number": 14, "title": "v1.7.0", "html_url": "https://m/14", "open_issues": 0, "due_on": null}
    ]`
	reports, err = f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	if reports[0].Tag != "v1.7.0" || reports[0].How != HowMilestone || reports[0].CommitsSuggest != "1.5.1" ||
		reports[0].Reason != "Milestone v1.7.0 is finished and not tagged yet." {
		t.Fatalf("an open milestone without a due date gives way to a finished one above it: %+v", reports[0])
	}
	if reports[0].Milestone == nil || reports[0].Milestone.Title != "v1.7.0" {
		t.Fatalf("the plan ships the milestone it proposes: %+v", reports[0].Milestone)
	}
}

// The one rule says the same on every surface: `molten release plan` reads Propose, which the table of vectors pins.
func TestPlanSaysWhatTheSharedRuleSaysUnderAReleaseLine(t *testing.T) {
	t.Parallel()
	f, _ := makeChainFixture(t)
	f.gh.milestones = `[
        {"number": 8, "title": "v1.0.1", "html_url": "https://m/8", "open_issues": 0},
        {"number": 9, "title": "1.1.0", "html_url": "https://m/9", "open_issues": 3}
    ]`
	reports, err := f.env().Plan(context.Background(), []string{"rc", "public"}, "")
	mustRun(t, f, "plan", err)
	rc, public := reports[0], reports[1]
	if public.Base != hubMilestone || public.How != HowLine || public.Source != hubLine || rc.How != HowLine || rc.Tag != "v1.1.0-1" {
		t.Fatalf("a line carries its version over a milestone: %+v %+v", rc, public)
	}
}

func TestFinishedMilestonePicksTheNextDeclaredRelease(t *testing.T) {
	t.Parallel()
	f := makeReleasedFixture(t)
	f.gh.milestones = `[
        {"number": 9, "title": "v1.2.0", "html_url": "https://m/9", "open_issues": 0},
        {"number": 7, "title": "Milestone v1.0.1", "html_url": "https://m/7", "open_issues": 0},
        {"number": 3, "title": "v0.9.0", "html_url": "https://m/3", "open_issues": 0},
        {"number": 4, "title": "Later", "html_url": "https://m/4", "open_issues": 0}
    ]`
	reports, err := f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	if reports[0].Tag != "v1.0.1" {
		t.Fatalf("want the lowest finished milestone above the last release: %+v", reports[0])
	}
}
