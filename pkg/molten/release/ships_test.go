// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

// What the open release line ships (FR-REL-011, #2915): the list grouped by ticket with each ticket's milestone, the open
// tickets that keep the public release from leaving, and the warnings, which the readiness report repeats. The projects are
// the line facts': a bare origin and a fake GitHub that keeps its pull requests and the issues of its milestone.

const shipsMilestones = `[
    {"number": 12, "title": "1.1.0", "html_url": "https://m/12", "open_issues": 2},
    {"number": 13, "title": "1.2.0", "html_url": "https://m/13", "open_issues": 0}
]`

// shipsOpenIssues are the open tickets of milestone 1.1.0: the one that blocks, and the release ticket, which does not.
const shipsOpenIssues = `[
    {"number": 8, "title": "An open ticket", "html_url": "https://i/8", "created_at": "2026-12-19T10:00:00Z", "assignees": [{"login": "ada"}]},
    {"number": 20, "title": "Release v1.1.0", "html_url": "https://i/20", "created_at": "2026-12-01T10:00:00Z", "assignees": []}
]`

type shipsFixture struct {
	f *fixture
	h *carryHub
	e *Env
}

// makeShipsFixture is a line rc-1.1.0 frozen at a fourth ticket (#5, of milestone 1.3.0), whose first candidate v1.1.0-1 was
// cut there, with a fix (#4), a commit with no ticket, a ticket of the milestone merged on the trunk after the freeze
// (#6), one closed with no commit (#7), a cancelled one (#9), a duplicate (#10) and an open one (#8).
func makeShipsFixture(t *testing.T) *shipsFixture {
	t.Helper()
	f, _ := makeFreezeFixture(t)
	f.commitOnDevelop(t, "feat(#5): a sepia theme")
	frozen := f.originRef(t, "develop")
	pushBranch(t, f, frozen, hubLine)
	recordFreeze(t, f, frozen)
	pushTag(t, f, "v1.1.0-1", frozen)
	h := makeCarryHub(f)
	h.milestoneOf[5] = "1.3.0"
	h.issues = []hubIssue{
		{Number: 2, Title: "A second feature", State: "closed"},
		{Number: 3, Title: "A crash on start", State: "closed"},
		{Number: 4, Title: "A flicker", State: "closed"},
		{Number: 6, Title: "A trunk fix", State: "closed"},
		{Number: 7, Title: "Closed with no commit", State: "closed"},
		{Number: 8, Title: "An open ticket", State: "open"},
		{Number: 9, Title: "Cancelled on purpose", State: "closed"},
		{Number: 10, Title: "Closed as a duplicate", State: "closed"},
		{Number: 20, Title: "Release v1.1.0", State: "open"},
	}
	h.stateReasons = map[int]string{7: "completed", 9: "not_planned", 10: "duplicate"}
	f.gh.milestones = shipsMilestones
	f.gh.issues = shipsOpenIssues
	h.landMerge(t, hubLine, 51, 4, "fix(#4): a flicker", "flicker.txt", "steady\n")
	h.landPush(t, hubLine, "chore: bump electron", "electron.txt", "39\n")
	f.commitOnDevelop(t, "fix(#6): a trunk fix")
	e, _ := f.loggedEnv(h.answer)
	return &shipsFixture{f: f, h: h, e: e}
}

// shipNumbers are the numbers of the tickets, in order: the commits of the fixture are made within one second, so the order
// git gives them is not the one under test.
func shipNumbers(tickets []ShipsTicket) []int {
	rtn := make([]int, 0, len(tickets))
	for _, t := range tickets {
		rtn = append(rtn, t.Number)
	}
	slices.Sort(rtn)
	return rtn
}

func shipWarningKinds(warnings []ShipsWarning) []string {
	rtn := make([]string, 0, len(warnings))
	for _, w := range warnings {
		rtn = append(rtn, w.Kind)
	}
	return rtn
}

func findShipTicket(t *testing.T, tickets []ShipsTicket, n int) ShipsTicket {
	t.Helper()
	for _, ticket := range tickets {
		if ticket.Number == n {
			return ticket
		}
	}
	t.Fatalf("#%d is not in the list: %v", n, shipNumbers(tickets))
	return ShipsTicket{}
}

func TestLineShipsListsTheTicketsGroupedWithTheirMilestoneAndCandidate(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	if r == nil || r.Line != hubLine || r.Version != hubMilestone || r.Since != "v1.0.0" || !r.Github || r.GithubError != "" || r.Milestone != "1.1.0" {
		t.Fatalf("the report: %+v", r)
	}
	if !slices.Equal(r.Candidates, []string{"v1.1.0-1"}) {
		t.Fatalf("the candidates cut from the line: %v", r.Candidates)
	}
	if got := shipNumbers(r.Tickets); !slices.Equal(got, []int{2, 3, 4, 5}) {
		t.Fatalf("the tickets since v1.0.0: %v", got)
	}
	if r.Commits != 5 {
		t.Fatalf("five commits ship (four tickets', one with none): %d", r.Commits)
	}
	two, three, five, four := findShipTicket(t, r.Tickets, 2), findShipTicket(t, r.Tickets, 3), findShipTicket(t, r.Tickets, 5), findShipTicket(t, r.Tickets, 4)
	if two.Kind != ShipKindFeat || two.Milestone != "1.1.0" || two.Candidate != "v1.1.0-1" || two.Fix || two.Title != "A second feature" {
		t.Fatalf("#2: %+v", two)
	}
	if three.Kind != ShipKindFix || three.Milestone != "1.1.0" || three.Candidate != "v1.1.0-1" || three.Fix {
		t.Fatalf("#3: %+v", three)
	}
	if five.Kind != ShipKindFeat || five.Milestone != "1.3.0" || five.MilestoneUnread || five.Candidate != "v1.1.0-1" || five.Fix || five.Title != "Ticket 5" {
		t.Fatalf("#5 is of another milestone, which was read: %+v", five)
	}
	if four.Kind != ShipKindFix || !four.Fix || four.Candidate != "" || four.Milestone != "1.1.0" || four.Commits != 1 {
		t.Fatalf("#4 came after the freeze and the candidate: %+v", four)
	}
}

func TestLineShipsWarnsOfWhatIsWorthALookAndNothingElse(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	want := []string{ShipWarnOtherMilestone, ShipWarnNotOnLine, ShipWarnClosed, ShipWarnNoTicket, ShipWarnNotOnTrunk}
	if got := shipWarningKinds(r.Warnings); !slices.Equal(got, want) {
		t.Fatalf("the warnings: %v (%+v), want %v", got, r.Warnings, want)
	}
	other, offered, closed, untracked, fix := r.Warnings[0], r.Warnings[1], r.Warnings[2], r.Warnings[3], r.Warnings[4]
	if other.Ticket != 5 || other.Milestone != "1.3.0" {
		t.Fatalf("a ticket of another milestone ships: %+v", other)
	}
	if offered.Ticket != 6 || offered.Offer == nil || offered.Offer.State != LineStatePending || len(offered.Offer.Commits) != 1 {
		t.Fatalf("a ticket of the milestone merged on the trunk after the freeze is offered to the line: %+v", offered)
	}
	if closed.Ticket != 7 {
		t.Fatalf("a ticket closed with no commit of the line (a cancelled one, the release ticket and the open ones are not): %+v", closed)
	}
	if untracked.Subject != "chore: bump electron" || untracked.Sha == "" || untracked.Fix == nil || untracked.Fix.State != LineFixPending {
		t.Fatalf("a commit with no ticket, which the trunk lacks too, says so on its own row: %+v", untracked)
	}
	if fix.Ticket != 4 || fix.Fix == nil || fix.Fix.State != LineFixPending {
		t.Fatalf("a fix of the line that is not on the trunk yet: %+v", fix)
	}
}

func TestLineShipsNamesTheOpenTicketsWithTheirWaysOutAndLeavesTheReleaseTicketAlone(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	if len(r.Open) != 1 || r.Open[0].Number != 8 || r.Open[0].CreatedAt != "2026-12-19T10:00:00Z" || !slices.Equal(r.Open[0].Assignees, []string{"ada"}) {
		t.Fatalf("the open tickets of the milestone, which block the public release (the release ticket does not): %+v", r.Open)
	}
	if len(r.Moves) != 1 || r.Moves[0].Title != "1.2.0" {
		t.Fatalf("the open milestones a ticket can move to: %+v", r.Moves)
	}
}

func TestLineShipsComesFromGitAloneWhenGithubCannotBeRead(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	s.f.gh.milestonesFail = errors.New("gh: HTTP 502")
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	if r.Github || !strings.Contains(r.GithubError, "502") || r.Milestone != "" {
		t.Fatalf("GitHub could not be read and the report says so: %+v", r)
	}
	if got := shipNumbers(r.Tickets); !slices.Equal(got, []int{2, 3, 4, 5}) {
		t.Fatalf("the tickets come from the commits: %v", got)
	}
	for _, ticket := range r.Tickets {
		if !ticket.MilestoneUnread || ticket.Milestone != "" {
			t.Fatalf("a milestone git cannot tell is unread, not empty: %+v", ticket)
		}
	}
	if got := shipWarningKinds(r.Warnings); !slices.Equal(got, []string{ShipWarnNoTicket, ShipWarnNotOnTrunk}) {
		t.Fatalf("only what git says is warned of, nothing that needs GitHub: %v", got)
	}
	if len(r.Open) != 0 {
		t.Fatalf("with no GitHub the open tickets are not known: %+v", r.Open)
	}
}

func TestLineShipsSaysNothingOfGithubWhenOriginIsNotOnGithub(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	s.f.github = false
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	if r.Github || r.GithubError != "" || len(r.Tickets) != 4 {
		t.Fatalf("origin is not on GitHub: the list is git's and nothing went wrong: %+v", r)
	}
}

func TestLineShipsIsNothingWithoutALine(t *testing.T) {
	t.Parallel()
	f, _ := makeFreezeFixture(t)
	r, err := f.env().LineShips(context.Background())
	mustRun(t, f, "line ships", err)
	if r != nil {
		t.Fatalf("no line is open: %+v", r)
	}
}

// The readiness report of the release lists the same warnings, as warnings, and refuses the public release of a line whose
// milestone has an open ticket, while a candidate leaves with it listed (the developer's decision of 2026-12-15, choice C6).
func TestReadinessRefusesThePublicReleaseWithAnOpenTicketAndWarnsForACandidate(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	ctx := context.Background()

	mustFail(t, s.f, "ready of the public release", s.e.Ready(ctx, "v1.1.0", false), "still holds 1 open issue(s): move, cancel or finish them before releasing it: #8 An open ticket")
	out := s.f.out.String()
	for _, want := range []string{
		"#5 Ticket 5 is in milestone 1.3.0 and ships in 1.1.0",
		"#6 A trunk fix was merged on develop after the freeze and is not on rc-1.1.0",
		"#7 Closed with no commit is closed and no commit of rc-1.1.0 names it",
		"names no ticket, and is not on develop yet",
		"#4 fix(#4): a flicker is on rc-1.1.0 and not on develop yet",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("the report lacks %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "#20") || strings.Contains(out, "Cancelled on purpose") || strings.Contains(out, "Closed as a duplicate") {
		t.Fatalf("the release ticket, a cancelled one and a duplicate are not warned of:\n%s", out)
	}

	s.f.out.Reset()
	err := s.e.Ready(ctx, "v1.1.0-2", false)
	if err != nil && strings.Contains(err.Error(), "open issue") {
		t.Fatalf("a candidate is not refused for an open ticket: %v", err)
	}
	if !strings.Contains(s.f.out.String(), "1 open ticket(s) in milestone 1.1.0 leave with the candidate (reported, not blocking): #8 An open ticket") {
		t.Fatalf("a candidate leaves with the open ticket listed:\n%s", s.f.out.String())
	}
}

// The refusal reads the milestone the readiness check read to say it is open, not a second answer of GitHub: the list of
// what the line ships asks again, and when that answer fails, a public release must not leave with open tickets.
func TestReadinessStillRefusesThePublicReleaseWhenTheSecondReadOfGithubFails(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	s.f.gh.milestonesFail = errors.New("gh: HTTP 502")
	s.f.gh.milestonesOkCalls = 1
	err := s.e.Ready(context.Background(), "v1.1.0", false)
	mustFail(t, s.f, "ready of the public release", err, "still holds 1 open issue(s): move, cancel or finish them before releasing it: #8 An open ticket")
	s.f.gh.lock.Lock()
	calls := s.f.gh.milestoneCalls
	s.f.gh.lock.Unlock()
	if calls < 2 {
		t.Fatalf("the list of what the line ships asked GitHub again, and failed: %d reads of the milestones", calls)
	}
	if out := s.f.out.String(); !strings.Contains(out, "GitHub did not answer for what rc-1.1.0 ships") {
		t.Fatalf("the report says the list is git's alone:\n%s", out)
	}
}

// A squash merge writes its pull request's number at the end of its subject: GitHub says it is a pull request, so it is no
// ticket, and a commit whose only number is that one names no ticket.
func TestLineShipsReadsNoTicketInThePullRequestNumberOfASquashMerge(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	s.h.pulls = map[int]bool{77: true, 78: true}
	s.h.landPush(t, hubLine, "chore: tidy the lockfile (#77)", "lock.txt", "1\n")
	s.h.landPush(t, hubLine, "fix(#3): a steadier start (#78)", "start.txt", "1\n")
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	if got := shipNumbers(r.Tickets); !slices.Equal(got, []int{2, 3, 4, 5}) {
		t.Fatalf("the pull requests #77 and #78 are no tickets: %v", got)
	}
	if three := findShipTicket(t, r.Tickets, 3); three.Commits != 2 {
		t.Fatalf("the squash merge of #78 is a commit of ticket 3: %+v", three)
	}
	var untracked *ShipsWarning
	for i, w := range r.Warnings {
		if w.Ticket == 77 || w.Ticket == 78 {
			t.Fatalf("a pull request is warned of as a ticket: %+v", w)
		}
		if w.Kind == ShipWarnNoTicket && w.Subject == "chore: tidy the lockfile (#77)" {
			untracked = &r.Warnings[i]
		}
	}
	if untracked == nil || untracked.Fix == nil || untracked.Fix.State != LineFixPending {
		t.Fatalf("a commit whose only number is a pull request's names no ticket, and says the trunk lacks it: %+v", r.Warnings)
	}
}

func TestLineShipsGivesARevertTheTicketOfTheCommitItReverts(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	s.h.landPush(t, hubLine, `Revert "feat(#2): a second feature"`, "revert.txt", "1\n")
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	two := findShipTicket(t, r.Tickets, 2)
	if two.Commits != 2 || two.Kind != ShipKindFeat || two.Title != "A second feature" {
		t.Fatalf("the revert is a commit of #2, which keeps its kind and its title: %+v", two)
	}
	for _, w := range r.Warnings {
		if w.Kind == ShipWarnNoTicket && strings.Contains(w.Subject, "Revert") {
			t.Fatalf("a revert names the ticket it reverts: %+v", w)
		}
	}
}

// A fix made on the line for a ticket of another milestone is worth a look, as a feature is; one whose ticket has no
// milestone at all is a fix like any other.
func TestLineShipsWarnsOfAFixWhoseTicketIsInAnotherMilestone(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	s.h.milestoneOf[12] = "1.3.0"
	s.h.landMerge(t, hubLine, 52, 12, "fix(#12): a late fix", "late.txt", "1\n")
	s.h.landMerge(t, hubLine, 53, 13, "fix(#13): a fix with no milestone", "none.txt", "1\n")
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	var other []int
	for _, w := range r.Warnings {
		if w.Kind == ShipWarnOtherMilestone {
			other = append(other, w.Ticket)
		}
	}
	slices.Sort(other)
	if !slices.Equal(other, []int{5, 12}) {
		t.Fatalf("the tickets of another milestone that ship, fix or not (#13 has none, #4 is the line's): %v", other)
	}
}

// The milestone's issues are read once for a list of what the line ships, not again for the tickets the trunk offers.
func TestLineShipsReadsTheIssuesOfTheMilestoneOnce(t *testing.T) {
	t.Parallel()
	s := makeShipsFixture(t)
	var reads atomic.Int32
	run := s.e.Run
	s.e.Run = func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "gh" && strings.Contains(strings.Join(args, " "), "milestone=12&state=all") {
			reads.Add(1)
		}
		return run(ctx, dir, name, args...)
	}
	r, err := s.e.LineShips(context.Background())
	mustRun(t, s.f, "line ships", err)
	if got := shipWarningKinds(r.Warnings); !slices.Contains(got, ShipWarnNotOnLine) {
		t.Fatalf("the trunk still offers its ticket: %v", got)
	}
	if got := reads.Load(); got != 1 {
		t.Fatalf("the issues of the milestone were read %d times, want once", got)
	}
}
