// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"slices"
	"strings"
	"testing"
)

// What a freeze asks of a ticket that is still open in its milestone (FR-REL-006, FR-REL-010 AC-3): move it, its pull
// request with it, or cancel it as not planned. The projects are the freeze tests' synthetic ones with a fake gh that
// keeps the calls it was asked: nothing here reaches GitHub.

const (
	// 1.1.0 is the milestone a freeze would set aside: the lowest version, and dated, which NextMilestone prefers to the
	// finished milestones above it. Later and 2.0.0 are listed before 1.2.0, which is still the next one after it.
	exitMilestones = `[{"number":7,"title":"Later","html_url":"https://m/7","open_issues":0},` +
		`{"number":14,"title":"2.0.0","html_url":"https://m/14","open_issues":0},` +
		`{"number":13,"title":"1.2.0","html_url":"https://m/13","open_issues":0},` +
		`{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":3,"due_on":"2026-12-31T00:00:00Z"}]`
	exitIssues = `[{"number":41,"title":"An open bug","html_url":"https://i/41"},` +
		`{"number":43,"title":"Another open bug","html_url":"https://i/43"},` +
		`{"number":44,"title":"A pull request","html_url":"https://i/44","pull_request":{"url":"x"}}]`
	// Pull requests of the milestone: the first is on the branch of #41, the second closes #41, the third is another
	// ticket's.
	exitPulls = `[{"number":100,"headRefName":"fix/41-the-bug","closingIssuesReferences":[]},` +
		`{"number":102,"headRefName":"some-branch","closingIssuesReferences":[{"number":41}]},` +
		`{"number":101,"headRefName":"feature/410-other","closingIssuesReferences":[{"number":410}]}]`
)

func makeExitFixture(t *testing.T) *fixture {
	t.Helper()
	f, _ := makeFreezeFixture(t)
	f.gh.milestones = exitMilestones
	f.gh.issues = exitIssues
	f.gh.prs = exitPulls
	return f
}

func callsOf(f *fixture, prefix ...string) []string {
	var rtn []string
	for _, call := range f.gh.called(prefix...) {
		rtn = append(rtn, strings.Join(call, " "))
	}
	return rtn
}

func TestFreezePreviewOffersTheMilestonesAnOpenTicketCanMoveTo(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	got, err := f.env().FreezePreview(context.Background(), false)
	if err != nil || got == nil {
		t.Fatalf("preview: %+v %v", got, err)
	}
	var titles []string
	for _, move := range got.Moves {
		titles = append(titles, move.Title)
	}
	if !slices.Equal(titles, []string{"1.2.0", "2.0.0", "Later"}) {
		t.Fatalf("the later versions come first, the lowest first, then the others; the frozen milestone is not offered: %v", titles)
	}
}

// The freeze sets aside the milestone the proposal names (release.NextMilestone): one rule for the Release menu, the next
// station, `molten release plan` and the gold's freeze.
func TestFreezePreviewTakesTheMilestoneTheProposalNames(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	f.gh.milestones = `[{"number":13,"title":"1.2.0","html_url":"https://m/13","open_issues":0},` +
		`{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":3}]`
	got, err := f.env().FreezePreview(context.Background(), false)
	if err != nil || got == nil {
		t.Fatalf("preview: %+v %v", got, err)
	}
	if got.Milestone != "1.2.0" || got.Version != "1.2.0" {
		t.Fatalf("an open milestone without a due date gives way to the finished one above it: %+v", got)
	}
}

func TestMoveOpenTicketsMovesOneTicketAndItsPullRequestsToTheNextMilestone(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	got, err := f.env().MoveOpenTickets(context.Background(), 41, "")
	if err != nil {
		t.Fatalf("move: %v", err)
	}
	if got.Milestone != "1.2.0" || !slices.Equal(got.Moved, []int{41}) || !slices.Equal(got.Pulls, []int{100, 102}) {
		t.Fatalf("the ticket and the pull requests on its branch or closing it went to the next milestone: %+v", got)
	}
	if edits := callsOf(f, "issue", "edit"); !slices.Equal(edits, []string{"issue edit 41 --milestone 1.2.0"}) {
		t.Fatalf("only the ticket asked for moved: %v", edits)
	}
	if edits := callsOf(f, "pr", "edit"); !slices.Equal(edits, []string{"pr edit 100 --milestone 1.2.0", "pr edit 102 --milestone 1.2.0"}) {
		t.Fatalf("the pull request of another ticket stayed: %v", edits)
	}
	if search := callsOf(f, "pr", "list"); len(search) != 1 || !strings.Contains(search[0], `--search milestone:"1.1.0"`) {
		t.Fatalf("its pull requests are looked for in the milestone it leaves: %v", search)
	}
}

func TestMoveOpenTicketsMovesEveryOpenTicketToTheMilestoneNamed(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	got, err := f.env().MoveOpenTickets(context.Background(), 0, "2.0.0")
	if err != nil {
		t.Fatalf("move all: %v", err)
	}
	if got.Milestone != "2.0.0" || !slices.Equal(got.Moved, []int{41, 43}) {
		t.Fatalf("both open tickets moved, the pull request of the list is not a ticket: %+v", got)
	}
	if edits := callsOf(f, "issue", "edit"); !slices.Equal(edits, []string{"issue edit 41 --milestone 2.0.0", "issue edit 43 --milestone 2.0.0"}) {
		t.Fatalf("the milestone named is the target: %v", edits)
	}
}

func TestMoveOpenTicketsRefusesWhatIsNotAnOpenTicketOfTheMilestoneOrAMilestoneThatIsNotOpen(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	e := f.env()
	if _, err := e.MoveOpenTickets(context.Background(), 99, ""); err == nil || !strings.Contains(err.Error(), "#99 is not an open ticket of milestone 1.1.0") {
		t.Fatalf("a ticket the list did not hold: %v", err)
	}
	if _, err := e.MoveOpenTickets(context.Background(), 44, ""); err == nil {
		t.Fatalf("a pull request is not a ticket")
	}
	if _, err := e.MoveOpenTickets(context.Background(), 41, "3.0.0"); err == nil || !strings.Contains(err.Error(), `"3.0.0" is not an open milestone`) {
		t.Fatalf("a milestone that is not open: %v", err)
	}
	if _, err := e.MoveOpenTickets(context.Background(), 41, "1.1.0"); err == nil {
		t.Fatalf("the milestone to freeze is not a place to move its tickets to")
	}
	if writes := append(callsOf(f, "issue"), callsOf(f, "pr", "edit")...); len(writes) != 0 {
		t.Fatalf("a refusal changes nothing: %v", writes)
	}
}

func TestMoveOpenTicketsSaysThereIsNowhereToMoveToWhenNoOtherMilestoneIsOpen(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	f.gh.milestones = `[{"number":12,"title":"1.1.0","html_url":"https://m/12","open_issues":3}]`
	if _, err := f.env().MoveOpenTickets(context.Background(), 41, ""); err == nil || !strings.Contains(err.Error(), "no other milestone is open") {
		t.Fatalf("nowhere to move: %v", err)
	}
	if writes := callsOf(f, "issue"); len(writes) != 0 {
		t.Fatalf("nothing moved: %v", writes)
	}
}

func TestMoveOpenTicketsNamesWhatMovedBeforeAFailure(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	f.gh.failWrite = "issue edit 43"
	got, err := f.env().MoveOpenTickets(context.Background(), 0, "")
	if err == nil || !strings.Contains(err.Error(), "could not move #43 to 1.2.0 (moved before: #41)") {
		t.Fatalf("the failure says where it stopped: %v", err)
	}
	if got == nil || !slices.Equal(got.Moved, []int{41}) {
		t.Fatalf("what moved is kept: %+v", got)
	}
}

func TestMoveOpenTicketsSaysWhenOnlyThePullRequestDidNotMove(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	f.gh.failWrite = "pr edit 100"
	got, err := f.env().MoveOpenTickets(context.Background(), 41, "")
	if err == nil || !strings.Contains(err.Error(), "#41 moved to 1.2.0, but not its pull request") {
		t.Fatalf("the ticket moved and its pull request did not: %v", err)
	}
	if got == nil || !slices.Equal(got.Moved, []int{41}) {
		t.Fatalf("the ticket stays moved: %+v", got)
	}
}

func TestCancelOpenTicketClosesItAsNotPlanned(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	if err := f.env().CancelOpenTicket(context.Background(), 43); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if closes := callsOf(f, "issue", "close"); !slices.Equal(closes, []string{"issue close 43 --reason not planned"}) {
		t.Fatalf("closed as not planned, and only that ticket: %v", closes)
	}
}

func TestCancelOpenTicketRefusesWhatTheMilestoneDoesNotHoldOpen(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	e := f.env()
	for _, ticket := range []int{0, 99, 44} {
		if err := e.CancelOpenTicket(context.Background(), ticket); err == nil {
			t.Fatalf("#%d: not an open ticket of the milestone", ticket)
		}
	}
	if closes := callsOf(f, "issue", "close"); len(closes) != 0 {
		t.Fatalf("a refusal closes nothing: %v", closes)
	}
}

func TestTheExitsOfATicketHaveNoMilestoneOffGithub(t *testing.T) {
	t.Parallel()
	f := makeExitFixture(t)
	f.github = false
	if _, err := f.env().MoveOpenTickets(context.Background(), 41, ""); err == nil {
		t.Fatalf("off GitHub there is no milestone")
	}
	if err := f.env().CancelOpenTicket(context.Background(), 41); err == nil {
		t.Fatalf("off GitHub there is no ticket to cancel")
	}
}
