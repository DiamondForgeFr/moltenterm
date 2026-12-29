// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
)

type explainGh struct {
	lock  sync.Mutex
	calls [][]string
	pr    string
	issue string
	// issueErr is the error gh gives along with its answer for the tickets (a GraphQL error exits non-zero).
	issueErr error
	prErr    error
}

func (g *explainGh) run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	g.lock.Lock()
	defer g.lock.Unlock()
	g.calls = append(g.calls, args)
	if len(args) > 0 && args[0] == "api" {
		return []byte(g.issue), g.issueErr
	}
	if g.prErr != nil {
		return nil, g.prErr
	}
	return []byte(g.pr), nil
}

func (g *explainGh) snapshot() [][]string {
	g.lock.Lock()
	defer g.lock.Unlock()
	return append([][]string{}, g.calls...)
}

const explainPrAnswer = `{
  "number": 7, "title": "Show a preview", "body": "Part of the export.\n\nCloses #11\n", "state": "OPEN",
  "headRefOid": "dddddddddddddddddddddddddddddddddddddddd", "headRefName": "feature/11-preview", "baseRefName": "develop",
  "additions": 120, "deletions": 9, "changedFiles": 9,
  "files": [
    {"path": "b.ts", "additions": 5, "deletions": 0},
    {"path": "a.ts", "additions": 5, "deletions": 0},
    {"path": "big.ts", "additions": 90, "deletions": 8},
    {"path": "c.ts", "additions": 1, "deletions": 0},
    {"path": "d.ts", "additions": 2, "deletions": 0},
    {"path": "e.ts", "additions": 3, "deletions": 1},
    {"path": "f.ts", "additions": 4, "deletions": 0},
    {"path": "g.ts", "additions": 6, "deletions": 0}
  ],
  "closingIssuesReferences": [{"number": 11}]
}`

const explainIssueAnswer = `{"data":{"repository":{
  "t11": {"number": 11, "title": "A preview before export", "url": "https://example.invalid/o/r/issues/11", "state": "OPEN",
          "issueType": {"name": "sf-task"}, "body": "Check the invoice before sending it.",
          "parent": {"number": 10, "title": "Export invoices", "url": "https://example.invalid/o/r/issues/10", "state": "OPEN",
                     "issueType": {"name": "sf-story"},
                     "subIssues": {"totalCount": 3, "nodes": [
                        {"number": 9, "title": "Part one", "url": "u9", "state": "CLOSED", "issueType": {"name": "sf-task"}},
                        {"number": 11, "title": "A preview before export", "url": "u11", "state": "OPEN", "issueType": {"name": "sf-task"}},
                        {"number": 12, "title": "Part three", "url": "u12", "state": "OPEN", "issueType": null}]}}}
}}}`

func TestExplainFactsReadsTheSizeTheMainFilesAndTheTickets(t *testing.T) {
	t.Parallel()
	gh := &explainGh{pr: explainPrAnswer, issue: explainIssueAnswer}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("ExplainFacts: %v", err)
	}
	if facts.Files != 9 || facts.Additions != 120 || facts.Deletions != 9 {
		t.Fatalf("size = %d files +%d -%d, want 9 files +120 -9", facts.Files, facts.Additions, facts.Deletions)
	}
	paths := []string{}
	for _, f := range facts.Top {
		paths = append(paths, f.Path)
	}
	if want := []string{"big.ts", "g.ts", "a.ts", "b.ts", "e.ts", "f.ts"}; !reflect.DeepEqual(paths, want) {
		t.Fatalf("top files = %v, want %v (most changed first, the path breaking a tie)", paths, want)
	}
	if facts.HeadOid != strings.Repeat("d", 40) || facts.BaseRef != "develop" || facts.State != "open" {
		t.Fatalf("head/base/state = %q %q %q", facts.HeadOid, facts.BaseRef, facts.State)
	}
	if !reflect.DeepEqual(facts.Closing, []int{11}) || facts.Ticket != 11 {
		t.Fatalf("closing = %v ticket = %d, want [11] and 11", facts.Closing, facts.Ticket)
	}
	if !facts.TicketsRead || len(facts.Tickets) != 1 {
		t.Fatalf("tickets read = %v: %+v", facts.TicketsRead, facts.Tickets)
	}
	tk := facts.Tickets[0]
	if tk.Number != 11 || tk.Type != "sf-task" || !tk.Closes || tk.State != ExplainTicketOpen || tk.Body != "Check the invoice before sending it." {
		t.Fatalf("ticket = %+v", tk)
	}
	if tk.Parent == nil || tk.Parent.Number != 10 || tk.Parent.Type != "sf-story" || len(tk.Parent.Parts) != 3 || tk.Parent.Parts[0].State != ExplainTicketClosed {
		t.Fatalf("parent = %+v, want ticket 10 with its three parts, the first closed", tk.Parent)
	}
	if calls := gh.snapshot(); len(calls) != 2 {
		t.Fatalf("gh calls = %v, want one for the PR and one for all its tickets", calls)
	}
}

const explainEpicAnswer = `{"data":{"repository":{
  "t11": {"number": 11, "title": "A preview before export", "url": "u11", "state": "OPEN", "issueType": {"name": "sf-task"},
          "body": "x", "subIssuesSummary": {"total": 0, "completed": 0},
          "parent": {"number": 10, "title": "Export invoices", "url": "u10", "state": "OPEN", "issueType": {"name": "sf-story"},
                     "subIssuesSummary": {"total": 3, "completed": 1},
                     "subIssues": {"totalCount": 3, "nodes": [
                        {"number": 9, "title": "Part one", "url": "u9", "state": "CLOSED", "issueType": {"name": "sf-task"}},
                        {"number": 11, "title": "A preview before export", "url": "u11", "state": "OPEN", "issueType": {"name": "sf-task"}},
                        {"number": 12, "title": "Part three", "url": "u12", "state": "OPEN", "issueType": null}]},
                     "parent": {"number": 5, "title": "Invoices in PDF", "url": "u5", "state": "OPEN", "issueType": {"name": "sf-epic"},
                                "subIssuesSummary": {"total": 6, "completed": 2}}}}
}}}`

// The place of a pull request in its Epic: the grandparent comes with the counts of every level, in the request that already
// reads the tickets (no second call).
func TestExplainFactsReadsTheEpicAndHowFarEachLevelIs(t *testing.T) {
	t.Parallel()
	gh := &explainGh{pr: explainPrAnswer, issue: explainEpicAnswer}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("ExplainFacts: %v", err)
	}
	if len(facts.Tickets) != 1 {
		t.Fatalf("tickets = %+v", facts.Tickets)
	}
	tk := facts.Tickets[0]
	if tk.Counts != nil {
		t.Fatalf("a ticket with no sub-ticket has no count: %+v", tk.Counts)
	}
	if tk.Parent == nil || tk.Parent.Counts == nil || *tk.Parent.Counts != (ExplainCounts{Done: 1, Total: 3}) {
		t.Fatalf("parent counts = %+v, want 1 done of 3", tk.Parent)
	}
	epic := tk.Parent.Parent
	if epic == nil || epic.Number != 5 || epic.Type != "sf-epic" || epic.Counts == nil || *epic.Counts != (ExplainCounts{Done: 2, Total: 6}) {
		t.Fatalf("epic = %+v, want #5 with 2 tickets done of 6", epic)
	}
	if epic.Parts == nil || epic.Parent != nil {
		t.Fatalf("the grandparent is read for its counts alone: %+v", epic)
	}
	calls := gh.snapshot()
	if len(calls) != 2 {
		t.Fatalf("gh calls = %v, want one for the PR and one for all its tickets", calls)
	}
	for _, c := range calls {
		if c[0] == "api" && strings.Count(strings.Join(c, " "), "subIssuesSummary") != 3 {
			t.Fatalf("the request reads the counts of the ticket, its parent and its grandparent: %v", c)
		}
	}
}

func TestExplainFactsLeavesTheCountOutWhenGithubGivesNone(t *testing.T) {
	t.Parallel()
	for name, summary := range map[string]string{
		"no summary":         ``,
		"a null summary":     `, "subIssuesSummary": null`,
		"an empty summary":   `, "subIssuesSummary": {"total": 0, "completed": 0}`,
		"more done than all": `, "subIssuesSummary": {"total": 2, "completed": 3}`,
		"a negative count":   `, "subIssuesSummary": {"total": 2, "completed": -1}`,
	} {
		issue := fmt.Sprintf(`{"data":{"repository":{"t11": {"number": 11, "title": "T", "state": "OPEN"%s, "parent": {"number": 10, "title": "P", "state": "OPEN"%s, "parent": {"number": 5, "title": "E", "state": "OPEN", "issueType": {"name": "sf-epic"}%s}}}}}}`, summary, summary, summary)
		gh := &explainGh{pr: explainPrAnswer, issue: issue}
		m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
		facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()})
		if err != nil || len(facts.Tickets) != 1 {
			t.Fatalf("%s: facts = %+v err = %v", name, facts, err)
		}
		tk := facts.Tickets[0]
		if tk.Counts != nil || tk.Parent == nil || tk.Parent.Counts != nil || tk.Parent.Parent == nil || tk.Parent.Parent.Counts != nil {
			t.Fatalf("%s: a number GitHub did not give is never made up: %+v %+v", name, tk, tk.Parent)
		}
		out, _ := json.Marshal(facts)
		if strings.Contains(string(out), `"counts"`) || strings.Contains(string(out), ":null") {
			t.Fatalf("%s: the count is absent, not null or zero: %s", name, out)
		}
	}
}

func TestExplainFactsAsksForTheTicketOfTheRowAndTheOnesTheBodyCloses(t *testing.T) {
	t.Parallel()
	pr := strings.Replace(explainPrAnswer, `"closingIssuesReferences": [{"number": 11}]`, `"closingIssuesReferences": []`, 1)
	pr = strings.Replace(pr, "Closes #11", "Closes #12 and fixes #13", 1)
	gh := &explainGh{pr: pr, issue: `{"data":{"repository":{}}}`}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir(), Ticket: 11})
	if err != nil {
		t.Fatalf("ExplainFacts: %v", err)
	}
	if !reflect.DeepEqual(facts.Closing, []int{12, 13}) || facts.Ticket != 11 {
		t.Fatalf("closing = %v ticket = %d, want the body's [12 13] and the row's 11", facts.Closing, facts.Ticket)
	}
	calls := gh.snapshot()
	query := ""
	for _, c := range calls {
		if c[0] == "api" {
			query = strings.Join(c, " ")
		}
	}
	for _, alias := range []string{"t11:issue(number:11)", "t12:issue(number:12)", "t13:issue(number:13)"} {
		if !strings.Contains(query, alias) {
			t.Fatalf("the tickets query does not read %s: %s", alias, query)
		}
	}
	if strings.Index(query, "t11:") > strings.Index(query, "t12:") {
		t.Fatalf("the ticket of the row is read first: %s", query)
	}
	if !facts.TicketsRead || len(facts.Tickets) != 0 {
		t.Fatalf("a ticket GitHub does not know is left out: %+v read=%v", facts.Tickets, facts.TicketsRead)
	}
}

// The tickets a PR is for are the one of the row and the ones it closes, by GitHub's references or a closing keyword of the
// body. A ticket the text only mentions is not one: the window tells what the merge leaves of the tickets that are (#3141).
func TestExplainFactsDoesNotTakeATicketTheTextOnlyMentionsForOneThePrIsFor(t *testing.T) {
	t.Parallel()
	pr := strings.Replace(explainPrAnswer, `"closingIssuesReferences": [{"number": 11}]`, `"closingIssuesReferences": []`, 1)
	pr = strings.Replace(pr, `"title": "Show a preview"`, `"title": "Show a preview (see #36)"`, 1)
	pr = strings.Replace(pr, `Part of the export.\n\nCloses #11\n`,
		`See #31.\nRelated to #32 and part of #33. Refs #34, depends on #35.\n\nCloses #12\n`, 1)
	gh := &explainGh{pr: pr, issue: `{"data":{"repository":{}}}`}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir(), Ticket: 11})
	if err != nil {
		t.Fatalf("ExplainFacts: %v", err)
	}
	if !reflect.DeepEqual(facts.Closing, []int{12}) || facts.Ticket != 11 {
		t.Fatalf("closing = %v ticket = %d, want only the body's keyword [12] and the row's 11", facts.Closing, facts.Ticket)
	}
	query := ""
	for _, c := range gh.snapshot() {
		if c[0] == "api" {
			query = strings.Join(c, " ")
		}
	}
	for _, alias := range []string{"t11:issue(number:11)", "t12:issue(number:12)"} {
		if !strings.Contains(query, alias) {
			t.Fatalf("the tickets query does not read %s: %s", alias, query)
		}
	}
	for _, mentioned := range []string{"t31:", "t32:", "t33:", "t34:", "t35:", "t36:"} {
		if strings.Contains(query, mentioned) {
			t.Fatalf("a ticket the text only mentions is read as one the PR is for (%s): %s", mentioned, query)
		}
	}
}

func TestExplainFactsKeepsAPrWithoutATicketAlone(t *testing.T) {
	t.Parallel()
	pr := strings.Replace(explainPrAnswer, `"closingIssuesReferences": [{"number": 11}]`, `"closingIssuesReferences": []`, 1)
	pr = strings.Replace(pr, "Closes #11", "Bumps a library.", 1)
	pr = strings.Replace(pr, "feature/11-preview", "deps/postcss", 1)
	gh := &explainGh{pr: pr}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()})
	if err != nil {
		t.Fatalf("ExplainFacts: %v", err)
	}
	if facts.Ticket != 0 || len(facts.Tickets) != 0 || facts.TicketsRead {
		t.Fatalf("no ticket = %d %+v read=%v", facts.Ticket, facts.Tickets, facts.TicketsRead)
	}
	if !strings.Contains(facts.Body, "Bumps a library.") {
		t.Fatalf("the PR's own text is kept for the step: %q", facts.Body)
	}
	if calls := gh.snapshot(); len(calls) != 1 {
		t.Fatalf("gh calls = %v, want the PR alone", calls)
	}
}

// The window crashed on "closing":null, which a Go test on the struct cannot see: the JSON itself is read (#3137).
func TestExplainFactsSendsEmptyListsNeverNull(t *testing.T) {
	t.Parallel()
	bare := strings.Replace(explainPrAnswer, `"closingIssuesReferences": [{"number": 11}]`, `"closingIssuesReferences": []`, 1)
	bare = strings.Replace(bare, "Closes #11", "Part of #11", 1)
	noParts := `{"data":{"repository":{"t11": {"number": 11, "title": "T", "state": "OPEN", "parent": {"number": 10, "title": "P", "state": "OPEN", "subIssues": null}}}}}`
	noFiles := `{"number": 7, "title": "T", "state": "OPEN", "headRefName": "deps/postcss", "files": null, "closingIssuesReferences": null}`
	for name, gh := range map[string]*explainGh{
		"a ticket named by the branch": {pr: bare, issue: explainIssueAnswer},
		"a parent without parts":       {pr: bare, issue: noParts},
		"unreadable tickets":           {pr: bare, issue: "oops"},
		"no ticket and no file":        {pr: noFiles},
	} {
		m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
		facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()})
		if err != nil {
			t.Fatalf("%s: ExplainFacts: %v", name, err)
		}
		out, err := json.Marshal(facts)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if strings.Contains(string(out), ":null") || !strings.Contains(string(out), `"closing":[]`) {
			t.Fatalf("%s: a list is sent as null: %s", name, out)
		}
	}
}

func TestExplainFactsDoesNotFailWhenTheTicketsCannotBeRead(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		issue string
		err   error
	}{
		{name: "gh fails", issue: "", err: fmt.Errorf("gh: boom")},
		{name: "unreadable", issue: "not json"},
		{name: "no data", issue: `{"errors":[{"message":"nope"}]}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			gh := &explainGh{pr: explainPrAnswer, issue: c.issue, issueErr: c.err}
			m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
			facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()})
			if err != nil {
				t.Fatalf("ExplainFacts: %v", err)
			}
			if facts.TicketsRead || len(facts.Tickets) != 0 || facts.Files != 9 {
				t.Fatalf("an unread ticket leaves the size and no ticket: %+v", facts)
			}
		})
	}
}

func TestExplainFactsKeepsAnAnswerWhoseTicketsHadAGraphqlError(t *testing.T) {
	t.Parallel()
	// gh exits non-zero when GraphQL reports an error, yet the answer holds the tickets it could read.
	gh := &explainGh{pr: explainPrAnswer, issue: explainIssueAnswer, issueErr: fmt.Errorf("exit status 1")}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	facts, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()})
	if err != nil || !facts.TicketsRead || len(facts.Tickets) != 1 {
		t.Fatalf("facts = %+v err = %v, want the ticket that was read", facts, err)
	}
}

func TestExplainFactsErrors(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		gh   *explainGh
		req  ExplainFactsRequest
		err  string
	}{
		{name: "no repository", gh: &explainGh{}, req: ExplainFactsRequest{PrKey: PrKey{Number: 7}}, err: "owner/name"},
		{name: "no number", gh: &explainGh{}, req: ExplainFactsRequest{PrKey: PrKey{Repo: testRepo}}, err: "number"},
		{name: "gh fails", gh: &explainGh{prErr: fmt.Errorf("gh: not found")}, req: ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}}, err: "gh: not found"},
		{name: "another pull request", gh: &explainGh{pr: `{"number": 8}`}, req: ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}}, err: "did not answer"},
		{name: "unreadable", gh: &explainGh{pr: "no"}, req: ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}}, err: "unreadable"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			m := MakeMerger(MakeStore(t.TempDir()), c.gh.run, nil)
			c.req.Dir = t.TempDir()
			if _, err := m.ExplainFacts(context.Background(), c.req); err == nil || !strings.Contains(err.Error(), c.err) {
				t.Fatalf("error = %v, want %q", err, c.err)
			}
		})
	}
}

// The folder is checked as Plan checks it, before gh runs anything in it.
func TestExplainFactsChecksTheFolderLikeThePlanDoes(t *testing.T) {
	t.Parallel()
	for name, dir := range map[string]string{"none": "", "relative": "projects/atelier"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			gh := &explainGh{pr: explainPrAnswer}
			m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
			_, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: dir})
			if err == nil || !strings.Contains(err.Error(), "absolute folder") {
				t.Fatalf("error = %v, want the project's absolute folder", err)
			}
			if calls := gh.snapshot(); len(calls) != 0 {
				t.Fatalf("gh ran %d times for a folder that is not one", len(calls))
			}
		})
	}
}

// A repository named with a host is no repository of a window command (PrKey.check), so the ticket query never carries a
// hostname.
func TestExplainFactsRefusesARepositoryNamedWithAHost(t *testing.T) {
	t.Parallel()
	gh := &explainGh{pr: explainPrAnswer}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	req := ExplainFactsRequest{PrKey: PrKey{Repo: "git.example.com/" + testRepo, Number: 7}, Dir: t.TempDir()}
	if _, err := m.ExplainFacts(context.Background(), req); err == nil || !strings.Contains(err.Error(), "owner/name") {
		t.Fatalf("error = %v, want owner/name", err)
	}
	if _, ok := explainIssuesArgs(PrKey{Repo: "git.example.com/" + testRepo, Number: 7}, []int{1}); ok {
		t.Fatal("the ticket query was built for a repository named with a host")
	}
	args, ok := explainIssuesArgs(PrKey{Repo: testRepo, Number: 7}, []int{1})
	if !ok || slices.Contains(args, "--hostname") {
		t.Fatalf("args = %v ok = %v, want a query without a hostname", args, ok)
	}
}

func TestExplainFactsCutsALongTextOnACharacter(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("é", explainTextCap)
	got := capExplainText("  " + long + "\r\n")
	if len(got) > explainTextCap || strings.ContainsRune(got, '\uFFFD') || !strings.HasPrefix(got, "é") {
		t.Fatalf("cut text = %d bytes, want at most %d and valid", len(got), explainTextCap)
	}
	if got := capExplainText("short \r\n"); got != "short" {
		t.Fatalf("short text = %q", got)
	}
}

func TestExplainFactsReadsAtMostEightTicketsAndNamesThemAsIntegers(t *testing.T) {
	t.Parallel()
	refs := []string{}
	for i := 20; i < 40; i++ {
		refs = append(refs, fmt.Sprintf(`{"number": %d}`, i))
	}
	pr := strings.Replace(explainPrAnswer, `[{"number": 11}]`, "["+strings.Join(refs, ",")+"]", 1)
	gh := &explainGh{pr: pr, issue: `{"data":{"repository":{}}}`}
	m := MakeMerger(MakeStore(t.TempDir()), gh.run, nil)
	if _, err := m.ExplainFacts(context.Background(), ExplainFactsRequest{PrKey: PrKey{Repo: testRepo, Number: 7}, Dir: t.TempDir()}); err != nil {
		t.Fatalf("ExplainFacts: %v", err)
	}
	var query string
	for _, c := range gh.snapshot() {
		for _, arg := range c {
			if strings.HasPrefix(arg, "query=") {
				query = arg
			}
		}
	}
	if n := strings.Count(query, ":issue(number:"); n != explainMaxTickets {
		t.Fatalf("the query reads %d tickets, want %d: %s", n, explainMaxTickets, query)
	}
}

func TestExplainFactsJsonIsLowercase(t *testing.T) {
	t.Parallel()
	raw, err := json.Marshal(ExplainFacts{Top: []ExplainFile{}, Tickets: []ExplainTicket{{Parent: &ExplainParent{}}}})
	if err != nil {
		t.Fatal(err)
	}
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(raw, &keys); err != nil {
		t.Fatal(err)
	}
	for k := range keys {
		if k != strings.ToLower(k) || strings.Contains(k, "_") {
			t.Fatalf("json field %q is not lowercase without underscores", k)
		}
	}
}

func TestExplainFactsIsAWindowCommand(t *testing.T) {
	t.Parallel()
	if got := commandTimeout(ExplainFactsCommand); got != gitTimeout {
		t.Fatalf("timeout = %v, want the git timeout %v", got, gitTimeout)
	}
}
