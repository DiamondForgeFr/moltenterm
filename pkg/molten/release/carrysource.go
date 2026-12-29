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

	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

// What a carry carries (FR-REL-008): a change is the commits one source brought to one side, whether a merged pull
// request, a commit pushed straight to a branch, or the commits that name a ticket. Whether a target already holds it is
// answered by the patch (git cherry), by the commit a cherry-pick names, by the author date and subject a cherry-pick
// keeps, and by the carry pull request that merged: never by a commit id alone.

const (
	// Carry sides: to the trunk (develop) or to the release line.
	CarryToTrunk = "trunk"
	CarryToLine  = "line"
)

var cherryPickedRegex = regexp.MustCompile(`\(cherry picked from commit ([0-9a-f]{40}(?:[0-9a-f]{24})?)\)`)
var closingKeywordRegex = regexp.MustCompile(`(?i)\b(?:resolves|closes|fixes)\s+#(\d+)`)
var prRefRegex = regexp.MustCompile(`^(?:pr:|#)?(\d{1,7})$`)
var prUrlRegex = regexp.MustCompile(`/pull/(\d+)/?$`)
var conventionalPrefixRegex = regexp.MustCompile(`^\w+(\([^)]*\))?!?:\s*`)

type carryCommit struct {
	Sha     string
	Subject string
	// The author date, which a cherry-pick keeps.
	At string
	// 1 for a merge commit, whose change is what it brings to its first parent; 0 for any other.
	Mainline int
}

// carryChange is what one carry moves from one branch of the project to the other.
type carryChange struct {
	Ticket int
	// The source's title and the pull request it came by (0 for commits).
	Title     string
	SourcePr  int
	SourceUrl string
	// Oldest first.
	Commits []carryCommit
	// The branches the change lives on and goes to, and which side the target is (CarryToTrunk or CarryToLine).
	From, To string
	ToKind   string
}

// keys are the sources a carry pull request marks for this change.
func (c carryChange) keys() []string {
	if c.SourcePr > 0 {
		return []string{carryPrKey(c.SourcePr)}
	}
	keys := make([]string, 0, len(c.Commits))
	for _, commit := range c.Commits {
		keys = append(keys, carryCommitKey(commit.Sha))
	}
	return keys
}

// describe says what is carried, for the log.
func (c carryChange) describe() string {
	switch {
	case c.SourcePr > 0:
		return fmt.Sprintf("#%d (%s)", c.SourcePr, c.Title)
	case len(c.Commits) == 1:
		return fmt.Sprintf("commit %s (%s)", shortSha(c.Commits[0].Sha), c.Commits[0].Subject)
	}
	return fmt.Sprintf("%d commits of #%d", len(c.Commits), c.Ticket)
}

func shortSha(sha string) string {
	return sha[:min(7, len(sha))]
}

// sourceLine is the line of the pull request's body that names the source.
func (c carryChange) sourceLine() string {
	switch {
	case c.SourcePr > 0 && c.SourceUrl != "":
		return fmt.Sprintf("#%d %s (%s)", c.SourcePr, c.Title, c.SourceUrl)
	case c.SourcePr > 0:
		return fmt.Sprintf("#%d %s", c.SourcePr, c.Title)
	}
	names := make([]string, 0, len(c.Commits))
	for _, commit := range c.Commits {
		names = append(names, fmt.Sprintf("%s %s", shortSha(commit.Sha), commit.Subject))
	}
	return strings.Join(names, "; ")
}

// carryPr is a pull request as `gh pr view` and `gh pr list` read it.
type carryPr struct {
	Number      int    `json:"number"`
	Title       string `json:"title"`
	Body        string `json:"body"`
	State       string `json:"state"`
	BaseRefName string `json:"baseRefName"`
	HeadRefName string `json:"headRefName"`
	Url         string `json:"url"`
	MergedAt    string `json:"mergedAt"`
	MergeCommit *struct {
		Oid string `json:"oid"`
	} `json:"mergeCommit"`
	Commits []struct {
		Oid             string `json:"oid"`
		MessageHeadline string `json:"messageHeadline"`
	} `json:"commits"`
	ClosingIssuesReferences []struct {
		Number int `json:"number"`
	} `json:"closingIssuesReferences"`
}

const carryPrFields = "number,title,body,state,baseRefName,headRefName,url,mergedAt,mergeCommit,commits,closingIssuesReferences"

func (e *Env) readCarryPr(ctx context.Context, p *Project, number int) (*carryPr, error) {
	out, err := e.gh(ctx, p.Root, "pr", "view", strconv.Itoa(number), "--json", carryPrFields)
	if err != nil {
		return nil, fmt.Errorf("could not read pull request #%d (is gh installed and signed in?): %w", number, err)
	}
	var pr carryPr
	if err := json.Unmarshal(out, &pr); err != nil || pr.Number != number {
		return nil, fmt.Errorf("gh pr view %d: unreadable answer", number)
	}
	return &pr, nil
}

// ticketOfPr is the ticket a pull request is for: an issue it closes, its branch read with the project's naming, its
// title's scope or a closing keyword of its body.
func (p *Project) ticketOfPr(pr carryPr) int {
	closing := make([]int, 0, len(pr.ClosingIssuesReferences))
	for _, c := range pr.ClosingIssuesReferences {
		closing = append(closing, c.Number)
	}
	if n, _ := ticketref.OfPr(p.Root, closing, pr.HeadRefName); n > 0 {
		return n
	}
	if refs := commitTickets(pr.Title); len(refs) > 0 {
		return refs[0]
	}
	if m := closingKeywordRegex.FindStringSubmatch(pr.Body); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	return 0
}

// commitFacts reads a commit's author date and subject, and whether it is a merge.
func (e *Env) commitFacts(ctx context.Context, root string, sha string) (carryCommit, int, error) {
	out, err := e.git(ctx, root, "log", "-n", "1", "--format=%H%x1f%at%x1f%s%x1f%P", sha)
	if err != nil || out == "" {
		return carryCommit{}, 0, fmt.Errorf("commit %s is not in this repository, even after fetching origin", shortSha(sha))
	}
	fields := strings.SplitN(out, "\x1f", 4)
	if len(fields) < 4 {
		return carryCommit{}, 0, fmt.Errorf("commit %s: unreadable", shortSha(sha))
	}
	parents := len(strings.Fields(fields[3]))
	commit := carryCommit{Sha: fields[0], At: fields[1], Subject: fields[2]}
	if parents > 1 {
		commit.Mainline = 1
	}
	return commit, parents, nil
}

// changeOfPr is the change a merged pull request brought to its base: its merge commit (a merge commit's, or a squash's),
// or the commits a rebase merge wrote, which are the last ones of the base with the pull request's headlines.
func (e *Env) changeOfPr(ctx context.Context, p *Project, pr carryPr) (carryChange, error) {
	if pr.MergeCommit == nil || pr.MergeCommit.Oid == "" {
		return carryChange{}, fmt.Errorf("pull request #%d is not merged: only a merged pull request is carried", pr.Number)
	}
	return e.changeOfPrAt(ctx, p, pr, pr.MergeCommit.Oid)
}

// changeOfPrAt is the change of a merged pull request whose last commit on its base is m. That is the merge commit GitHub
// names, unless the base was rewritten since (#2962): then it is the commit that took its place, which the report finds by
// what the commit says.
func (e *Env) changeOfPrAt(ctx context.Context, p *Project, pr carryPr, m string) (carryChange, error) {
	root := p.Root
	base := "origin/" + pr.BaseRefName
	if e.revParse(ctx, root, m) == "" {
		return carryChange{}, fmt.Errorf("the merge commit %s of #%d is not in this repository, even after fetching origin: carry its commit by hand (molten release carry <commit>)", shortSha(m), pr.Number)
	}
	if !e.isAncestor(ctx, root, m, base) {
		return carryChange{}, fmt.Errorf("the merge commit %s of #%d is no longer on %s (the branch was rewritten?): carry its commit by hand (molten release carry <commit>)", shortSha(m), pr.Number, base)
	}
	head, parents, err := e.commitFacts(ctx, root, m)
	if err != nil {
		return carryChange{}, err
	}
	change := carryChange{Ticket: p.ticketOfPr(pr), Title: pr.Title, SourcePr: pr.Number, SourceUrl: pr.Url, From: pr.BaseRefName}
	if parents > 1 || len(pr.Commits) <= 1 {
		change.Commits = []carryCommit{head}
		return change, nil
	}
	rebased, err := e.rebasedCommits(ctx, root, m, len(pr.Commits), pr)
	if err != nil {
		return carryChange{}, err
	}
	if rebased != nil {
		change.Commits = rebased
		return change, nil
	}
	change.Commits = []carryCommit{head}
	return change, nil
}

// rebasedCommits are the commits a rebase merge of n commits wrote ending at m, when the base's last n commits carry the
// pull request's headlines in order; nil when they do not (a squash merge wrote one commit).
func (e *Env) rebasedCommits(ctx context.Context, root string, m string, n int, pr carryPr) ([]carryCommit, error) {
	out, err := e.git(ctx, root, "log", "--first-parent", "-n", strconv.Itoa(n), "--format=%H%x1f%at%x1f%s%x1f%P", m)
	if err != nil {
		return nil, err
	}
	lines := strings.Split(out, "\n")
	if len(lines) != n {
		return nil, nil
	}
	commits := make([]carryCommit, 0, n)
	for i := n - 1; i >= 0; i-- {
		fields := strings.SplitN(lines[i], "\x1f", 4)
		if len(fields) < 4 || len(strings.Fields(fields[3])) != 1 {
			return nil, nil
		}
		if strings.TrimSpace(fields[2]) != strings.TrimSpace(pr.Commits[n-1-i].MessageHeadline) {
			return nil, nil
		}
		commits = append(commits, carryCommit{Sha: fields[0], At: fields[1], Subject: fields[2]})
	}
	return commits, nil
}

// changeOfCommit is the change of one commit pushed to a branch: a merge commit brings what it adds to its first parent.
func (e *Env) changeOfCommit(ctx context.Context, p *Project, sha string, from string, to string, toKind string) (carryChange, error) {
	commit, _, err := e.commitFacts(ctx, p.Root, sha)
	if err != nil {
		return carryChange{}, err
	}
	change := carryChange{Commits: []carryCommit{commit}, Title: commit.Subject, From: from, To: to, ToKind: toKind}
	if n := e.givenTicket(); n > 0 {
		change.Ticket = n
	} else if refs := commitTickets(commit.Subject); len(refs) > 0 {
		change.Ticket = refs[0]
	}
	return change, nil
}

// changesOfTicket are the commits of a ticket that the source has and the target has no equivalent of, oldest first:
// what "Carry to the line" moves for a ticket of the frozen milestone merged on the trunk.
func (e *Env) changesOfTicket(ctx context.Context, p *Project, ticket int, from string, to string, toKind string, ix *carryIndex, records *carryRecords) (carryChange, error) {
	change := carryChange{Ticket: ticket, From: from, To: to, ToKind: toKind}
	for _, commit := range ix.lackingList {
		if !slices.Contains(commitTickets(commit.Subject), ticket) || ix.commitCarried(commit) != "" {
			continue
		}
		if rec, ok := records.of(carryCommitKey(commit.Sha)); ok && rec.State == prStateMerged {
			continue
		}
		change.Commits = append(change.Commits, commit)
	}
	if len(change.Commits) == 0 {
		return carryChange{}, fmt.Errorf("no commit of #%d on %s lacks an equivalent on %s: nothing to carry", ticket, from, to)
	}
	change.Title = fmt.Sprintf("%d commit(s) of #%d", len(change.Commits), ticket)
	if len(change.Commits) == 1 {
		change.Title = change.Commits[0].Subject
	}
	return change, nil
}

// carryIndex is what one side holds of the other's changes, read once for a whole report: the source commits with no
// equivalent patch, the commits the target names as cherry-picked, and the author dates and subjects it holds.
type carryIndex struct {
	root      string
	targetRef string
	fork      string
	// The source's commits since the fork, and those among them with no equivalent patch on the target.
	sourceOnly map[string]bool
	lacking    map[string]bool
	// The lacking ones that are fixes (the release's own commits aside), oldest first, with what the target names or
	// keeps of them left to commitCarried.
	lackingList []carryCommit
	picked      map[string]bool
	authored    map[string]bool
	// The source's own commits that are cherry-picks of a commit the target holds: what came from the target is never
	// the source's to carry back.
	fromTarget map[string]bool
}

func (e *Env) indexCarry(ctx context.Context, root string, sourceRef string, targetRef string) (*carryIndex, error) {
	fork, err := e.git(ctx, root, "merge-base", sourceRef, targetRef)
	if err != nil || fork == "" {
		return nil, fmt.Errorf("%s and %s share no history", sourceRef, targetRef)
	}
	ix := &carryIndex{root: root, targetRef: targetRef, fork: fork, sourceOnly: map[string]bool{}, lacking: map[string]bool{}, picked: map[string]bool{}, authored: map[string]bool{}, fromTarget: map[string]bool{}}
	all, err := e.git(ctx, root, "log", "--no-merges", "--right-only", "-n", strconv.Itoa(maxShippedCommits), "--format=%H%x1f%b%x1e", targetRef+"..."+sourceRef)
	if err != nil {
		return nil, err
	}
	for _, record := range strings.Split(all, "\x1e") {
		fields := strings.SplitN(strings.TrimLeft(record, "\n"), "\x1f", 2)
		if len(fields) < 2 || fields[0] == "" {
			continue
		}
		ix.sourceOnly[fields[0]] = true
		for _, m := range cherryPickedRegex.FindAllStringSubmatch(fields[1], -1) {
			if e.isAncestor(ctx, root, m[1], targetRef) {
				ix.fromTarget[fields[0]] = true
				break
			}
		}
	}
	lacking, err := e.git(ctx, root, "log", "--no-merges", "--topo-order", "--reverse", "--right-only", "--cherry-pick", "-n", strconv.Itoa(maxShippedCommits),
		"--format=%H%x1f%at%x1f%s%x1f%b%x1e", targetRef+"..."+sourceRef)
	if err != nil {
		return nil, err
	}
	for _, record := range strings.Split(lacking, "\x1e") {
		fields := strings.SplitN(strings.TrimLeft(record, "\n"), "\x1f", 4)
		if len(fields) < 4 {
			continue
		}
		ix.lacking[fields[0]] = true
		// The release's own commits (the version bump, the notes) are not fixes: the release flow brings them back.
		if ReleaseTagOf(fields[2], fields[3]) != "" {
			continue
		}
		ix.lackingList = append(ix.lackingList, carryCommit{Sha: fields[0], At: fields[1], Subject: fields[2]})
	}
	out, err := e.git(ctx, root, "log", "--no-merges", "-n", strconv.Itoa(maxShippedCommits), "--format=%x1e%at%x1f%s%x1f%b", fork+".."+targetRef)
	if err != nil {
		return nil, err
	}
	for _, record := range strings.Split(out, "\x1e") {
		fields := strings.SplitN(strings.TrimLeft(record, "\n"), "\x1f", 3)
		if len(fields) < 3 {
			continue
		}
		ix.authored[fields[0]+"\x1f"+fields[1]] = true
		for _, m := range cherryPickedRegex.FindAllStringSubmatch(fields[2], -1) {
			ix.picked[m[1]] = true
		}
	}
	return ix, nil
}

// commitCarried says how the target holds one commit of the source, "" when it does not.
func (ix *carryIndex) commitCarried(c carryCommit) string {
	switch {
	case ix.picked[c.Sha]:
		return "cherry-picked from " + shortSha(c.Sha)
	case ix.fromTarget[c.Sha]:
		return "a cherry-pick of a commit of " + strings.TrimPrefix(ix.targetRef, "origin/")
	case c.Mainline == 0 && ix.sourceOnly[c.Sha] && !ix.lacking[c.Sha]:
		return "an equivalent patch"
	case c.Mainline == 0 && c.At != "" && ix.authored[c.At+"\x1f"+c.Subject]:
		return "the same author date and subject"
	}
	return ""
}

// changeCarriedBy says how the target holds the whole change: every commit of it, the net patch of it, or the carry pull
// request that merged. "" when it does not.
func (e *Env) changeCarried(ctx context.Context, ix *carryIndex, c carryChange, records *carryRecords) string {
	if how := carriedByPr(c, records); how != "" {
		return how
	}
	if e.allOnTarget(ctx, ix, c) {
		return "the commits are on " + strings.TrimPrefix(ix.targetRef, "origin/")
	}
	hows := make([]string, 0, len(c.Commits))
	for _, commit := range c.Commits {
		how := ix.commitCarried(commit)
		if how == "" {
			break
		}
		hows = append(hows, how)
	}
	if len(hows) == len(c.Commits) && len(hows) > 0 {
		return hows[0]
	}
	if net, parent := e.netCommit(ctx, ix.root, c); net != "" && e.patchOnTarget(ctx, ix.root, ix.targetRef, net, parent) {
		return "an equivalent patch"
	}
	return ""
}

// allOnTarget tells whether every commit of the change is an ancestor of the target (a line merged back, or a commit both
// branches had before the freeze).
func (e *Env) allOnTarget(ctx context.Context, ix *carryIndex, c carryChange) bool {
	if len(c.Commits) == 0 {
		return false
	}
	for _, commit := range c.Commits {
		if !e.isAncestor(ctx, ix.root, commit.Sha, ix.targetRef) {
			return false
		}
	}
	return true
}

// carriedByPr is "carry pull request #N" when every source of the change is merged by one.
func carriedByPr(c carryChange, records *carryRecords) string {
	keys := c.keys()
	if len(keys) == 0 {
		return ""
	}
	first := 0
	for _, key := range keys {
		rec, ok := records.of(key)
		if !ok || rec.State != prStateMerged {
			return ""
		}
		if first == 0 {
			first = rec.Number
		}
	}
	return fmt.Sprintf("carry pull request #%d", first)
}

// netCommit is a commit whose diff is the whole change, and its parent: the change's only commit, or a commit written
// for the occasion that holds the tree the change leaves on the parent it started from. Only an object is written, no
// branch moves.
func (e *Env) netCommit(ctx context.Context, root string, c carryChange) (string, string) {
	if len(c.Commits) == 0 {
		return "", ""
	}
	first, last := c.Commits[0], c.Commits[len(c.Commits)-1]
	if len(c.Commits) == 1 && first.Mainline == 0 {
		return first.Sha, first.Sha + "^"
	}
	parent := first.Sha + "^"
	if first.Mainline > 0 {
		parent = first.Sha + "^1"
	}
	tree, err := e.git(ctx, root, "rev-parse", "--verify", "--quiet", last.Sha+"^{tree}")
	if err != nil || tree == "" {
		return "", ""
	}
	sha, err := e.git(ctx, root, "-c", "user.name=MoltenTerm", "-c", "user.email=molten@localhost", "commit-tree", tree, "-p", parent, "-m", "net change")
	if err != nil || sha == "" {
		return "", ""
	}
	return sha, parent
}

// patchOnTarget tells whether the target holds a commit with the same patch as head (git cherry's "-").
func (e *Env) patchOnTarget(ctx context.Context, root string, targetRef string, head string, limit string) bool {
	lines, err := e.gitLines(ctx, root, "cherry", targetRef, head, limit)
	if err != nil || len(lines) == 0 {
		return false
	}
	for _, line := range lines {
		if !strings.HasPrefix(line, "-") {
			return false
		}
	}
	return true
}
