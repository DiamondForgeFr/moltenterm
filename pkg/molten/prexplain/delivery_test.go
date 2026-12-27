// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// What the pull request does with its ticket is worked out in Go, from GitHub and the branch, and told to the agent: the
// ticket numbers, the Epic a ticket is a part of, and what is left of a ticket never rest on the agent's guess.

const answerWithLeft = `{"title":"The cart total is counted once","goal":"Customers saw a wrong total.","done":"The total is right.","tech":{"cause":"The sum ran twice.","fix":"The second sum was removed.","left":"The header still shows the old total."}}`

// partsAnswer is GitHub's answer for ticket 41: one sub-ticket, and a parent of the given type that has two.
func partsAnswer(ticketType string, parentType string) []byte {
	return []byte(fmt.Sprintf(`{"data":{"repository":{"t41":{"number":41,"issueType":{"name":%q},`+
		`"subIssues":{"totalCount":1,"nodes":[{"number":42,"title":"Show the total in the header","state":"OPEN"}]},`+
		`"parent":{"number":40,"title":"Fix the checkout","state":"OPEN","issueType":{"name":%q},`+
		`"subIssues":{"totalCount":2,"nodes":[{"number":41,"title":"The checkout total is wrong","state":"OPEN"},{"number":44,"title":"Print the receipt","state":"OPEN"}]}}}}}}`,
		ticketType, parentType))
}

func noTickets(r *GetRequest) { r.Tickets = nil }

func writeNaming(t *testing.T, dir string, naming string) {
	t.Helper()
	body := `{"workflow":{"branchNaming":{` + naming + `}}}`
	if err := os.WriteFile(filepath.Join(dir, ".saasfoundry.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// GitHub gives no closing reference for a pull request into develop: the keyword of the body is read, as it came, before
// the text is cut to a size, and the ticket is read though the window named none.
func TestTheTicketIsReadFromTheBodyWhenGitHubGivesNoReference(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		p := g.prLocked(7)
		p.closing = nil
		p.headRef = "chore/tidy"
		p.body = strings.Repeat("A line of the description of the change.\n", 90) + "\nResolves #41"
	})
	got := f.getSettled(explain, noTickets)
	if got.State != StateReady {
		t.Fatalf("%+v", got)
	}
	if n := f.gh.count("issue view 41 "); n != 1 {
		t.Errorf("the ticket was read %d times, want once", n)
	}
	prompt := f.agent.last()
	if !strings.Contains(prompt, "TICKET #41") || !strings.Contains(prompt, "- Ticket #41: this pull request closes the ticket when it merges") {
		t.Errorf("the ticket of the keyword:\n%s", prompt)
	}
	if strings.Contains(prompt, "Resolves #41") {
		t.Errorf("the body was not cut: the test does not show that the keyword is read before the cut")
	}
}

// A keyword that closes nothing, for GitHub, closes nothing here: another repository's issue, a code span, a fence, a quote.
func TestWhatClosesNothingIsNoTicket(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		p := g.prLocked(7)
		p.closing = nil
		p.headRef = "chore/tidy"
		p.body = "Resolves other/repo#9\n\n```\nFixes #12\n```\n\n`Closes #13`\n\n> Closes #14\n\nPart of #15 and refs #16."
	})
	got := f.getSettled(explain, noTickets)
	if got.State != StateReady {
		t.Fatalf("%+v", got)
	}
	if n := f.gh.count("issue view"); n != 0 {
		t.Errorf("tickets were read for a body that closes none: %v", f.gh.calls())
	}
	if prompt := f.agent.last(); !strings.Contains(prompt, "No ticket could be read for this pull request.") {
		t.Errorf("a pull request with no ticket:\n%s", prompt)
	}
	if f.gh.count("api graphql") != 0 {
		t.Errorf("the parts of no ticket were read")
	}
}

// A "Part of #N" pull request closes nothing: its ticket is the one its branch names, in the project's naming, and it
// delivers a part of it.
func TestAPartOfPullRequestReadsTheTicketOfItsBranch(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		deliverAPart(g, 7, 41)
		g.prLocked(7).headRef = "feature/41-cart-total"
		g.parts = partsAnswer("Story", "Story")
	})
	got := f.getSettled(explain, noTickets)
	if got.State != StateReady {
		t.Fatalf("%+v", got)
	}
	if n := f.gh.count("issue view 41 "); n != 1 {
		t.Errorf("the branch's ticket was read %d times, want once", n)
	}
	prompt := f.agent.last()
	for _, want := range []string{"TICKET #41", "- Ticket #41: this pull request does not close the ticket: it delivers a part of it.", "- Ticket #41 has these parts"} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %q", want)
		}
	}
}

// The branch is read with the project's own naming: a name the default naming does not know still names its ticket.
func TestTheBranchIsReadWithTheProjectsNaming(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	writeNaming(t, f.dir, `"story":"story-{N}-{description}"`)
	f.gh.update(func(g *fakeGh) {
		deliverAPart(g, 7, 52)
		g.prLocked(7).headRef = "story-52-cart-total"
	})
	if got := f.getSettled(explain, noTickets); got.State != StateReady {
		t.Fatalf("%+v", got)
	}
	if n := f.gh.count("issue view 52 "); n != 1 {
		t.Errorf("the ticket of the project's naming was read %d times: %v", n, f.gh.calls())
	}

	// With the default naming only, the same branch names no ticket.
	other := makeFixture(t)
	other.gh.update(func(g *fakeGh) {
		deliverAPart(g, 7, 52)
		g.prLocked(7).headRef = "story-52-cart-total"
	})
	other.getSettled(explain, noTickets)
	if n := other.gh.count("issue view"); n != 0 {
		t.Errorf("a branch that names no ticket was read as one: %v", other.gh.calls())
	}
}

// What the window names stays first; GitHub's closing issues and the body's come next; the branch only when there is no
// other; never more than three, never the pull request itself.
func TestTheTicketsAreTheWindowsThenTheClosingOnesThenTheBranchs(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		hint    []int
		closing []int
		branch  int
		want    []int
	}{
		"the window's first":         {[]int{90}, []int{41}, 52, []int{90, 41}},
		"the closing ones":           {nil, []int{41, 42}, 52, []int{41, 42}},
		"the branch when none else":  {nil, nil, 52, []int{52}},
		"no repeat":                  {[]int{41}, []int{41, 42}, 0, []int{41, 42}},
		"three at most":              {[]int{1, 2}, []int{3, 4, 5}, 0, []int{1, 2, 3}},
		"never the pull request":     {[]int{7}, []int{7, 41}, 7, []int{41}},
		"not the branch if pull req": {nil, nil, 7, nil},
		"nothing":                    {nil, nil, 0, nil},
	} {
		if got := ticketNumbers(7, c.hint, c.closing, c.branch); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}

// The prompt says, for each ticket, whether the pull request closes it, as worked out in Go.
func TestThePromptTellsWhatThePullRequestDoesWithEachTicket(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.getSettled(explain, func(r *GetRequest) { r.Tickets = []int{90} })
	prompt := f.agent.last()
	closes := regexp.MustCompile(`\n- Ticket #41: this pull request closes the ticket when it merges, so nothing of the ticket is left\.\n`)
	part := regexp.MustCompile(`\n- Ticket #90: this pull request does not close the ticket: it delivers a part of it\.\n`)
	if !closes.MatchString(prompt) || !part.MatchString(prompt) {
		t.Errorf("the delivery lines:\n%s", prompt)
	}
	// They are MoltenTerm's own, above the data: no text of the data stands between a ticket and what is said of it.
	facts, data, _ := strings.Cut(prompt, "\nBEGIN DATA n0nce\n")
	if !closes.MatchString(facts) || !part.MatchString(facts) || strings.Contains(data, "this pull request closes the ticket") {
		t.Errorf("the delivery lines are not apart from the data:\n%s", prompt)
	}
}

// Of a ticket that the pull request closes there is nothing left: its parts are not even read, and what the agent writes
// under "left" is dropped, whatever it wrote.
func TestNothingIsLeftOfATicketThePullRequestCloses(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) { g.parts = partsAnswer("Story", "Story") })
	f.agent.setAnswer(func(string) ([]byte, error) { return []byte(answerWithLeft), nil })
	got := f.getSettled(explain)
	if got.State != StateReady || got.Tech == nil || got.Tech.Cause == "" {
		t.Fatalf("%+v", got)
	}
	if got.Tech.Left != "" {
		t.Errorf("a pull request that closes its ticket leaves something: %q", got.Tech.Left)
	}
	if n := f.gh.count("api graphql"); n != 0 {
		t.Errorf("the parts of a closed ticket were read")
	}
	if prompt := f.agent.last(); strings.Contains(prompt, "PARTS OF TICKET") || strings.Contains(prompt, "has these parts") || strings.Contains(prompt, "is itself a part of") {
		t.Errorf("the parts of a closed ticket are in the prompt")
	}
	for _, e := range f.store().Entries {
		if e.Tech.Left != "" {
			t.Errorf("the kept text holds what is left: %+v", e.Tech)
		}
	}
}

func TestNothingIsLeftWhenNoTicketWasRead(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		g.prLocked(7).closing = nil
		g.prLocked(7).headRef = "chore/tidy"
		g.prLocked(7).body = "A tidy-up."
	})
	f.agent.setAnswer(func(string) ([]byte, error) { return []byte(answerWithLeft), nil })
	got := f.getSettled(explain, noTickets)
	if got.State != StateReady || got.Tech == nil || got.Tech.Left != "" {
		t.Errorf("a pull request with no ticket leaves something: %+v", got)
	}
}

// And what a pull request that delivers a part says is left is kept: it is the one case for it.
func TestWhatIsLeftOfATicketThePullRequestDeliversAPartOfIsKept(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		deliverAPart(g, 7, 41)
		g.parts = partsAnswer("Story", "Story")
	})
	f.agent.setAnswer(func(string) ([]byte, error) { return []byte(answerWithLeft), nil })
	got := f.getSettled(explain)
	if got.State != StateReady || got.Tech == nil || got.Tech.Left != "The header still shows the old total." {
		t.Errorf("%+v", got)
	}
}

// A story's parent is often an Epic: a grouper, not a ticket delivered in parts. The block of its parent and the
// siblings under it would make the agent write that the Epic's other stories are left.
func TestAnEpicParentIsLeftOut(t *testing.T) {
	t.Parallel()
	for _, epic := range []string{"Epic", "sf-epic", "Team epic"} {
		f := makeFixture(t)
		f.gh.update(func(g *fakeGh) {
			deliverAPart(g, 7, 41)
			g.parts = partsAnswer("Story", epic)
		})
		f.getSettled(explain)
		prompt := f.agent.last()
		for _, left := range []string{"is itself a part of", "The parts of #40", "Print the receipt", "Fix the checkout"} {
			if strings.Contains(prompt, left) {
				t.Errorf("a parent of type %q reaches the prompt (%q):\n%s", epic, left, prompt)
			}
		}
		if !strings.Contains(prompt, "- Ticket #41 has these parts") || !strings.Contains(prompt, "Show the total in the header") {
			t.Errorf("the ticket's own parts are lost with a parent of type %q", epic)
		}
	}

	// A parent that is not an Epic is a ticket delivered in parts: it stays.
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		deliverAPart(g, 7, 41)
		g.parts = partsAnswer("Story", "Story")
	})
	f.getSettled(explain)
	for _, want := range []string{"- Ticket #41 is itself a part of #40 (open).", "The parts of #40: ", "#44 (open)", "- #40: Fix the checkout", "- #44: Print the receipt"} {
		if !strings.Contains(f.agent.last(), want) {
			t.Errorf("the prompt lacks %q", want)
		}
	}
}

// A ticket that is itself an Epic groups its tickets: they are not what is left of it either.
func TestAnEpicTicketHasNoPartsToLeave(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		deliverAPart(g, 7, 41)
		g.parts = partsAnswer("Epic", "Story")
	})
	f.getSettled(explain)
	prompt := f.agent.last()
	if strings.Contains(prompt, "PARTS OF TICKET") || strings.Contains(prompt, "has these parts") || strings.Contains(prompt, "is itself a part of") {
		t.Errorf("an Epic's tickets reach the prompt as what is left:\n%s", prompt)
	}
}

func TestTheQueryAsksTheTypesOfTheTicketAndItsParent(t *testing.T) {
	t.Parallel()
	query := partsQuery([]int{41})
	if strings.Count(query, "issueType { name }") != 2 {
		t.Errorf("the types of the ticket and of its parent are asked once each: %s", query)
	}
}

// What the pull request closes is part of the key of the text: when it changes (GitHub's reference appears, the body is
// kept), the text is written again.
func TestAChangeOfWhatIsClosedMakesANewText(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.gh.update(func(g *fakeGh) { deliverAPart(g, 7, 41) })
	f.getSettled(auto)
	if f.agent.count() != 1 {
		t.Fatalf("runs: %d", f.agent.count())
	}
	f.gh.update(func(g *fakeGh) { g.prLocked(7).closing = []int{41} })
	f.clock.Add(2 * time.Minute)
	f.getSettled(auto)
	if f.agent.count() != 2 {
		t.Errorf("the pull request now closes its ticket and the text was not written again: %d runs", f.agent.count())
	}
	if !strings.Contains(f.agent.last(), "closes the ticket when it merges") {
		t.Errorf("the new text does not know that the ticket is closed")
	}
}
