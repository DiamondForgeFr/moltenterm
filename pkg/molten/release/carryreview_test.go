// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

// What the independent review of the carry (#2912, FR-REL-008) found: a carry is never a fix of the side it went to, a run
// that stopped before its pull request opened is finished by the next one, a change is found again after the line was
// rewritten, and a carry pull request is found however many pull requests came after it.

// rewriteLine rewrites a branch the way #2962 does: the same commits, one after the other, under new ids (a merge
// commit is cherry-picked as the change it brought), and force-pushes it.
func (h *carryHub) rewriteLine(t *testing.T, branch string, base string, shas ...string) {
	t.Helper()
	gitIn(t, h.f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, h.f.checkout, "checkout", "--quiet", "-B", "work", base)
	for _, sha := range shas {
		args := []string{"cherry-pick", "-x"}
		if len(strings.Fields(gitIn(t, h.f.checkout, "rev-list", "--parents", "-n", "1", sha))) > 2 {
			args = append(args, "-m", "1")
		}
		gitIn(t, h.f.checkout, append(args, sha)...)
	}
	gitIn(t, h.f.checkout, "push", "--quiet", "--force", "origin", "work:"+branch)
	h.back(t)
}

// resolvedCarry is a carry of a fix of the line that conflicted and that someone resolved by hand: its patch is not the
// fix's, only its marker says it carries it.
func (h *carryHub) resolvedCarry(t *testing.T, number int, ticket int, source int, subject string, path string, content string) string {
	t.Helper()
	sha := h.landPush(t, "develop", fmt.Sprintf("%s (#%d)", subject, number), path, content)
	pr := h.addMerged(number, ticket, "fix(#"+fmt.Sprint(ticket)+"): carry to develop", "develop", sha, nil)
	pr.Body = carryMarker(carryPrKey(source), ticket, hubLine, "develop")
	return sha
}

// High 1: what a carry brought to the trunk came from the line, so the trunk does not offer it back.
func TestAnAgentResolvedCarryIsNotOfferedBackToTheLine(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.issues = []hubIssue{{2, "A second feature", "closed"}, {3, "A crash on start", "closed"}}
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	h.resolvedCarry(t, 201, 2, 50, "fix(#2): the crash on start", "shared.txt", "the resolved text\n")

	report, err := e.LineReport(context.Background())
	mustRun(t, f, "line report", err)
	if len(report.ToLine) != 0 || len(report.NotOnTrunk) != 0 {
		t.Fatalf("a carry from the line is offered back to it: %+v, %+v", report.ToLine, report.NotOnTrunk)
	}
}

// A carry nobody opened a pull request for, merged straight: its own reference to the commit of the line tells.
func TestACherryPickOfALineCommitIsNotOfferedBackToTheLine(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.issues = []hubIssue{{2, "A second feature", "closed"}}
	lineSha := h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	h.landPush(t, "develop", "fix(#2): the crash on start\n\nresolved by hand\n\n(cherry picked from commit "+lineSha+")", "shared.txt", "the resolved text\n")

	report, err := e.LineReport(context.Background())
	mustRun(t, f, "line report", err)
	if len(report.ToLine) != 0 {
		t.Fatalf("a cherry-pick of a commit of the line is offered back to it: %+v", report.ToLine)
	}
	if len(report.NotOnTrunk) != 0 {
		t.Fatalf("the line's own commit is not on the trunk: %+v", report.NotOnTrunk)
	}
}

// High 1, the other way: a carry the trunk sent to the line, squashed from several commits, is no fix of the line's own.
func TestASquashMergedCarryToTheLineIsNotCarriedBackAndDoesNotBlockUnfreeze(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.issues = []hubIssue{{11, "Closed after the freeze", "closed"}}
	f.commitOnDevelop(t, "fix(#11): first part after the freeze")
	f.commitOnDevelop(t, "fix(#11): second part after the freeze")
	ctx := context.Background()
	e.Ticket = 11
	carry, err := e.Carry(ctx, "", CarryOptions{To: hubLine})
	mustRun(t, f, "carry the ticket to the line", err)
	h.mergeCarry(t, carry.Pr)
	opened := len(h.called("pr create"))

	report, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if len(report.NotOnTrunk) != 0 || len(report.ToLine) != 0 {
		t.Fatalf("what the trunk sent to the line is read as a fix of the line: %+v, %+v", report.NotOnTrunk, report.ToLine)
	}
	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending", err)
	if len(run.Outcomes) != 0 || len(h.called("pr create")) != opened {
		t.Fatalf("the watch carried the carry back: %+v", run.Outcomes)
	}
	e.Ticket = 0
	mustRun(t, f, "unfreeze", e.Unfreeze(ctx, "1.1.0"))
	if got := branchOnOrigin(t, f, hubLine); got != "" {
		t.Fatalf("the line is still on origin at %s", got)
	}
}

// By hand as well: a carry pull request is never the source of a carry.
func TestCarryRefusesACarryPullRequestAsASource(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	h.resolvedCarry(t, 201, 2, 50, "fix(#2): the crash on start", "shared.txt", "the resolved text\n")
	lineBefore := f.originRef(t, hubLine)

	_, err := e.Carry(context.Background(), "201", CarryOptions{})
	mustFail(t, f, "carry a carry", err, "pull request #201 is itself a carry into develop")
	if f.originRef(t, hubLine) != lineBefore || len(h.called("pr create")) != 0 || branchOnOrigin(t, f, "fix/2-carry-to-"+hubLine) != "" {
		t.Fatalf("a carry pull request was carried back")
	}
}

// The relaxation of Unfreeze: a line fix the trunk holds under another patch (an agent resolved its conflicts) is carried,
// the pull request that carried it says so.
func TestUnfreezeAcceptsAFixCarriedByAPullRequestAndRefusesOneThatIsNot(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	h.landSquash(t, hubLine, 51, 3, "fix(#3): a leak", "leak.txt", "fixed\n")
	h.resolvedCarry(t, 201, 2, 50, "fix(#2): the crash on start", "shared.txt", "the resolved text\n")
	ctx := context.Background()

	err := e.Unfreeze(ctx, hubMilestone)
	mustFail(t, f, "unfreeze with a fix that is not carried", err, "nothing was deleted")
	mustFail(t, f, "unfreeze with a fix that is not carried", err, "fix(#3): a leak")
	if branchOnOrigin(t, f, hubLine) == "" {
		t.Fatalf("the line was deleted with a fix that is not carried")
	}

	h.resolvedCarry(t, 202, 3, 51, "fix(#3): a leak", "leak.txt", "the resolved leak\n")
	mustRun(t, f, "unfreeze once both are carried", e.Unfreeze(ctx, hubMilestone))
	if got := branchOnOrigin(t, f, hubLine); got != "" {
		t.Fatalf("the line is still on origin at %s", got)
	}
}

// High 2: a run that pushed the branch and could not open its pull request is finished by the next one.
func TestCarryRunAgainOpensThePullRequestOfABranchPushedWithoutOne(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "fix2.txt", "fixed\n")
	ctx := context.Background()
	h.createFails = errors.New("gh: HTTP 502")
	_, err := e.Carry(ctx, "50", CarryOptions{})
	mustFail(t, f, "carry while GitHub is down", err, "pushed, but its pull request could not be opened")
	branch := "fix/2-carry-to-develop"
	head := branchOnOrigin(t, f, branch)
	if head == "" {
		t.Fatalf("the carry branch was not pushed")
	}

	h.createFails = nil
	again, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry again", err)
	pr := h.pr(again.Pr)
	if again.State != CarryStateOpened || again.Branch != branch || pr == nil || pr.HeadRefName != branch || pr.State != "OPEN" || !strings.Contains(pr.Body, carryMarker("pr:50", 2, hubLine, "develop")) {
		t.Fatalf("a branch pushed without its pull request is reported as carried and nothing is opened: %+v, %+v", again, pr)
	}
	if branchOnOrigin(t, f, branch) != head {
		t.Fatalf("the second run moved the carry branch")
	}
	third, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry a third time", err)
	if third.State != CarryStateUpToDate || third.Pr != again.Pr {
		t.Fatalf("a third run: %+v", third)
	}
}

// High 2: a branch that had a pull request closed without a merge holds a change nobody took: it is never built upon.
func TestCarryNeverBuildsOnTheBranchOfAClosedPullRequest(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	h.landSquash(t, hubLine, 51, 2, "fix(#2): the crash on stop", "b.txt", "b\n")
	ctx := context.Background()
	first, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	h.pr(first.Pr).State = "CLOSED"

	second, err := e.Carry(ctx, "51", CarryOptions{})
	mustRun(t, f, "carry 51", err)
	if second.State != CarryStateOpened || second.Branch == first.Branch || second.Pr == first.Pr {
		t.Fatalf("a carry went on with the branch of a closed pull request: %+v after %+v", second, first)
	}
	if got := gitIn(t, f.origin, "rev-list", "--count", "develop.."+second.Branch); got != "1" {
		t.Fatalf("the new branch is %s commit(s) ahead of the trunk, want only its own", got)
	}

	// The closed pull request carried nothing: its source is carried again, into the open carry of the same ticket.
	again, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50 again", err)
	if again.State != CarryStateUpdated || again.Pr != second.Pr || again.Branch != second.Branch {
		t.Fatalf("a closed carry cannot be carried again: %+v", again)
	}
	if got := gitIn(t, f.origin, "rev-list", "--count", "develop.."+again.Branch); got != "2" {
		t.Fatalf("the open carry is %s commit(s) ahead of the trunk, want its own two", got)
	}
}

// High 2: a squash merge leaves the carry branch looking unmerged, and a fix that follows must not stack on it.
func TestCarryNeverBuildsOnTheBranchOfASquashMergedCarry(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	h.landSquash(t, hubLine, 51, 2, "fix(#2): the crash on stop", "b.txt", "b\n")
	ctx := context.Background()
	first, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	h.mergeCarry(t, first.Pr)

	second, err := e.Carry(ctx, "51", CarryOptions{})
	mustRun(t, f, "carry 51", err)
	if second.State != CarryStateOpened || second.Branch == first.Branch {
		t.Fatalf("a carry went on with the branch of a merged carry: %+v after %+v", second, first)
	}
	if got := gitIn(t, f.origin, "rev-list", "--count", "develop.."+second.Branch); got != "1" {
		t.Fatalf("the new branch is %s commit(s) ahead of the trunk, want only its own", got)
	}
}

// Medium 3: after the line was rewritten (#2962) its commits are found again by what they say. Auto-carry goes on, a fix
// the trunk holds under another patch is still carried by the pull request that merged, and what the trunk sent to the
// line stays out.
func TestARewrittenLineKeepsItsPullRequests(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	h.issues = []hubIssue{{11, "Closed after the freeze", "closed"}}
	squashed := h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	merged := h.landMerge(t, hubLine, 52, 3, "fix(#3): a leak", "leak.txt", "fixed\n")
	pending := h.landSquash(t, hubLine, 53, 4, "fix(#4): a hang", "hang.txt", "fixed\n")
	h.resolvedCarry(t, 201, 2, 50, "fix(#2): the crash on start", "shared.txt", "the resolved text\n")
	h.resolvedCarry(t, 202, 3, 52, "fix(#3): a leak", "leak.txt", "the resolved leak\n")
	f.commitOnDevelop(t, "fix(#11): closed after the freeze")
	ctx := context.Background()
	e.Ticket = 11
	toLine, err := e.Carry(ctx, "", CarryOptions{To: hubLine})
	mustRun(t, f, "carry the ticket to the line", err)
	e.Ticket = 0
	mergedToLine := h.mergeCarry(t, toLine.Pr)

	report, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if len(report.NotOnTrunk) != 1 || report.NotOnTrunk[0].Pr != 53 {
		t.Fatalf("before the rewrite only #53 is missing from the trunk: %+v", report.NotOnTrunk)
	}

	h.rewriteLine(t, hubLine, s.third, squashed, merged, pending, mergedToLine)
	opened := len(h.called("pr create"))
	report, err = e.LineReport(ctx)
	mustRun(t, f, "line report after the rewrite", err)
	if len(report.NotOnTrunk) != 1 || report.NotOnTrunk[0].Pr != 53 || report.NotOnTrunk[0].Source != LineSourcePr {
		t.Fatalf("a rewritten line reads its pull requests as pushed commits: %+v", report.NotOnTrunk)
	}
	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending after the rewrite", err)
	if len(run.Outcomes) != 1 || run.Outcomes[0].Key != "pr:53" || run.Outcomes[0].State != CarryStateOpened || len(h.called("pr create")) != opened+1 {
		t.Fatalf("auto-carry stopped after the line was rewritten: %+v", run.Outcomes)
	}
}

// Medium 4: the latest hundred pull requests into the trunk are not all there is: an open carry older than that is found,
// and the next source of its ticket is added to it instead of a second one being opened.
func TestAnOpenCarryOlderThanTheLatestHundredPullRequestsIsUpdated(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	h.landSquash(t, hubLine, 51, 2, "fix(#2): the crash on stop", "b.txt", "b\n")
	ctx := context.Background()
	first, err := e.Carry(ctx, "50", CarryOptions{})
	mustRun(t, f, "carry 50", err)
	for i := 0; i < 150; i++ {
		h.addMerged(300+i, 100+i, "chore: a later pull request", "develop", "1111111111111111111111111111111111111111", nil)
	}

	second, err := e.Carry(ctx, "51", CarryOptions{})
	mustRun(t, f, "carry 51 with the first carry far behind", err)
	if second.State != CarryStateUpdated || second.Pr != first.Pr || second.Branch != first.Branch {
		t.Fatalf("the open carry was not found: %+v after %+v", second, first)
	}
	if created := h.called("pr create"); len(created) != 1 {
		t.Fatalf("pull requests opened: %v, want one", created)
	}
	if body := h.pr(first.Pr).Body; !strings.Contains(body, carryMarker("pr:51", 2, hubLine, "develop")) {
		t.Fatalf("the open carry does not hold the second source:\n%s", body)
	}
}

// Medium 4: a carry is found by its marker however many pull requests came after it, so a line fix whose carry resolved
// its conflicts, a patch the trunk holds nowhere else, is still told carried.
func TestAResolvedCarryOlderThanTheLatestHundredPullRequestsIsStillACarry(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "shared.txt", "the line's text\n")
	h.resolvedCarry(t, 201, 2, 50, "fix(#2): the crash on start", "shared.txt", "the resolved text\n")
	for i := 0; i < 150; i++ {
		h.addMerged(300+i, 100+i, "chore: a later pull request", "develop", "1111111111111111111111111111111111111111", nil)
	}

	report, err := e.LineReport(context.Background())
	mustRun(t, f, "line report", err)
	if len(report.NotOnTrunk) != 0 {
		t.Fatalf("a carry older than the latest hundred pull requests is not found: %+v", report.NotOnTrunk)
	}
}

// Medium 4: the pull requests of the line are read as far as the line's commits go, and what is left out is said.
func TestTheLinesPullRequestsAreReadAsFarAsItsCommitsGo(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.workOn(t, hubLine)
	for i := 0; i < 60; i++ {
		gitIn(t, h.f.checkout, "commit", "--quiet", "--allow-empty", "-m", fmt.Sprintf("chore: an empty commit %d", i))
	}
	gitIn(t, h.f.checkout, "push", "--quiet", "origin", "work:"+hubLine)
	h.back(t)
	ctx := context.Background()

	_, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	limited := h.called("pr list --base " + hubLine + " --state merged")
	if len(limited) != 1 || !strings.Contains(limited[0], "--limit 120") {
		t.Fatalf("a line of 60 commits reads %v, want the latest 120 pull requests", limited)
	}
}

func TestAWindowOfLinePullRequestsThatIsFullIsSaid(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	for i := 0; i < minLinePrs; i++ {
		h.addMerged(300+i, 100+i, "chore: an old pull request", hubLine, "1111111111111111111111111111111111111111", nil)
	}
	report, err := e.LineReport(context.Background())
	mustRun(t, f, "line report", err)
	if len(report.Warnings) != len(report.WarningsText) {
		t.Fatalf("every warning has its code: %v, %v", report.Warnings, report.WarningsText)
	}
	for i, text := range report.WarningsText {
		if text != nil && text.Code == "mission.release.linePrsWindow" {
			if text.Vars["count"] != "100" || text.Vars["line"] != hubLine || !strings.Contains(report.Warnings[i], "only the latest 100 pull requests") {
				t.Fatalf("the warning: %+v, %q", text, report.Warnings[i])
			}
			return
		}
	}
	t.Fatalf("a window that is full says nothing: %v", report.Warnings)
}

// High 1 and medium 4 together: a carry the trunk sent to the line, older than the line's pull request window, is read as
// a commit of the line, and its marker still says it is no fix of the line's own.
func TestACarryOlderThanTheLinesPullRequestWindowIsNoFixOfTheLine(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.issues = []hubIssue{{11, "Closed after the freeze", "closed"}}
	f.commitOnDevelop(t, "fix(#11): first part after the freeze")
	f.commitOnDevelop(t, "fix(#11): second part after the freeze")
	ctx := context.Background()
	e.Ticket = 11
	carry, err := e.Carry(ctx, "", CarryOptions{To: hubLine})
	mustRun(t, f, "carry the ticket to the line", err)
	e.Ticket = 0
	h.mergeCarry(t, carry.Pr)
	for i := 0; i < minLinePrs; i++ {
		h.addMerged(300+i, 100+i, "chore: a later pull request", hubLine, "1111111111111111111111111111111111111111", nil)
	}

	report, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	if len(report.NotOnTrunk) != 0 {
		t.Fatalf("a carry out of the window is read as a fix of the line: %+v", report.NotOnTrunk)
	}
	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending", err)
	if len(run.Outcomes) != 0 {
		t.Fatalf("the watch carried the carry back: %+v", run.Outcomes)
	}
}

// Low 7: the tickets the line takes are the closed ones of its milestone, the ones the report offers.
func TestCarryATicketToTheLineRefusesOneThatIsNotClosedOrNotInTheMilestone(t *testing.T) {
	t.Parallel()
	f, h, e, _, _ := makeLineFixture(t)
	h.issues = []hubIssue{{8, "Still open", "open"}, {11, "Closed after the freeze", "closed"}}
	f.commitOnDevelop(t, "fix(#11): closed after the freeze")
	f.commitOnDevelop(t, "fix(#8): not closed yet")
	f.commitOnDevelop(t, "fix(#7): another milestone's work")
	ctx := context.Background()
	lineBefore := f.originRef(t, hubLine)

	e.Ticket = 8
	_, err := e.Carry(ctx, "", CarryOptions{To: hubLine})
	mustFail(t, f, "carry a ticket that is open", err, "#8 is not closed")
	e.Ticket = 7
	_, err = e.Carry(ctx, "", CarryOptions{To: hubLine})
	mustFail(t, f, "carry a ticket of another milestone", err, "#7 is not in milestone")
	if f.originRef(t, hubLine) != lineBefore || len(h.called("pr create")) != 0 || branchOnOrigin(t, f, "fix/8-carry-to-"+hubLine) != "" || branchOnOrigin(t, f, "fix/7-carry-to-"+hubLine) != "" {
		t.Fatalf("a refused ticket was carried")
	}

	e.Ticket = 11
	result, err := e.Carry(ctx, "", CarryOptions{To: hubLine})
	mustRun(t, f, "carry a ticket that is closed and in the milestone", err)
	if result.State != CarryStateOpened {
		t.Fatalf("the carry of a closed ticket of the milestone: %+v", result)
	}
}

// Low 8: a title is cut by characters, never in the middle of one.
func TestCarryTitleIsCutByCharactersNotBytes(t *testing.T) {
	t.Parallel()
	short := carryChange{Ticket: 2, To: "develop", Title: "fix: " + strings.Repeat("é", 40)}
	if got, want := carryTitle(short), "fix(#2): carry to develop: "+strings.Repeat("é", 40); got != want {
		t.Fatalf("a title of 67 characters was cut:\n%s\nwant\n%s", got, want)
	}
	long := carryChange{Ticket: 2, To: "develop", Title: "fix: x" + strings.Repeat("é", 150)}
	got := carryTitle(long)
	if !utf8.ValidString(got) || utf8.RuneCountInString(got) != defaultMaxHeader || !strings.HasSuffix(got, "é…") {
		t.Fatalf("a long title is cut to %d characters, none in two: %q (%d characters)", defaultMaxHeader, got, utf8.RuneCountInString(got))
	}
}

// What the second review found: a commit pushed straight to the line that says what a pull request says took the pull
// request's place (a squash merge's subject carries no more than a title and a number), and the pull request's own
// merge commit then took it a second time. Both were `pr:50`: the pushed commit was carried as the pull request, and the
// fix itself never was.
func checkAPushedCommitIsNoPullRequest(t *testing.T, subject string) {
	t.Helper()
	f, h, e, _, _ := makeLineFixture(t)
	merged := h.landSquash(t, hubLine, 50, 2, "fix(#2): the crash on start", "a.txt", "a\n")
	pushed := h.landPush(t, hubLine, subject, "b.txt", "b\n")
	ctx := context.Background()

	report, err := e.LineReport(ctx)
	mustRun(t, f, "line report", err)
	var viaPr, viaPush *LineChange
	for i := range report.NotOnTrunk {
		switch c := &report.NotOnTrunk[i]; c.Source {
		case LineSourcePr:
			viaPr = c
		case LineSourcePush:
			viaPush = c
		}
	}
	if len(report.NotOnTrunk) != 2 || viaPr == nil || viaPush == nil {
		t.Fatalf("the pull request and the pushed commit are two changes of the line: %+v", report.NotOnTrunk)
	}
	if viaPr.Pr != 50 || len(viaPr.Commits) != 1 || viaPr.Commits[0].Sha != merged {
		t.Fatalf("the pull request is not its own merge commit: %+v, want %s", viaPr, merged)
	}
	if len(viaPush.Commits) != 1 || viaPush.Commits[0].Sha != pushed {
		t.Fatalf("the pushed commit is not listed as a push: %+v, want %s", viaPush, pushed)
	}

	run, err := e.CarryPending(ctx, PendingOptions{})
	mustRun(t, f, "carry pending", err)
	if len(run.Outcomes) != 1 || run.Outcomes[0].Key != "pr:50" || run.Outcomes[0].State != CarryStateOpened {
		t.Fatalf("only the pull request is carried by itself: %+v", run.Outcomes)
	}
	branch := run.Outcomes[0].Branch
	if got := f.originFile(t, branch, "a.txt"); got != "a" {
		t.Fatalf("the carry does not hold the pull request's fix: a.txt is %q", got)
	}
	if files := gitIn(t, f.origin, "ls-tree", "--name-only", branch); strings.Contains(files, "b.txt") {
		t.Fatalf("the carry holds the pushed commit: %s", files)
	}
}

func TestACommitPushedToTheLineIsNotThePullRequestThatSaysTheSame(t *testing.T) {
	t.Parallel()
	checkAPushedCommitIsNoPullRequest(t, "fix(#2): the crash on start")
}

func TestACommitPushedToTheLineIsNotThePullRequestItNames(t *testing.T) {
	t.Parallel()
	checkAPushedCommitIsNoPullRequest(t, "chore: tidy what the crash on start left (#50)")
}

// After a rewrite the pull request's merge commit is gone, and a commit is matched by what it says: the same words are
// not enough, the ticket must be the pull request's too.
func TestARewrittenLineDoesNotGiveAPullRequestToACommitOfAnotherTicket(t *testing.T) {
	t.Parallel()
	f, h, e, _, s := makeLineFixture(t)
	squashed := h.landSquash(t, hubLine, 50, 2, "fix: the crash on start", "a.txt", "a\n")
	pushed := h.landPush(t, hubLine, "fix: the crash on start (#7)", "b.txt", "b\n")
	h.rewriteLine(t, hubLine, s.third, squashed, pushed)

	report, err := e.LineReport(context.Background())
	mustRun(t, f, "line report", err)
	var viaPr, viaPush *LineChange
	for i := range report.NotOnTrunk {
		switch c := &report.NotOnTrunk[i]; c.Source {
		case LineSourcePr:
			viaPr = c
		case LineSourcePush:
			viaPush = c
		}
	}
	if len(report.NotOnTrunk) != 2 || viaPr == nil || viaPush == nil {
		t.Fatalf("the pull request and the pushed commit are two changes of the line: %+v", report.NotOnTrunk)
	}
	if viaPr.Pr != 50 || len(viaPr.Commits) != 1 || viaPr.Commits[0].Subject != "fix: the crash on start (#50)" {
		t.Fatalf("the pull request is not the commit that names it: %+v", viaPr)
	}
	if len(viaPush.Commits) != 1 || viaPush.Commits[0].Subject != "fix: the crash on start (#7)" {
		t.Fatalf("the pushed commit is not listed as a push: %+v", viaPush)
	}
}

// A pull request is the answer once, and only its merge commit answers while that commit is on the line.
func TestAPullRequestIsFoundByItsMergeCommitAloneWhileItIsOnTheLine(t *testing.T) {
	t.Parallel()
	var prs []carryPr
	if err := json.Unmarshal([]byte(`[{"number":50,"title":"fix: the crash on start","mergeCommit":{"oid":"merge50"},"closingIssuesReferences":[{"number":2}]}]`), &prs); err != nil {
		t.Fatalf("the pull request: %v", err)
	}
	root := t.TempDir()
	onLine := makePrFinder(&Project{Root: root}, prs, map[string]bool{"merge50": true})
	for _, subject := range []string{"fix: the crash on start (#7)", "fix(#2): the crash on start", "a tidy-up (#50)", "fix: the crash on start"} {
		if pr := onLine.find("other", subject); pr != nil {
			t.Fatalf("a commit that is not the merge commit found #%d by %q", pr.Number, subject)
		}
	}
	pr := onLine.find("merge50", "whatever the subject says")
	if pr == nil || pr.Number != 50 {
		t.Fatalf("the merge commit did not find its pull request: %+v", pr)
	}
	onLine.used[pr.Number] = true
	if again := onLine.find("merge50", "whatever the subject says"); again != nil {
		t.Fatalf("the pull request was found twice: #%d", again.Number)
	}

	rewritten := makePrFinder(&Project{Root: root}, prs, map[string]bool{})
	for _, subject := range []string{"fix: the crash on start (#7)", "fix: the crash on start"} {
		if pr := rewritten.find("other", subject); pr != nil {
			t.Fatalf("the words alone gave #%d to %q: the ticket is not the pull request's", pr.Number, subject)
		}
	}
	if pr := rewritten.find("other", "fix: the crash on start (#50)"); pr == nil || pr.Number != 50 {
		t.Fatalf("a rewritten commit did not find the pull request it names: %+v", pr)
	}
}
