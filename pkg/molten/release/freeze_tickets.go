// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

const (
	noMilestoneLabel  = "no milestone"
	unreadMilestoneAt = "milestone not read"
)

// reportFrozenTickets tells what the line holds: the tickets the commits since the last public release claim, grouped
// by their milestone (FR-REL-006), so that a ticket of another milestone is seen before the version is tested. Nothing
// here stops a freeze: a ticket whose milestone cannot be read is listed apart.
func (e *Env) reportFrozenTickets(ctx context.Context, p *Project, sha string, since string, m *Milestone, github bool) {
	label := NotesFacts{Since: since}.sinceLabel()
	commits, err := e.rangeCommits(ctx, p.Root, since, sha)
	if err != nil {
		e.printf("The tickets since %s were not read: %v.\n", label, err)
		return
	}
	subjects := make([]string, 0, len(commits))
	for _, c := range commits {
		subjects = append(subjects, c.Subject)
	}
	tickets, _ := readRange(subjects)
	if len(tickets) == 0 {
		e.printf("Holds no ticket since %s.\n", label)
		return
	}
	numbers := make([]int, 0, len(tickets))
	for _, t := range tickets {
		numbers = append(numbers, t.Number)
	}
	if !github {
		e.printf("Holds %d ticket(s) since %s: %s (their milestones are not read: origin is not on GitHub).\n", len(numbers), label, ticketList(numbers))
		return
	}
	groups := e.groupByMilestone(ctx, p, numbers, m)
	e.printf("Holds %d ticket(s) since %s:\n", len(numbers), label)
	for _, name := range orderedGroups(groups, m) {
		e.printf("  %s: %s\n", name, ticketList(groups[name]))
	}
}

// groupByMilestone sorts the tickets into their milestones. The version's own milestone answers for its tickets in a
// few requests; any other ticket is asked for one by one, up to maxTicketLookups, and the rest are listed as not read.
func (e *Env) groupByMilestone(ctx context.Context, p *Project, numbers []int, m *Milestone) map[string][]int {
	groups := map[string][]int{}
	inMilestone := map[int]bool{}
	if m != nil {
		var err error
		if inMilestone, err = e.milestoneTicketNumbers(ctx, p, m); err != nil {
			e.printf("The tickets of milestone %s were not read (%v): each is looked up on its own.\n", m.Title, err)
		}
	}
	lookups := 0
	for _, n := range numbers {
		switch {
		case inMilestone[n]:
			groups[milestoneGroup(m.Title)] = append(groups[milestoneGroup(m.Title)], n)
			continue
		case lookups >= maxTicketLookups:
			groups[unreadMilestoneAt] = append(groups[unreadMilestoneAt], n)
			continue
		}
		lookups++
		title, err := e.ticketMilestone(ctx, p, n)
		name := milestoneGroup(title)
		switch {
		case err != nil:
			name = unreadMilestoneAt
		case title == "":
			name = noMilestoneLabel
		}
		groups[name] = append(groups[name], n)
	}
	return groups
}

func milestoneGroup(title string) string {
	return "milestone " + title
}

// orderedGroups puts the version's own milestone first, the other milestones by name, then the tickets without one, then
// those that could not be read.
func orderedGroups(groups map[string][]int, m *Milestone) []string {
	own := ""
	if m != nil {
		own = milestoneGroup(m.Title)
	}
	var others []string
	for name := range groups {
		if name != own && name != noMilestoneLabel && name != unreadMilestoneAt {
			others = append(others, name)
		}
	}
	slices.Sort(others)
	var rtn []string
	for _, name := range append(append([]string{own}, others...), noMilestoneLabel, unreadMilestoneAt) {
		if len(groups[name]) > 0 {
			rtn = append(rtn, name)
		}
	}
	return rtn
}

func ticketList(numbers []int) string {
	names := make([]string, 0, len(numbers))
	for _, n := range numbers {
		names = append(names, "#"+strconv.Itoa(n))
	}
	return strings.Join(names, ", ")
}

// milestoneTicketNumbers lists every issue of a milestone, closed ones included, page by page.
func (e *Env) milestoneTicketNumbers(ctx context.Context, p *Project, m *Milestone) (map[int]bool, error) {
	numbers := map[int]bool{}
	for page := 1; page <= milestoneMaxPages; page++ {
		out, err := e.gh(ctx, p.Root, "api", fmt.Sprintf("repos/{owner}/{repo}/issues?milestone=%d&state=all&per_page=%d&page=%d", m.Number, milestonePageSize, page))
		if err != nil {
			return nil, err
		}
		var issues []milestoneListed
		if err := json.Unmarshal(out, &issues); err != nil {
			return nil, fmt.Errorf("gh api issues: unreadable answer")
		}
		for _, issue := range issues {
			numbers[issue.Number] = true
		}
		if len(issues) < milestonePageSize {
			return numbers, nil
		}
	}
	return nil, fmt.Errorf("the milestone holds more than %d issues", milestoneMaxPages*milestonePageSize)
}

// ticketMilestone is the title of a ticket's milestone, "" when it has none.
func (e *Env) ticketMilestone(ctx context.Context, p *Project, n int) (string, error) {
	out, err := e.gh(ctx, p.Root, "api", fmt.Sprintf("repos/{owner}/{repo}/issues/%d", n))
	if err != nil {
		return "", err
	}
	var issue struct {
		Number    int `json:"number"`
		Milestone *struct {
			Title string `json:"title"`
		} `json:"milestone"`
	}
	if err := json.Unmarshal(out, &issue); err != nil || issue.Number != n {
		return "", fmt.Errorf("gh api issues/%d: unreadable answer", n)
	}
	if issue.Milestone == nil {
		return "", nil
	}
	return issue.Milestone.Title, nil
}
