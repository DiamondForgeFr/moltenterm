// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

// Where a ticket is built from (AC-1) and what the line and the trunk hold of each other (AC-4, AC-5).

func TestTicketBaseOfTheFrozenMilestoneIsTheLine(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.milestoneOf = map[int]string{2: hubMilestone, 5: "1.2.0", 6: "Milestone v1.1.0"}
	ctx := context.Background()

	line, err := e.TicketBase(ctx, 2)
	mustRun(t, f, "ticket base", err)
	if line.From != TicketFromLine || line.Base != "origin/"+hubLine || line.Target != hubLine || line.Line != hubLine || line.Version != hubMilestone || line.Milestone != hubMilestone {
		t.Fatalf("a ticket of the frozen milestone: %+v", line)
	}
	titled, err := e.TicketBase(ctx, 6)
	mustRun(t, f, "ticket base of a titled milestone", err)
	if titled.From != TicketFromLine || titled.Target != hubLine {
		t.Fatalf("the milestone's title is read as the version: %+v", titled)
	}
	for _, c := range []struct {
		ticket int
		reason string
	}{{5, "is not the frozen version"}, {9, "has no milestone"}} {
		trunk, err := e.TicketBase(ctx, c.ticket)
		mustRun(t, f, "ticket base of another ticket", err)
		if trunk.From != TicketFromTrunk || trunk.Base != "origin/develop" || trunk.Target != "develop" || trunk.Line != "" || !strings.Contains(trunk.Reason, c.reason) {
			t.Fatalf("a ticket of another milestone: %+v", trunk)
		}
	}
	if _, err := e.TicketBase(ctx, 0); err == nil {
		t.Fatalf("no ticket named, no answer")
	}
}

func TestTicketBaseTargetsTheProjectsPullRequestBranch(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	writeFile(t, filepath.Join(f.checkout, ".saasfoundry.json"), `{"workflow":{"prTargetBranch":"integration"}}`)
	h.milestoneOf = map[int]string{5: "1.2.0", 2: hubMilestone}
	other, err := e.TicketBase(context.Background(), 5)
	mustRun(t, f, "ticket base", err)
	if other.Base != "origin/develop" || other.Target != "integration" {
		t.Fatalf("a trunk ticket's pull request goes where the project's go: %+v", other)
	}
	line, err := e.TicketBase(context.Background(), 2)
	mustRun(t, f, "ticket base of a fix", err)
	if line.Target != hubLine {
		t.Fatalf("a fix of the frozen milestone goes to the line whatever the project's target: %+v", line)
	}
}

func TestTicketBaseWithoutALineOrOffGithub(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	h := makeCarryHub(f)
	h.milestoneOf = map[int]string{2: hubMilestone}
	e, _ := f.loggedEnv(h.answer)
	noLine, err := e.TicketBase(context.Background(), 2)
	mustRun(t, f, "ticket base", err)
	if noLine.From != TicketFromTrunk || !strings.Contains(noLine.Reason, "no release line is open") {
		t.Fatalf("without a line: %+v", noLine)
	}
	f.github = false
	off, err := e.TicketBase(context.Background(), 2)
	mustRun(t, f, "ticket base off GitHub", err)
	if off.From != TicketFromTrunk || !strings.Contains(off.Reason, "not on GitHub") || len(h.calls) != 0 {
		t.Fatalf("off GitHub: %+v", off)
	}
}

func TestLineReportListsWhatIsNotOnTheTrunkYet(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	pushed := h.landPush(t, hubLine, "fix(#4): a hotfix pushed straight", "hot.txt", "hot\n")
	h.landMerge(t, hubLine, 52, 3, "fix(#3): a leak", "leak.txt", "fixed\n")
	ctx := context.Background()

	report, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if report == nil || report.Line != hubLine || report.Version != hubMilestone || report.Trunk != "develop" || len(report.NotOnTrunk) != 3 {
		t.Fatalf("the report: %+v", report)
	}
	for i, want := range []struct {
		source string
		pr     int
		ref    string
		ticket int
	}{{LineSourcePr, 50, "50", 2}, {LineSourcePush, 0, pushed, 4}, {LineSourcePr, 52, "52", 3}} {
		got := report.NotOnTrunk[i]
		if got.Source != want.source || got.Pr != want.pr || got.Ref != want.ref || got.Ticket != want.ticket || got.State != LineStatePending || got.Carry != nil || len(got.Commits) != 1 {
			t.Fatalf("change %d: %+v, want %+v", i, got, want)
		}
	}
	blocked := report.Blocking()
	if blocked == nil || !strings.Contains(blocked.Error(), "holds 3 change(s) not on develop yet") || !strings.Contains(blocked.Error(), "#50 fix(#2): the crash on start") {
		t.Fatalf("the line is not closed while changes remain: %v", blocked)
	}
	text := report.Format()
	for _, want := range []string{"Not on develop yet (3)", "#50 fix(#2): the crash on start: no carry pull request yet", "pushed to the line, carried only by hand: molten release carry " + shortSha(pushed)} {
		if !strings.Contains(text, want) {
			t.Fatalf("the text lacks %q:\n%s", want, text)
		}
	}

	// A carry pull request open: carried by it, still not on the trunk.
	opened, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	report, err = e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	first := report.NotOnTrunk[0]
	if len(report.NotOnTrunk) != 3 || first.State != LineStateCarrying || first.Carry == nil || first.Carry.Number != opened.Pr || first.Carry.State != "OPEN" {
		t.Fatalf("a change with an open carry: %+v", report.NotOnTrunk)
	}
	if err := report.Blocking(); err == nil || !strings.Contains(err.Error(), "carry pull request #101 is open") {
		t.Fatalf("an open carry does not close the line: %v", err)
	}

	// Merged, it is on the trunk; the rest remain until carried, a push by hand.
	h.mergeCarry(t, opened.Pr)
	report, err = e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if len(report.NotOnTrunk) != 2 || report.NotOnTrunk[0].Source != LineSourcePush {
		t.Fatalf("after the first carry merged: %+v", report.NotOnTrunk)
	}
	for _, ref := range []string{pushed, "52"} {
		carry, err := e.Carry(ctx, ref, CarryOptions{})
		mustRun(t, f, "carry "+ref, err)
		h.mergeCarry(t, carry.Pr)
	}
	report, err = e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if len(report.NotOnTrunk) != 0 || report.Blocking() != nil {
		t.Fatalf("every change is carried: %+v, %v", report.NotOnTrunk, report.Blocking())
	}
}

// What the report could not read comes in English for `molten` and as a code for the panel, one for each, in the same order.
func TestLineReportWordsWhatItCouldNotRead(t *testing.T) {
	t.Parallel()
	f, _, e, _, _ := makeLineFixture(t)
	f.github = false

	report, err := e.LineReport(context.Background())
	mustRun(t, f, "line report off GitHub", err)
	if report == nil || len(report.Warnings) == 0 || len(report.WarningsText) != len(report.Warnings) {
		t.Fatalf("each warning has its code: %+v", report)
	}
	found := false
	for i, text := range report.WarningsText {
		if text == nil || !strings.HasPrefix(text.Code, "mission.release.line") {
			t.Fatalf("warning %d %q has no code of the line report: %+v", i, report.Warnings[i], text)
		}
		if text.Code == "mission.release.lineOffGithub" && strings.Contains(report.Warnings[i], "origin is not on GitHub") {
			found = true
		}
	}
	if !found {
		t.Fatalf("off GitHub says so, in English and by code: %v", report.Warnings)
	}
	if !strings.Contains(report.Format(), "Warning: origin is not on GitHub") {
		t.Fatalf("the terminal prints the English:\n%s", report.Format())
	}
}

// A line that was rebased (#2962) holds every fix under a new commit id: they are recognised by their patch.
func TestLineReportSurvivesARebasedLine(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	first := h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	second := h.landSquash(t, hubLine, 51, 3, "fix(#3): a leak", "b.txt", "b\n")
	ctx := context.Background()
	for _, ref := range []string{"50", "51"} {
		carry, err := e.Carry(ctx, ref, CarryOptions{})
		mustRun(t, f, "carry "+ref, err)
		h.mergeCarry(t, carry.Pr)
	}
	created := len(h.called("pr create"))

	gitIn(t, f.checkout, "checkout", "--quiet", "-B", "work", s.third)
	gitIn(t, f.checkout, "cherry-pick", "-x", first, second)
	gitIn(t, f.checkout, "push", "--quiet", "--force", "origin", "work:"+hubLine)
	h.back(t)
	if f.originRef(t, hubLine) == second {
		t.Fatalf("the line was not rewritten")
	}

	report, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if len(report.NotOnTrunk) != 0 {
		t.Fatalf("a rebased line reads every fix as missing: %+v", report.NotOnTrunk)
	}
	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending", err)
	if len(run.Outcomes) != 0 || len(h.called("pr create")) != created {
		t.Fatalf("a rebased line was carried again: %+v", run.Outcomes)
	}
}

func TestLineReportOffersTheClosedTicketsOfTheMilestone(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	h.issues = []hubIssue{{2, "A second feature", "closed"}, {3, "A crash on start", "closed"}, {8, "Still open", "open"}, {11, "Closed after the freeze", "closed"}}
	f.commitOnDevelop(t, "fix(#11): closed after the freeze")
	f.commitOnDevelop(t, "fix(#7): another milestone's work")
	f.commitOnDevelop(t, "fix(#8): not closed yet")
	f.commitOnDevelop(t, "chore: no ticket at all")
	f.commitOnDevelop(t, "fix(#3): a second part after the freeze")
	ctx := context.Background()

	report, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if report.Milestone != hubMilestone || len(report.ToLine) != 2 {
		t.Fatalf("the offers: %+v", report.ToLine)
	}
	if got := report.ToLine[0]; got.Ticket != 11 || got.Title != "Closed after the freeze" || got.State != LineStatePending || len(got.Commits) != 1 {
		t.Fatalf("the first offer: %+v", got)
	}
	if got := report.ToLine[1]; got.Ticket != 3 || len(got.Commits) != 1 || !strings.Contains(got.Commits[0].Subject, "after the freeze") {
		t.Fatalf("the second offer, a ticket closed before the freeze with a commit after it: %+v", got)
	}
	text := report.Format()
	if !strings.Contains(text, "#11 Closed after the freeze (1 commit(s)): carry with: molten release carry --ticket 11 --to "+hubLine) || strings.Contains(text, "#7") || strings.Contains(text, "#8") {
		t.Fatalf("the text:\n%s", text)
	}

	// Nothing reaches the line unasked: the automatic pass carries to the trunk only.
	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending", err)
	if len(run.Outcomes) != 0 || f.originRef(t, hubLine) != s.third || branchOnOrigin(t, f, "fix/11-carry-to-"+hubLine) != "" {
		t.Fatalf("something was carried to the line unasked: %+v", run.Outcomes)
	}

	// The offer, taken.
	e.Ticket = 11
	carry, err := e.Carry(ctx, "", CarryOptions{To: hubLine})
	mustRun(t, f, "carry the offer", err)
	pr := h.pr(carry.Pr)
	if carry.State != CarryStateOpened || carry.Branch != "fix/11-carry-to-"+hubLine || pr == nil || pr.BaseRefName != hubLine || !strings.Contains(pr.Title, "carry to "+hubLine) {
		t.Fatalf("the carry to the line: %+v, %+v", carry, pr)
	}
	report, err = e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if got := report.ToLine[0]; got.Ticket != 11 || got.State != LineStateCarrying || got.Carry == nil || got.Carry.Number != carry.Pr {
		t.Fatalf("an offer whose pull request is open: %+v", report.ToLine)
	}
	h.mergeCarry(t, carry.Pr)
	report, err = e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if len(report.ToLine) != 1 || report.ToLine[0].Ticket != 3 {
		t.Fatalf("an offer taken and merged is no more offered: %+v", report.ToLine)
	}
}

func TestPlanCarriesTheLine(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	h.issues = []hubIssue{{3, "A crash on start", "closed"}}
	f.commitOnDevelop(t, "fix(#3): a second part after the freeze")

	reports, err := e.Plan(context.Background(), []string{"rc", "public"}, "")
	mustRun(t, f, "plan", err)
	if len(reports) != 2 {
		t.Fatalf("the plan: %+v", reports)
	}
	for _, r := range reports {
		if r.Line == nil || r.Line.Line != hubLine || len(r.Line.NotOnTrunk) != 1 || len(r.Line.ToLine) != 1 || r.LineError != "" {
			t.Fatalf("the plan lacks the line: %+v", r)
		}
	}
}

func TestPlanWithoutALineSaysNothingOfIt(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	reports, err := f.env().Plan(context.Background(), []string{"public"}, "")
	mustRun(t, f, "plan", err)
	if len(reports) != 1 || reports[0].Line != nil || reports[0].LineError != "" {
		t.Fatalf("a plan with no line open: %+v", reports)
	}
}
