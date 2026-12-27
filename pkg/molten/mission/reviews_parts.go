// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"fmt"
	"sort"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

// A ticket and its parts (FR-REV-037, #3072): a ticket delivered in several parts is one card in the Integration panel.
// What the panel needs from GitHub is read with the reports query, which already runs only while someone asks and at
// most once a minute per project: the direct sub-tickets of the tickets the listed pull requests belong to (and of their
// parent), and the review threads of each pull request. No poller of its own.

const (
	// The sub-tickets and review threads one query reads per ticket and per pull request.
	reviewPartsRead   = 50
	reviewThreadsRead = 100

	ReviewPartOpen   = "open"
	ReviewPartClosed = "closed"
)

// ReviewThreads is what the reports query read of a pull request's review threads. A pull request with an unresolved one
// is not ready to merge; one whose threads were not read (the query did not run yet, or failed) is not either: unknown
// is never ready.
type ReviewThreads struct {
	Read       bool `json:"read"`
	Unresolved int  `json:"unresolved,omitempty"`
}

// ReviewTicketPart is one direct sub-ticket of a ticket.
type ReviewTicketPart struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	Url    string `json:"url,omitempty"`
	// ReviewPartOpen or ReviewPartClosed.
	State string `json:"state"`
	// The issue type's name as GitHub has it, "" when the repository has no issue types.
	Type string `json:"type,omitempty"`
}

// ReviewTicketParts is a ticket with its direct sub-tickets, as GitHub lists them. Total is GitHub's count when it is more
// than the parts read.
type ReviewTicketParts struct {
	Number int                `json:"number"`
	Title  string             `json:"title"`
	Url    string             `json:"url,omitempty"`
	State  string             `json:"state"`
	Type   string             `json:"type,omitempty"`
	Parts  []ReviewTicketPart `json:"parts"`
	Total  int                `json:"total,omitempty"`
}

// reviewPartsFields is what a ticket's node asks for beside its title: its own state and type, its sub-tickets, and its
// parent with the parent's sub-tickets. Integers only, never text from GitHub.
func reviewPartsFields() string {
	subs := fmt.Sprintf("subIssues(first:%d){totalCount nodes{number title url state issueType{name}}}", reviewPartsRead)
	return fmt.Sprintf(" state issueType{name} %s parent{number title url state issueType{name} %s}", subs, subs)
}

// reviewThreadsFields is what a pull request's node asks for to know its unresolved review threads.
func reviewThreadsFields() string {
	return fmt.Sprintf(" reviewThreads(first:%d){totalCount nodes{isResolved}}", reviewThreadsRead)
}

type ghTypeName struct {
	Name string `json:"name"`
}

type ghSubIssue struct {
	Number    int         `json:"number"`
	Title     string      `json:"title"`
	Url       string      `json:"url"`
	State     string      `json:"state"`
	IssueType *ghTypeName `json:"issueType"`
}

type ghSubIssues struct {
	TotalCount int          `json:"totalCount"`
	Nodes      []ghSubIssue `json:"nodes"`
}

type ghParentIssue struct {
	ghSubIssue
	SubIssues *ghSubIssues `json:"subIssues"`
}

type ghReviewThreads struct {
	TotalCount int `json:"totalCount"`
	Nodes      []struct {
		IsResolved bool `json:"isResolved"`
	} `json:"nodes"`
}

// threadsOf reads a pull request's threads: the unresolved ones counted, and read only when every thread was seen, or one
// unresolved is enough to say it is not ready.
func threadsOf(threads *ghReviewThreads) ReviewThreads {
	if threads == nil {
		return ReviewThreads{}
	}
	unresolved := 0
	for _, node := range threads.Nodes {
		if !node.IsResolved {
			unresolved++
		}
	}
	return ReviewThreads{Read: threads.TotalCount <= len(threads.Nodes) || unresolved > 0, Unresolved: unresolved}
}

// IsEpicType says whether a ticket's issue type is an Epic's, as "Epic" or the workflow's "sf-epic".
func IsEpicType(name string) bool {
	return ticketref.IsEpicType(name)
}

func partState(state string) string {
	if strings.EqualFold(state, "CLOSED") {
		return ReviewPartClosed
	}
	return ReviewPartOpen
}

func typeNameOf(t *ghTypeName) string {
	if t == nil {
		return ""
	}
	return t.Name
}

func partsOf(number int, title string, url string, state string, issueType *ghTypeName, subs *ghSubIssues) (ReviewTicketParts, bool) {
	if number <= 0 || subs == nil || len(subs.Nodes) == 0 {
		return ReviewTicketParts{}, false
	}
	rtn := ReviewTicketParts{Number: number, Title: title, Url: url, State: partState(state), Type: typeNameOf(issueType), Parts: []ReviewTicketPart{}}
	for _, sub := range subs.Nodes {
		if sub.Number <= 0 || sub.Number == number {
			continue
		}
		rtn.Parts = append(rtn.Parts, ReviewTicketPart{Number: sub.Number, Title: sub.Title, Url: sub.Url, State: partState(sub.State), Type: typeNameOf(sub.IssueType)})
	}
	if len(rtn.Parts) == 0 {
		return ReviewTicketParts{}, false
	}
	if subs.TotalCount > len(subs.Nodes) {
		rtn.Total = subs.TotalCount
	}
	return rtn, true
}

// ticketPartsOf collects the tickets that hold parts from the ticket nodes a query read: each ticket with sub-tickets,
// and each ticket's parent with its sub-tickets, once, in ticket order.
func ticketPartsOf(nodes map[string]*ghReviewNode, prs []ReviewPr) []ReviewTicketParts {
	found := map[int]ReviewTicketParts{}
	keep := func(p ReviewTicketParts, ok bool) {
		if !ok {
			return
		}
		if have, known := found[p.Number]; known && len(have.Parts) >= len(p.Parts) {
			return
		}
		found[p.Number] = p
	}
	for _, pr := range prs {
		if pr.Ticket <= 0 || pr.Ticket == pr.Number {
			continue
		}
		node := nodes[fmt.Sprintf("t%d", pr.Ticket)]
		if node == nil {
			continue
		}
		keep(partsOf(pr.Ticket, node.Title, node.Url, node.State, node.IssueType, node.SubIssues))
		// An Epic is a grouper, not a ticket delivered in parts: its Stories keep their own cards, so its list is not sent.
		if node.Parent != nil && !IsEpicType(typeNameOf(node.Parent.IssueType)) {
			keep(partsOf(node.Parent.Number, node.Parent.Title, node.Parent.Url, node.Parent.State, node.Parent.IssueType, node.Parent.SubIssues))
		}
	}
	rtn := make([]ReviewTicketParts, 0, len(found))
	for _, p := range found {
		rtn = append(rtn, p)
	}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].Number < rtn[j].Number })
	return rtn
}

// threadsOfPrs reads each listed pull request's threads from its node; a pull request whose node did not come stays
// unread.
func threadsOfPrs(nodes map[string]*ghReviewNode, prs []ReviewPr) map[int]ReviewThreads {
	rtn := map[int]ReviewThreads{}
	for _, pr := range prs {
		if node := nodes[fmt.Sprintf("p%d", pr.Number)]; node != nil {
			rtn[pr.Number] = threadsOf(node.ReviewThreads)
		}
	}
	return rtn
}
