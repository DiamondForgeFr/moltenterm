// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

const reviewPartsAnswer = `{"data":{"repository":{
	"p10":{"title":"Part one","comments":{"nodes":[]},"reviewThreads":{"totalCount":2,"nodes":[{"isResolved":true},{"isResolved":false}]}},
	"p11":{"title":"Part two","comments":{"nodes":[]},"reviewThreads":{"totalCount":1,"nodes":[{"isResolved":true}]}},
	"p12":{"title":"Many threads","comments":{"nodes":[]},"reviewThreads":{"totalCount":300,"nodes":[{"isResolved":true}]}},
	"p13":{"title":"Many threads, one open","comments":{"nodes":[]},"reviewThreads":{"totalCount":300,"nodes":[{"isResolved":false}]}},
	"p14":{"title":"No threads field","comments":{"nodes":[]}},
	"t20":{"title":"Fonts for the reader","url":"https://x/issues/20","state":"OPEN","issueType":{"name":"sf-story"},
		"comments":{"nodes":[]},
		"subIssues":{"totalCount":3,"nodes":[
			{"number":21,"title":"Subset the fonts","url":"https://x/issues/21","state":"CLOSED","issueType":{"name":"sf-task"}},
			{"number":22,"title":"Load them lazily","url":"https://x/issues/22","state":"OPEN","issueType":{"name":"sf-task"}},
			{"number":23,"title":"Document them","url":"https://x/issues/23","state":"OPEN","issueType":{"name":"sf-task"}}]},
		"parent":{"number":1,"title":"Reader epic","url":"https://x/issues/1","state":"OPEN","issueType":{"name":"sf-epic"},
			"subIssues":{"totalCount":1,"nodes":[{"number":20,"title":"Fonts for the reader","url":"https://x/issues/20","state":"OPEN","issueType":{"name":"sf-story"}}]}}},
	"t24":{"title":"Part of a story","url":"https://x/issues/24","state":"OPEN","issueType":{"name":"sf-task"},"comments":{"nodes":[]},
		"subIssues":{"totalCount":0,"nodes":[]},
		"parent":{"number":30,"title":"A story","url":"https://x/issues/30","state":"OPEN","issueType":{"name":"sf-story"},
			"subIssues":{"totalCount":2,"nodes":[
				{"number":24,"title":"Part of a story","url":"https://x/issues/24","state":"OPEN","issueType":{"name":"sf-task"}},
				{"number":25,"title":"Other part","url":"https://x/issues/25","state":"OPEN","issueType":{"name":"sf-task"}}]}}}
}}}`

func reviewPartsPrs() []ReviewPr {
	return []ReviewPr{
		{Number: 10, Ticket: 20},
		{Number: 11, Ticket: 20},
		{Number: 12},
		{Number: 13},
		{Number: 14, Ticket: 24},
	}
}

// FR-REV-037: one query reads each PR's review threads and each ticket's sub-tickets and parent.
func TestReadReviewFactsThreadsAndParts(t *testing.T) {
	t.Parallel()
	var queries []string
	run := func(ctx context.Context, dir string, name string, a ...string) ([]byte, error) {
		for _, arg := range a {
			if q, ok := strings.CutPrefix(arg, "query="); ok {
				queries = append(queries, q)
			}
		}
		return []byte(reviewPartsAnswer), nil
	}
	facts, err := readAllReviewFacts(context.Background(), run, "/p", "acme/app", reviewPartsPrs())
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(queries) != 1 {
		t.Fatalf("one query reads the threads and the parts, not one per ticket: %d", len(queries))
	}
	for _, want := range []string{"reviewThreads(first:100)", "subIssues(first:", "parent{", "issueType{name}"} {
		if !strings.Contains(queries[0], want) {
			t.Fatalf("the query lacks %q: %s", want, queries[0])
		}
	}
	if strings.Count(queries[0], "t20:") != 1 {
		t.Fatalf("a ticket is asked once however many PRs it has: %s", queries[0])
	}
	wantThreads := map[int]ReviewThreads{
		10: {Read: true, Unresolved: 1},
		11: {Read: true},
		// 300 threads and 1 read: all of them were not seen, so none is claimed resolved.
		12: {Read: false},
		// One unresolved thread is enough to know the PR is not ready, however many there are.
		13: {Read: true, Unresolved: 1},
		14: {Read: false},
	}
	if !reflect.DeepEqual(facts.threads, wantThreads) {
		t.Fatalf("threads:\n got %+v\nwant %+v", facts.threads, wantThreads)
	}
	wantParts := []ReviewTicketParts{
		{
			Number: 20, Title: "Fonts for the reader", Url: "https://x/issues/20", State: ReviewPartOpen, Type: "sf-story",
			Parts: []ReviewTicketPart{
				{Number: 21, Title: "Subset the fonts", Url: "https://x/issues/21", State: ReviewPartClosed, Type: "sf-task"},
				{Number: 22, Title: "Load them lazily", Url: "https://x/issues/22", State: ReviewPartOpen, Type: "sf-task"},
				{Number: 23, Title: "Document them", Url: "https://x/issues/23", State: ReviewPartOpen, Type: "sf-task"},
			},
		},
		{
			Number: 30, Title: "A story", Url: "https://x/issues/30", State: ReviewPartOpen, Type: "sf-story",
			Parts: []ReviewTicketPart{
				{Number: 24, Title: "Part of a story", Url: "https://x/issues/24", State: ReviewPartOpen, Type: "sf-task"},
				{Number: 25, Title: "Other part", Url: "https://x/issues/25", State: ReviewPartOpen, Type: "sf-task"},
			},
		},
	}
	// Ticket 20's parent is an Epic, a grouper: it is not among the parts, 20 keeps its own card and its own parts.
	if !reflect.DeepEqual(facts.parts, wantParts) || !facts.partsRead {
		t.Fatalf("parts:\n got %+v (read %v)\nwant %+v", facts.parts, facts.partsRead, wantParts)
	}
}

// A sub-ticket list longer than the one read says so, so the panel never claims it shows every part.
func TestReadReviewFactsPartsTotal(t *testing.T) {
	t.Parallel()
	run := func(ctx context.Context, dir string, name string, a ...string) ([]byte, error) {
		return []byte(`{"data":{"repository":{
			"p10":{"comments":{"nodes":[]},"reviewThreads":{"totalCount":0,"nodes":[]}},
			"t20":{"title":"Big","state":"OPEN","comments":{"nodes":[]},"subIssues":{"totalCount":80,"nodes":[
				{"number":21,"title":"One","state":"OPEN"},{"number":22,"title":"Two","state":"OPEN"}]}}}}}`), nil
	}
	facts, err := readAllReviewFacts(context.Background(), run, "/p", "acme/app", []ReviewPr{{Number: 10, Ticket: 20}})
	if err != nil || len(facts.parts) != 1 || facts.parts[0].Total != 80 || len(facts.parts[0].Parts) != 2 {
		t.Fatalf("a long list keeps GitHub's count: %v %+v", err, facts.parts)
	}
}

// A GitHub that does not know sub-tickets (or issue relationships) refuses the query: it is asked again with less, the
// reports and the threads still come, and the parts stay empty, so the panel shows the pull requests as it always did.
func TestReadReviewFactsPartsUnreadable(t *testing.T) {
	t.Parallel()
	var queries []string
	run := func(ctx context.Context, dir string, name string, a ...string) ([]byte, error) {
		query := ""
		for _, arg := range a {
			if q, ok := strings.CutPrefix(arg, "query="); ok {
				query = q
			}
		}
		queries = append(queries, query)
		if strings.Contains(query, "subIssues") {
			return []byte(`{"errors":[{"message":"Field 'subIssues' doesn't exist on type 'Issue'"}]}`), errors.New("exit status 1")
		}
		return []byte(`{"data":{"repository":{
			"p10":{"comments":{"nodes":[]},"reviewThreads":{"totalCount":1,"nodes":[{"isResolved":false}]}},
			"t20":{"title":"Fonts","comments":{"nodes":[]}}}}}`), nil
	}
	facts, err := readAllReviewFacts(context.Background(), run, "/p", "acme/app", []ReviewPr{{Number: 10, Ticket: 20}})
	if err != nil {
		t.Fatalf("the read goes on without the parts: %v", err)
	}
	if len(queries) != 2 || strings.Contains(queries[1], "subIssues") || !strings.Contains(queries[1], "blockedBy") {
		t.Fatalf("only the field GitHub refused is left out of the second query: %d queries", len(queries))
	}
	if len(facts.parts) != 0 || facts.partsRead {
		t.Fatalf("no parts were read, and the read says so: %+v %v", facts.parts, facts.partsRead)
	}
	if facts.threads[10] != (ReviewThreads{Read: true, Unresolved: 1}) || facts.reports[10].State != ReviewReportMissing {
		t.Fatalf("the threads and the reports still come: %+v %+v", facts.threads, facts.reports)
	}
	if facts.tickets[20].Title != "Fonts" {
		t.Fatalf("the ticket's title still comes: %+v", facts.tickets)
	}
}

const reviewPartsAnswerOldest = `{"data":{"repository":{
	"p10":{"comments":{"nodes":[]},"reviewThreads":{"totalCount":0,"nodes":[]}},
	"t20":{"title":"Fonts","comments":{"nodes":[]}}}}}`

// An older GitHub Enterprise refuses the fields it does not know, one at a time or both together: each refusal leaves out
// that field alone, and the read ends with what the GitHub answers.
func TestReadReviewFactsLeavesOutOnlyTheFieldsRefused(t *testing.T) {
	t.Parallel()
	refused := func(fields ...string) string {
		var messages []string
		for _, field := range fields {
			messages = append(messages, `{"message":"Field '`+field+`' doesn't exist on type 'Issue'"}`)
		}
		return `{"errors":[` + strings.Join(messages, ",") + `]}`
	}
	cases := []struct {
		name    string
		refuses func(query string) string
		queries int
		parts   bool
	}{
		{"both at once", func(q string) string {
			if strings.Contains(q, "blockedBy") || strings.Contains(q, "subIssues") {
				return refused("blockedBy", "subIssues")
			}
			return ""
		}, 2, false},
		{"relations, then the sub-tickets", func(q string) string {
			switch {
			case strings.Contains(q, "blockedBy"):
				return refused("blockedBy")
			case strings.Contains(q, "subIssues"):
				return refused("subIssues")
			}
			return ""
		}, 3, false},
		{"the issue types alone", func(q string) string {
			if strings.Contains(q, "issueType") {
				return refused("issueType")
			}
			return ""
		}, 2, false},
		{"a GitHub that knows them all", func(q string) string { return "" }, 1, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var queries []string
			run := func(ctx context.Context, dir string, name string, a ...string) ([]byte, error) {
				query := ""
				for _, arg := range a {
					if q, ok := strings.CutPrefix(arg, "query="); ok {
						query = q
					}
				}
				queries = append(queries, query)
				if refusal := tc.refuses(query); refusal != "" {
					return []byte(refusal), errors.New("exit status 1")
				}
				return []byte(reviewPartsAnswerOldest), nil
			}
			facts, err := readAllReviewFacts(context.Background(), run, "/p", "acme/app", []ReviewPr{{Number: 10, Ticket: 20}})
			if err != nil || len(queries) != tc.queries || facts.partsRead != tc.parts {
				t.Fatalf("%d queries, parts read %v, error %v; want %d, %v", len(queries), facts.partsRead, err, tc.queries, tc.parts)
			}
		})
	}
}

// A failure that names no unknown field (a rate limit, a timeout, a lost network) is not asked again with less: it ends
// the read after one query, and what GitHub could have answered is not dropped for a failure that passes.
func TestReadReviewFactsAsksOnceWhenTheFailureIsNotAnUnknownField(t *testing.T) {
	t.Parallel()
	failures := map[string][]byte{
		"a rate limit":   []byte(`{"errors":[{"type":"RATE_LIMITED","message":"API rate limit exceeded for user ID 1."}]}`),
		"a timeout":      nil,
		"a lost network": []byte("dial tcp: lookup api.github.com: no such host"),
		// The name of a field in a message that is not a refusal of it does not make it one.
		"a message that names a field": []byte(`{"errors":[{"message":"Something went wrong while executing your query: subIssues timed out"}]}`),
	}
	for name, out := range failures {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			calls := 0
			run := func(ctx context.Context, dir string, cmd string, a ...string) ([]byte, error) {
				calls++
				return out, errors.New("exit status 1")
			}
			_, err := readAllReviewFacts(context.Background(), run, "/p", "acme/app", []ReviewPr{{Number: 10, Ticket: 20}})
			if err == nil || calls != 1 {
				t.Fatalf("the failure ends the read after one query: %d calls, error %v", calls, err)
			}
		})
	}
}

// A query that fails altogether does not empty the panel. This test used to assert the opposite (what was read before
// was dropped), and one failed read, a rate limit or a lost network for a minute, then made every pull request say
// "threads not read yet" and change section. The reports of the last good query are kept on a failure, and so are its
// threads and parts, for each PR whose head is still the one they were read on: a PR pushed since is unread, so no PR
// stays ready on a read its new commits could have outdated. The plan and the click read the threads again, so nothing
// merges on what is kept.
func TestReviewsReadReportsFailureKeepsWhatIsStillCurrent(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	fail := false
	reviews := MakeReviews(nil, func(ctx context.Context, d string, name string, a ...string) ([]byte, error) {
		if fail {
			return nil, errors.New("exit status 1")
		}
		return []byte(reviewPartsAnswer), nil
	}, nil)
	prs := reviewPartsPrs()
	for i := range prs {
		prs[i].HeadOid = fmt.Sprintf("head%d", prs[i].Number)
	}
	reviews.reports[dir] = &reviewReportsState{repoRef: "acme/app", queryFor: prs}
	reviews.readReports(dir)

	fail = true
	pushed := reviewPartsPrs()
	for i := range pushed {
		pushed[i].HeadOid = fmt.Sprintf("head%d", pushed[i].Number)
		if pushed[i].Number == 13 {
			pushed[i].HeadOid = "pushed"
		}
	}
	reviews.reports[dir].queryFor = pushed
	reviews.readReports(dir)

	answer := ReviewsAnswer{Dir: dir, Ready: []ReviewPr{{Number: 10}, {Number: 11}, {Number: 13}, {Number: 15}}}
	reviews.applyKnownReports(&answer)
	got := map[int]ReviewThreads{}
	for _, pr := range answer.Ready {
		got[pr.Number] = pr.Threads
	}
	want := map[int]ReviewThreads{
		10: {Read: true, Unresolved: 1},
		11: {Read: true},
		13: {},
		15: {},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("a failed read keeps the threads of the PRs whose head did not change:\n got %+v\nwant %+v", got, want)
	}
	if len(answer.TicketParts) != 2 || !answer.PartsRead {
		t.Fatalf("a failed read keeps the tickets that hold parts: %+v %v", answer.TicketParts, answer.PartsRead)
	}
	if answer.ReportsError == "" {
		t.Fatalf("the failure is still said")
	}
}

// The head a read is remembered on is the one of the query's own list: a PR pushed while the query ran was read on its
// old head, and a failed read afterwards must not hand that read to its new commits.
func TestReviewsThreadsAreKeptOnTheHeadTheyWereReadOn(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	reviews := MakeReviews(nil, nil, nil)
	reviews.reports[dir] = &reviewReportsState{queryFor: []ReviewPr{{Number: 10, HeadOid: "new"}}}
	reviews.storeThreadsAndParts(dir, map[int]ReviewThreads{10: {Read: true}}, nil, false, []ReviewPr{{Number: 10, HeadOid: "old"}})
	reviews.keepThreadsOfUnchangedHeads(dir, []ReviewPr{{Number: 10, HeadOid: "new"}})
	if got := reviews.reports[dir].threads; len(got) != 0 {
		t.Fatalf("a read made on the old head is not kept for the new one: %+v", got)
	}
	reviews.storeThreadsAndParts(dir, map[int]ReviewThreads{10: {Read: true}}, nil, false, []ReviewPr{{Number: 10, HeadOid: "new"}})
	reviews.keepThreadsOfUnchangedHeads(dir, []ReviewPr{{Number: 10, HeadOid: "new"}})
	if got := reviews.reports[dir].threads; !got[10].Read {
		t.Fatalf("a read made on the current head is kept: %+v", got)
	}
}

// A first read that fails has nothing to keep: every PR is unread, as before.
func TestReviewsReadReportsFirstFailureHasNothingToKeep(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	reviews := MakeReviews(nil, func(ctx context.Context, d string, name string, a ...string) ([]byte, error) {
		return nil, errors.New("exit status 1")
	}, nil)
	reviews.reports[dir] = &reviewReportsState{repoRef: "acme/app", queryFor: []ReviewPr{{Number: 10, HeadOid: "head10"}}}
	reviews.readReports(dir)
	answer := ReviewsAnswer{Dir: dir, Ready: []ReviewPr{{Number: 10}}}
	reviews.applyKnownReports(&answer)
	if answer.Ready[0].Threads.Read || len(answer.TicketParts) != 0 || answer.PartsRead {
		t.Fatalf("nothing was read: %+v %+v %v", answer.Ready[0].Threads, answer.TicketParts, answer.PartsRead)
	}
}

// What a query read is on the answers: each PR's threads (a PR the query did not reach stays unread) and the tickets
// that hold parts.
func TestReviewsApplyThreadsAndParts(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	reviews := MakeReviews(nil, nil, nil)
	reviews.reports[dir] = &reviewReportsState{}
	parts := []ReviewTicketParts{{Number: 20, Title: "Fonts", Parts: []ReviewTicketPart{{Number: 21, State: ReviewPartOpen}}}}
	reviews.storeThreadsAndParts(dir, map[int]ReviewThreads{10: {Read: true, Unresolved: 2}}, parts, true, []ReviewPr{{Number: 10, HeadOid: "head10"}})
	answer := ReviewsAnswer{Dir: dir, Ready: []ReviewPr{{Number: 10}, {Number: 11}}, Drafts: []ReviewPr{{Number: 12}}}
	reviews.applyKnownReports(&answer)
	if !answer.PartsRead {
		t.Fatalf("the answer says the parts were read")
	}
	if answer.Ready[0].Threads != (ReviewThreads{Read: true, Unresolved: 2}) {
		t.Fatalf("threads applied: %+v", answer.Ready[0].Threads)
	}
	if answer.Ready[1].Threads.Read || answer.Drafts[0].Threads.Read {
		t.Fatalf("a PR the query did not reach is unread: %+v %+v", answer.Ready[1].Threads, answer.Drafts[0].Threads)
	}
	if !reflect.DeepEqual(answer.TicketParts, parts) {
		t.Fatalf("parts applied: %+v", answer.TicketParts)
	}
}
