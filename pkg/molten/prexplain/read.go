// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

// What the agent reads of a pull request, as the user's gh gives it, each text cleaned and cut. The repository is the one
// the window names, never the one a folder's remote says. A ticket or a part that cannot be read is left out: the text
// says less, it does not fail.

const (
	// The tickets read, the commits kept, and how much of each text.
	maxTickets      = 3
	maxCommits      = 40
	maxPrBodyRunes  = 2500
	maxPrBodyLines  = 60
	maxTicketRunes  = 2000
	maxTicketLines  = 80
	maxTitleRunes   = 200
	maxCommitHead   = 160
	maxCommitRunes  = 400
	maxCommitLines  = 6
	maxCommitsRunes = 5000
	maxLabels       = 8
	maxLabelRunes   = 40
	maxParts        = 12
	maxPartRunes    = 120

	prFields    = "number,title,body,state,isDraft,headRefOid,headRefName,baseRefName,commits,closingIssuesReferences,changedFiles,additions,deletions,isCrossRepository"
	issueFields = "number,title,body,state,labels"
)

var (
	repoRegex = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)
	oidRegex  = regexp.MustCompile(`^[0-9a-f]{7,64}$`)
	hashRegex = regexp.MustCompile(`^[0-9a-f]{16,64}$`)
)

func validRepo(repo string) bool {
	return repoRegex.MatchString(repo) && !strings.HasPrefix(repo, ".") && !strings.HasPrefix(repo, "-") && !strings.Contains(repo, "/.") && !strings.Contains(repo, "/-")
}

func validOid(oid string) bool {
	return oidRegex.MatchString(oid)
}

func validHash(hash string) bool {
	return hashRegex.MatchString(hash)
}

// cleanOid is a head the window names, "" when it is none.
func cleanOid(oid string) string {
	oid = strings.ToLower(strings.TrimSpace(oid))
	if !validOid(oid) {
		return ""
	}
	return oid
}

// cleanTickets are the numbers a window names, positive, without repeats, maxTickets at most.
func cleanTickets(numbers []int) []int {
	var rtn []int
	seen := map[int]bool{}
	for _, n := range numbers {
		if n <= 0 || n > 999999999 || seen[n] {
			continue
		}
		seen[n] = true
		rtn = append(rtn, n)
		if len(rtn) == maxTickets {
			break
		}
	}
	return rtn
}

type ghCommit struct {
	MessageHeadline string `json:"messageHeadline"`
	MessageBody     string `json:"messageBody"`
}

type ghLabel struct {
	Name string `json:"name"`
}

type ghClosing struct {
	Number     int `json:"number"`
	Repository *struct {
		Name  string `json:"name"`
		Owner struct {
			Login string `json:"login"`
		} `json:"owner"`
	} `json:"repository"`
}

type ghPr struct {
	Number       int         `json:"number"`
	Title        string      `json:"title"`
	Body         string      `json:"body"`
	State        string      `json:"state"`
	IsDraft      bool        `json:"isDraft"`
	HeadRefOid   string      `json:"headRefOid"`
	HeadRefName  string      `json:"headRefName"`
	BaseRefName  string      `json:"baseRefName"`
	Commits      []ghCommit  `json:"commits"`
	Closing      []ghClosing `json:"closingIssuesReferences"`
	ChangedFiles int         `json:"changedFiles"`
	Additions    int         `json:"additions"`
	Deletions    int         `json:"deletions"`
	// IsCrossRepository: the head branch is in a fork, so its name is a stranger's. A pointer: an answer that does not say
	// is not one that says no (fromFork).
	IsCrossRepository *bool `json:"isCrossRepository"`
}

// fromFork: the pull request's head is in a fork, or gh did not say that it is not. A stranger's branch name and a
// stranger's pull request are the doubt's side.
func (pr ghPr) fromFork() bool {
	return pr.IsCrossRepository == nil || *pr.IsCrossRepository
}

type ghIssue struct {
	Number int       `json:"number"`
	Title  string    `json:"title"`
	Body   string    `json:"body"`
	State  string    `json:"state"`
	Labels []ghLabel `json:"labels"`
}

type commitText struct {
	headline string
	body     string
}

type ticketText struct {
	number int
	title  string
	body   string
	state  string
	labels []string
	// closes: the pull request closes this ticket when it merges, by GitHub's references or a keyword of its body. A
	// ticket it does not close is one it delivers a part of.
	closes bool
}

// The delivery of a pull request, told to the agent so that what is left of a ticket never rests on its guess.
const (
	deliveryNone   = "none"
	deliveryCloses = "closes"
	deliveryPart   = "part"
)

// sources is everything a prompt holds of the pull request except its diff, each text cleaned and cut. hash is what
// the text is keyed by besides the head and the language: the cleaned texts, never their states or labels.
type sources struct {
	head         string
	headRef      string
	baseRef      string
	title        string
	body         string
	state        string
	draft        bool
	commits      []commitText
	commitsTotal int
	tickets      []ticketText
	changedFiles int
	additions    int
	deletions    int
	hash         string
	// fork: the head is in a fork, or gh did not say that it is not (ghPr.fromFork). Not part of the hash: it changes no
	// word of the text.
	fork bool
}

// delivery: deliveryNone when no ticket was read, deliveryPart when the pull request leaves a ticket it reads open (it
// delivers a part of it), deliveryCloses when it closes every ticket it reads.
func (s *sources) delivery() string {
	if len(s.tickets) == 0 {
		return deliveryNone
	}
	for _, t := range s.tickets {
		if !t.closes {
			return deliveryPart
		}
	}
	return deliveryCloses
}

// plainBody is a body as plain words that keep their lines: no comment, code, image, link target, address, mention or
// markup, and before any of those goes, no line that looks like a secret, no private key and no trailer that names a
// person (safeText), judged as the line came.
func plainBody(body string, maxLines int, maxRunes int) string {
	return milestones.CutRunes(strings.Join(milestones.PlainLines(safeText(body), maxLines), "\n"), maxRunes)
}

func plainTitle(title string, max int) string {
	return milestones.CutRunes(milestones.OneLine(milestones.WithoutPersonalData(safeLine(title))), max)
}

func plainLabels(labels []ghLabel) []string {
	var rtn []string
	for _, l := range labels {
		if name := plainTitle(l.Name, maxLabelRunes); name != "" {
			rtn = append(rtn, name)
		}
		if len(rtn) == maxLabels {
			break
		}
	}
	return rtn
}

// readSources reads the pull request, then its tickets: the ones the window names first, then those GitHub says the pull
// request closes (of this repository). Reading the pull request is the one call that must work.
func readSources(ctx context.Context, gh ghFunc, dir string, repo string, number int, hint []int) (*sources, error) {
	if gh == nil {
		return nil, errors.New("gh is not installed")
	}
	out, err := gh(ctx, dir, "pr", "view", strconv.Itoa(number), "--repo", repo, "--json", prFields)
	if err != nil {
		return nil, err
	}
	var pr ghPr
	if err := json.Unmarshal(out, &pr); err != nil {
		return nil, errors.New("gh pr view: unreadable answer")
	}
	if pr.Number != number || !validOid(strings.ToLower(pr.HeadRefOid)) {
		return nil, fmt.Errorf("gh pr view: did not answer pull request #%d", number)
	}
	src := &sources{
		head:         strings.ToLower(pr.HeadRefOid),
		headRef:      plainTitle(pr.HeadRefName, maxTitleRunes),
		baseRef:      plainTitle(pr.BaseRefName, maxTitleRunes),
		title:        plainTitle(pr.Title, maxTitleRunes),
		body:         plainBody(pr.Body, maxPrBodyLines, maxPrBodyRunes),
		state:        knownState(pr.State, "open", "closed", "merged"),
		draft:        pr.IsDraft,
		fork:         pr.fromFork(),
		commitsTotal: len(pr.Commits),
		changedFiles: max(0, pr.ChangedFiles),
		additions:    max(0, pr.Additions),
		deletions:    max(0, pr.Deletions),
	}
	src.commits = commitTexts(pr.Commits)
	closing := closingOf(repo, pr)
	numbers := ticketNumbers(number, hint, closing, branchTicket(dir, closing, pr))
	for _, n := range numbers {
		if t, ok := readTicket(ctx, gh, dir, repo, n, containsInt(closing, n)); ok {
			src.tickets = append(src.tickets, t)
		}
	}
	src.hash = hashOf(src)
	return src, nil
}

// closingOf lists the issues the pull request closes: GitHub's references, then the keywords of its raw body. GitHub fills
// closingIssuesReferences only for a pull request into the repository's default branch, so one into develop or a release
// line has none though its body says "Resolves #N" (#3079); the body is read here as it came, before it is cleaned or cut
// to a size, since a keyword can stand at its end.
func closingOf(repo string, pr ghPr) []int {
	refs := make([]int, 0, len(pr.Closing))
	for _, c := range pr.Closing {
		if c.Number > 0 && sameRepo(repo, c) {
			refs = append(refs, c.Number)
		}
	}
	return ticketref.ClosingIssues(refs, pr.Body, repo)
}

// branchTicket is ticketOfBranch for a branch of this repository: the name of a branch in a fork is anybody's, so a pull
// request from a fork never takes its ticket from it.
func branchTicket(dir string, closing []int, pr ghPr) int {
	if pr.fromFork() {
		return 0
	}
	return ticketOfBranch(dir, closing, pr.HeadRefName)
}

// ticketOfBranch is the ticket the pull request is for when nothing closes one: the one its head branch names, in the
// project's own naming ("Part of #N" pull requests, whose body closes nothing). 0 when closing names one, or the branch
// names none.
func ticketOfBranch(dir string, closing []int, headRef string) int {
	n, from := ticketref.OfPr(dir, closing, headRef)
	if from != ticketref.FromBranch {
		return 0
	}
	return n
}

// ticketNumbers are the tickets read, maxTickets at most and never the pull request itself: the ones the window names
// first, then the ones the pull request closes, and the branch's ticket only when there is no other.
func ticketNumbers(pr int, hint []int, closing []int, branchTicket int) []int {
	var rtn []int
	for _, n := range append(cleanTickets(hint), closing...) {
		if n > 0 && n != pr && !containsInt(rtn, n) {
			rtn = append(rtn, n)
		}
	}
	if len(rtn) == 0 && branchTicket > 0 && branchTicket != pr {
		rtn = append(rtn, branchTicket)
	}
	if len(rtn) > maxTickets {
		rtn = rtn[:maxTickets]
	}
	return rtn
}

func sameRepo(repo string, c ghClosing) bool {
	if c.Repository == nil || c.Repository.Name == "" {
		return true
	}
	return strings.EqualFold(c.Repository.Owner.Login+"/"+c.Repository.Name, repo)
}

func containsInt(list []int, n int) bool {
	for _, v := range list {
		if v == n {
			return true
		}
	}
	return false
}

func readTicket(ctx context.Context, gh ghFunc, dir string, repo string, number int, closes bool) (ticketText, bool) {
	out, err := gh(ctx, dir, "issue", "view", strconv.Itoa(number), "--repo", repo, "--json", issueFields)
	if err != nil {
		return ticketText{}, false
	}
	var issue ghIssue
	if err := json.Unmarshal(out, &issue); err != nil || issue.Number != number {
		return ticketText{}, false
	}
	return ticketText{
		number: number,
		title:  plainTitle(issue.Title, maxTitleRunes),
		body:   plainBody(issue.Body, maxTicketLines, maxTicketRunes),
		state:  knownState(issue.State, "open", "closed"),
		labels: plainLabels(issue.Labels),
		closes: closes,
	}, true
}

// commitTexts keeps the first commits' messages, each cut, the whole under maxCommitsAll runes.
func commitTexts(commits []ghCommit) []commitText {
	var rtn []commitText
	used := 0
	for _, c := range commits {
		if len(rtn) == maxCommits {
			break
		}
		t := commitText{
			headline: plainTitle(c.MessageHeadline, maxCommitHead),
			body:     plainBody(c.MessageBody, maxCommitLines, maxCommitRunes),
		}
		if t.headline == "" && t.body == "" {
			continue
		}
		size := len([]rune(t.headline)) + len([]rune(t.body))
		if used+size > maxCommitsRunes {
			break
		}
		used += size
		rtn = append(rtn, t)
	}
	return rtn
}

// hashOf is the key of the text besides the head and the language: what was read as words. A ticket's state or labels,
// the pull request's draft state or the numbers of its lines change nothing of it.
func hashOf(src *sources) string {
	h := sha256.New()
	write := func(parts ...string) {
		for _, p := range parts {
			h.Write([]byte(p))
			h.Write([]byte{0})
		}
	}
	write(src.title, src.body)
	for _, c := range src.commits {
		write(c.headline, c.body)
	}
	for _, t := range src.tickets {
		write(strconv.Itoa(t.number), t.title, t.body, strconv.FormatBool(t.closes))
	}
	return hex.EncodeToString(h.Sum(nil)[:16])
}

type ghFunc func(ctx context.Context, dir string, args ...string) ([]byte, error)

// A ticket's parts, as GitHub lists them: what the pull request's text may say is left of its ticket.
type partText struct {
	number int
	title  string
	state  string
}

type partsOf struct {
	ticket   int
	children []partText
	parent   *partText
	siblings []partText
	// total counts the children GitHub says it has, when there are more than were read.
	total int
}

type gqlType struct {
	Name string `json:"name"`
}

type gqlSub struct {
	Number    int      `json:"number"`
	Title     string   `json:"title"`
	State     string   `json:"state"`
	IssueType *gqlType `json:"issueType"`
}

// isEpic: an Epic is a grouper, not a ticket delivered in parts (FR-REV-037), so its other tickets are not what a pull
// request leaves undone.
func isEpic(t *gqlType) bool {
	return t != nil && ticketref.IsEpicType(t.Name)
}

type gqlSubs struct {
	TotalCount int      `json:"totalCount"`
	Nodes      []gqlSub `json:"nodes"`
}

type gqlIssue struct {
	Number    int      `json:"number"`
	IssueType *gqlType `json:"issueType"`
	SubIssues *gqlSubs `json:"subIssues"`
	Parent    *struct {
		gqlSub
		SubIssues *gqlSubs `json:"subIssues"`
	} `json:"parent"`
}

type gqlParts struct {
	Data struct {
		Repository map[string]*gqlIssue `json:"repository"`
	} `json:"data"`
}

func partList(subs *gqlSubs) []partText {
	if subs == nil {
		return nil
	}
	var rtn []partText
	for _, n := range subs.Nodes {
		if n.Number <= 0 {
			continue
		}
		rtn = append(rtn, partText{number: n.Number, title: plainTitle(n.Title, maxPartRunes), state: knownState(n.State, "open", "closed")})
		if len(rtn) == maxParts {
			break
		}
	}
	return rtn
}

// partsQuery asks, for each ticket, its type, its own sub-tickets and its parent's: integers only go into the query.
func partsQuery(numbers []int) string {
	var b strings.Builder
	b.WriteString("query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {")
	for _, n := range numbers {
		fmt.Fprintf(&b, " t%[1]d: issue(number: %[1]d) { number issueType { name } subIssues(first: %[2]d) { totalCount nodes { number title state } }"+
			" parent { number title state issueType { name } subIssues(first: %[2]d) { totalCount nodes { number title state } } } }", n, maxParts)
	}
	b.WriteString(" } }")
	return b.String()
}

// readParts reads the parts of the tickets the pull request delivers a part of, in one call: of a ticket it closes there
// is nothing left, so nothing is read. Whatever fails leaves no parts: they only sharpen what is left. A ticket that is an
// Epic, or the Epic a ticket is a part of, is a grouper: the tickets under it are not what is left of this one.
func readParts(ctx context.Context, gh ghFunc, dir string, repo string, tickets []ticketText) []partsOf {
	var numbers []int
	for _, t := range tickets {
		if !t.closes {
			numbers = append(numbers, t.number)
		}
	}
	if len(numbers) == 0 {
		return nil
	}
	owner, name, _ := strings.Cut(repo, "/")
	out, err := gh(ctx, dir, "api", "graphql", "-f", "query="+partsQuery(numbers), "-f", "owner="+owner, "-f", "name="+name)
	if err != nil {
		return nil
	}
	var answer gqlParts
	if err := json.Unmarshal(out, &answer); err != nil {
		return nil
	}
	var rtn []partsOf
	for _, t := range tickets {
		issue := answer.Data.Repository[fmt.Sprintf("t%d", t.number)]
		if issue == nil || isEpic(issue.IssueType) {
			continue
		}
		p := partsOf{ticket: t.number, children: partList(issue.SubIssues)}
		if issue.SubIssues != nil && issue.SubIssues.TotalCount > len(p.children) {
			p.total = issue.SubIssues.TotalCount
		}
		if issue.Parent != nil && issue.Parent.Number > 0 && !isEpic(issue.Parent.IssueType) {
			p.parent = &partText{number: issue.Parent.Number, title: plainTitle(issue.Parent.Title, maxPartRunes), state: knownState(issue.Parent.State, "open", "closed")}
			p.siblings = partList(issue.Parent.SubIssues)
		}
		if len(p.children) > 0 || p.parent != nil {
			rtn = append(rtn, p)
		}
	}
	return rtn
}

// classify tells why gh gave no answer, and whether asking again can help. A run past its limit is a timeout; a gh that
// is missing, signed out or does not know the pull request is one the developer can mend (they install it, sign in), so a
// click tries again; a diff too large is final, and no automatic run tries it again; the rest is the forge or the network.
func classify(ctx context.Context, err error) (string, bool) {
	if errors.Is(err, context.DeadlineExceeded) || ctx.Err() == context.DeadlineExceeded {
		return ReasonTimeout, true
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "answer too large") {
		return ReasonTooLarge, false
	}
	if strings.Contains(msg, "rate limit") {
		return ReasonNetwork, true
	}
	for _, word := range []string{
		"not installed", "executable file not found", "gh auth login", "not logged", "authentication", "http 401",
		"http 404", "could not resolve to a", "no git remotes", "none of the git remotes", "not a git repository",
		"did not answer pull request",
	} {
		if strings.Contains(msg, word) {
			// gh installed or signed in since: the click tries again.
			return ReasonNoForge, true
		}
	}
	return ReasonNetwork, true
}
