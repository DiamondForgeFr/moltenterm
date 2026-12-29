// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

// What the Validate window's Explanation step says that no agent writes (FR-REV-038, FR-REV-039 AC7): the size of the
// change, the main files, the tickets the PR is for and the place of each in its parent. They come from GitHub, in two
// calls made when the window opens (and once again when its cleanup ends, to tell what became of the parent ticket):
// no poller, nothing written. A ticket's and a PR's text is somebody else's: it is cut and sent as text, never as markup.

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

const (
	ExplainFactsCommand = "moltenreviewexplainfacts"

	ExplainTicketOpen   = "open"
	ExplainTicketClosed = "closed"

	// The files named in the step, the tickets read for one PR, the sub-tickets read per parent and the longest text kept.
	explainTopFiles   = 6
	explainMaxTickets = 8
	explainPartsRead  = 50
	explainTextCap    = 1600
)

const explainPrFields = "number,title,body,state,headRefOid,headRefName,baseRefName,additions,deletions,changedFiles,files,closingIssuesReferences"

type ExplainFactsRequest struct {
	PrKey
	Dir string `json:"dir"`
	// Ticket: the ticket the row of the PR showed, 0 when it showed none.
	Ticket int `json:"ticket,omitempty"`
}

// ExplainFile is a file of the PR with the lines it adds and removes.
type ExplainFile struct {
	Path      string `json:"path"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
}

// ExplainPart is a direct sub-ticket of a parent ticket.
type ExplainPart struct {
	Number int    `json:"number"`
	Title  string `json:"title,omitempty"`
	Url    string `json:"url,omitempty"`
	State  string `json:"state"`
	Type   string `json:"type,omitempty"`
}

// ExplainCounts is how far a ticket's direct sub-tickets are, as GitHub counts them (its own summary, so a ticket with more
// than the sub-tickets read still has the whole count). Absent when GitHub did not give it: the window then says no count.
type ExplainCounts struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// ExplainParent is the ticket a ticket is a part of, with its direct sub-tickets in GitHub's order. Total is GitHub's
// count when it is more than the parts read. Counts is how far its sub-tickets are, and Parent the ticket it is itself a
// part of (an Epic, usually), read for its counts alone: its own parts are not read.
type ExplainParent struct {
	Number int            `json:"number"`
	Title  string         `json:"title,omitempty"`
	Url    string         `json:"url,omitempty"`
	State  string         `json:"state"`
	Type   string         `json:"type,omitempty"`
	Parts  []ExplainPart  `json:"parts"`
	Total  int            `json:"total,omitempty"`
	Counts *ExplainCounts `json:"counts,omitempty"`
	Parent *ExplainParent `json:"parent,omitempty"`
}

// ExplainTicket is a ticket the PR is for. Closes: the PR closes it when it merges (GitHub's references, then the
// keywords of its body). Body is the ticket's own text, cut. Counts is how far its own sub-tickets are, when it has some.
type ExplainTicket struct {
	Number int            `json:"number"`
	Title  string         `json:"title,omitempty"`
	Url    string         `json:"url,omitempty"`
	State  string         `json:"state"`
	Type   string         `json:"type,omitempty"`
	Body   string         `json:"body,omitempty"`
	Closes bool           `json:"closes,omitempty"`
	Counts *ExplainCounts `json:"counts,omitempty"`
	Parent *ExplainParent `json:"parent,omitempty"`
}

// ExplainFacts: Files is the PR's whole count and Top its main files, most changed first; Ticket is the one the PR is for
// (0 for none) and Tickets holds it with the others it closes, in that order. TicketsRead is false when GitHub did not
// answer for them: the window then keeps what the Integration panel read.
type ExplainFacts struct {
	Number      int             `json:"number"`
	Title       string          `json:"title"`
	Body        string          `json:"body,omitempty"`
	State       string          `json:"state"`
	HeadOid     string          `json:"headoid"`
	HeadRef     string          `json:"headref"`
	BaseRef     string          `json:"baseref"`
	Files       int             `json:"files"`
	Additions   int             `json:"additions"`
	Deletions   int             `json:"deletions"`
	Top         []ExplainFile   `json:"top"`
	Closing     []int           `json:"closing"`
	Ticket      int             `json:"ticket,omitempty"`
	Tickets     []ExplainTicket `json:"tickets"`
	TicketsRead bool            `json:"ticketsread"`
}

type ghExplainPr struct {
	ghMergePr
	Additions    int `json:"additions"`
	Deletions    int `json:"deletions"`
	ChangedFiles int `json:"changedFiles"`
	Files        []struct {
		Path      string `json:"path"`
		Additions int    `json:"additions"`
		Deletions int    `json:"deletions"`
	} `json:"files"`
}

type ghExplainType struct {
	Name string `json:"name"`
}

type ghExplainSub struct {
	Number    int            `json:"number"`
	Title     string         `json:"title"`
	Url       string         `json:"url"`
	State     string         `json:"state"`
	IssueType *ghExplainType `json:"issueType"`
}

type ghExplainSummary struct {
	Total     int `json:"total"`
	Completed int `json:"completed"`
}

type ghExplainAncestor struct {
	ghExplainSub
	SubIssuesSummary *ghExplainSummary `json:"subIssuesSummary"`
}

type ghExplainIssue struct {
	ghExplainSub
	Body             string            `json:"body"`
	SubIssuesSummary *ghExplainSummary `json:"subIssuesSummary"`
	Parent           *struct {
		ghExplainAncestor
		SubIssues *struct {
			TotalCount int            `json:"totalCount"`
			Nodes      []ghExplainSub `json:"nodes"`
		} `json:"subIssues"`
		Parent *ghExplainAncestor `json:"parent"`
	} `json:"parent"`
}

func capExplainText(text string) string {
	text = strings.TrimSpace(strings.ReplaceAll(text, "\r", ""))
	if len(text) <= explainTextCap {
		return text
	}
	cut := explainTextCap
	for cut > 0 && !utf8.RuneStart(text[cut]) {
		cut--
	}
	return strings.TrimSpace(text[:cut])
}

func explainTypeName(t *ghExplainType) string {
	if t == nil {
		return ""
	}
	return t.Name
}

func explainState(state string) string {
	if strings.EqualFold(state, "CLOSED") {
		return ExplainTicketClosed
	}
	return ExplainTicketOpen
}

func explainPart(sub ghExplainSub) ExplainPart {
	return ExplainPart{Number: sub.Number, Title: sub.Title, Url: sub.Url, State: explainState(sub.State), Type: explainTypeName(sub.IssueType)}
}

// explainIssuesArgs: gh's arguments to read the tickets in one request, each as an aliased issue (t<number>). The numbers
// are integers, so the query holds nothing from GitHub. PrKey.check has settled that PrKey.Repo is OWNER/REPO: a repository
// named with a host never reaches a window command.
func explainIssuesArgs(k PrKey, numbers []int) ([]string, bool) {
	parts := strings.Split(k.Repo, "/")
	if len(parts) != 2 || slices.Contains(parts, "") || len(numbers) == 0 {
		return nil, false
	}
	sub := "number title url state issueType{name}"
	// The grandparent is read for its counts alone, in the same request: the Epic of a ticket, or of the ticket it is a part of.
	summary := "subIssuesSummary{total completed}"
	var q strings.Builder
	q.WriteString("query($owner:String!,$name:String!){repository(owner:$owner,name:$name){")
	for _, n := range numbers {
		fmt.Fprintf(&q, "t%d:issue(number:%d){%s body %s parent{%s %s subIssues(first:%d){totalCount nodes{%s}} parent{%s %s}}} ", n, n, sub, summary, sub, summary, explainPartsRead, sub, sub, summary)
	}
	q.WriteString("}}")
	return []string{"api", "graphql", "-f", "query=" + q.String(), "-f", "owner=" + parts[0], "-f", "name=" + parts[1]}, true
}

// explainCountsOf: how far the sub-tickets of a ticket are. A ticket with none, or one GitHub gave no summary for, has no count.
func explainCountsOf(summary *ghExplainSummary) *ExplainCounts {
	if summary == nil || summary.Total <= 0 || summary.Completed < 0 || summary.Completed > summary.Total {
		return nil
	}
	return &ExplainCounts{Done: summary.Completed, Total: summary.Total}
}

func explainTicketOf(issue ghExplainIssue, closes bool) ExplainTicket {
	rtn := ExplainTicket{
		Number: issue.Number, Title: issue.Title, Url: issue.Url, State: explainState(issue.State),
		Type: explainTypeName(issue.IssueType), Body: capExplainText(issue.Body), Closes: closes,
		Counts: explainCountsOf(issue.SubIssuesSummary),
	}
	if issue.Parent == nil || issue.Parent.Number <= 0 || issue.Parent.Number == issue.Number {
		return rtn
	}
	parent := &ExplainParent{
		Number: issue.Parent.Number, Title: issue.Parent.Title, Url: issue.Parent.Url, State: explainState(issue.Parent.State),
		Type: explainTypeName(issue.Parent.IssueType), Parts: []ExplainPart{}, Counts: explainCountsOf(issue.Parent.SubIssuesSummary),
	}
	if up := issue.Parent.Parent; up != nil && up.Number > 0 && up.Number != issue.Number && up.Number != parent.Number {
		parent.Parent = &ExplainParent{
			Number: up.Number, Title: up.Title, Url: up.Url, State: explainState(up.State),
			Type: explainTypeName(up.IssueType), Parts: []ExplainPart{}, Counts: explainCountsOf(up.SubIssuesSummary),
		}
	}
	if subs := issue.Parent.SubIssues; subs != nil {
		for _, sub := range subs.Nodes {
			if sub.Number > 0 && sub.Number != parent.Number {
				parent.Parts = append(parent.Parts, explainPart(sub))
			}
		}
		if subs.TotalCount > len(subs.Nodes) {
			parent.Total = subs.TotalCount
		}
	}
	rtn.Parent = parent
	return rtn
}

// readExplainTickets reads the tickets in one request. A ticket GitHub does not know (a number of another repository, a
// pull request) is left out; a request that fails or answers nothing readable leaves them all unread.
func (m *Merger) readExplainTickets(ctx context.Context, dir string, k PrKey, numbers []int, closing []int) ([]ExplainTicket, bool) {
	args, ok := explainIssuesArgs(k, numbers)
	if !ok || m.gh == nil {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(ctx, ghCallTimeout)
	defer cancel()
	out, _ := m.gh(ctx, dir, args...)
	var answer struct {
		Data struct {
			Repository map[string]*ghExplainIssue `json:"repository"`
		} `json:"data"`
	}
	if json.Unmarshal(out, &answer) != nil || answer.Data.Repository == nil {
		return nil, false
	}
	rtn := []ExplainTicket{}
	for _, n := range numbers {
		issue := answer.Data.Repository["t"+strconv.Itoa(n)]
		if issue == nil || issue.Number != n {
			continue
		}
		rtn = append(rtn, explainTicketOf(*issue, slices.Contains(closing, n)))
	}
	return rtn, true
}

func explainTopFilesOf(files []ExplainFile) []ExplainFile {
	top := slices.Clone(files)
	sort.SliceStable(top, func(i, j int) bool {
		a, b := top[i].Additions+top[i].Deletions, top[j].Additions+top[j].Deletions
		if a != b {
			return a > b
		}
		return top[i].Path < top[j].Path
	})
	if len(top) > explainTopFiles {
		top = top[:explainTopFiles]
	}
	return top
}

// ExplainFacts reads the PR's size, its main files and its tickets. The tickets are the one the row showed (or the one the
// branch names) and the ones the PR closes, at most explainMaxTickets, the first one first. The ones it closes are GitHub's
// references and the closing keywords of its body (ticketref.BodyClosing), so a ticket the text only mentions ("See #N",
// "Part of #N", "Refs #N", "Related to #N") is not one the PR is for: the window tells the merge's effect on the tickets
// that are, and a mention would count a ticket the merge never touches.
func (m *Merger) ExplainFacts(ctx context.Context, req ExplainFactsRequest) (ExplainFacts, error) {
	if err := checkDir(req.Dir); err != nil {
		return ExplainFacts{}, err
	}
	if err := req.PrKey.check(); err != nil {
		return ExplainFacts{}, err
	}
	out, err := m.runGh(ctx, req.Dir, req.Repo, "pr", "view", strconv.Itoa(req.Number), "--json", explainPrFields)
	if err != nil {
		return ExplainFacts{}, err
	}
	var pr ghExplainPr
	if err := json.Unmarshal(out, &pr); err != nil {
		return ExplainFacts{}, fmt.Errorf("gh pr view answered something unreadable: %v", err)
	}
	if pr.Number != req.Number {
		return ExplainFacts{}, fmt.Errorf("gh pr view did not answer pull request #%d", req.Number)
	}
	closing := closingOf(req.Repo, pr.ghMergePr)
	if closing == nil {
		// A nil slice is null in JSON, and the window reads a list (#3137).
		closing = []int{}
	}
	ticket := req.Ticket
	if ticket <= 0 {
		ticket, _ = ticketref.OfPr(req.Dir, closing, pr.HeadRefName)
	}
	files := make([]ExplainFile, 0, len(pr.Files))
	for _, f := range pr.Files {
		files = append(files, ExplainFile{Path: f.Path, Additions: f.Additions, Deletions: f.Deletions})
	}
	count := pr.ChangedFiles
	if count < len(files) {
		count = len(files)
	}
	rtn := ExplainFacts{
		Number: pr.Number, Title: pr.Title, Body: capExplainText(pr.Body), State: strings.ToLower(pr.State), HeadOid: pr.HeadRefOid,
		HeadRef: pr.HeadRefName, BaseRef: pr.BaseRefName, Files: count, Additions: pr.Additions, Deletions: pr.Deletions,
		Top: explainTopFilesOf(files), Closing: closing, Ticket: ticket, Tickets: []ExplainTicket{},
	}
	numbers := []int{}
	for _, n := range append([]int{ticket}, closing...) {
		if n > 0 && n != req.Number && !slices.Contains(numbers, n) && len(numbers) < explainMaxTickets {
			numbers = append(numbers, n)
		}
	}
	if len(numbers) > 0 {
		rtn.Tickets, rtn.TicketsRead = m.readExplainTickets(ctx, req.Dir, req.PrKey, numbers, closing)
		if rtn.Tickets == nil {
			rtn.Tickets = []ExplainTicket{}
		}
	}
	return rtn, nil
}
