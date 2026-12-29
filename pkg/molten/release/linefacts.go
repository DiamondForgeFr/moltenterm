// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// What the Project panel draws of the open release line (FR-REL-010, DS-REL-009): when it was frozen and where, the tickets
// it holds, each fix merged into it since with the state of its carry to the trunk, what is not on the trunk yet, the
// tickets offered to it, and what waits on the trunk since the line forked from it. The collector reads it once for every
// window, with the carry pull requests it reads for the line report; a project with no line open answers nothing.

const (
	// The state of a fix of the line: on the trunk (LineFixCarried), a carry pull request open (LineFixCarrying), no carry
	// yet (LineFixPending), or a carry that conflicts and waits for the developer (LineFixConflict).
	LineFixCarried  = "carried"
	LineFixCarrying = "carrying"
	LineFixPending  = "pending"
	LineFixConflict = "conflict"

	// The fixes listed and the commits of the trunk named are capped: a line that holds more is counted, not listed.
	maxFactFixes   = 100
	maxWaitingShas = 40
)

var conventionalTypeRegex = regexp.MustCompile(`^([a-z]+)(\([^)]*\))?!?:`)

// LineFix is a fix merged into the line since the freeze (or pushed to it).
type LineFix struct {
	Ticket int    `json:"ticket,omitempty"`
	Title  string `json:"title"`
	// LineSourcePr or LineSourcePush.
	Source string `json:"source"`
	Pr     int    `json:"pr,omitempty"`
	PrUrl  string `json:"prurl,omitempty"`
	// The commit of the line that brought it, and when (RFC 3339).
	Sha string `json:"sha"`
	At  string `json:"at,omitempty"`
	// LineFixCarried, LineFixCarrying, LineFixPending or LineFixConflict.
	State string `json:"state"`
	// The carry pull request into the trunk, open or merged; nil when the trunk holds the change another way (an
	// equivalent patch) or nothing carries it yet.
	Carry *CarryRecord `json:"carry,omitempty"`
	// What the watch found when its carry conflicted: the files, and what handing it to the agent needs.
	Conflict *CarryConflictFacts `json:"conflict,omitempty"`
	// What `molten release carry` takes to carry it.
	Ref string `json:"ref"`
}

// WaitingKinds are the trunk's changes since the fork, by the kind their subject says.
type WaitingKinds struct {
	Feat  int `json:"feat"`
	Fix   int `json:"fix"`
	Other int `json:"other"`
}

// LineFacts is the open release line as the panel draws it.
type LineFacts struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	Trunk   string `json:"trunk"`
	// Where the line points on origin, with that commit's date (RFC 3339) and subject: a build made from the head is placed
	// by them when no fix or candidate names the commit (a carry pull request merged into the line).
	Commit        string `json:"commit"`
	CommitDate    string `json:"commitdate,omitempty"`
	CommitSubject string `json:"commitsubject,omitempty"`
	// The commit of the trunk the freeze cut the line at, and the date of that commit (RFC 3339): the freeze's record holds
	// the commit, not the time it was made.
	Cut     string `json:"cut"`
	CutDate string `json:"cutdate,omitempty"`
	// The milestone of the version, when GitHub has one open.
	Milestone string `json:"milestone,omitempty"`
	// The last public release the line's tickets are counted from, and how many tickets the line holds since then; -1 when
	// git could not count them.
	Since   string `json:"since,omitempty"`
	Tickets int    `json:"tickets"`
	// Every fix of the line since the freeze, oldest first, and how many of them the trunk does not hold yet.
	Fixes      []LineFix `json:"fixes"`
	NotOnTrunk int       `json:"notontrunk"`
	// Offered to the line: the tickets of the milestone closed on the trunk after the freeze that the line lacks.
	ToLine []TrunkTicket `json:"toline"`
	// The trunk's changes since the line forked from it, merges not counted (-1 when git could not count them), by kind,
	// and the first of them, newest first.
	Waiting      int          `json:"waiting"`
	WaitingKinds WaitingKinds `json:"waitingkinds"`
	WaitingShas  []string     `json:"waitingshas,omitempty"`
	// What could not be read, as LineReport words it.
	Warnings     []string      `json:"warnings,omitempty"`
	WarningsText []*uimsg.Text `json:"warningstext,omitempty"`
}

// LineFacts reads the project's open release line for the Project panel: the line a freeze recorded on origin, as the gold
// reads it. nil, nil: none is open. It does not fetch: the refs are those of the last fetch, which the collector makes.
func (e *Env) LineFacts(ctx context.Context) (*LineFacts, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	lines, err := e.frozenLines(ctx, p)
	if err != nil {
		return nil, err
	}
	line, err := onlyLine(lines)
	if err != nil || line == nil {
		return nil, err
	}
	return e.lineFactsOf(ctx, p, line), nil
}

func (e *Env) lineFactsOf(ctx context.Context, p *Project, line *ReleaseLine) *LineFacts {
	facts := &LineFacts{Name: line.Name, Version: line.Version, Trunk: p.Trunk, Commit: line.Commit, Cut: line.cut,
		Tickets: -1, Fixes: []LineFix{}, ToLine: []TrunkTicket{}, Waiting: -1}
	report := &LineReport{}
	lineRef, trunkRef := "origin/"+line.Name, "origin/"+p.Trunk
	if e.revParse(ctx, p.Root, lineRef) == "" || e.revParse(ctx, p.Root, trunkRef) == "" {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineNotCompared", "line", lineRef, "trunk", trunkRef), "%s or %s is not in this repository: nothing is compared", lineRef, trunkRef))
		return facts.withWarnings(report)
	}
	if out, err := e.git(ctx, p.Root, "log", "-n", "1", "--format=%cI%x1f%s", lineRef); err == nil {
		facts.CommitDate, facts.CommitSubject, _ = strings.Cut(out, "\x1f")
	}
	if line.cut != "" {
		if out, err := e.git(ctx, p.Root, "log", "-n", "1", "--format=%cI", line.cut); err == nil {
			facts.CutDate = out
		}
		e.readWaiting(ctx, facts, p)
	}
	e.readTickets(ctx, facts, p, lineRef)
	github := e.OnGithub(ctx, p.Root)
	read, warnings, err := e.readLineChanges(ctx, p, line, github, nil)
	report.addWarnings(warnings...)
	if err != nil {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineNotCompared", "line", lineRef, "trunk", trunkRef), "%v", err))
		return facts.withWarnings(report)
	}
	facts.readFixes(e.Dir, read)
	if !github {
		return facts.withWarnings(report)
	}
	offers, milestone, warn, err := e.trunkOffers(ctx, p, line, read.records)
	if err != nil {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineOffersUnread", "line", line.Name, "detail", err.Error()), "the tickets offered to %s were not read: %v", line.Name, err))
		return facts.withWarnings(report)
	}
	facts.ToLine, facts.Milestone = offers, milestone
	report.addWarnings(warn...)
	return facts.withWarnings(report)
}

func (f *LineFacts) withWarnings(report *LineReport) *LineFacts {
	f.Warnings, f.WarningsText = report.Warnings, report.WarningsText
	return f
}

// waitingRange is the range of the trunk's changes that wait on the line, for `git log` and `git rev-list`: the trunk's
// commits since the line forked from it, which the freeze's cut marks, so a frozen change never counts; less the ones that
// are a pick of a commit of the line, since a fix carried to the trunk is counted as a fix of the line already. Merges do
// not count. Without the line's branch in the repository the range is the plain one, from the cut.
func (e *Env) waitingRange(ctx context.Context, root string, cut string, lineName string, trunk string) []string {
	lineRef, trunkRef := "origin/"+lineName, "origin/"+trunk
	if e.revParse(ctx, root, lineRef) == "" {
		return []string{"--no-merges", cut + ".." + trunkRef}
	}
	return []string{"--no-merges", "--cherry-pick", "--right-only", lineRef + "..." + trunkRef}
}

// readWaiting counts the trunk's changes that wait on the line (waitingRange), as the build menu's count does.
func (e *Env) readWaiting(ctx context.Context, f *LineFacts, p *Project) {
	if e.revParse(ctx, p.Root, f.Cut) == "" {
		return
	}
	args := append([]string{"log", "-n", strconv.Itoa(maxShippedCommits), "--format=%H%x1f%s"}, e.waitingRange(ctx, p.Root, f.Cut, f.Name, p.Trunk)...)
	out, err := e.git(ctx, p.Root, args...)
	if err != nil {
		return
	}
	f.Waiting = 0
	if out == "" {
		return
	}
	for _, record := range strings.Split(out, "\n") {
		sha, subject, _ := strings.Cut(record, "\x1f")
		if sha == "" {
			continue
		}
		f.Waiting++
		switch conventionalTypeOf(subject) {
		case "feat":
			f.WaitingKinds.Feat++
		case "fix":
			f.WaitingKinds.Fix++
		default:
			f.WaitingKinds.Other++
		}
		if len(f.WaitingShas) < maxWaitingShas {
			f.WaitingShas = append(f.WaitingShas, sha)
		}
	}
}

func conventionalTypeOf(subject string) string {
	if m := conventionalTypeRegex.FindStringSubmatch(subject); m != nil {
		return m[1]
	}
	return ""
}

// readTickets counts the tickets the line holds: those its commits claim since the last public release, as the freeze's
// confirmation counted them.
func (e *Env) readTickets(ctx context.Context, f *LineFacts, p *Project, lineRef string) {
	tags := e.releaseTags(ctx, p.Root, p)
	f.Since = p.Rules.LastPublic(tags)
	commits, err := e.rangeCommits(ctx, p.Root, f.Since, lineRef)
	if err != nil {
		return
	}
	subjects := make([]string, 0, len(commits))
	for _, c := range commits {
		subjects = append(subjects, c.Subject)
	}
	tickets, _ := readRange(subjects)
	f.Tickets = len(tickets)
}

// readFixes lists the changes of the line with the state of each one's carry to the trunk.
func (f *LineFacts) readFixes(dir string, read *readChanges) {
	for _, c := range read.changes {
		fix := LineFix{Ticket: c.entry.change.Ticket, Title: c.entry.change.Title, Source: LineSourcePush, Sha: c.entry.sha,
			At: factTime(c.entry), State: LineFixPending, Ref: c.entry.change.Commits[len(c.entry.change.Commits)-1].Sha}
		if pr := c.entry.pr; pr != nil {
			fix.Source, fix.Pr, fix.PrUrl, fix.Ref = LineSourcePr, pr.Number, pr.Url, strconv.Itoa(pr.Number)
		}
		switch {
		case c.carried != "":
			fix.State = LineFixCarried
			if rec, ok := carryOf(c.entry.change, read.records.toTrunk); ok {
				fix.Carry = &rec
			}
		default:
			pending := lineChangeOf(c.entry, read.records.toTrunk)
			if pending.State == LineStateCarrying {
				fix.State, fix.Carry = LineFixCarrying, pending.Carry
			}
			f.NotOnTrunk++
		}
		if fix.State != LineFixCarried {
			if conflict := conflictOfEntry(dir, c.entry); conflict != nil {
				fix.State, fix.Conflict = LineFixConflict, conflict
			}
		}
		if len(f.Fixes) < maxFactFixes {
			f.Fixes = append(f.Fixes, fix)
		}
	}
}

// conflictOfEntry is what the watch found when carrying a change conflicted, by the key it noted it under: the pull
// request's, or the commits' for a fix pushed straight to the line, which no pull request names.
func conflictOfEntry(dir string, entry lineEntry) *CarryConflictFacts {
	keys := entry.change.keys()
	if entry.pr != nil {
		keys = append([]string{carryPrKey(entry.pr.Number)}, keys...)
	}
	for _, key := range keys {
		if conflict := CarryConflictOf(dir, key); conflict != nil {
			return conflict
		}
	}
	return nil
}

// carryOf is the pull request that carries a change to the trunk, the first source's.
func carryOf(c carryChange, records *carryRecords) (CarryRecord, bool) {
	for _, key := range c.keys() {
		if rec, ok := records.of(key); ok {
			return rec, true
		}
	}
	return CarryRecord{}, false
}

// factTime is when a change reached the line: the pull request's merge, else the commit's author time.
func factTime(entry lineEntry) string {
	if entry.pr != nil && entry.pr.MergedAt != "" {
		return entry.pr.MergedAt
	}
	seconds, err := strconv.ParseInt(entry.at, 10, 64)
	if err != nil {
		return ""
	}
	return time.Unix(seconds, 0).UTC().Format(time.RFC3339)
}
