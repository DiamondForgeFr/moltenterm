// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package release

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// SyncBack carries a release commit back to the trunk by pull request: without it the trunk keeps the previous
// version, and the next promotion is refused (the release branch would hold a change the trunk does not). The commit
// is cherry-picked rather than merged, so the pull request can be merged by any method the trunk accepts. Nothing is
// done only when the tagged commit is part of the trunk's history (#2504): a trunk that holds the release's change
// but not the tag (a same-tree commit, a squashed or rebased synchronization) diverges from the release branch, and a
// workflow guard waiting for the release's merge commit on the trunk never passes. A cherry-pick would be empty
// there, so the history is brought back instead, by the pull request of the release branch into the trunk.
func (e *Env) SyncBack(ctx context.Context, tag string) error {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return err
	}
	v, _, err := p.releaseOf(tag)
	if err != nil {
		return err
	}
	unlock, err := e.lock(ctx, p.Root)
	if err != nil {
		return err
	}
	defer unlock()
	if err := e.fetch(ctx, p.Root); err != nil {
		return err
	}
	pushed, err := e.tagOnOrigin(ctx, p.Root, tag)
	if err != nil {
		return err
	}
	if !pushed {
		return fmt.Errorf("%s is not on origin: finalize it first", tag)
	}
	trunkRef := "origin/" + p.Trunk
	if e.revParse(ctx, p.Root, trunkRef) == "" {
		return fmt.Errorf("origin has no %s branch", p.Trunk)
	}
	// A version with a release line (FR-REL-007) comes back whole: the line's own history, by a merge commit, never a
	// cherry-pick of one commit of it. Its pull request is opened and left for the developer to merge, like every other
	// sync-back; `sync-back --merge` merges it.
	line, err := e.liveLine(ctx, p, v)
	if err != nil {
		return err
	}
	if line != nil {
		if v.IsRc() && e.tagOnLine(ctx, p, tag, line) {
			e.printf("%s was cut on %s and never left it: nothing to carry back to %s.\n", tag, line.Name, p.Trunk)
			return e.ticketShipped(ctx, p, tag, true, v.Base().String())
		}
		if !v.IsRc() {
			return e.bringLineBack(ctx, p, v, tag, false)
		}
	}
	if e.isAncestor(ctx, p.Root, e.revParse(ctx, p.Root, "refs/tags/"+tag), trunkRef) {
		e.printf("%s already holds %s: nothing to carry back.\n", p.Trunk, tag)
		return e.ticketShipped(ctx, p, tag, v.IsRc(), v.Base().String())
	}
	// A tag on a pull request's merge commit (#1046) carries the release commit it merged, not the merge itself.
	commit := e.releaseCommitOfTag(ctx, p.Root, tag)
	cherry, err := e.gitLines(ctx, p.Root, "cherry", trunkRef, commit, commit+"^")
	if err != nil {
		return err
	}
	missing := false
	for _, line := range cherry {
		if strings.HasPrefix(line, "+") {
			missing = true
		}
	}
	if !missing {
		return e.syncBackHistory(ctx, p, v.Base().String(), tag)
	}
	wt, err := e.ReleaseWorktree(ctx, p.Root)
	if err != nil {
		return err
	}
	if err := e.resetWorktree(ctx, p.Root, wt, trunkRef); err != nil {
		return err
	}
	branch := SyncBackBranchPrefix + tag
	e.printf("Carrying %s back to %s on %s.\n", tag, p.Trunk, branch)
	if _, err := e.git(ctx, wt, "checkout", "--quiet", "-B", branch, trunkRef); err != nil {
		return err
	}
	if _, err := e.git(ctx, wt, "cherry-pick", commit); err != nil {
		e.git(ctx, wt, "cherry-pick", "--abort")
		e.git(ctx, wt, "checkout", "--quiet", "--detach", trunkRef)
		return fmt.Errorf("the release commit of %s conflicts with %s: carry it back by hand (git cherry-pick %s)", tag, p.Trunk, tag)
	}
	if _, err := e.git(ctx, wt, "push", "--quiet", "--force-with-lease", "origin", branch+":refs/heads/"+branch); err != nil {
		return fmt.Errorf("could not push %s: %w", branch, err)
	}
	// The worktree lets go of the branch, so that a later checkout of it elsewhere is not refused.
	e.git(ctx, wt, "checkout", "--quiet", "--detach")
	if !e.OnGithub(ctx, p.Root) {
		e.printf("%s pushed. origin is not on GitHub: merge it into %s there with a merge commit (never squash or rebase).\n", branch, p.Trunk)
		return nil
	}
	out, err := e.gh(ctx, p.Root, "pr", "list", "--head", branch, "--base", p.Trunk, "--state", "open", "--json", "url")
	if err != nil {
		return err
	}
	var open []struct {
		Url string `json:"url"`
	}
	json.Unmarshal(out, &open)
	if len(open) > 0 {
		e.printf("The pull request is already open, updated: %s\n", open[0].Url)
		return nil
	}
	title := fmt.Sprintf("chore(release): carry %s back to %s", tag, p.Trunk)
	body := fmt.Sprintf("Carries the release commit of %s back to %s: the version files and the release notes. Without it the next promotion of %s is refused. Merge it with a merge commit, never squash or rebase.\n\nOpened by `molten release sync-back`.", tag, p.Trunk, p.Trunk)
	created, err := e.gh(ctx, p.Root, "pr", "create", "--base", p.Trunk, "--head", branch, "--title", title, "--body", body)
	if err != nil {
		return fmt.Errorf("%s is pushed, but the pull request could not be opened: %w", branch, err)
	}
	e.printf("Pull request opened: %s\nMerge it into %s with a merge commit, never squash or rebase.\n", strings.TrimSpace(string(created)), p.Trunk)
	return nil
}

// syncBackHistory brings back a release whose change the trunk already holds without its history (#2504): the
// pull request of the release branch itself into the trunk, as SyncBackMerge opens it, left for the developer to merge
// with a merge commit (sync-back --merge merges it). When that pull request cannot carry exactly the release, it stops
// and says how to merge by hand.
func (e *Env) syncBackHistory(ctx context.Context, p *Project, base string, tag string) error {
	byHand := fmt.Sprintf("merge %s into %s with a merge commit, never squash or rebase", p.Release, p.Trunk)
	if e.revParse(ctx, p.Root, "origin/"+p.Release) == "" {
		return fmt.Errorf("%s holds the change of %s but not its history, and %w; %s", p.Trunk, tag, p.releaseBranchMissing(), byHand)
	}
	e.printf("%s holds the change of %s but not its history: a cherry-pick would be empty, %s must be merged into %s.\n", p.Trunk, tag, p.Release, p.Trunk)
	pr, err := e.openReleaseIntoTrunk(ctx, p, base, tag)
	if err != nil {
		return err
	}
	if pr == nil {
		return nil
	}
	if pr.HeadRefOid != "" && pr.HeadRefOid != e.revParse(ctx, p.Root, "refs/tags/"+tag) {
		return fmt.Errorf("the pull request %s does not point at %s: %s once it does", pr.Url, tag, byHand)
	}
	e.printf("Merge %s into %s with a merge commit, never squash or rebase (molten release sync-back %s --merge does it once its checks are green).\n", pr.Url, p.Trunk, tag)
	return nil
}

// openReleaseIntoTrunk finds or opens the pull request of the release branch into the trunk, after checking that the
// release branch is still at the tag. It returns nil, and says what to do, when origin is not on GitHub.
func (e *Env) openReleaseIntoTrunk(ctx context.Context, p *Project, base string, tag string) (*releasePr, error) {
	tagged := e.revParse(ctx, p.Root, "refs/tags/"+tag)
	if head := e.revParse(ctx, p.Root, "origin/"+p.Release); head != tagged {
		return nil, fmt.Errorf("%s moved past %s (it is at %s): its pull request into %s would carry more than the release; bring it back by hand with a merge commit, never squash or rebase", p.Release, tag, head[:min(7, len(head))], p.Trunk)
	}
	if !e.OnGithub(ctx, p.Root) {
		e.printf("origin is not on GitHub: merge %s into %s there with a merge commit (never squash or rebase).\n", p.Release, p.Trunk)
		return nil, nil
	}
	pr, err := e.findPr(ctx, p, p.Release, p.Trunk, tag, "open")
	if err != nil || pr != nil {
		return pr, err
	}
	title := fmt.Sprintf("chore(release): bring %s back to %s", tag, p.Trunk)
	if ticket, err := e.releaseTicket(ctx, p, base); err == nil && ticket > 0 {
		title = p.Convention.header(ticket, "bring "+tag+" back to "+p.Trunk)
	}
	// No closing keyword: the merge is the release's synchronization, never what closes its ticket.
	body := fmt.Sprintf("Brings %s back to %s: the release commit and the history of %s. Merged with a merge commit (`molten release sync-back --merge`), never squashed or rebased: %s must become part of %s's history, or the branches diverge again.", tag, p.Trunk, p.Release, p.Release, p.Trunk)
	if _, err := e.gh(ctx, p.Root, "pr", "create", "--base", p.Trunk, "--head", p.Release, "--title", title, "--body", body); err != nil {
		return nil, fmt.Errorf("the pull request of %s into %s could not be opened: %w", p.Release, p.Trunk, err)
	}
	if pr, err = e.findPr(ctx, p, p.Release, p.Trunk, tag, "open"); err != nil || pr == nil {
		return nil, fmt.Errorf("the pull request of %s into %s was opened but cannot be read back: merge it there with a merge commit, never squash or rebase", p.Release, p.Trunk)
	}
	e.printf("Pull request opened: %s\n", pr.Url)
	return pr, nil
}

// SyncBackMerge brings the release back to the trunk by a pull request of the release branch itself (head the release
// branch, base the trunk), merged with a merge commit once its required checks are green (#1046): the merge's second
// parent is then the release's own merge commit, and the release branch becomes part of the trunk's history. Squashed
// or rebased, the release would land on the trunk as a copy and the branches would diverge again. No intermediate
// branch: a workflow guard (SaaSFoundryAI's Done check) recognizes the synchronization by its head and that parent.
// When the release branch moved past the tag, or the trunk's strict checks want a head the release branch's rules do
// not let anyone update, it stops and says so. The developer confirmed the step; nothing is done when the trunk
// already holds the tag.
func (e *Env) SyncBackMerge(ctx context.Context, tag string) error {
	p, err := e.LoadProject(ctx)
	if err != nil {
		return err
	}
	v, _, err := p.releaseOf(tag)
	if err != nil {
		return err
	}
	unlock, err := e.lock(ctx, p.Root)
	if err != nil {
		return err
	}
	defer unlock()
	return e.bringLineBack(ctx, p, v, tag, true)
}

// bringLineBack is the merge of the release branch at the tag into the trunk (see SyncBackMerge), with what a release
// line adds (FR-REL-007): a candidate cut on the line has nothing to bring back; a merge that would conflict stops
// before any pull request is opened, naming the files; and once the public release is in the trunk's history the line
// is closed (closeLine), the release ticket Done. merge is the developer's consent to merge the pull request, which only
// `sync-back --merge` gives: without it the pull request is opened and left, and the step run again once it is merged
// closes the line. It holds the release lock.
func (e *Env) bringLineBack(ctx context.Context, p *Project, v versions.Version, tag string, merge bool) error {
	if err := e.fetch(ctx, p.Root); err != nil {
		return err
	}
	pushed, err := e.tagOnOrigin(ctx, p.Root, tag)
	if err != nil {
		return err
	}
	if !pushed {
		return fmt.Errorf("%s is not on origin: tag it first", tag)
	}
	trunkRef, releaseRef := "origin/"+p.Trunk, "origin/"+p.Release
	if e.revParse(ctx, p.Root, trunkRef) == "" {
		return fmt.Errorf("origin has no %s branch", p.Trunk)
	}
	if e.revParse(ctx, p.Root, releaseRef) == "" {
		return p.releaseBranchMissing()
	}
	tagged := e.revParse(ctx, p.Root, "refs/tags/"+tag)
	line, err := e.liveLine(ctx, p, v)
	if err != nil {
		return err
	}
	if line != nil && v.IsRc() && e.tagOnLine(ctx, p, tag, line) {
		e.printf("%s was cut on %s and never left it: nothing to bring back to %s.\n", tag, line.Name, p.Trunk)
		return e.ticketShipped(ctx, p, tag, true, v.Base().String())
	}
	if e.isAncestor(ctx, p.Root, tagged, trunkRef) {
		e.printf("%s already holds %s: nothing to bring back.\n", p.Trunk, tag)
		if err := e.closeLine(ctx, p, v); err != nil {
			return err
		}
		return e.ticketShipped(ctx, p, tag, v.IsRc(), v.Base().String())
	}
	if line != nil && !v.IsRc() {
		if err := e.tryBringingBack(ctx, p, tag, tagged); err != nil {
			return err
		}
	}
	pr, err := e.openReleaseIntoTrunk(ctx, p, v.Base().String(), tag)
	if err != nil || pr == nil {
		return err
	}
	if pr.HeadRefOid != "" && pr.HeadRefOid != tagged {
		return fmt.Errorf("the pull request %s does not point at %s: merge it by hand with a merge commit, never squash or rebase, once it does", pr.Url, tag)
	}
	if !merge {
		e.printf("Merge %s into %s with a merge commit, never squash or rebase (molten release sync-back %s --merge does it once its checks are green); run this step again once it is merged: %s is then part of %s's history and the release line is closed.\n", pr.Url, p.Trunk, tag, tag, p.Trunk)
		return nil
	}
	redo := fmt.Sprintf("%s cannot be brought up to date with %s by MoltenTerm (its rules take pull requests only); merge %s by hand with a merge commit, never squash or rebase", p.Release, p.Trunk, pr.Url)
	if err := e.waitAndMerge(ctx, p, pr, p.Trunk, MergeMethodMerge, redo); err != nil {
		return err
	}
	e.printf("%s merged into %s with a merge commit: %s is now part of %s's history.\n", p.Release, p.Trunk, tag, p.Trunk)
	if err := e.fetch(ctx, p.Root); err != nil {
		e.printf("The line is not closed: %v.\n", err)
		return e.ticketShipped(ctx, p, tag, v.IsRc(), v.Base().String())
	}
	if err := e.closeLine(ctx, p, v); err != nil {
		return err
	}
	return e.ticketShipped(ctx, p, tag, v.IsRc(), v.Base().String())
}

// tryBringingBack merges the release at its tag into the trunk in a temporary worktree, to see whether the pull request
// would merge: a conflict stops the step before anything is opened or merged, and names the files.
func (e *Env) tryBringingBack(ctx context.Context, p *Project, tag string, tagged string) error {
	tmp, err := os.MkdirTemp("", "molten-bringback-")
	if err != nil {
		return err
	}
	dir := filepath.Join(tmp, "wt")
	defer func() {
		e.git(ctx, p.Root, "worktree", "remove", "--force", dir)
		os.RemoveAll(tmp)
	}()
	if _, err := e.git(ctx, p.Root, "worktree", "add", "--quiet", "--detach", dir, "origin/"+p.Trunk); err != nil {
		return fmt.Errorf("could not create a temporary worktree: %w", err)
	}
	if _, err := e.git(ctx, dir, "merge", "--no-ff", "--no-commit", tagged); err != nil {
		conflicts, _ := e.gitLines(ctx, dir, "diff", "--name-only", "--diff-filter=U")
		e.git(ctx, dir, "merge", "--abort")
		if len(conflicts) == 0 {
			return fmt.Errorf("the trial merge of %s into %s failed without a conflict (%v): nothing was merged; bring it back by hand with a merge commit, never squash or rebase", tag, p.Trunk, err)
		}
		return fmt.Errorf("bringing %s back to %s conflicts in %s: nothing was merged; resolve it on %s by hand, with a merge commit, never squash or rebase", tag, p.Trunk, listCommits(conflicts), p.Trunk)
	}
	e.git(ctx, dir, "merge", "--abort")
	return nil
}

// closeLine closes the release line of a public release once the release is in the trunk's history (FR-REL-007): the
// branch and the freeze's record are deleted on origin, at the commit that was read, and the tags cut on it stay. The
// line is deleted only when nothing of it would be lost: its head is in the trunk's history, or every commit of it that is
// not a merge has its patch there. What a pull request's net change or a commit's subject and date suggest is not proof
// (a squashed carry may hold only part of a commit), so otherwise the line is kept and the commits are listed.
func (e *Env) closeLine(ctx context.Context, p *Project, v versions.Version) error {
	if v.IsRc() {
		return nil
	}
	line, err := e.liveLine(ctx, p, v)
	if err != nil || line == nil {
		return err
	}
	trunkRef := "origin/" + p.Trunk
	public := p.Rules.Tag(v.Base())
	published := e.revParse(ctx, p.Root, "refs/tags/"+public)
	if published == "" || !e.isAncestor(ctx, p.Root, published, trunkRef) {
		e.printf("%s is kept: %s is not part of %s's history yet.\n", line.Name, public, p.Trunk)
		return nil
	}
	if !e.isAncestor(ctx, p.Root, line.Commit, trunkRef) {
		lacking, err := e.lacksOnTrunk(ctx, p.Root, trunkRef, line.Commit)
		if err != nil {
			return fmt.Errorf("%s is kept: could not compare it with %s: %w", line.Name, p.Trunk, err)
		}
		if len(lacking) > 0 {
			e.printf("%s is kept: it holds %d commit(s) %s has no equivalent of yet (%s). Carry them to %s (molten release carry), then bring %s back again to close the line.\n", line.Name, len(lacking), p.Trunk, listCommits(lacking), p.Trunk, public)
			return nil
		}
	}
	if _, err := e.git(ctx, p.Root, "push", "--quiet", "--atomic", "--force-with-lease=refs/heads/"+line.Name+":"+line.Commit, "origin", ":refs/heads/"+line.Name, ":"+freezeRef(v)); err != nil {
		return fmt.Errorf("could not delete %s on origin (it moved since it was read?): %w", line.Name, err)
	}
	e.printf("The release line %s is closed: %s is part of %s's history and every commit of the line is on %s. %s is deleted on origin (it was at %s); its tags stay.\n", line.Name, public, p.Trunk, p.Trunk, line.Name, shortSha(line.Commit))
	return nil
}
