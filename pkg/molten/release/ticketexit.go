// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// What a freeze asks of a ticket that is still open in its milestone (FR-REL-006, FR-REL-010 AC-3): move it to another open
// milestone, its open pull request with it, or cancel it, closed as not planned. Finishing it is the developer's own work,
// which runs through the ticket's page. Each is the developer's click in the freeze's confirmation, and the ticket has to
// be one of the milestone the next freeze would set aside, read again here: a list that went stale never touches another
// ticket.

// MilestoneTarget is an open milestone an open ticket of the one to freeze can be moved to.
type MilestoneTarget struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
}

// TicketsMoved is what a move did: the milestone the tickets went to, the tickets, and the pull requests that went with them.
type TicketsMoved struct {
	Milestone string `json:"milestone"`
	Moved     []int  `json:"moved"`
	Pulls     []int  `json:"pulls,omitempty"`
}

// moveTargets lists the open milestones other than from: the ones that name a later version first, the lowest first (the
// next station), then the others in the order GitHub lists them.
func moveTargets(list []githubMilestone, from *githubMilestone) []MilestoneTarget {
	fromVersion, fromErr := versions.ParseBase(MilestoneKey(from.Title))
	type later struct {
		target  MilestoneTarget
		version versions.Version
	}
	var after []later
	var others []MilestoneTarget
	for _, m := range list {
		if m.Number == from.Number {
			continue
		}
		target := MilestoneTarget{Number: m.Number, Title: m.Title}
		v, err := versions.ParseBase(MilestoneKey(m.Title))
		if err == nil && fromErr == nil && versions.Compare(v, fromVersion) > 0 {
			after = append(after, later{target, v})
			continue
		}
		others = append(others, target)
	}
	sort.SliceStable(after, func(i, j int) bool { return versions.Compare(after[i].version, after[j].version) < 0 })
	rtn := make([]MilestoneTarget, 0, len(after)+len(others))
	for _, a := range after {
		rtn = append(rtn, a.target)
	}
	return append(rtn, others...)
}

// openToFreeze is the milestone the next freeze would set aside, with the open issues that keep it from being frozen and
// the milestones they can move to.
type openToFreeze struct {
	root      string
	milestone githubMilestone
	issues    []MilestoneIssue
	targets   []MilestoneTarget
}

// readOpenToFreeze reads the milestone of a version, or the next one to freeze when version is "". A version names the
// milestone of an open release line (FR-REL-011): its release ticket is not one of the tickets to set aside.
func (e *Env) readOpenToFreeze(ctx context.Context, version string) (*openToFreeze, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	if !e.OnGithub(ctx, p.Root) {
		return nil, fmt.Errorf("the project is not on GitHub: there is no milestone to read")
	}
	list, err := e.openMilestones(ctx, p.Root)
	if err != nil {
		return nil, fmt.Errorf("could not read the milestones: %w", err)
	}
	var next *githubMilestone
	ofLine := version != ""
	if version == "" {
		var v versions.Version
		next, v = NextMilestone(list, p.Rules, e.releaseTags(ctx, p.Root, p))
		if next == nil {
			return nil, fmt.Errorf("no open milestone names a version to come, so there is nothing to freeze")
		}
		version = v.String()
	} else if next = pickMilestone(list, version); next == nil || MilestoneKey(next.Title) != version {
		return nil, fmt.Errorf("no open milestone is titled %s", version)
	}
	rtn := &openToFreeze{root: p.Root, milestone: *next, targets: moveTargets(list, next)}
	m, err := e.milestoneOf(ctx, p.Root, version, true)
	if err != nil {
		return nil, fmt.Errorf("could not read the issues of milestone %s: %w", next.Title, err)
	}
	if m != nil {
		rtn.issues = m.Issues
		if ofLine {
			rtn.issues = m.BlockingIssues(p, version)
		}
	}
	return rtn, nil
}

// choose is the open tickets an action is about: the one named, which has to be open in the milestone, or all of them
// for ticket 0.
func (o *openToFreeze) choose(ticket int) ([]MilestoneIssue, error) {
	if ticket == 0 {
		if len(o.issues) == 0 {
			return nil, fmt.Errorf("milestone %s has no open ticket", o.milestone.Title)
		}
		return o.issues, nil
	}
	for _, issue := range o.issues {
		if issue.Number == ticket {
			return []MilestoneIssue{issue}, nil
		}
	}
	return nil, fmt.Errorf("#%d is not an open ticket of milestone %s", ticket, o.milestone.Title)
}

// target is the milestone the tickets move to: the one named by its title, the next one when none is.
func (o *openToFreeze) target(to string) (MilestoneTarget, error) {
	if len(o.targets) == 0 {
		return MilestoneTarget{}, fmt.Errorf("no other milestone is open to move the tickets of %s to", o.milestone.Title)
	}
	if to == "" {
		return o.targets[0], nil
	}
	for _, target := range o.targets {
		if target.Title == to {
			return target, nil
		}
	}
	return MilestoneTarget{}, fmt.Errorf("%q is not an open milestone the tickets of %s can move to", to, o.milestone.Title)
}

// MoveOpenTickets moves one open ticket of the milestone to freeze (ticket), or all of them (0), to another open milestone:
// the one titled to, the next one without it. The open pull requests of a ticket move with it, so that the milestone's
// count and the release's notes follow.
func (e *Env) MoveOpenTickets(ctx context.Context, ticket int, to string) (*TicketsMoved, error) {
	return e.MoveOpenTicketsOf(ctx, "", ticket, to)
}

// MoveOpenTicketsOf is MoveOpenTickets for the milestone of a version, the one of an open release line (FR-REL-011); ""
// is the next milestone to freeze.
func (e *Env) MoveOpenTicketsOf(ctx context.Context, version string, ticket int, to string) (*TicketsMoved, error) {
	open, err := e.readOpenToFreeze(ctx, version)
	if err != nil {
		return nil, err
	}
	issues, err := open.choose(ticket)
	if err != nil {
		return nil, err
	}
	target, err := open.target(to)
	if err != nil {
		return nil, err
	}
	rtn := &TicketsMoved{Milestone: target.Title, Moved: []int{}}
	for _, issue := range issues {
		if _, err := e.gh(ctx, open.root, "issue", "edit", strconv.Itoa(issue.Number), "--milestone", target.Title); err != nil {
			return rtn, fmt.Errorf("could not move #%d to %s%s: %w", issue.Number, target.Title, movedSoFar(rtn.Moved), err)
		}
		rtn.Moved = append(rtn.Moved, issue.Number)
		pulls, err := e.movePulls(ctx, open.root, open.milestone.Title, issue.Number, target.Title)
		rtn.Pulls = append(rtn.Pulls, pulls...)
		if err != nil {
			return rtn, fmt.Errorf("#%d moved to %s, but not its pull request%s: %w", issue.Number, target.Title, movedSoFar(rtn.Moved), err)
		}
	}
	return rtn, nil
}

func movedSoFar(moved []int) string {
	if len(moved) == 0 {
		return ""
	}
	names := make([]string, 0, len(moved))
	for _, n := range moved {
		names = append(names, "#"+strconv.Itoa(n))
	}
	return " (moved before: " + strings.Join(names, ", ") + ")"
}

// CancelOpenTicket closes an open ticket of the milestone to freeze as not planned.
func (e *Env) CancelOpenTicket(ctx context.Context, ticket int) error {
	return e.CancelOpenTicketOf(ctx, "", ticket)
}

// CancelOpenTicketOf is CancelOpenTicket for the milestone of a version, the one of an open release line.
func (e *Env) CancelOpenTicketOf(ctx context.Context, version string, ticket int) error {
	if ticket <= 0 {
		return fmt.Errorf("name the ticket to cancel")
	}
	open, err := e.readOpenToFreeze(ctx, version)
	if err != nil {
		return err
	}
	if _, err := open.choose(ticket); err != nil {
		return err
	}
	if _, err := e.gh(ctx, open.root, "issue", "close", strconv.Itoa(ticket), "--reason", "not planned"); err != nil {
		return fmt.Errorf("could not cancel #%d: %w", ticket, err)
	}
	return nil
}

type ticketPull struct {
	Number                  int    `json:"number"`
	HeadRefName             string `json:"headRefName"`
	ClosingIssuesReferences []struct {
		Number int `json:"number"`
	} `json:"closingIssuesReferences"`
}

// movePulls moves the open pull requests of a ticket that sit in the milestone it leaves: the ones that close it, or that
// are on its branch (feature/N-… or fix/N-…, the project's naming).
func (e *Env) movePulls(ctx context.Context, root string, from string, ticket int, to string) ([]int, error) {
	out, err := e.gh(ctx, root, "pr", "list", "--state", "open", "--search", `milestone:"`+from+`"`,
		"--json", "number,headRefName,closingIssuesReferences", "--limit", strconv.Itoa(maxMilestoneIssues))
	if err != nil {
		return nil, err
	}
	var pulls []ticketPull
	if err := json.Unmarshal(out, &pulls); err != nil {
		return nil, fmt.Errorf("gh pr list: unreadable answer")
	}
	branch := regexp.MustCompile(`^(feature|fix)/` + strconv.Itoa(ticket) + `(-|$)`)
	moved := []int{}
	for _, pull := range pulls {
		closes := slices.ContainsFunc(pull.ClosingIssuesReferences, func(ref struct {
			Number int `json:"number"`
		}) bool {
			return ref.Number == ticket
		})
		if !closes && !branch.MatchString(pull.HeadRefName) {
			continue
		}
		if _, err := e.gh(ctx, root, "pr", "edit", strconv.Itoa(pull.Number), "--milestone", to); err != nil {
			return moved, fmt.Errorf("could not move pull request #%d: %w", pull.Number, err)
		}
		moved = append(moved, pull.Number)
	}
	return moved, nil
}
