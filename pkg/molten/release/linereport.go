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
)

// What the release line and the trunk hold of each other (FR-REL-008, DS-REL-007): the fixes merged on the line that the
// trunk has no equivalent of ("not on develop yet"), and the tickets of the frozen milestone closed after the freeze whose
// change is on the trunk and not on the line (the offer "Carry to rc-X.Y.Z"). `molten release plan --json` and
// `molten release line --json` carry it; the Project panel (#2914) draws it. Equivalence is the patch, a cherry-pick's
// own reference, the author date with the subject, or a merged carry pull request: never a commit id alone, so a line
// that was rebased (#2962) still reads right.

const (
	// LineStatePending: a change of the line with no carry pull request yet. LineStateCarrying: one is open.
	LineStatePending  = "pending"
	LineStateCarrying = "carrying"
	// LineSourcePr: merged by a pull request into the line; LineSourcePush: pushed to it directly.
	LineSourcePr   = "pr"
	LineSourcePush = "push"

	// How many pull requests merged into the line are read: at least minLinePrs, more when the line holds more commits, and
	// never past what one listing gives.
	minLinePrs = 100
	maxLinePrs = 1000
)

// LineCommit is a commit of a change.
type LineCommit struct {
	Sha     string `json:"sha"`
	Subject string `json:"subject"`
}

// LineChange is a change of the line that the trunk has no equivalent of yet.
type LineChange struct {
	Ticket int    `json:"ticket,omitempty"`
	Title  string `json:"title"`
	// LineSourcePr or LineSourcePush; only a merged pull request is carried by itself, a push is carried by hand.
	Source string `json:"source"`
	Pr     int    `json:"pr,omitempty"`
	PrUrl  string `json:"prurl,omitempty"`
	// The commits of the change on the line.
	Commits []LineCommit `json:"commits"`
	// LineStatePending or LineStateCarrying.
	State string `json:"state"`
	// The open carry pull request, when there is one.
	Carry *CarryRecord `json:"carry,omitempty"`
	// What `molten release carry` takes to carry it ("123" for a pull request, the commit id for a push).
	Ref string `json:"ref"`
}

// TrunkTicket is a ticket of the frozen milestone, closed after the freeze, whose change is on the trunk and not on the
// line.
type TrunkTicket struct {
	Ticket  int          `json:"ticket"`
	Title   string       `json:"title"`
	Commits []LineCommit `json:"commits"`
	// LineStatePending (offered) or LineStateCarrying (its carry pull request into the line is open).
	State string       `json:"state"`
	Carry *CarryRecord `json:"carry,omitempty"`
}

// LineReport is the state of the release line against the trunk.
type LineReport struct {
	Version   string `json:"version"`
	Line      string `json:"line"`
	Trunk     string `json:"trunk"`
	Milestone string `json:"milestone,omitempty"`
	// Where the line points on origin.
	Commit string `json:"commit"`
	// "Not on develop yet": the line's changes the trunk has no equivalent of, oldest first.
	NotOnTrunk []LineChange `json:"notontrunk"`
	// Offered to the line: the trunk's tickets of the milestone, closed after the freeze, that the line lacks.
	ToLine []TrunkTicket `json:"toline"`
	// What could not be read, each as a sentence: the report holds what it could. `molten` prints the English; the panel
	// words WarningsText, which has one entry for each of Warnings, in the same order.
	Warnings     []string      `json:"warnings,omitempty"`
	WarningsText []*uimsg.Text `json:"warningstext,omitempty"`
}

// lineWarning is one thing the report could not read: its English for `molten` and its code for the window.
type lineWarning struct {
	english string
	text    *uimsg.Text
}

func makeLineWarning(text *uimsg.Text, format string, args ...any) lineWarning {
	return lineWarning{english: fmt.Sprintf(format, args...), text: text}
}

func (r *LineReport) addWarnings(warnings ...lineWarning) {
	for _, w := range warnings {
		r.Warnings = append(r.Warnings, w.english)
		r.WarningsText = append(r.WarningsText, w.text)
	}
}

// Blocking is why the line cannot be closed (FR-REL-007): its changes the trunk has not got yet, each named. nil when it
// can.
func (r *LineReport) Blocking() error {
	if r == nil || len(r.NotOnTrunk) == 0 {
		return nil
	}
	names := make([]string, 0, len(r.NotOnTrunk))
	for _, c := range r.NotOnTrunk {
		name := c.Title
		if c.Pr > 0 {
			name = fmt.Sprintf("#%d %s", c.Pr, c.Title)
		}
		if c.State == LineStateCarrying && c.Carry != nil {
			name += fmt.Sprintf(" (carry pull request #%d is open)", c.Carry.Number)
		}
		names = append(names, name)
	}
	listed := names
	if len(listed) > maxListedCommits {
		listed = listed[:maxListedCommits]
	}
	more := ""
	if len(names) > len(listed) {
		more = fmt.Sprintf(" and %d more", len(names)-len(listed))
	}
	return fmt.Errorf("%s holds %d change(s) not on %s yet: %s%s; carry them first (molten release carry)", r.Line, len(r.NotOnTrunk), r.Trunk, strings.Join(listed, "; "), more)
}

// LineReport reads the open release line against the trunk. nil, nil: no line is open. It fetches origin first, so what it
// says is what origin holds; a fetch that fails is a warning, the refs of the last fetch answer.
func (e *Env) LineReport(ctx context.Context) (*LineReport, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	var warnings []lineWarning
	if err := e.fetch(ctx, p.Root); err != nil {
		warnings = append(warnings, makeLineWarning(uimsg.Make("mission.release.lineFetch", "detail", err.Error()), "%v: the report is computed from the last fetch", err))
	}
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil || line == nil {
		return nil, err
	}
	return e.lineReportOf(ctx, p, line, warnings)
}

func (e *Env) lineReportOf(ctx context.Context, p *Project, line *ReleaseLine, warnings []lineWarning) (*LineReport, error) {
	report := &LineReport{Version: line.Version, Line: line.Name, Trunk: p.Trunk, Commit: line.Commit, NotOnTrunk: []LineChange{}, ToLine: []TrunkTicket{}}
	report.addWarnings(warnings...)
	lineRef, trunkRef := "origin/"+line.Name, "origin/"+p.Trunk
	if e.revParse(ctx, p.Root, lineRef) == "" || e.revParse(ctx, p.Root, trunkRef) == "" {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineNotCompared", "line", lineRef, "trunk", trunkRef), "%s or %s is not in this repository: nothing is compared", lineRef, trunkRef))
		return report, nil
	}
	github := e.OnGithub(ctx, p.Root)
	var records *lineRecords
	if github {
		var warn []lineWarning
		records, warn = e.readLineRecords(ctx, p, line)
		report.addWarnings(warn...)
	}
	changes, _, warn, err := e.pendingLineChanges(ctx, p, line, github, records)
	if err != nil {
		return nil, err
	}
	report.NotOnTrunk = changes
	report.addWarnings(warn...)
	if !github {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineOffGithub"), "origin is not on GitHub: the milestone's tickets are not read, so no ticket is offered to the line"))
		return report, nil
	}
	offers, title, warn, err := e.trunkOffers(ctx, p, line, records)
	if err != nil {
		report.addWarnings(makeLineWarning(uimsg.Make("mission.release.lineOffersUnread", "line", line.Name, "detail", err.Error()), "the tickets offered to %s were not read: %v", line.Name, err))
		return report, nil
	}
	report.ToLine, report.Milestone = offers, title
	report.addWarnings(warn...)
	return report, nil
}

// lineRecords are the carry pull requests into each side of the line: a carry into the trunk says which fix of the line it
// carries, and a carry into the line is what the trunk sent there, never a fix of the line's own.
type lineRecords struct {
	toTrunk *carryRecords
	toLine  *carryRecords
}

// readLineRecords reads both sides. A side that cannot be read is empty and said: the report holds what it could.
func (e *Env) readLineRecords(ctx context.Context, p *Project, line *ReleaseLine) (*lineRecords, []lineWarning) {
	records := &lineRecords{toTrunk: makeCarryRecords(), toLine: makeCarryRecords()}
	var warnings []lineWarning
	for _, side := range []struct {
		branch string
		into   **carryRecords
	}{{p.Trunk, &records.toTrunk}, {line.Name, &records.toLine}} {
		read, err := e.loadCarryRecords(ctx, p, side.branch)
		if err != nil {
			warnings = append(warnings, makeLineWarning(uimsg.Make("mission.release.lineCarryUnseen", "detail", err.Error()), "%v: an open carry pull request is not seen", err))
			continue
		}
		*side.into = read
	}
	return records, warnings
}

// mergedPrs lists the latest pull requests merged into a branch: as many as the branch has commits of its own, since each
// pull request wrote at least one, and never fewer than a hundred.
func (e *Env) mergedPrs(ctx context.Context, p *Project, base string, limit int) ([]carryPr, error) {
	out, err := e.gh(ctx, p.Root, "pr", "list", "--base", base, "--state", "merged", "--limit", strconv.Itoa(limit), "--json", carryPrFields)
	if err != nil {
		return nil, fmt.Errorf("could not read the pull requests merged into %s: %w", base, err)
	}
	var prs []carryPr
	if err := json.Unmarshal(out, &prs); err != nil {
		return nil, fmt.Errorf("gh pr list: unreadable answer")
	}
	return prs, nil
}

// lineEntry is one change of the line with the way the trunk holds it, as lineChanges finds them.
type lineEntry struct {
	change carryChange
	pr     *carryPr
	direct bool
	// The commit of the line that brought the change (the line's first-parent history) and its author time in seconds,
	// for the panel that dates each fix (#2914).
	sha string
	at  string
}

// prFinder finds the pull request a commit of the line came by. GitHub names a pull request's merge commit, which is the
// commit of the line only until the line is rewritten (#2962): then the commit that took its place is found by what the
// commit says, its subject's number, its text and its ticket. A pull request whose merge commit is still on the line is
// claimed by that commit alone: a commit pushed straight to the line that says the same must not take its place.
type prFinder struct {
	byMerge  map[string]*carryPr
	byNumber map[int]*carryPr
	byText   map[string][]*carryPr
	used     map[int]bool
	project  *Project
}

var trailingPrNumberRegex = regexp.MustCompile(`\s*\(#\d+\)\s*$`)

// textOf is what a title or a headline says, whatever number a squash merge added to its end.
func textOf(subject string) string {
	return strings.ToLower(strings.TrimSpace(trailingPrNumberRegex.ReplaceAllString(strings.TrimSpace(subject), "")))
}

// makePrFinder indexes the pull requests merged into the line. onLine is the commits the line holds as it is now.
func makePrFinder(p *Project, prs []carryPr, onLine map[string]bool) *prFinder {
	f := &prFinder{byMerge: map[string]*carryPr{}, byNumber: map[int]*carryPr{}, byText: map[string][]*carryPr{}, used: map[int]bool{}, project: p}
	for i := range prs {
		pr := &prs[i]
		if pr.MergeCommit != nil && pr.MergeCommit.Oid != "" {
			f.byMerge[pr.MergeCommit.Oid] = pr
			if onLine[pr.MergeCommit.Oid] {
				continue
			}
		}
		f.byNumber[pr.Number] = pr
		texts := map[string]bool{textOf(pr.Title): true}
		if n := len(pr.Commits); n > 0 {
			texts[textOf(pr.Commits[n-1].MessageHeadline)] = true
		}
		for text := range texts {
			if text != "" {
				f.byText[text] = append(f.byText[text], pr)
			}
		}
	}
	return f
}

// find is the pull request that wrote the commit of the line: the one whose merge commit it is, else, among the pull
// requests whose merge commit left the line, the one its subject names ("(#12)", "Merge pull request #12"), else the only
// one that says the same and is for the same ticket. A pull request is the answer once.
func (f *prFinder) find(sha string, subject string) *carryPr {
	if pr, ok := f.byMerge[sha]; ok {
		if f.used[pr.Number] {
			return nil
		}
		return pr
	}
	if n := prNumberOfSubject(subject); n > 0 {
		if pr, ok := f.byNumber[n]; ok && !f.used[n] {
			return pr
		}
	}
	tickets := commitTickets(subject)
	var candidates []*carryPr
	for _, pr := range f.byText[textOf(subject)] {
		if !f.used[pr.Number] && slices.Contains(tickets, f.project.ticketOfPr(*pr)) {
			candidates = append(candidates, pr)
		}
	}
	if len(candidates) == 1 {
		return candidates[0]
	}
	return nil
}

// lineEntries reads the changes the line made since it left the trunk, oldest first: each merged pull request (a merge
// commit, a squash, or the commits of a rebase merge), each commit pushed straight to it. The release's own commits are not
// changes, and a merge of the trunk into the line brings nothing the trunk lacks. What the trunk sent to the line, a carry
// pull request merged into it, is never a change of the line's own: carried back it would loop.
func (e *Env) lineEntries(ctx context.Context, p *Project, line *ReleaseLine, fork string, prs []carryPr, carriesIn *carryRecords) ([]lineEntry, []lineWarning) {
	var warnings []lineWarning
	lineRef, trunkRef := "origin/"+line.Name, "origin/"+p.Trunk
	out, err := e.git(ctx, p.Root, "log", "--first-parent", "-n", strconv.Itoa(maxShippedCommits), "--format=%H%x1f%at%x1f%s%x1f%P%x1f%b%x1e", fork+".."+lineRef)
	if err != nil || out == "" {
		return nil, nil
	}
	logged := strings.Split(out, "\x1e")
	onLine := map[string]bool{}
	for _, record := range logged {
		sha, _, _ := strings.Cut(strings.TrimLeft(record, "\n"), "\x1f")
		onLine[sha] = true
	}
	finder := makePrFinder(p, prs, onLine)
	covered := map[string]bool{}
	var entries []lineEntry
	for _, record := range logged {
		fields := strings.SplitN(strings.TrimLeft(record, "\n"), "\x1f", 5)
		if len(fields) < 5 || covered[fields[0]] || ReleaseTagOf(fields[2], fields[4]) != "" {
			continue
		}
		sha, at, subject := fields[0], fields[1], fields[2]
		parents := strings.Fields(fields[3])
		if pr := finder.find(sha, subject); pr != nil {
			finder.used[pr.Number] = true
			change, err := e.changeOfPrAt(ctx, p, *pr, sha)
			if err == nil {
				for _, commit := range change.Commits {
					covered[commit.Sha] = true
				}
				if carriesTo(pr.Body, line.Name) {
					continue
				}
				change.From, change.To, change.ToKind = line.Name, p.Trunk, CarryToTrunk
				entries = append(entries, lineEntry{change: change, pr: pr, sha: sha, at: at})
				continue
			}
			if carriesTo(pr.Body, line.Name) {
				continue
			}
			warnings = append(warnings, makeLineWarning(uimsg.Make("mission.release.lineChangeUnread", "pr", strconv.Itoa(pr.Number), "detail", err.Error()), "#%d: %v", pr.Number, err))
		}
		if len(parents) > 1 && e.isAncestor(ctx, p.Root, parents[1], trunkRef) {
			continue
		}
		commit := carryCommit{Sha: sha, At: at, Subject: subject}
		if carriesIn.bringsCarry(commit) {
			continue
		}
		if len(parents) > 1 {
			commit.Mainline = 1
		}
		change := carryChange{Commits: []carryCommit{commit}, Title: subject, From: line.Name, To: p.Trunk, ToKind: CarryToTrunk}
		if refs := commitTickets(subject); len(refs) > 0 {
			change.Ticket = refs[0]
		}
		entries = append(entries, lineEntry{change: change, direct: true, sha: sha, at: at})
	}
	slices.Reverse(entries)
	return entries, warnings
}

// pendingLineChanges are the line's changes the trunk has no equivalent of, as the report lists them and as the entries a
// carry takes. records is what readLineRecords read, nil to read it here.
func (e *Env) pendingLineChanges(ctx context.Context, p *Project, line *ReleaseLine, github bool, records *lineRecords) ([]LineChange, []lineEntry, []lineWarning, error) {
	read, warnings, err := e.readLineChanges(ctx, p, line, github, records)
	if err != nil {
		return nil, nil, nil, err
	}
	changes := []LineChange{}
	var pending []lineEntry
	for _, c := range read.changes {
		if c.carried != "" {
			continue
		}
		changes = append(changes, lineChangeOf(c.entry, read.records.toTrunk))
		pending = append(pending, c.entry)
	}
	return changes, pending, warnings, nil
}

// readChange is a change of the line with the way the trunk holds it: "" when it does not.
type readChange struct {
	entry   lineEntry
	carried string
}

// readChanges is every change the line made since it left the trunk, oldest first, and the carry pull requests read on
// the way.
type readChanges struct {
	changes []readChange
	records *lineRecords
}

// readLineChanges reads each change of the line since it left the trunk and how the trunk holds it. The report keeps those
// the trunk lacks (pendingLineChanges); the Project panel draws them all (LineFacts).
func (e *Env) readLineChanges(ctx context.Context, p *Project, line *ReleaseLine, github bool, records *lineRecords) (*readChanges, []lineWarning, error) {
	lineRef, trunkRef := "origin/"+line.Name, "origin/"+p.Trunk
	ix, err := e.indexCarry(ctx, p.Root, lineRef, trunkRef)
	if err != nil {
		return nil, nil, err
	}
	var warnings []lineWarning
	var prs []carryPr
	if records == nil {
		records = &lineRecords{toTrunk: makeCarryRecords(), toLine: makeCarryRecords()}
		if github {
			var warn []lineWarning
			records, warn = e.readLineRecords(ctx, p, line)
			warnings = append(warnings, warn...)
		}
	}
	if github {
		limit := e.mergedPrsLimit(ctx, p.Root, ix.fork, lineRef)
		if prs, err = e.mergedPrs(ctx, p, line.Name, limit); err != nil {
			warnings = append(warnings, makeLineWarning(uimsg.Make("mission.release.linePrsUnread", "detail", err.Error()), "%v: the line's changes are read as commits", err))
		} else if len(prs) >= limit {
			warnings = append(warnings, makeLineWarning(uimsg.Make("mission.release.linePrsWindow", "count", strconv.Itoa(limit), "line", line.Name),
				"only the latest %d pull requests merged into %s were read: an older change is read as a commit", limit, line.Name))
		}
	}
	entries, warn := e.lineEntries(ctx, p, line, ix.fork, prs, records.toLine)
	warnings = append(warnings, warn...)
	rtn := &readChanges{records: records}
	for _, entry := range entries {
		rtn.changes = append(rtn.changes, readChange{entry: entry, carried: e.changeCarried(ctx, ix, entry.change, records.toTrunk)})
	}
	return rtn, warnings, nil
}

// mergedPrsLimit is how many merged pull requests of the line are read: each wrote at least one commit of the line, so
// twice its commits is more than it can hold, within what GitHub lists in one go.
func (e *Env) mergedPrsLimit(ctx context.Context, root string, fork string, lineRef string) int {
	limit := minLinePrs
	if out, err := e.git(ctx, root, "rev-list", "--first-parent", "--count", fork+".."+lineRef); err == nil {
		if n, err := strconv.Atoi(strings.TrimSpace(out)); err == nil {
			limit = max(limit, 2*n)
		}
	}
	return min(limit, maxLinePrs)
}

func lineChangeOf(entry lineEntry, records *carryRecords) LineChange {
	c := entry.change
	out := LineChange{Ticket: c.Ticket, Title: c.Title, Source: LineSourcePush, State: LineStatePending, Commits: lineCommitsOf(c.Commits), Ref: c.Commits[len(c.Commits)-1].Sha}
	if entry.pr != nil {
		out.Source, out.Pr, out.PrUrl, out.Ref = LineSourcePr, entry.pr.Number, entry.pr.Url, strconv.Itoa(entry.pr.Number)
	}
	if rec, ok := openHolding(c, records); ok {
		out.State, out.Carry = LineStateCarrying, &rec
	}
	return out
}

func lineCommitsOf(commits []carryCommit) []LineCommit {
	out := make([]LineCommit, 0, len(commits))
	for _, c := range commits {
		out = append(out, LineCommit{Sha: c.Sha, Subject: c.Subject})
	}
	return out
}

// milestoneIssueStates lists the issues of a milestone with their state, pull requests left out.
func (e *Env) milestoneIssueStates(ctx context.Context, p *Project, m *Milestone) ([]milestoneListed, error) {
	var issues []milestoneListed
	for page := 1; page <= milestoneMaxPages; page++ {
		out, err := e.gh(ctx, p.Root, "api", fmt.Sprintf("repos/{owner}/{repo}/issues?milestone=%d&state=all&per_page=%d&page=%d", m.Number, milestonePageSize, page))
		if err != nil {
			return nil, err
		}
		var batch []milestoneListed
		if err := json.Unmarshal(out, &batch); err != nil {
			return nil, fmt.Errorf("gh api issues: unreadable answer")
		}
		for _, issue := range batch {
			if !issue.isPullRequest() {
				issues = append(issues, issue)
			}
		}
		if len(batch) < milestonePageSize {
			return issues, nil
		}
	}
	return nil, fmt.Errorf("the milestone holds more than %d issues", milestoneMaxPages*milestonePageSize)
}

// trunkOffers are the tickets the trunk holds for the frozen milestone and the line lacks: closed after the freeze (the
// commits are after the line's fork), named by the commits of the trunk, equivalent on the line neither by patch nor by a
// cherry-pick's reference nor by a merged carry pull request. A ticket of another milestone, or a commit that names none,
// is never offered, and neither is a commit that is itself a carry from the line: what a merged carry pull request into
// the trunk brought (an agent resolved its conflicts, or it was squashed) came from the line.
func (e *Env) trunkOffers(ctx context.Context, p *Project, line *ReleaseLine, read *lineRecords) ([]TrunkTicket, string, []lineWarning, error) {
	m, err := e.milestoneOf(ctx, p.Root, line.Version, true)
	if err != nil {
		return nil, "", nil, err
	}
	if m == nil {
		return nil, "", []lineWarning{makeLineWarning(uimsg.Make("mission.release.lineNoMilestone", "version", line.Version, "line", line.Name),
			"milestone %s is closed or has no title of that version: no ticket is offered to %s", line.Version, line.Name)}, nil
	}
	issues, err := e.milestoneIssueStates(ctx, p, m)
	if err != nil {
		return nil, "", nil, err
	}
	offers, warnings, err := e.offersOf(ctx, p, line, read, issues)
	if err != nil {
		return nil, "", nil, err
	}
	return offers, m.Title, warnings, nil
}

// offersOf is trunkOffers for a milestone whose issues the caller has read already: the list of what the line ships reads
// them once for its tickets, its closed issues and these offers.
func (e *Env) offersOf(ctx context.Context, p *Project, line *ReleaseLine, read *lineRecords, issues []milestoneListed) ([]TrunkTicket, []lineWarning, error) {
	closed := map[int]milestoneListed{}
	for _, issue := range issues {
		if !issue.open() {
			closed[issue.Number] = issue
		}
	}
	if len(closed) == 0 {
		return []TrunkTicket{}, nil, nil
	}
	var warnings []lineWarning
	if read == nil {
		read, warnings = e.readLineRecords(ctx, p, line)
	}
	records := read.toLine
	ix, err := e.indexCarry(ctx, p.Root, "origin/"+p.Trunk, "origin/"+line.Name)
	if err != nil {
		return nil, nil, err
	}
	tickets := map[int]*TrunkTicket{}
	var order []int
	for _, commit := range ix.lackingList {
		if ix.commitCarried(commit) != "" || read.toTrunk.bringsCarry(commit) {
			continue
		}
		if rec, ok := records.of(carryCommitKey(commit.Sha)); ok && rec.State == prStateMerged {
			continue
		}
		for _, n := range commitTickets(commit.Subject) {
			issue, ok := closed[n]
			if !ok {
				continue
			}
			t := tickets[n]
			if t == nil {
				t = &TrunkTicket{Ticket: n, Title: issue.Title, Commits: []LineCommit{}, State: LineStatePending}
				tickets[n] = t
				order = append(order, n)
			}
			t.Commits = append(t.Commits, LineCommit{Sha: commit.Sha, Subject: commit.Subject})
			break
		}
	}
	offers := make([]TrunkTicket, 0, len(order))
	for _, n := range order {
		t := tickets[n]
		t.State, t.Carry = openCarryOf(t.Commits, records)
		offers = append(offers, *t)
	}
	return offers, warnings, nil
}

// openCarryOf is the open carry pull request that holds every commit of a ticket.
func openCarryOf(commits []LineCommit, records *carryRecords) (string, *CarryRecord) {
	var found *CarryRecord
	for _, c := range commits {
		rec, ok := records.of(carryCommitKey(c.Sha))
		if !ok || rec.State != prStateOpen {
			return LineStatePending, nil
		}
		r := rec
		found = &r
	}
	if found == nil {
		return LineStatePending, nil
	}
	return LineStateCarrying, found
}

// Format says the report in a few lines, for the terminal.
func (r *LineReport) Format() string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "Release line %s (version %s, at %s).\n", r.Line, r.Version, shortSha(r.Commit))
	if len(r.NotOnTrunk) == 0 {
		fmt.Fprintf(&sb, "Not on %s yet: nothing, every change of the line has its equivalent on %s.\n", r.Trunk, r.Trunk)
	} else {
		fmt.Fprintf(&sb, "Not on %s yet (%d):\n", r.Trunk, len(r.NotOnTrunk))
		for _, c := range r.NotOnTrunk {
			fmt.Fprintf(&sb, "  %s\n", c.describe())
		}
	}
	switch {
	case r.Milestone == "":
	case len(r.ToLine) == 0:
		fmt.Fprintf(&sb, "Offered to %s: nothing, no ticket of milestone %s closed after the freeze is missing from it.\n", r.Line, r.Milestone)
	default:
		fmt.Fprintf(&sb, "Offered to %s (%d ticket(s) of milestone %s closed after the freeze, on %s and not on %s):\n", r.Line, len(r.ToLine), r.Milestone, r.Trunk, r.Line)
		for _, t := range r.ToLine {
			state := "carry with: molten release carry --ticket " + strconv.Itoa(t.Ticket) + " --to " + r.Line
			if t.State == LineStateCarrying && t.Carry != nil {
				state = fmt.Sprintf("carry pull request #%d is open: %s", t.Carry.Number, t.Carry.Url)
			}
			fmt.Fprintf(&sb, "  #%d %s (%d commit(s)): %s\n", t.Ticket, t.Title, len(t.Commits), state)
		}
	}
	for _, w := range r.Warnings {
		fmt.Fprintf(&sb, "Warning: %s.\n", strings.TrimSuffix(w, "."))
	}
	return sb.String()
}

// carriedAsAWhole tells that every change of the line has its equivalent on the trunk read the way the report reads it:
// by what the change is (its pull request, its net change, a merged carry pull request), not commit by commit. A merge of
// a carry by squash holds the net change of several commits, which no commit of the line matches alone. False when it
// cannot be told.
func (e *Env) carriedAsAWhole(ctx context.Context, p *Project, line *ReleaseLine) bool {
	changes, _, _, err := e.pendingLineChanges(ctx, p, line, e.OnGithub(ctx, p.Root), nil)
	return err == nil && len(changes) == 0
}

func (c LineChange) describe() string {
	what := c.Title
	if c.Pr > 0 {
		what = fmt.Sprintf("#%d %s", c.Pr, c.Title)
	}
	state := "no carry pull request yet"
	switch {
	case c.State == LineStateCarrying && c.Carry != nil:
		state = fmt.Sprintf("carry pull request #%d is open", c.Carry.Number)
	case c.Source == LineSourcePush:
		state = "pushed to the line, carried only by hand: molten release carry " + shortSha(c.Ref)
	}
	return fmt.Sprintf("%s: %s", what, state)
}
