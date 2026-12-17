// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

// `molten release carry` (FR-REL-008, DS-REL-007): a fix of the frozen milestone is merged on the release line and
// carried to the trunk, and a ticket of that milestone merged on the trunk after the freeze is carried to the line, each
// by a pull request of its own that names its ticket and its source. A carry cherry-picks the change onto a branch cut
// from the target in a worktree of its own, never in the developer's checkout and never in the release worktree, pushes
// that branch (a plain push, never forced) and opens its pull request: it goes through the target's checks and the
// developer's merge. A carry is idempotent: a change the target holds already is reported and opens nothing, and run
// again for a ticket whose carry pull request is open, it updates that one.

const (
	CarryStateCarried  = "carried"
	CarryStateOpened   = "opened"
	CarryStateUpdated  = "updated"
	CarryStateUpToDate = "uptodate"
	CarryStatePushed   = "pushed"

	carryTreeName      = "carry-tree"
	carryNoHooksName   = "carry-no-hooks"
	carryLockName      = "carry.lock"
	maxCarryBranchTail = 6
)

var branchSafeRegex = regexp.MustCompile(`[^A-Za-z0-9._-]+`)
var prNumberInUrlRegex = regexp.MustCompile(`/pull/(\d+)`)

type CarryOptions struct {
	// The side to carry to, CarryToTrunk or CarryToLine, or the name of either branch; empty reads it from the source: a
	// pull request or a commit of the line goes to the trunk, one of the trunk goes to the line.
	To string
}

// CarryResult is what a carry did.
type CarryResult struct {
	State  string `json:"state"`
	Ticket int    `json:"ticket,omitempty"`
	From   string `json:"from"`
	To     string `json:"to"`
	// The carry branch, and its pull request when there is one.
	Branch string `json:"branch,omitempty"`
	Pr     int    `json:"pr,omitempty"`
	Url    string `json:"url,omitempty"`
	// How the target already held the change, or what the open pull request already had.
	Via string `json:"via,omitempty"`
}

// CarryConflict is a carry that conflicts: nothing was pushed and no pull request opened.
type CarryConflict struct {
	Ticket   int
	SourcePr int
	Source   string
	Title    string
	From, To string
	Branch   string
	Files    []string
	// What a hand-over needs to do the carry by hand: the commits to cherry-pick, oldest first, the mainline of a merge
	// commit (0 when none), the title of the carry pull request and the source line of its body (CarryBody).
	Commits    []string
	Mainline   int
	PrTitle    string
	SourceLine string
}

// CarryBody is the body of the carry pull request of a merged pull request that someone opens by hand, an agent that
// resolved a conflict: what `molten release carry` writes, with the marker that tells a later pass the pull request
// carries it.
func CarryBody(sourcePr int, ticket int, from string, to string, source string) string {
	body := carryBody{Ticket: ticket, From: from, To: to}
	body.add(source, []string{carryMarker(carryPrKey(sourcePr), ticket, from, to)})
	return body.render()
}

func (c carryChange) conflict(p *Project, files []string) *CarryConflict {
	conflict := &CarryConflict{Ticket: c.Ticket, SourcePr: c.SourcePr, Source: c.describe(), Title: c.Title, From: c.From, To: c.To,
		Branch: p.carryBranchName(c.Ticket, c.To, c.Commits[0].Sha), Files: files, Mainline: c.Mainline(), PrTitle: carryTitle(c), SourceLine: c.sourceLine()}
	for _, commit := range c.Commits {
		conflict.Commits = append(conflict.Commits, commit.Sha)
	}
	return conflict
}

func (c *CarryConflict) Error() string {
	files := strings.Join(c.Files, ", ")
	if len(c.Files) > maxListedCommits {
		files = strings.Join(c.Files[:maxListedCommits], ", ") + fmt.Sprintf(" and %d more", len(c.Files)-maxListedCommits)
	}
	return fmt.Sprintf("carrying %s from %s to %s conflicts in %s: nothing was pushed and no pull request was opened", c.Source, c.From, c.To, files)
}

// Carry carries a change between the release line and the trunk. ref is a merged pull request (123, #123, its URL), a
// commit of the line or of the trunk, or empty with --ticket N, which carries every commit of that ticket the target
// lacks (then To names the side).
func (e *Env) Carry(ctx context.Context, ref string, opts CarryOptions) (*CarryResult, error) {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return nil, err
	}
	unlock, err := e.lockNamed(ctx, p.Root, carryLockName, "a carry is already running")
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := e.fetch(ctx, p.Root); err != nil {
		return nil, fmt.Errorf("nothing was carried: %w", err)
	}
	line, err := e.OpenReleaseLine(ctx, p)
	if err != nil {
		return nil, err
	}
	if line == nil {
		return nil, fmt.Errorf("no release line is open: there is nothing to carry between %s and a line (molten release freeze <version> cuts one)", p.Trunk)
	}
	change, err := e.resolveCarry(ctx, p, line, strings.TrimSpace(ref), opts)
	if err != nil {
		return nil, err
	}
	return e.carryChange(ctx, p, change)
}

// carrySide reads the side a carry goes to from --to.
func (p *Project) carrySide(to string, line *ReleaseLine) (string, error) {
	switch strings.ToLower(strings.TrimSpace(to)) {
	case "":
		return "", nil
	case CarryToTrunk, strings.ToLower(p.Trunk):
		return CarryToTrunk, nil
	case CarryToLine, strings.ToLower(line.Name):
		return CarryToLine, nil
	}
	return "", fmt.Errorf("--to is %s or %s, not %q", p.Trunk, line.Name, to)
}

func (p *Project) carryBranchesOf(side string, line *ReleaseLine) (from string, to string) {
	if side == CarryToLine {
		return p.Trunk, line.Name
	}
	return line.Name, p.Trunk
}

func (e *Env) resolveCarry(ctx context.Context, p *Project, line *ReleaseLine, ref string, opts CarryOptions) (carryChange, error) {
	side, err := p.carrySide(opts.To, line)
	if err != nil {
		return carryChange{}, err
	}
	if ref == "" {
		ticket := e.givenTicket()
		if ticket <= 0 {
			return carryChange{}, fmt.Errorf("name what to carry: a merged pull request, a commit, or --ticket N with --to %s or %s", p.Trunk, line.Name)
		}
		if side == "" {
			return carryChange{}, fmt.Errorf("--ticket %d needs --to %s or --to %s: the ticket's commits could be on either", ticket, p.Trunk, line.Name)
		}
		from, to := p.carryBranchesOf(side, line)
		if side == CarryToLine {
			if err := e.checkTicketForLine(ctx, p, line, ticket); err != nil {
				return carryChange{}, err
			}
		}
		records, err := e.loadCarryRecords(ctx, p, to)
		if err != nil {
			return carryChange{}, err
		}
		ix, err := e.indexCarry(ctx, p.Root, "origin/"+from, "origin/"+to)
		if err != nil {
			return carryChange{}, err
		}
		return e.changesOfTicket(ctx, p, ticket, from, to, side, ix, records)
	}
	if number := prNumberOf(ref); number > 0 {
		return e.resolveCarryPr(ctx, p, line, number, side)
	}
	if !atCommitRegex.MatchString(ref) {
		return carryChange{}, fmt.Errorf("%q is neither a merged pull request (123, #123) nor a commit id (7 to 40 hexadecimal digits)", ref)
	}
	return e.resolveCarryCommit(ctx, p, line, ref, side)
}

// checkTicketForLine refuses to carry a ticket's commits to the release line unless the ticket is one the line is for: in
// the frozen version's milestone and closed, the tickets the report offers. A ticket of another version, or one still
// open, is work the frozen version must not take. Off GitHub the milestone cannot be read: the developer's word stands.
func (e *Env) checkTicketForLine(ctx context.Context, p *Project, line *ReleaseLine, ticket int) error {
	if !e.OnGithub(ctx, p.Root) {
		return nil
	}
	m, err := e.milestoneOf(ctx, p.Root, line.Version, true)
	if err != nil {
		return fmt.Errorf("could not read the milestone of %s: %w", line.Version, err)
	}
	if m == nil {
		return fmt.Errorf("milestone %s is closed or has no title of that version: no ticket is carried to %s", line.Version, line.Name)
	}
	issues, err := e.milestoneIssueStates(ctx, p, m)
	if err != nil {
		return fmt.Errorf("could not read the tickets of milestone %s: %w", m.Title, err)
	}
	for _, issue := range issues {
		if issue.Number != ticket {
			continue
		}
		if issue.open() {
			return fmt.Errorf("#%d is not closed: only a closed ticket of milestone %s is carried to %s", ticket, m.Title, line.Name)
		}
		return nil
	}
	return fmt.Errorf("#%d is not in milestone %s, the one %s was frozen for: only a closed ticket of it is carried to %s", ticket, m.Title, line.Name, line.Name)
}

func prNumberOf(ref string) int {
	if m := prRefRegex.FindStringSubmatch(ref); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	if m := prUrlRegex.FindStringSubmatch(ref); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	return 0
}

func (e *Env) resolveCarryPr(ctx context.Context, p *Project, line *ReleaseLine, number int, side string) (carryChange, error) {
	if !e.OnGithub(ctx, p.Root) {
		return carryChange{}, fmt.Errorf("origin is not on GitHub, so a pull request cannot be read: carry its commit instead (molten release carry <commit>)")
	}
	pr, err := e.readCarryPr(ctx, p, number)
	if err != nil {
		return carryChange{}, err
	}
	if !strings.EqualFold(pr.State, prStateMerged) {
		return carryChange{}, fmt.Errorf("pull request #%d is %s: only a merged pull request is carried", number, strings.ToLower(pr.State))
	}
	for _, mark := range readCarryMarks(pr.Body) {
		if mark.To == pr.BaseRefName {
			return carryChange{}, fmt.Errorf("pull request #%d is itself a carry into %s, of a change that came from %s: it is not carried back", number, pr.BaseRefName, mark.From)
		}
	}
	var natural string
	switch pr.BaseRefName {
	case line.Name:
		natural = CarryToTrunk
	case p.Trunk:
		natural = CarryToLine
	default:
		return carryChange{}, fmt.Errorf("pull request #%d was merged into %s, which is neither the release line %s nor %s: nothing to carry", number, pr.BaseRefName, line.Name, p.Trunk)
	}
	if side != "" && side != natural {
		return carryChange{}, fmt.Errorf("pull request #%d was merged into %s: it is carried to %s, not to %s", number, pr.BaseRefName, sideName(p, line, natural), sideName(p, line, side))
	}
	change, err := e.changeOfPr(ctx, p, *pr)
	if err != nil {
		return carryChange{}, err
	}
	change.From, change.To = p.carryBranchesOf(natural, line)
	change.ToKind = natural
	return change, nil
}

func sideName(p *Project, line *ReleaseLine, side string) string {
	if side == CarryToLine {
		return line.Name
	}
	return p.Trunk
}

func (e *Env) resolveCarryCommit(ctx context.Context, p *Project, line *ReleaseLine, ref string, side string) (carryChange, error) {
	sha := e.revParse(ctx, p.Root, ref)
	if sha == "" {
		return carryChange{}, fmt.Errorf("%s is not a commit this repository holds, even after fetching origin", ref)
	}
	onLine := e.isAncestor(ctx, p.Root, sha, "origin/"+line.Name)
	onTrunk := e.isAncestor(ctx, p.Root, sha, "origin/"+p.Trunk)
	var natural string
	switch {
	case onLine && !onTrunk:
		natural = CarryToTrunk
	case onTrunk && !onLine:
		natural = CarryToLine
	case onLine && onTrunk:
		return carryChange{}, fmt.Errorf("commit %s is on both %s and %s: there is nothing to carry", shortSha(sha), line.Name, p.Trunk)
	default:
		return carryChange{}, fmt.Errorf("commit %s is on neither %s nor %s: push it to one of them first", shortSha(sha), line.Name, p.Trunk)
	}
	if side != "" && side != natural {
		return carryChange{}, fmt.Errorf("commit %s is on %s: it is carried to %s, not to %s", shortSha(sha), sideName(p, line, sideOther(natural)), sideName(p, line, natural), sideName(p, line, side))
	}
	from, to := p.carryBranchesOf(natural, line)
	return e.changeOfCommit(ctx, p, sha, from, to, natural)
}

func sideOther(side string) string {
	if side == CarryToLine {
		return CarryToTrunk
	}
	return CarryToLine
}

// carryBranchName is the carry branch of a ticket: the project's fix naming with the ticket's number
// (fix/{N}-carry-to-develop). A change that names no ticket is carried on a branch named after its first commit.
func (p *Project) carryBranchName(ticket int, to string, firstCommit string) string {
	tail := "carry-to-" + branchSafeRegex.ReplaceAllString(to, "-")
	pattern := p.fixPattern()
	var name string
	if ticket > 0 {
		name = strings.NewReplacer("{N}", strconv.Itoa(ticket), "{description}", tail).Replace(pattern)
	} else {
		prefix, _, _ := strings.Cut(pattern, "{N}")
		name = prefix + "carry-" + shortSha(firstCommit) + "-to-" + branchSafeRegex.ReplaceAllString(to, "-")
	}
	if !rcBranchRegex.MatchString(name) || strings.Contains(name, "..") || strings.HasSuffix(name, ".lock") || strings.HasSuffix(name, "/") {
		name = strings.NewReplacer("{N}", strconv.Itoa(ticket), "{description}", tail).Replace("fix/{N}-{description}")
	}
	return name
}

// carryFixPatternDefault is the branch naming of a fix when the project declares none.
const carryFixPatternDefault = "fix/{N}-{description}"

func (p *Project) fixPattern() string {
	if pattern := strings.TrimSpace(ticketref.ReadBranchNaming(p.Root)["fix"]); strings.Contains(pattern, "{N}") {
		return pattern
	}
	return carryFixPatternDefault
}

// carryTitle is the title of a carry pull request: the ticket and "carry to <target>", then what is carried.
func carryTitle(c carryChange) string {
	what := strings.TrimSpace(conventionalPrefixRegex.ReplaceAllString(c.Title, ""))
	prefix := "fix: "
	if c.Ticket > 0 {
		prefix = fmt.Sprintf("fix(#%d): ", c.Ticket)
	}
	title := prefix + "carry to " + c.To
	if what != "" {
		title += ": " + what
	}
	if runes := []rune(title); len(runes) > defaultMaxHeader {
		title = strings.TrimSpace(string(runes[:defaultMaxHeader-1])) + "…"
	}
	return title
}

// carryChange does a carry once the change is known and the project's lock is held.
func (e *Env) carryChange(ctx context.Context, p *Project, c carryChange) (*CarryResult, error) {
	root := p.Root
	result := &CarryResult{Ticket: c.Ticket, From: c.From, To: c.To}
	records, err := e.loadCarryRecords(ctx, p, c.To)
	if err != nil {
		return nil, err
	}
	targetRef := "origin/" + c.To
	ix, err := e.indexCarry(ctx, root, "origin/"+c.From, targetRef)
	if err != nil {
		return nil, err
	}
	if how := e.changeCarried(ctx, ix, c, records); how != "" {
		e.printf("%s is already on %s (%s): nothing to carry.\n", c.describe(), c.To, how)
		result.State, result.Via = CarryStateCarried, how
		return result, nil
	}
	if rec, ok := openHolding(c, records); ok {
		e.printf("%s is already in the open carry pull request %s: nothing to add.\n", c.describe(), rec.Url)
		result.State, result.Branch, result.Pr, result.Url = CarryStateUpToDate, rec.Branch, rec.Number, rec.Url
		return result, nil
	}
	branch, open, err := e.carryBranchFor(ctx, p, c, records)
	if err != nil {
		return nil, err
	}
	result.Branch = branch
	start, resumed := targetRef, open != nil || e.remoteHeadOf(ctx, root, branch) != ""
	if resumed {
		start = "origin/" + branch
	}
	wt, err := e.carryTree(ctx, root, start)
	if err != nil {
		return nil, err
	}
	e.printf("Carrying %s from %s to %s on %s.\n", c.describe(), c.From, c.To, branch)
	picked, err := e.pickChange(ctx, p, wt, c, ix)
	if err != nil {
		return nil, err
	}
	if picked == 0 {
		// A branch a run left behind already holds the change: nothing is picked, and nothing is on the target either. What
		// is left is its pull request.
		if !resumed || e.isAncestor(ctx, root, e.revParse(ctx, wt, "HEAD"), targetRef) {
			e.printf("Every commit of %s is already on %s: nothing to carry.\n", c.describe(), c.To)
			result.State = CarryStateCarried
			return result, nil
		}
		e.printf("%s already holds %s: its pull request is next.\n", branch, c.describe())
		return e.carryPr(ctx, p, c, branch, open, records, result)
	}
	if _, err := e.gitNoHooks(ctx, wt, "push", "--quiet", "origin", "HEAD:refs/heads/"+branch); err != nil {
		return nil, fmt.Errorf("could not push %s (it is never forced; if it moved on origin, run the carry again): %w", branch, err)
	}
	e.printf("%s pushed with %d commit(s).\n", branch, picked)
	return e.carryPr(ctx, p, c, branch, open, records, result)
}

// openHolding is the open carry pull request that holds every source of the change.
func openHolding(c carryChange, records *carryRecords) (CarryRecord, bool) {
	var found CarryRecord
	keys := c.keys()
	if len(keys) == 0 {
		return found, false
	}
	for _, key := range keys {
		rec, ok := records.of(key)
		if !ok || rec.State != prStateOpen {
			return CarryRecord{}, false
		}
		found = rec
	}
	return found, true
}

// carryPr opens the carry pull request of a pushed branch, or adds the change to the one that is open.
func (e *Env) carryPr(ctx context.Context, p *Project, c carryChange, branch string, open *CarryRecord, records *carryRecords, result *CarryResult) (*CarryResult, error) {
	if !e.OnGithub(ctx, p.Root) {
		e.printf("origin is not on GitHub: open the pull request of %s into %s there (title: %s).\n", branch, c.To, carryTitle(c))
		result.State = CarryStatePushed
		return result, nil
	}
	body := carryBody{Ticket: c.Ticket, From: c.From, To: c.To}
	if open != nil {
		body = parseCarryBody(records.openBody[open.Number])
		body.Ticket, body.From, body.To = c.Ticket, c.From, c.To
	}
	marks := make([]string, 0, len(c.keys()))
	for _, key := range c.keys() {
		marks = append(marks, carryMarker(key, c.Ticket, c.From, c.To))
	}
	body.add(c.sourceLine(), marks)
	if open != nil {
		if _, err := e.gh(ctx, p.Root, "pr", "edit", strconv.Itoa(open.Number), "--body", body.render()); err != nil {
			return nil, fmt.Errorf("%s is pushed, but the pull request %s could not be updated: %w", branch, open.Url, err)
		}
		e.printf("The open pull request is updated: %s\n", open.Url)
		result.State, result.Pr, result.Url = CarryStateUpdated, open.Number, open.Url
		return result, nil
	}
	created, err := e.gh(ctx, p.Root, "pr", "create", "--base", c.To, "--head", branch, "--title", carryTitle(c), "--body", body.render())
	if err != nil {
		return nil, fmt.Errorf("%s is pushed, but its pull request could not be opened (run the carry again): %w", branch, err)
	}
	url := strings.TrimSpace(string(created))
	if m := prNumberInUrlRegex.FindStringSubmatch(url); m != nil {
		result.Pr, _ = strconv.Atoi(m[1])
	}
	e.printf("Pull request opened: %s\n", url)
	result.State, result.Url = CarryStateOpened, url
	return result, nil
}

// carryBranchFor is the branch a change is carried on: the one of the open carry pull request of its ticket, else a free
// name (fix/12-carry-to-develop, then -2, -3 when an earlier one is merged or taken). A branch on origin that no pull
// request ever had is one a run left behind before it could open it: this run goes on with it. One that had a pull request
// is not built upon again, whatever became of it: it was merged (a squash leaves it looking unmerged) or closed unmerged,
// and its commits are not this change's.
func (e *Env) carryBranchFor(ctx context.Context, p *Project, c carryChange, records *carryRecords) (string, *CarryRecord, error) {
	name := p.carryBranchName(c.Ticket, c.To, c.Commits[0].Sha)
	if rec, ok := records.openByBranch[name]; ok {
		return name, &rec, nil
	}
	for i := 1; i <= maxCarryBranchTail; i++ {
		candidate := name
		if i > 1 {
			candidate = name + "-" + strconv.Itoa(i)
		}
		if rec, ok := records.openByBranch[candidate]; ok {
			return candidate, &rec, nil
		}
		head := e.remoteHeadOf(ctx, p.Root, candidate)
		if head == "" {
			return candidate, nil, nil
		}
		if e.isAncestor(ctx, p.Root, head, "origin/"+c.To) {
			continue
		}
		if err := e.loadBranchPrs(ctx, p, candidate, records); err != nil {
			return "", nil, err
		}
		if rec, ok := records.openByBranch[candidate]; ok {
			return candidate, &rec, nil
		}
		if records.headState[candidate] == "" {
			return candidate, nil, nil
		}
	}
	return "", nil, fmt.Errorf("every carry branch of %s is taken (%s, -2 … -%d): delete the merged ones on origin", c.To, name, maxCarryBranchTail)
}

// remoteHeadOf is where a branch points on origin as the last fetch left it, "" when origin has none.
func (e *Env) remoteHeadOf(ctx context.Context, root string, branch string) string {
	return e.revParse(ctx, root, "refs/remotes/origin/"+branch)
}

// carryTree is the worktree a carry is made in: inside the repository's git folder, detached at start, reset on every
// run. Its commits run no hook of the project: a hook is the developer's gate, and a carry is MoltenTerm's.
func (e *Env) carryTree(ctx context.Context, root string, start string) (string, error) {
	common, err := e.commonDir(ctx, root)
	if err != nil {
		return "", err
	}
	wt := filepath.Join(common, lockDirName, carryTreeName)
	if err := os.MkdirAll(filepath.Join(common, lockDirName, carryNoHooksName), 0755); err != nil {
		return "", err
	}
	if _, err := os.Stat(filepath.Join(wt, ".git")); err != nil {
		e.git(ctx, root, "worktree", "prune")
		if _, err := e.gitNoHooks(ctx, root, "worktree", "add", "--quiet", "--detach", wt, start); err != nil {
			return "", fmt.Errorf("could not create the carry worktree %s: %w", wt, err)
		}
		return wt, nil
	}
	e.git(ctx, wt, "cherry-pick", "--abort")
	for _, args := range [][]string{{"reset", "--quiet", "--hard"}, {"clean", "-qfd"}, {"checkout", "--quiet", "--detach", start}} {
		if _, err := e.gitNoHooks(ctx, wt, args...); err != nil {
			return "", fmt.Errorf("could not reset the carry worktree %s: %w", wt, err)
		}
	}
	return wt, nil
}

// gitNoHooks runs git with the project's hooks off.
func (e *Env) gitNoHooks(ctx context.Context, dir string, args ...string) (string, error) {
	common, err := e.commonDir(ctx, dir)
	if err != nil {
		return "", err
	}
	hooks := filepath.Join(common, lockDirName, carryNoHooksName)
	return e.git(ctx, dir, append([]string{"-c", "core.hooksPath=" + hooks, "-c", "core.fsmonitor=false"}, args...)...)
}

// pickChange cherry-picks the commits of the change the start does not hold, each naming its original (-x). A conflict
// aborts the pick and says in which files.
func (e *Env) pickChange(ctx context.Context, p *Project, wt string, c carryChange, ix *carryIndex) (int, error) {
	picked := 0
	for _, commit := range c.Commits {
		if c.Mainline() == 0 && ix.commitCarried(commit) != "" {
			continue
		}
		args := []string{"cherry-pick", "-x"}
		if commit.Mainline > 0 {
			args = append(args, "-m", strconv.Itoa(commit.Mainline))
		}
		if _, err := e.gitNoHooks(ctx, wt, append(args, commit.Sha)...); err != nil {
			files, _ := e.gitLines(ctx, wt, "diff", "--name-only", "--diff-filter=U")
			if len(files) == 0 {
				// A pick that leaves nothing: the change is there already under another patch.
				if _, serr := e.gitNoHooks(ctx, wt, "cherry-pick", "--skip"); serr == nil {
					continue
				}
				e.git(ctx, wt, "cherry-pick", "--abort")
				return 0, fmt.Errorf("could not cherry-pick %s: %w", shortSha(commit.Sha), err)
			}
			e.git(ctx, wt, "cherry-pick", "--abort")
			e.git(ctx, wt, "reset", "--quiet", "--hard")
			return 0, c.conflict(p, files)
		}
		picked++
	}
	return picked, nil
}

// Mainline is 1 when the change holds a merge commit, which is not read commit by commit.
func (c carryChange) Mainline() int {
	for _, commit := range c.Commits {
		if commit.Mainline > 0 {
			return 1
		}
	}
	return 0
}
