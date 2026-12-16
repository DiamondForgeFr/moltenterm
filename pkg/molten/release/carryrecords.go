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
	// How many of the target's latest pull requests are read to find the carries among them.
	maxCarryRecords = 100

	prStateOpen   = "OPEN"
	prStateMerged = "MERGED"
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
}

// loadCarryRecords reads the latest pull requests into a target branch, every state, and keeps those that carry. Off
// GitHub there are none to read.
func (e *Env) loadCarryRecords(ctx context.Context, p *Project, target string) (*carryRecords, error) {
	rtn := &carryRecords{bySource: map[string]CarryRecord{}, openByBranch: map[string]CarryRecord{}, openBody: map[int]string{}}
	if !e.OnGithub(ctx, p.Root) {
		return rtn, nil
	}
	out, err := e.gh(ctx, p.Root, "pr", "list", "--base", target, "--state", "all", "--limit", strconv.Itoa(maxCarryRecords), "--json", "number,url,state,body,headRefName")
	if err != nil {
		return nil, fmt.Errorf("could not read the pull requests into %s: %w", target, err)
	}
	var prs []recordedPr
	if err := json.Unmarshal(out, &prs); err != nil {
		return nil, fmt.Errorf("gh pr list: unreadable answer")
	}
	for _, pr := range prs {
		marks := readCarryMarks(pr.Body)
		if len(marks) == 0 {
			continue
		}
		state := strings.ToUpper(pr.State)
		if state != prStateOpen && state != prStateMerged {
			continue
		}
		rec := CarryRecord{Number: pr.Number, Url: pr.Url, State: state, Branch: pr.HeadRefName}
		if state == prStateOpen {
			rtn.openByBranch[pr.HeadRefName] = rec
			rtn.openBody[pr.Number] = pr.Body
		}
		for _, mark := range marks {
			// A merged carry stands before an open one: the change is on the target.
			if have, ok := rtn.bySource[mark.Source]; ok && have.State == prStateMerged {
				continue
			}
			rtn.bySource[mark.Source] = rec
		}
	}
	return rtn, nil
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
