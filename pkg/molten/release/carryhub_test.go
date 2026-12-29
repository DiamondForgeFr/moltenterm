// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// The carry (FR-REL-008) runs against a throwaway project whose origin is a bare repository, with a fake GitHub that keeps
// its pull requests and the comments of its tickets: the pull requests it lists, shows, opens and edits are the ones the
// test merged or the carry opened, so a carry that opens a second one, or forgets the first, shows. Merging a pull request
// is done in git, as GitHub would, in the fixture's own checkout: the carry never touches it.

const (
	hubLine      = "rc-1.1.0"
	hubMilestone = "1.1.0"
)

type hubOid struct {
	Oid string `json:"oid"`
}

type hubCommit struct {
	Oid             string `json:"oid"`
	MessageHeadline string `json:"messageHeadline"`
}

type hubClosing struct {
	Number int `json:"number"`
}

type hubPr struct {
	Number                  int          `json:"number"`
	Title                   string       `json:"title"`
	Body                    string       `json:"body"`
	State                   string       `json:"state"`
	BaseRefName             string       `json:"baseRefName"`
	HeadRefName             string       `json:"headRefName"`
	Url                     string       `json:"url"`
	MergedAt                string       `json:"mergedAt"`
	MergeCommit             *hubOid      `json:"mergeCommit"`
	Commits                 []hubCommit  `json:"commits"`
	ClosingIssuesReferences []hubClosing `json:"closingIssuesReferences"`
}

type hubIssue struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	State  string `json:"state"`
}

type carryHub struct {
	f    *fixture
	lock sync.Mutex
	prs  []*hubPr
	// The next number a pull request the carry opens gets.
	next int
	// The milestone of each ticket, for the ticket's own page.
	milestoneOf map[int]string
	// The issues of the frozen milestone, with their state.
	issues []hubIssue
	// How a closed issue was closed (state_reason), by number: "" for the plain closing.
	stateReasons map[int]string
	// The numbers that are pull requests, which the ticket's own page answers with a pull_request field.
	pulls    map[int]bool
	comments map[int][]string
	calls    []string
	// Answers a pull request's creation with this error.
	createFails error
}

func makeCarryHub(f *fixture) *carryHub {
	return &carryHub{f: f, next: 100, milestoneOf: map[int]string{}, comments: map[int][]string{}}
}

func (h *carryHub) called(prefix string) []string {
	h.lock.Lock()
	defer h.lock.Unlock()
	var rtn []string
	for _, call := range h.calls {
		if strings.HasPrefix(call, prefix) {
			rtn = append(rtn, call)
		}
	}
	return rtn
}

func (h *carryHub) pr(number int) *hubPr {
	for _, pr := range h.prs {
		if pr.Number == number {
			return pr
		}
	}
	return nil
}

func flagValue(args []string, name string) string {
	for i := 0; i+1 < len(args); i++ {
		if args[i] == name {
			return args[i+1]
		}
	}
	return ""
}

func prUrl(number int) string {
	return fmt.Sprintf("https://github.example/acme/app/pull/%d", number)
}

// answer is the hub's gh: false for what it does not know, which the fixture's own fake answers.
func (h *carryHub) answer(name string, args []string) ([]byte, error, bool) {
	if name != "gh" {
		return nil, nil, false
	}
	h.lock.Lock()
	defer h.lock.Unlock()
	joined := strings.Join(args, " ")
	switch {
	case strings.HasPrefix(joined, "pr list"):
		h.calls = append(h.calls, "pr list --base "+flagValue(args, "--base")+" --state "+flagValue(args, "--state")+" --head "+flagValue(args, "--head")+
			" --search "+flagValue(args, "--search")+" --limit "+flagValue(args, "--limit"))
		return h.listPrs(args), nil, true
	case strings.HasPrefix(joined, "pr view "):
		h.calls = append(h.calls, "pr view "+args[2])
		n, _ := strconv.Atoi(args[2])
		pr := h.pr(n)
		if pr == nil {
			return nil, fmt.Errorf("gh: Could not resolve to a PullRequest with the number of %d", n), true
		}
		out, _ := json.Marshal(pr)
		return out, nil, true
	case strings.HasPrefix(joined, "pr create"):
		h.calls = append(h.calls, "pr create --base "+flagValue(args, "--base")+" --head "+flagValue(args, "--head"))
		if h.createFails != nil {
			return nil, h.createFails, true
		}
		for _, have := range h.prs {
			if have.State == "OPEN" && have.HeadRefName == flagValue(args, "--head") && have.BaseRefName == flagValue(args, "--base") {
				return nil, fmt.Errorf("a pull request for branch %q into branch %q already exists:\n%s", have.HeadRefName, have.BaseRefName, have.Url), true
			}
		}
		h.next++
		pr := &hubPr{Number: h.next, Title: flagValue(args, "--title"), Body: flagValue(args, "--body"), State: "OPEN",
			BaseRefName: flagValue(args, "--base"), HeadRefName: flagValue(args, "--head"), Url: prUrl(h.next)}
		h.prs = append(h.prs, pr)
		return []byte(pr.Url + "\n"), nil, true
	case strings.HasPrefix(joined, "pr edit "):
		h.calls = append(h.calls, "pr edit "+args[2])
		n, _ := strconv.Atoi(args[2])
		pr := h.pr(n)
		if pr == nil {
			return nil, fmt.Errorf("gh: no pull request %d", n), true
		}
		pr.Body = flagValue(args, "--body")
		return nil, nil, true
	case strings.HasPrefix(joined, "issue view "):
		n, _ := strconv.Atoi(args[2])
		type comment struct {
			Body string `json:"body"`
		}
		list := []comment{}
		for _, c := range h.comments[n] {
			list = append(list, comment{Body: c})
		}
		out, _ := json.Marshal(map[string]any{"comments": list})
		return out, nil, true
	case strings.HasPrefix(joined, "issue comment "):
		n, _ := strconv.Atoi(args[2])
		h.calls = append(h.calls, "issue comment "+args[2])
		h.comments[n] = append(h.comments[n], flagValue(args, "--body"))
		return nil, nil, true
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/issues?milestone=12&state=all"):
		listed := []map[string]any{}
		for _, issue := range h.pageOfIssues(joined) {
			entry := map[string]any{"number": issue.Number, "title": issue.Title, "state": issue.State}
			if reason := h.stateReasons[issue.Number]; reason != "" {
				entry["state_reason"] = reason
			}
			listed = append(listed, entry)
		}
		out, _ := json.Marshal(listed)
		return out, nil, true
	case strings.HasPrefix(joined, "api repos/{owner}/{repo}/issues/") && len(args) == 2:
		n, _ := strconv.Atoi(strings.TrimPrefix(args[1], "repos/{owner}/{repo}/issues/"))
		issue := map[string]any{"number": n, "title": fmt.Sprintf("Ticket %d", n), "state": "open"}
		if title := h.milestoneOf[n]; title != "" {
			issue["milestone"] = map[string]any{"title": title}
		}
		if h.pulls[n] {
			issue["pull_request"] = map[string]any{"url": fmt.Sprintf("https://api.example/pulls/%d", n)}
		}
		out, _ := json.Marshal(issue)
		return out, nil, true
	}
	return nil, nil, false
}

// listPrs is `gh pr list` as GitHub answers it: the newest first, cut at --limit (30 when none is given), filtered by the
// base, the head, the state and a search for the carry marker, which is what the carries are searched by.
func (h *carryHub) listPrs(args []string) []byte {
	base, head, state := flagValue(args, "--base"), flagValue(args, "--head"), strings.ToUpper(flagValue(args, "--state"))
	search := flagValue(args, "--search")
	limit, _ := strconv.Atoi(flagValue(args, "--limit"))
	if limit <= 0 {
		limit = 30
	}
	sorted := slices.Clone(h.prs)
	slices.SortStableFunc(sorted, func(a, b *hubPr) int { return b.Number - a.Number })
	listed := []*hubPr{}
	for _, pr := range sorted {
		if (base != "" && pr.BaseRefName != base) || (head != "" && pr.HeadRefName != head) || (state != "ALL" && state != "" && pr.State != state) {
			continue
		}
		if strings.Contains(search, carryMarkerName) && !strings.Contains(pr.Body, carryMarkerName) {
			continue
		}
		if len(listed) < limit {
			listed = append(listed, pr)
		}
	}
	out, _ := json.Marshal(listed)
	return out
}

func (h *carryHub) pageOfIssues(joined string) []hubIssue {
	if m := pageParamRegex.FindStringSubmatch(joined); m != nil && m[1] != "1" {
		return []hubIssue{}
	}
	if h.issues == nil {
		return []hubIssue{}
	}
	return h.issues
}

func (h *carryHub) addMerged(number int, ticket int, title string, base string, mergeSha string, commits []hubCommit) *hubPr {
	pr := &hubPr{Number: number, Title: title, Body: "Resolves #" + strconv.Itoa(ticket), State: "MERGED", BaseRefName: base,
		HeadRefName: fmt.Sprintf("fix/%d-pr-%d", ticket, number), Url: prUrl(number), MergedAt: "2026-12-10T10:00:00Z",
		MergeCommit: &hubOid{Oid: mergeSha}, Commits: commits, ClosingIssuesReferences: []hubClosing{{Number: ticket}}}
	h.lock.Lock()
	defer h.lock.Unlock()
	h.prs = append(h.prs, pr)
	return pr
}

// workOn puts the fixture's checkout on a branch of its own cut from origin's branch.
func (h *carryHub) workOn(t *testing.T, from string) {
	t.Helper()
	gitIn(t, h.f.checkout, "fetch", "--quiet", "origin")
	gitIn(t, h.f.checkout, "checkout", "--quiet", "-B", "work", "origin/"+from)
}

// back returns the checkout to develop and drops the work branch.
func (h *carryHub) back(t *testing.T) {
	t.Helper()
	gitIn(t, h.f.checkout, "checkout", "--quiet", "-B", "develop", "origin/develop")
	gitIn(t, h.f.checkout, "branch", "--quiet", "-D", "work")
}

func (h *carryHub) commitFile(t *testing.T, path string, content string, subject string) string {
	t.Helper()
	writeFile(t, h.f.checkout+"/"+path, content)
	gitIn(t, h.f.checkout, "add", "-A")
	gitIn(t, h.f.checkout, "commit", "--quiet", "-m", subject)
	return gitIn(t, h.f.checkout, "rev-parse", "HEAD")
}

// landSquash merges a pull request into a branch as a squash merge does: one commit named after the pull request.
func (h *carryHub) landSquash(t *testing.T, branch string, number int, ticket int, title string, path string, content string) string {
	t.Helper()
	h.workOn(t, branch)
	sha := h.commitFile(t, path, content, fmt.Sprintf("%s (#%d)", title, number))
	gitIn(t, h.f.checkout, "push", "--quiet", "origin", "work:"+branch)
	h.back(t)
	h.addMerged(number, ticket, title, branch, sha, []hubCommit{{Oid: sha, MessageHeadline: title}})
	return sha
}

// landMerge merges a pull request into a branch with a merge commit.
func (h *carryHub) landMerge(t *testing.T, branch string, number int, ticket int, title string, path string, content string) string {
	t.Helper()
	h.workOn(t, branch)
	gitIn(t, h.f.checkout, "checkout", "--quiet", "-B", "feat", "origin/"+branch)
	featSha := h.commitFile(t, path, content, title)
	gitIn(t, h.f.checkout, "checkout", "--quiet", "work")
	gitIn(t, h.f.checkout, "merge", "--quiet", "--no-ff", "-m", fmt.Sprintf("Merge pull request #%d from acme/fix/%d-pr-%d", number, ticket, number), "feat")
	sha := gitIn(t, h.f.checkout, "rev-parse", "HEAD")
	gitIn(t, h.f.checkout, "push", "--quiet", "origin", "work:"+branch)
	h.back(t)
	gitIn(t, h.f.checkout, "branch", "--quiet", "-D", "feat")
	h.addMerged(number, ticket, title, branch, sha, []hubCommit{{Oid: featSha, MessageHeadline: title}})
	return sha
}

// landRebase merges a pull request of two commits as a rebase merge does: its commits, one after the other, as they are.
func (h *carryHub) landRebase(t *testing.T, branch string, number int, ticket int, title string, one string, two string) string {
	t.Helper()
	h.workOn(t, branch)
	subjectOne, subjectTwo := fmt.Sprintf("fix(#%d): %s, part one", ticket, title), fmt.Sprintf("fix(#%d): %s, part two", ticket, title)
	h.commitFile(t, one, "one\n", subjectOne)
	sha := h.commitFile(t, two, "two\n", subjectTwo)
	gitIn(t, h.f.checkout, "push", "--quiet", "origin", "work:"+branch)
	h.back(t)
	h.addMerged(number, ticket, title, branch, sha, []hubCommit{{Oid: "a", MessageHeadline: subjectOne}, {Oid: "b", MessageHeadline: subjectTwo}})
	return sha
}

// landPush pushes a commit straight to a branch: no pull request.
func (h *carryHub) landPush(t *testing.T, branch string, subject string, path string, content string) string {
	t.Helper()
	h.workOn(t, branch)
	sha := h.commitFile(t, path, content, subject)
	gitIn(t, h.f.checkout, "push", "--quiet", "origin", "work:"+branch)
	h.back(t)
	return sha
}

// mergeCarry merges an open pull request of the carry into its base by a squash merge, as the developer would.
func (h *carryHub) mergeCarry(t *testing.T, number int) string {
	t.Helper()
	pr := h.pr(number)
	if pr == nil || pr.State != "OPEN" {
		t.Fatalf("pull request #%d is not open: %+v", number, pr)
	}
	h.workOn(t, pr.BaseRefName)
	gitIn(t, h.f.checkout, "merge", "--quiet", "--squash", "origin/"+pr.HeadRefName)
	gitIn(t, h.f.checkout, "commit", "--quiet", "-m", fmt.Sprintf("%s (#%d)", pr.Title, pr.Number))
	sha := gitIn(t, h.f.checkout, "rev-parse", "HEAD")
	gitIn(t, h.f.checkout, "push", "--quiet", "origin", "work:"+pr.BaseRefName)
	h.back(t)
	h.lock.Lock()
	defer h.lock.Unlock()
	pr.State, pr.MergeCommit = "MERGED", &hubOid{Oid: sha}
	return sha
}

// makeLineFixture is a project whose line rc-1.1.0 was cut at develop's head, with the milestone 1.1.0 open.
func makeLineFixture(t *testing.T) (*fixture, *carryHub, *Env, *gitLog, freezeShas) {
	t.Helper()
	f, s := makeFreezeFixture(t)
	pushBranch(t, f, s.third, hubLine)
	h := makeCarryHub(f)
	e, log := f.loggedEnv(h.answer)
	return f, h, e, log, s
}
