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
)

// What a carry pull request says of itself, and what the project's pull requests say of the carries (FR-REL-008). A
// carried change is recognised by its ticket and its pull request, never by a commit id alone: a line may be rebased
// (#2962), which gives every commit of it a new one. The pull request's body holds one marker per source it carries.

const (
	carryMarkerName = "molten-carry"
	// A branch's latest pull requests are read whatever they hold (a carry opened a moment ago is not searchable yet), and
	// every carry however old is searched by its marker: neither window may hide an open carry, or a second one opens.
	maxCarryRecent = 100
	maxCarrySearch = 1000

	prStateOpen   = "OPEN"
	prStateMerged = "MERGED"
	prStateClosed = "CLOSED"
)

var carryMarkerRegex = regexp.MustCompile(`<!-- ` + carryMarkerName + ` ([^>]*?) -->`)
var carrySourceListRegex = regexp.MustCompile(`^- (.+)$`)

// carryKey names a source in a marker: "pr:345", or "commit:<id>" for a commit that no pull request brought.
func carryPrKey(number int) string {
	return "pr:" + strconv.Itoa(number)
}

func carryCommitKey(sha string) string {
	return "commit:" + sha
}

// carryMarker is the machine-readable line of a carry pull request's body for one source.
func carryMarker(key string, ticket int, from string, to string) string {
	return fmt.Sprintf("<!-- %s source=%s ticket=%d from=%s to=%s -->", carryMarkerName, key, ticket, from, to)
}

type carryMark struct {
	Source string
	Ticket int
	From   string
	To     string
}

// readCarryMarks reads the markers of a pull request's body.
func readCarryMarks(body string) []carryMark {
	var marks []carryMark
	for _, m := range carryMarkerRegex.FindAllStringSubmatch(body, -1) {
		var mark carryMark
		for _, field := range strings.Fields(m[1]) {
			name, value, ok := strings.Cut(field, "=")
			if !ok {
				continue
			}
			switch name {
			case "source":
				mark.Source = value
			case "ticket":
				mark.Ticket, _ = strconv.Atoi(value)
			case "from":
				mark.From = value
			case "to":
				mark.To = value
			}
		}
		if mark.Source != "" {
			marks = append(marks, mark)
		}
	}
	return marks
}

// CarryRecord is a pull request that carries, or carried, a change: its state and where it is.
type CarryRecord struct {
	Number int    `json:"number"`
	Url    string `json:"url"`
	// OPEN or MERGED.
	State  string `json:"state"`
	Branch string `json:"branch"`
}

// carryRecords are the carry pull requests of one target branch, by the source each carries.
type carryRecords struct {
	bySource map[string]CarryRecord
	// The open carry pull requests, by their head branch.
	openByBranch map[string]CarryRecord
	// The body of each open one, to add a source to it.
	openBody map[int]string
	// What the merged carries brought to the branch: their merge commits (a squash's, a merge's) and their numbers, so
	// that a commit that is a carry is never taken for a fix of its own and offered back.
	mergedCarries map[string]int
	carryNumbers  map[int]bool
	// The state of the latest pull request of each head branch (OPEN, MERGED, CLOSED), a carry or not: a branch that had
	// one is never built upon again.
	headState map[string]string
}

func makeCarryRecords() *carryRecords {
	return &carryRecords{bySource: map[string]CarryRecord{}, openByBranch: map[string]CarryRecord{}, openBody: map[int]string{},
		mergedCarries: map[string]int{}, carryNumbers: map[int]bool{}, headState: map[string]string{}}
}

func (r *carryRecords) of(key string) (CarryRecord, bool) {
	if r == nil {
		return CarryRecord{}, false
	}
	rec, ok := r.bySource[key]
	return rec, ok
}

type recordedPr struct {
	Number      int    `json:"number"`
	Url         string `json:"url"`
	State       string `json:"state"`
	Body        string `json:"body"`
	HeadRefName string `json:"headRefName"`
	MergeCommit *struct {
		Oid string `json:"oid"`
	} `json:"mergeCommit"`
}

const recordedPrFields = "number,url,state,body,headRefName,mergeCommit"

func stateRank(state string) int {
	switch state {
	case prStateOpen:
		return 3
	case prStateMerged:
		return 2
	case prStateClosed:
		return 1
	}
	return 0
}

// addPr keeps what a pull request says: the state of its head branch, and, when it carries, the sources it carries.
func (r *carryRecords) addPr(pr recordedPr) {
	state := strings.ToUpper(pr.State)
	if stateRank(state) > stateRank(r.headState[pr.HeadRefName]) {
		r.headState[pr.HeadRefName] = state
	}
	marks := readCarryMarks(pr.Body)
	if len(marks) == 0 || (state != prStateOpen && state != prStateMerged) {
		return
	}
	rec := CarryRecord{Number: pr.Number, Url: pr.Url, State: state, Branch: pr.HeadRefName}
	if state == prStateOpen {
		r.openByBranch[pr.HeadRefName] = rec
		r.openBody[pr.Number] = pr.Body
	} else {
		if have, ok := r.openByBranch[pr.HeadRefName]; ok && have.Number == pr.Number {
			delete(r.openByBranch, pr.HeadRefName)
			delete(r.openBody, pr.Number)
		}
		r.carryNumbers[pr.Number] = true
		if pr.MergeCommit != nil && pr.MergeCommit.Oid != "" {
			r.mergedCarries[pr.MergeCommit.Oid] = pr.Number
		}
	}
	for _, mark := range marks {
		// A merged carry stands before an open one (the change is on the target), a later one before an earlier.
		if have, ok := r.bySource[mark.Source]; ok && !(rec.State == prStateMerged && have.State != prStateMerged) && !(rec.State == have.State && rec.Number > have.Number) {
			continue
		}
		r.bySource[mark.Source] = rec
	}
}

// bringsCarry tells that a commit of the branch is what a merged carry brought, not a fix of the branch's own: the merge
// commit of a carry pull request, or a squash that names its number.
func (r *carryRecords) bringsCarry(c carryCommit) bool {
	if r == nil {
		return false
	}
	if _, ok := r.mergedCarries[c.Sha]; ok {
		return true
	}
	number := prNumberOfSubject(c.Subject)
	return number > 0 && r.carryNumbers[number]
}

// loadCarryRecords reads the pull requests into a target branch, every state, and keeps those that carry: the latest
// ones whatever they hold, and every carry that was ever opened by the marker its body holds. Off GitHub there are none
// to read.
func (e *Env) loadCarryRecords(ctx context.Context, p *Project, target string) (*carryRecords, error) {
	rtn := makeCarryRecords()
	if !e.OnGithub(ctx, p.Root) {
		return rtn, nil
	}
	recent, err := e.listRecordedPrs(ctx, p, "--base", target, "--state", "all", "--limit", strconv.Itoa(maxCarryRecent))
	if err != nil {
		return nil, fmt.Errorf("could not read the pull requests into %s: %w", target, err)
	}
	found, err := e.listRecordedPrs(ctx, p, "--base", target, "--state", "all", "--search", `"`+carryMarkerName+`" in:body`, "--limit", strconv.Itoa(maxCarrySearch))
	if err != nil {
		return nil, fmt.Errorf("could not search the carry pull requests into %s: %w", target, err)
	}
	for _, pr := range slices.Concat(found, recent) {
		rtn.addPr(pr)
	}
	return rtn, nil
}

// loadBranchPrs adds what origin says of the pull requests whose head is a branch, every state: how a leftover carry
// branch stands, whatever the windows of loadCarryRecords held.
func (e *Env) loadBranchPrs(ctx context.Context, p *Project, branch string, into *carryRecords) error {
	if !e.OnGithub(ctx, p.Root) {
		return nil
	}
	prs, err := e.listRecordedPrs(ctx, p, "--head", branch, "--state", "all", "--limit", "20")
	if err != nil {
		return fmt.Errorf("could not read the pull requests of %s: %w", branch, err)
	}
	for _, pr := range prs {
		into.addPr(pr)
	}
	return nil
}

func (e *Env) listRecordedPrs(ctx context.Context, p *Project, filters ...string) ([]recordedPr, error) {
	out, err := e.gh(ctx, p.Root, append([]string{"pr", "list"}, append(filters, "--json", recordedPrFields)...)...)
	if err != nil {
		return nil, err
	}
	var prs []recordedPr
	if err := json.Unmarshal(out, &prs); err != nil {
		return nil, fmt.Errorf("gh pr list: unreadable answer")
	}
	return prs, nil
}

// carriesTo tells that a pull request merged into base is itself a carry into it: its body names base as the side it
// carries to. It is a carry, never a fix of base's own, whichever way it went.
func carriesTo(body string, base string) bool {
	for _, mark := range readCarryMarks(body) {
		if mark.To == base {
			return true
		}
	}
	return false
}

var subjectPrRegex = regexp.MustCompile(`(?:\(#(\d+)\)\s*$|^Merge pull request #(\d+)\b)`)

// prNumberOfSubject is the pull request a merge names in its subject: a squash's "Title (#12)", a merge commit's "Merge
// pull request #12 from …". 0 when it names none.
func prNumberOfSubject(subject string) int {
	m := subjectPrRegex.FindStringSubmatch(strings.TrimSpace(subject))
	if m == nil {
		return 0
	}
	for _, digits := range m[1:] {
		if digits != "" {
			n, _ := strconv.Atoi(digits)
			return n
		}
	}
	return 0
}

// The body of a carry pull request: what it carries, and one marker per source. Rendered again from the union of what
// it held and what is added, so a run that adds a source never writes a second pull request.
type carryBody struct {
	Ticket  int
	From    string
	To      string
	Sources []string
	Marks   []string
}

func (b carryBody) render() string {
	var sb strings.Builder
	if b.Ticket > 0 {
		fmt.Fprintf(&sb, "Carries the change of #%d from %s to %s, by cherry-pick (`git cherry-pick -x`): each commit names its original.\n\n", b.Ticket, b.From, b.To)
	} else {
		fmt.Fprintf(&sb, "Carries a change from %s to %s, by cherry-pick (`git cherry-pick -x`): each commit names its original.\n\n", b.From, b.To)
	}
	sb.WriteString("Sources:\n")
	for _, s := range b.Sources {
		fmt.Fprintf(&sb, "- %s\n", s)
	}
	fmt.Fprintf(&sb, "\nMerge it as any pull request: it goes through %s's checks and your merge; nothing is forced.\n\n", b.To)
	for _, m := range b.Marks {
		sb.WriteString(m + "\n")
	}
	sb.WriteString("\nOpened by `molten release carry`.")
	return sb.String()
}

// parseCarryBody reads back what render wrote: the sources and the markers.
func parseCarryBody(body string) carryBody {
	var rtn carryBody
	inSources := false
	for _, line := range strings.Split(body, "\n") {
		trimmed := strings.TrimSpace(line)
		switch {
		case trimmed == "Sources:":
			inSources = true
		case inSources && carrySourceListRegex.MatchString(trimmed):
			rtn.Sources = append(rtn.Sources, carrySourceListRegex.FindStringSubmatch(trimmed)[1])
		case trimmed == "":
			inSources = false
		case carryMarkerRegex.MatchString(trimmed):
			rtn.Marks = append(rtn.Marks, trimmed)
		default:
			inSources = false
		}
	}
	return rtn
}

// add puts a source and its markers in the body, once.
func (b *carryBody) add(source string, marks []string) {
	if !slices.Contains(b.Sources, source) {
		b.Sources = append(b.Sources, source)
	}
	for _, m := range marks {
		if !slices.Contains(b.Marks, m) {
			b.Marks = append(b.Marks, m)
		}
	}
}
