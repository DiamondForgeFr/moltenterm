// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"
	"slices"
	"strconv"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// What the gold can be built from (FR-REL-009, DS-REL-008): while a release line is open it is the line, so the developer
// tests what will ship, and the trunk stays a choice; with no line open, a gold built for the next milestone freezes it at
// the commit the build verified (FR-REL-006). The Builds menu and the Project panel read the sources here, the build run
// reads the same line when it starts, so both say the same thing. A line is the one a freeze recorded on origin
// (frozenLines): an rc-X.Y.Z branch the pull-request flow left is no line, and a gold is never built from it.

const (
	// The tickets a freeze lists and the fixes a gold marker names are capped: a window shows a few and counts the rest.
	maxFrozenTickets = 200
	maxMarkedFixes   = 20
)

// NextRelease is the milestone a gold built "for a release" would freeze: the next open one that names a public version
// above the last public release, the lowest version first (#2976).
type NextRelease struct {
	Version   string `json:"version"`
	Milestone string `json:"milestone"`
	Url       string `json:"url,omitempty"`
	// GitHub's count of open issues in it, which block the freeze.
	OpenCount int `json:"opencount"`
}

// GoldSources are the sources a gold can be built from, as origin has them.
type GoldSources struct {
	Trunk string `json:"trunk"`
	// Where the trunk points on origin; "" when origin has no such branch.
	TrunkHead string `json:"trunkhead,omitempty"`
	// The open release line: the line of a freeze recorded on origin whose version has no public release yet; nil when
	// none is open.
	Line *ReleaseLine `json:"line,omitempty"`
	// The trunk's own commits since the commit the freeze cut the line at (merges not counted); -1 when git could not
	// count them.
	TrunkChanges int `json:"trunkchanges,omitempty"`
	// With no line open: what a gold for a release would freeze. nil when there is none to offer (off GitHub, no open
	// milestone naming a version to come).
	Next *NextRelease `json:"next,omitempty"`
}

// GoldSources reads the sources of a gold. fetch updates the refs from origin first, so that the counts are those of what
// origin holds; a fetch that fails leaves the answer to the last fetch. The sources read so far come back with the error
// of what could not be read.
func (e *Env) GoldSources(ctx context.Context, fetch bool) (*GoldSources, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	rtn := &GoldSources{Trunk: p.Trunk}
	if fetch {
		_ = e.fetch(ctx, p.Root)
	}
	heads, err := e.remoteHeads(ctx, p.Root)
	if err != nil {
		return rtn, fmt.Errorf("could not list the branches of origin: %w", err)
	}
	for _, h := range heads {
		if h.Name == p.Trunk {
			rtn.TrunkHead = h.Sha
		}
	}
	lines, err := e.frozenLines(ctx, p)
	if err != nil {
		return rtn, err
	}
	line, err := onlyLine(lines)
	if err != nil {
		return rtn, err
	}
	if line != nil {
		rtn.Line = line
		rtn.TrunkChanges = e.trunkChangesSince(ctx, p, line)
		return rtn, nil
	}
	if !e.OnGithub(ctx, p.Root) {
		return rtn, nil
	}
	list, err := e.openMilestones(ctx, p.Root)
	if err != nil {
		return rtn, fmt.Errorf("could not read the milestones: %w", err)
	}
	if m, v := nextOpenMilestone(list, p.Rules, e.releaseTags(ctx, p.Root, p)); m != nil {
		rtn.Next = &NextRelease{Version: v.String(), Milestone: m.Title, Url: m.HtmlUrl, OpenCount: m.OpenIssues}
	}
	return rtn, nil
}

// trunkChangesSince counts the trunk's commits since the commit its line was cut at, which the freeze's record holds: the
// cut is read where the freeze wrote it, not inferred from the history the line and the trunk have grown since. A fix
// carried to the trunk is the line's already, so it does not count (waitingRange).
func (e *Env) trunkChangesSince(ctx context.Context, p *Project, line *ReleaseLine) int {
	trunkRef := "origin/" + p.Trunk
	if line.cut == "" || e.revParse(ctx, p.Root, line.cut) == "" || e.revParse(ctx, p.Root, trunkRef) == "" {
		return -1
	}
	out, err := e.git(ctx, p.Root, append([]string{"rev-list", "--count"}, e.waitingRange(ctx, p.Root, line.cut, line.Name, p.Trunk)...)...)
	if err != nil {
		return -1
	}
	count, err := strconv.Atoi(out)
	if err != nil {
		return -1
	}
	return count
}

// nextOpenMilestone is the open milestone a release freezes next: one that names a public version above the last public
// release and not tagged yet, the lowest version first. Its open issues do not matter here: they block the freeze, which
// says so.
func nextOpenMilestone(list []githubMilestone, rules versions.Rules, tags []string) (*githubMilestone, versions.Version) {
	var last versions.Version
	lastOk := false
	if lastPublic := rules.LastPublic(tags); lastPublic != "" {
		last, lastOk = rules.ReleaseOf(lastPublic)
	}
	var best *githubMilestone
	var bestVersion versions.Version
	for i := range list {
		m := &list[i]
		v, err := versions.ParseBase(MilestoneKey(m.Title))
		if err != nil {
			continue
		}
		if lastOk && versions.Compare(v, last) <= 0 {
			continue
		}
		if slices.Contains(tags, rules.Tag(v)) {
			continue
		}
		if best == nil || versions.Compare(v, bestVersion) < 0 {
			best, bestVersion = m, v
		}
	}
	return best, bestVersion
}

// FrozenTicket is a ticket a freeze holds.
type FrozenTicket struct {
	Number int    `json:"number"`
	Title  string `json:"title,omitempty"`
	// The conventional types of its commits (feat, fix…).
	Types []string `json:"types,omitempty"`
}

// FreezePreview is what the confirmation of a gold for a release says before anything is created: the version, the
// commit the freeze would cut the line at, the tickets it holds, and what blocks it.
type FreezePreview struct {
	Version   string `json:"version"`
	Line      string `json:"line"`
	Milestone string `json:"milestone"`
	Url       string `json:"url,omitempty"`
	// The trunk's head on origin: the commit the gold is built from and the line is cut at, in full, and its subject.
	Commit  string `json:"commit"`
	Subject string `json:"subject,omitempty"`
	// The last public release the tickets are counted from; empty before the first one.
	Since string `json:"since,omitempty"`
	// The tickets the commits since then claim, newest first, and how many more there were than listed.
	Tickets     []FrozenTicket `json:"tickets"`
	MoreTickets int            `json:"moretickets,omitempty"`
	// The milestone's open issues, pull requests not counted: while any is open the freeze is refused (FR-REL-006).
	Open      []MilestoneIssue `json:"open"`
	OpenCount int              `json:"opencount"`
	// The open milestones an open ticket can move to, the next one first (MoveOpenTickets).
	Moves []MilestoneTarget `json:"moves,omitempty"`
	// What a freeze asks for (FreezeChoice, FR-REL-010): the commit a freeze takes when none is named (FR-REL-006) and
	// where it comes from (FreezeKindGold, FreezeKindRelease, FreezeKindHead), the trunk's head when it is another commit
	// and how many commits it holds past the default one. Commit is the one the tickets were read for.
	DefaultCommit  string `json:"defaultcommit,omitempty"`
	DefaultSubject string `json:"defaultsubject,omitempty"`
	DefaultKind    string `json:"defaultkind,omitempty"`
	Head           string `json:"head,omitempty"`
	HeadSubject    string `json:"headsubject,omitempty"`
	HeadAhead      int    `json:"headahead,omitempty"`
}

// FreezePreview reads what freezing the next milestone at the trunk's head would hold. nil, nil: there is no milestone to
// freeze (off GitHub, or none open names a version to come). fetch updates the refs from origin first.
func (e *Env) FreezePreview(ctx context.Context, fetch bool) (*FreezePreview, error) {
	return e.freezePreviewAt(ctx, fetch, "", false)
}

// FreezeChoice reads what a freeze of the next milestone would hold at the commit it takes by default (FR-REL-006), or at
// the commit of the trunk named by at, with the choice the confirmation offers: the default commit and the trunk's head.
func (e *Env) FreezeChoice(ctx context.Context, fetch bool, at string) (*FreezePreview, error) {
	return e.freezePreviewAt(ctx, fetch, at, true)
}

func (e *Env) freezePreviewAt(ctx context.Context, fetch bool, at string, choice bool) (*FreezePreview, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	if !e.OnGithub(ctx, p.Root) {
		return nil, nil
	}
	if fetch {
		_ = e.fetch(ctx, p.Root)
	}
	list, err := e.openMilestones(ctx, p.Root)
	if err != nil {
		return nil, fmt.Errorf("could not read the milestones: %w", err)
	}
	tags := e.releaseTags(ctx, p.Root, p)
	next, v := nextOpenMilestone(list, p.Rules, tags)
	if next == nil {
		return nil, nil
	}
	_, line, err := p.lineOf(v.String())
	if err != nil {
		return nil, err
	}
	head := e.revParse(ctx, p.Root, "origin/"+p.Trunk)
	if head == "" {
		return nil, fmt.Errorf("origin has no %s branch, the trunk the line is cut from", p.Trunk)
	}
	commit := head
	rtn := &FreezePreview{Version: v.String(), Line: line, Milestone: next.Title, Url: next.HtmlUrl,
		Since: p.Rules.LastPublic(tags), Tickets: []FrozenTicket{}, Open: []MilestoneIssue{}, Moves: moveTargets(list, next)}
	if choice {
		cut, err := e.freezeCommit(ctx, p, v, FreezeOptions{At: at}, tags)
		if err != nil {
			return nil, err
		}
		commit = cut.Sha
		if at != "" {
			// The default commit is still the one the confirmation offers first, whichever one the developer picked.
			if def, err := e.freezeCommit(ctx, p, v, FreezeOptions{}, tags); err == nil {
				rtn.DefaultCommit, rtn.DefaultKind = def.Sha, def.Kind
			}
		} else {
			rtn.DefaultCommit, rtn.DefaultKind = cut.Sha, cut.Kind
		}
		rtn.DefaultSubject, _ = e.git(ctx, p.Root, "log", "-1", "--format=%s", rtn.DefaultCommit)
		if rtn.DefaultCommit != head {
			rtn.Head = head
			rtn.HeadSubject, _ = e.git(ctx, p.Root, "log", "-1", "--format=%s", head)
			if count, err := e.git(ctx, p.Root, "rev-list", "--count", "--no-merges", rtn.DefaultCommit+".."+head); err == nil {
				rtn.HeadAhead, _ = strconv.Atoi(count)
			}
		}
	}
	rtn.Commit = commit
	rtn.Subject, _ = e.git(ctx, p.Root, "log", "-1", "--format=%s", commit)
	if m, err := e.milestoneOf(ctx, p.Root, v.String(), true); err == nil && m != nil {
		rtn.Open, rtn.OpenCount = m.Issues, len(m.Issues)
	} else if err != nil {
		return nil, fmt.Errorf("could not read the issues of milestone %s: %w", next.Title, err)
	}
	commits, err := e.rangeCommits(ctx, p.Root, rtn.Since, commit)
	if err != nil {
		return nil, fmt.Errorf("could not read the tickets since %s: %w", rtn.Since, err)
	}
	subjects := make([]string, 0, len(commits))
	for _, c := range commits {
		subjects = append(subjects, c.Subject)
	}
	tickets, _ := readRange(subjects)
	for _, t := range tickets {
		if len(rtn.Tickets) >= maxFrozenTickets {
			rtn.MoreTickets++
			continue
		}
		title := ""
		if len(t.Descriptions) > 0 {
			title = t.Descriptions[0]
		}
		rtn.Tickets = append(rtn.Tickets, FrozenTicket{Number: t.Number, Title: title, Types: t.Types})
	}
	return rtn, nil
}

// FixesSince is what a release line holds that the installed gold was not built from.
type FixesSince struct {
	// Known: git could tell. False when a commit is not in this repository (the refs were not fetched).
	Known bool `json:"known"`
	// OnLine: the gold's commit is in the line's history. A gold built from the trunk after the line was cut, or from
	// another line, is not.
	OnLine bool `json:"online"`
	// The fixes (pull requests merged into the line, or commits pushed to it) since the gold's commit.
	Count int `json:"count"`
	// The tickets they claim, the first ones only.
	Tickets []int `json:"tickets,omitempty"`
}

// FixesSince counts what the line holds past the gold's commit, along the line's own history (first parent): a pull
// request merged into the line, squashed or not, is one fix.
func (e *Env) FixesSince(ctx context.Context, root string, lineCommit string, gold string) FixesSince {
	if gold == "" || lineCommit == "" || e.revParse(ctx, root, gold) == "" || e.revParse(ctx, root, lineCommit) == "" {
		return FixesSince{}
	}
	if !e.isAncestor(ctx, root, gold, lineCommit) {
		return FixesSince{Known: true}
	}
	subjects, err := e.gitLines(ctx, root, "log", "--first-parent", "--format=%s", gold+".."+lineCommit)
	if err != nil {
		return FixesSince{}
	}
	rtn := FixesSince{Known: true, OnLine: true, Count: len(subjects)}
	for _, subject := range subjects {
		for _, n := range commitTickets(subject) {
			if len(rtn.Tickets) < maxMarkedFixes && !slices.Contains(rtn.Tickets, n) {
				rtn.Tickets = append(rtn.Tickets, n)
			}
		}
	}
	return rtn
}
