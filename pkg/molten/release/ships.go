// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// What a release ships (FR-REL-011, #2915): the commits of the open release line since the last public release, candidates
// included, grouped by ticket with each ticket's milestone, and the warnings that tell what to look at before it leaves. The
// window reads it when the developer opens the list or the Release menu, and the readiness report of the release reads the
// same warnings from the same code (checkShips), so neither says what the other does not. Only one thing is more than a
// warning: an open ticket of the line's milestone blocks the public release (the developer's decision of 2026-12-15), a
// candidate leaving with it listed.

const (
	// The conventional kind of a ticket: the highest of its commits, breaking first.
	ShipKindBreaking = "breaking"
	ShipKindFeat     = "feat"
	ShipKindFix      = "fix"
	ShipKindOther    = "other"

	// What is worth a look before the release leaves, in the order the list shows it.
	ShipWarnOtherMilestone = "othermilestone"
	ShipWarnNotOnLine      = "notonline"
	ShipWarnClosed         = "closed"
	ShipWarnNoTicket       = "noticket"
	ShipWarnNotOnTrunk     = "notontrunk"

	// The tickets and the commits without a ticket listed are capped: a line that holds more is counted, not listed.
	maxShipTickets   = 300
	maxShipUntracked = 30
)

// ShipsTicket is a ticket the line holds, with what its commits made of it.
type ShipsTicket struct {
	Number int    `json:"number"`
	Title  string `json:"title,omitempty"`
	Kind   string `json:"kind"`
	// The title of its milestone, "" when it has none or when it was not read (MilestoneUnread).
	Milestone       string `json:"milestone,omitempty"`
	MilestoneUnread bool   `json:"milestoneunread,omitempty"`
	Commits         int    `json:"commits"`
	// The first candidate that holds every commit of it, "" when none does.
	Candidate string `json:"candidate,omitempty"`
	// A fix the line took after the freeze, not a change the trunk had when it was frozen.
	Fix bool `json:"fix,omitempty"`
}

// ShipsWarning is one thing to look at: Kind says which, the other fields what it is about.
type ShipsWarning struct {
	Kind   string `json:"kind"`
	Ticket int    `json:"ticket,omitempty"`
	Title  string `json:"title,omitempty"`
	// ShipWarnOtherMilestone: the title of the ticket's milestone, "" for none.
	Milestone string `json:"milestone,omitempty"`
	// ShipWarnNoTicket: the commit and what it says.
	Sha     string `json:"sha,omitempty"`
	Subject string `json:"subject,omitempty"`
	// ShipWarnNotOnLine: the ticket the trunk holds and the line lacks, and the state of its carry.
	Offer *TrunkTicket `json:"offer,omitempty"`
	// ShipWarnNotOnTrunk: the fix of the line the trunk lacks, and the state of its carry. ShipWarnNoTicket: the same, for
	// a commit pushed to the line that the trunk lacks too.
	Fix *LineFix `json:"fix,omitempty"`
}

// ShipsReport is what the open release line ships.
type ShipsReport struct {
	Line    string `json:"line"`
	Version string `json:"version"`
	Trunk   string `json:"trunk"`
	// The line's milestone as GitHub holds it open, "" when it could not be read.
	Milestone string `json:"milestone,omitempty"`
	// The last public release the list is counted from, "" before the first one.
	Since string `json:"since,omitempty"`
	// False when GitHub was not read: the list then comes from git alone (milestones and closed tickets are unknown), and
	// GithubError says why, empty when origin is not on GitHub at all.
	Github      bool   `json:"github"`
	GithubError string `json:"githuberror,omitempty"`
	// The candidates cut from the line, oldest first, and the commits the list holds.
	Candidates []string      `json:"candidates"`
	Commits    int           `json:"commits"`
	Tickets    []ShipsTicket `json:"tickets"`
	// How many tickets more the line holds than the list shows.
	MoreTickets int `json:"moretickets,omitempty"`
	// The open tickets of the milestone, which keep the public release from leaving, and the open milestones they can move
	// to, the next one first.
	Open  []MilestoneIssue  `json:"open"`
	Moves []MilestoneTarget `json:"moves,omitempty"`
	// What to look at, in the order of the Ship* kinds; the commits without a ticket are capped, UntrackedMore counts the
	// rest.
	Warnings      []ShipsWarning `json:"warnings"`
	UntrackedMore int            `json:"untrackedmore,omitempty"`
	// What could not be read, as LineReport words it: the report holds what it could.
	Unread     []string      `json:"unread,omitempty"`
	UnreadText []*uimsg.Text `json:"unreadtext,omitempty"`
}

// LineShips reads what the open release line ships. nil, nil: no line is open. It fetches origin first, so the list is what
// origin holds; a fetch that fails leaves the answer to the last one.
func (e *Env) LineShips(ctx context.Context) (*ShipsReport, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	_ = e.fetch(ctx, p.Root)
	lines, err := e.frozenLines(ctx, p)
	if err != nil {
		return nil, err
	}
	line, err := onlyLine(lines)
	if err != nil || line == nil {
		return nil, err
	}
	return e.shipsOf(ctx, p, line)
}

// shipTicket is a ticket while its commits are gathered. pull: GitHub says the number is a pull request's, which a squash
// merge writes at the end of its subject, and no ticket.
type shipTicket struct {
	ShipsTicket
	shas         []string
	descriptions []string
	pull         bool
}

// shipCommit is a commit of the line and the numbers its subject names, which may turn out to be pull requests' once
// GitHub is asked: a commit whose numbers all are names no ticket.
type shipCommit struct {
	entry rangeEntry
	refs  []int
}

// revertedRegex reads git's own message of a revert: Revert "<the subject it reverts>".
var revertedRegex = regexp.MustCompile(`^Revert "(.+)"$`)

// revertedSubject is the subject a revert reverts, however many times it was reverted; "" for a commit that is no revert.
func revertedSubject(subject string) string {
	rtn := ""
	for {
		m := revertedRegex.FindStringSubmatch(strings.TrimSpace(subject))
		if m == nil {
			return rtn
		}
		rtn, subject = m[1], m[1]
	}
}

func (e *Env) shipsOf(ctx context.Context, p *Project, line *ReleaseLine) (*ShipsReport, error) {
	r := &ShipsReport{Line: line.Name, Version: line.Version, Trunk: p.Trunk, Candidates: []string{}, Tickets: []ShipsTicket{},
		Open: []MilestoneIssue{}, Warnings: []ShipsWarning{}}
	lineRef := "origin/" + line.Name
	if e.revParse(ctx, p.Root, lineRef) == "" {
		return nil, fmt.Errorf("%s is not in this repository: what it ships cannot be listed", lineRef)
	}
	tags := e.releaseTags(ctx, p.Root, p)
	r.Since = p.Rules.LastPublic(tags)
	entries, err := e.rangeEntries(ctx, p.Root, r.Since, lineRef)
	if err != nil {
		return nil, fmt.Errorf("the commits of %s were not read: %w", line.Name, err)
	}
	report := &LineReport{}
	r.Candidates = candidatesOf(p, tags, line.Version)
	holding := e.candidateHolds(ctx, p, r.Since, r.Candidates)

	byNumber := map[int]*shipTicket{}
	var order []int
	var commits []shipCommit
	for _, entry := range entries {
		if ReleaseTagOf(entry.Subject, entry.Body) != "" {
			continue
		}
		r.Commits++
		subject, reverts := entry.Subject, false
		if reverted := revertedSubject(subject); reverted != "" {
			subject, reverts = reverted, true
		}
		parsed, ok := versions.ParseCommit(versions.CommitInput{Subject: subject, Body: entry.Body})
		refs := commitTickets(subject)
		if !ok || len(refs) == 0 {
			commits = append(commits, shipCommit{entry: entry})
			continue
		}
		commits = append(commits, shipCommit{entry: entry, refs: refs})
		for _, n := range refs {
			t := byNumber[n]
			if t == nil {
				t = &shipTicket{ShipsTicket: ShipsTicket{Number: n, Kind: ShipKindOther, MilestoneUnread: true}}
				byNumber[n] = t
				order = append(order, n)
			}
			t.shas = append(t.shas, entry.Sha)
			t.Commits++
			if reverts {
				continue
			}
			t.Kind = strongerKind(t.Kind, kindOfCommit(parsed))
			if description := strings.TrimSpace(trailingTicketRegex.ReplaceAllString(parsed.Subject, "")); description != "" && !slices.Contains(t.descriptions, description) {
				t.descriptions = append(t.descriptions, description)
			}
		}
	}
	for _, t := range byNumber {
		t.Candidate = firstHolding(r.Candidates, holding, t.shas)
		if len(t.descriptions) > 0 {
			t.Title = t.descriptions[0]
		}
	}

	github := e.OnGithub(ctx, p.Root)
	read, warn, err := e.readLineChanges(ctx, p, line, github, nil)
	report.addWarnings(warn...)
	facts := &LineFacts{Fixes: []LineFix{}}
	if err != nil {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineNotCompared", "line", lineRef, "trunk", "origin/"+p.Trunk), "%v", err))
	} else {
		facts.readFixes(e.Dir, read)
		for _, c := range read.changes {
			if t := byNumber[c.entry.change.Ticket]; t != nil {
				t.Fix = true
			}
		}
	}

	var issues []milestoneListed
	var offers []TrunkTicket
	if github {
		milestone, list, found := e.readShipsMilestone(ctx, p, line, r, report)
		if milestone != nil {
			r.Github, r.Milestone = true, milestone.Title
			r.Open = milestone.BlockingIssues(p, line.Version)
			r.Moves = moveTargets(list, found)
			var issuesErr error
			if issues, issuesErr = e.milestoneIssueStates(ctx, p, milestone); issuesErr != nil {
				report.addWarnings(makeLineWarning(uimsg.Make("mission.release.shipsIssuesUnread", "milestone", milestone.Title, "detail", issuesErr.Error()),
					"the tickets of milestone %s were not read: %v", milestone.Title, issuesErr))
			}
			if read != nil && issuesErr == nil {
				var offerWarn []lineWarning
				var offersErr error
				if offers, offerWarn, offersErr = e.offersOf(ctx, p, line, read.records, issues); offersErr != nil {
					report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineOffersUnread", "line", line.Name, "detail", offersErr.Error()), "the tickets offered to %s were not read: %v", line.Name, offersErr))
				}
				report.addWarnings(offerWarn...)
			}
			e.nameTickets(ctx, p, r, milestone, issues, byNumber, order, report)
			var pulls map[int]bool
			order, pulls = dropPullRequests(byNumber, order)
			for i := range facts.Fixes {
				if pulls[facts.Fixes[i].Ticket] {
					facts.Fixes[i].Ticket = 0
				}
			}
		}
	}

	var untracked []rangeEntry
	for _, c := range commits {
		if !slices.ContainsFunc(c.refs, func(n int) bool { return byNumber[n] != nil }) {
			untracked = append(untracked, c.entry)
		}
	}

	r.Unread, r.UnreadText = report.Warnings, report.WarningsText
	for _, n := range order {
		if len(r.Tickets) >= maxShipTickets {
			r.MoreTickets = len(order) - len(r.Tickets)
			break
		}
		r.Tickets = append(r.Tickets, byNumber[n].ShipsTicket)
	}
	r.Warnings = e.shipWarnings(p, r, byNumber, order, untracked, issues, offers, facts, read != nil)
	if len(untracked) > maxShipUntracked {
		r.UntrackedMore = len(untracked) - maxShipUntracked
	}
	return r, nil
}

// readShipsMilestone reads the open milestone of the line's version with its open issues and the open milestones an open
// ticket can move to. A GitHub that does not answer leaves the list to git and says so.
func (e *Env) readShipsMilestone(ctx context.Context, p *Project, line *ReleaseLine, r *ShipsReport, report *LineReport) (*Milestone, []githubMilestone, *githubMilestone) {
	list, err := e.openMilestones(ctx, p.Root)
	if err != nil {
		r.GithubError = err.Error()
		return nil, nil, nil
	}
	found := pickMilestone(list, line.Version)
	if found == nil || MilestoneKey(found.Title) != line.Version {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.shipsNoMilestone", "version", line.Version),
			"milestone %s is closed or has no title of that version: no ticket is read from it", line.Version))
		r.Github = true
		return nil, nil, nil
	}
	milestone, err := e.readMilestone(ctx, p.Root, found)
	if err != nil {
		r.GithubError = err.Error()
		return nil, nil, nil
	}
	return milestone, list, found
}

// nameTickets gives the tickets their title and their milestone: the line's own milestone answers for its tickets in a few
// requests, any other ticket is asked for one by one up to maxTicketLookups, and the rest are listed as not read.
func (e *Env) nameTickets(ctx context.Context, p *Project, r *ShipsReport, m *Milestone, issues []milestoneListed, byNumber map[int]*shipTicket, order []int, report *LineReport) {
	own := map[int]milestoneListed{}
	for _, issue := range issues {
		own[issue.Number] = issue
	}
	for _, issue := range m.Issues {
		if _, ok := own[issue.Number]; !ok {
			own[issue.Number] = milestoneListed{Number: issue.Number, Title: issue.Title, State: "open"}
		}
	}
	lookups := 0
	for _, n := range order {
		t := byNumber[n]
		if issue, ok := own[n]; ok {
			t.Milestone, t.MilestoneUnread = m.Title, false
			if issue.Title != "" {
				t.Title = issue.Title
			}
			continue
		}
		if lookups >= maxTicketLookups {
			continue
		}
		lookups++
		head, err := e.ticketHead(ctx, p, n)
		if err != nil {
			continue
		}
		if head.pull {
			t.pull = true
			continue
		}
		t.Milestone, t.MilestoneUnread = head.milestone, false
		if head.title != "" {
			t.Title = head.title
		}
	}
	if lookups >= maxTicketLookups {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.shipsLookups", "count", strconv.Itoa(maxTicketLookups)),
			"only %d tickets of other milestones were looked up: the milestone of the others is not read", maxTicketLookups))
	}
}

// dropPullRequests takes the numbers GitHub says are pull requests' out of the tickets, and out of their order: a squash
// merge writes its pull request's number at the end of its subject, which is no ticket. It returns the order that is left
// and the numbers it dropped.
func dropPullRequests(byNumber map[int]*shipTicket, order []int) ([]int, map[int]bool) {
	kept := make([]int, 0, len(order))
	dropped := map[int]bool{}
	for _, n := range order {
		if byNumber[n].pull {
			delete(byNumber, n)
			dropped[n] = true
			continue
		}
		kept = append(kept, n)
	}
	return kept, dropped
}

// shipHead is what GitHub says of a number: its title, the title of its milestone ("" when it has none) and whether it is
// a pull request.
type shipHead struct {
	title     string
	milestone string
	pull      bool
}

func (e *Env) ticketHead(ctx context.Context, p *Project, n int) (shipHead, error) {
	out, err := e.gh(ctx, p.Root, "api", fmt.Sprintf("repos/{owner}/{repo}/issues/%d", n))
	if err != nil {
		return shipHead{}, err
	}
	var issue struct {
		Number    int    `json:"number"`
		Title     string `json:"title"`
		Milestone *struct {
			Title string `json:"title"`
		} `json:"milestone"`
		PullRequest json.RawMessage `json:"pull_request"`
	}
	if err := json.Unmarshal(out, &issue); err != nil || issue.Number != n {
		return shipHead{}, fmt.Errorf("gh api issues/%d: unreadable answer", n)
	}
	head := shipHead{title: issue.Title, pull: len(issue.PullRequest) > 0 && string(issue.PullRequest) != "null"}
	if issue.Milestone != nil {
		head.milestone = issue.Milestone.Title
	}
	return head, nil
}

// shipWarnings is what to look at, in the order of the Ship* kinds. The same function feeds the list and the readiness
// report. A kind that needs GitHub is absent without it: an empty list there is not "nothing to see". read says that the
// line's changes were read, which the last kind needs.
func (e *Env) shipWarnings(p *Project, r *ShipsReport, byNumber map[int]*shipTicket, order []int, untracked []rangeEntry, issues []milestoneListed, offers []TrunkTicket, facts *LineFacts, read bool) []ShipsWarning {
	warnings := []ShipsWarning{}
	if r.Github && r.Milestone != "" {
		for _, n := range order {
			t := byNumber[n]
			if t.MilestoneUnread || t.Milestone == r.Milestone || (t.Fix && t.Milestone == "") {
				continue
			}
			warnings = append(warnings, ShipsWarning{Kind: ShipWarnOtherMilestone, Ticket: n, Title: t.Title, Milestone: t.Milestone})
		}
	}
	for i := range offers {
		offer := offers[i]
		warnings = append(warnings, ShipsWarning{Kind: ShipWarnNotOnLine, Ticket: offer.Ticket, Title: offer.Title, Offer: &offer})
	}
	offered := map[int]bool{}
	for _, offer := range offers {
		offered[offer.Ticket] = true
	}
	for _, issue := range issues {
		if issue.open() || byNumber[issue.Number] != nil || offered[issue.Number] || issue.cancelled() || issue.groupsOthers() ||
			p.titlesRelease(issue.Title, r.Version) {
			continue
		}
		warnings = append(warnings, ShipsWarning{Kind: ShipWarnClosed, Ticket: issue.Number, Title: issue.Title})
	}
	// A commit pushed to the line with no ticket is a change the trunk may lack as well: one row says both.
	fixBySha := map[string]*LineFix{}
	if read {
		for i := range facts.Fixes {
			if fix := &facts.Fixes[i]; fix.Ticket == 0 {
				fixBySha[fix.Sha] = fix
			}
		}
	}
	named := map[string]bool{}
	for i, entry := range untracked {
		if i >= maxShipUntracked {
			break
		}
		w := ShipsWarning{Kind: ShipWarnNoTicket, Sha: entry.Sha, Subject: entry.Subject}
		if fix := fixBySha[entry.Sha]; fix != nil && fix.State != LineFixCarried {
			named[entry.Sha] = true
			w.Fix = fix
		}
		warnings = append(warnings, w)
	}
	if read {
		for i := range facts.Fixes {
			fix := facts.Fixes[i]
			if fix.State == LineFixCarried || named[fix.Sha] {
				continue
			}
			warnings = append(warnings, ShipsWarning{Kind: ShipWarnNotOnTrunk, Ticket: fix.Ticket, Title: fix.Title, Fix: &fix})
		}
	}
	return warnings
}

// English says a warning as `molten` does, for the readiness report.
func (w ShipsWarning) English(r *ShipsReport) string {
	name := w.Title
	if w.Ticket > 0 {
		name = fmt.Sprintf("#%d %s", w.Ticket, w.Title)
	}
	switch w.Kind {
	case ShipWarnOtherMilestone:
		where := "milestone " + w.Milestone
		if w.Milestone == "" {
			where = "no milestone"
		}
		return fmt.Sprintf("%s is in %s and ships in %s, which the line of milestone %s carries (reported, not blocking)", name, where, r.Version, r.Milestone)
	case ShipWarnNotOnLine:
		state := fmt.Sprintf("carry it with: molten release carry --ticket %d --to %s", w.Ticket, r.Line)
		if w.Offer != nil && w.Offer.State == LineStateCarrying && w.Offer.Carry != nil {
			state = fmt.Sprintf("carry pull request #%d is open", w.Offer.Carry.Number)
		}
		return fmt.Sprintf("%s was merged on %s after the freeze and is not on %s: %s (reported, not blocking)", name, r.Trunk, r.Line, state)
	case ShipWarnClosed:
		return fmt.Sprintf("%s is closed and no commit of %s names it: nothing of it ships (reported, not blocking)", name, r.Line)
	case ShipWarnNoTicket:
		said := fmt.Sprintf("%s %s names no ticket", shortSha(w.Sha), w.Subject)
		if w.Fix != nil {
			said += fmt.Sprintf(", and is not on %s yet: %s", r.Trunk, carryStateWords(w.Fix, r.Trunk))
		}
		return said + " (reported, not blocking)"
	case ShipWarnNotOnTrunk:
		return fmt.Sprintf("%s is on %s and not on %s yet: %s (reported, not blocking)", name, r.Line, r.Trunk, carryStateWords(w.Fix, r.Trunk))
	}
	return name
}

// carryStateWords says where the carry of a fix of the line to the trunk stands.
func carryStateWords(fix *LineFix, trunk string) string {
	switch {
	case fix != nil && fix.State == LineFixCarrying && fix.Carry != nil:
		return fmt.Sprintf("carry pull request #%d is open", fix.Carry.Number)
	case fix != nil && fix.State == LineFixConflict:
		return "its carry conflicts with " + trunk
	case fix != nil && fix.Source == LineSourcePush:
		return "pushed to the line, carried only by hand: molten release carry " + shortSha(fix.Ref)
	}
	return "no carry pull request yet"
}

// candidatesOf is the candidates of a version cut so far, oldest first.
func candidatesOf(p *Project, tags []string, version string) []string {
	type candidate struct {
		tag string
		v   versions.Version
	}
	var found []candidate
	for _, tag := range tags {
		v, ok := p.Rules.ReleaseOf(tag)
		if ok && v.IsRc() && v.Base().String() == version {
			found = append(found, candidate{tag, v})
		}
	}
	slices.SortFunc(found, func(a, b candidate) int { return versions.Compare(a.v, b.v) })
	rtn := make([]string, 0, len(found))
	for _, c := range found {
		rtn = append(rtn, c.tag)
	}
	return rtn
}

// candidateHolds is the commits each candidate holds since the last public release.
func (e *Env) candidateHolds(ctx context.Context, p *Project, since string, candidates []string) map[string]map[string]bool {
	holding := map[string]map[string]bool{}
	for _, tag := range candidates {
		args := []string{"rev-list", "--no-merges", "-n", strconv.Itoa(maxShippedCommits), tag}
		if since != "" {
			args = append(args, "^"+since)
		}
		lines, err := e.gitLines(ctx, p.Root, args...)
		if err != nil {
			continue
		}
		set := map[string]bool{}
		for _, sha := range lines {
			set[sha] = true
		}
		holding[tag] = set
	}
	return holding
}

// firstHolding is the first candidate that holds every commit of a ticket.
func firstHolding(candidates []string, holding map[string]map[string]bool, shas []string) string {
	for _, tag := range candidates {
		set := holding[tag]
		if set == nil {
			continue
		}
		if !slices.ContainsFunc(shas, func(sha string) bool { return !set[sha] }) {
			return tag
		}
	}
	return ""
}

func kindOfCommit(c versions.ParsedCommit) string {
	switch {
	case c.Breaking:
		return ShipKindBreaking
	case c.Type == "feat":
		return ShipKindFeat
	case c.Type == "fix":
		return ShipKindFix
	}
	return ShipKindOther
}

var shipKindRank = map[string]int{ShipKindOther: 0, ShipKindFix: 1, ShipKindFeat: 2, ShipKindBreaking: 3}

func strongerKind(a string, b string) string {
	if shipKindRank[b] > shipKindRank[a] {
		return b
	}
	return a
}

// checkShips puts what the line ships in the readiness report of a release (FR-REL-011, AC-5): the warnings as warnings,
// the same ones the list shows. It decides nothing: the open tickets that refuse a public release are read by
// checkLineMilestone, from the milestone the check already holds, because this read of GitHub is a second one and may fail.
func (e *Env) checkShips(ctx context.Context, r *readiness, p *Project, line *ReleaseLine) {
	report, err := e.shipsOf(ctx, p, line)
	if err != nil {
		r.warn("what %s ships was not read: %v", line.Name, err)
		return
	}
	if report.GithubError != "" {
		r.warn("GitHub did not answer for what %s ships: the list is git's alone (%s)", line.Name, report.GithubError)
	}
	for _, text := range report.Unread {
		r.warn("%s", strings.TrimSuffix(text, "."))
	}
	for _, w := range report.Warnings {
		r.warn("%s", w.English(report))
	}
}

func openList(issues []MilestoneIssue) string {
	names := make([]string, 0, len(issues))
	for _, issue := range issues {
		names = append(names, fmt.Sprintf("#%d %s", issue.Number, issue.Title))
	}
	return strings.Join(names, "; ")
}
