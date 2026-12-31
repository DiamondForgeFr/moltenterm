// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package review

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strconv"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/mission"
)

// A pull request GitHub refuses to rebase although its merge is clean (#2946, #3188). Two causes, told apart by the
// branch's own commits: a merge commit in it, or commits GitHub cannot replay one by one on the base (a stacked branch
// whose base PR was itself merged by rebase still holds the old copies of its commits, which conflict with the new
// ones). A merge commit is only named when one was read there; everything else gets words that hold for both.

// maxCommitsRead is a page of GitHub's list of a PR's commits, which stops at 250 commits whatever the pages.
const maxCommitsRead = "100"

// rebaseableNow is GitHub's own answer on the rebase of the PR ("true", "false", "null" while it computes it), "" when it
// could not be read. gh pr view has no field for it, the REST pull request does. The repository is in the path: gh api
// takes no --repo.
func rebaseableNow(ctx context.Context, gh GhRunner, dir string, k PrKey) string {
	if gh == nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, ghCallTimeout)
	defer cancel()
	out, err := gh(ctx, dir, "api", "repos/"+k.Repo+"/pulls/"+strconv.Itoa(k.Number), "--jq", ".rebaseable")
	if err != nil {
		return ""
	}
	switch answer := strings.TrimSpace(string(out)); answer {
	case "true", "false", "null":
		return answer
	}
	return ""
}

// holdsMergeCommit: the PR's branch holds a commit with several parents. Asked only once GitHub refused the rebase; a list
// that could not be read proves nothing, and reads as none.
func (m *Merger) holdsMergeCommit(ctx context.Context, dir string, k PrKey) bool {
	if m.gh == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, ghCallTimeout)
	defer cancel()
	out, err := m.gh(ctx, dir, "api", "repos/"+k.Repo+"/pulls/"+strconv.Itoa(k.Number)+"/commits?per_page="+maxCommitsRead,
		"--paginate", "--jq", ".[] | select((.parents | length) > 1) | .sha")
	if err != nil {
		log.Printf("%s %s#%d: the branch's commits could not be read after a refused rebase: %v\n", logPrefix, k.Repo, k.Number, maskTokens(err.Error()))
		return false
	}
	return strings.TrimSpace(string(out)) != ""
}

// mergeMethodSource is what the Integration list asks of the method a PR merges with (mission.SetMergeMethods): the
// answer of planMethods from what is at hand, so the card and the sheet never disagree on it.
func (m *Merger) mergeMethodSource() *mission.MergeMethods {
	return &mission.MergeMethods{
		Rebases: func(dir string, repo string, base string, head string) (bool, bool) {
			if m.releaseKindOf(dir, head, base) != "" {
				return false, true
			}
			repoSaid, repoKnown := m.lastKnownRepo(repo)
			rules, rulesKnown := m.lastKnownRules(repo + "\x00" + base)
			last, _ := m.store.LastMergeMethod(repo)
			return rebasesWith(chooseMethods(repoSaid, rules, last)), repoKnown && rulesKnown
		},
		Read: func(dir string, repo string, base string) {
			m.planMethods(context.Background(), dir, repo, base)
		},
	}
}

func rebasesWith(methods mergeMethods) bool {
	return !methods.queue && methods.method == MergeMethodRebase
}

// mergesByRebase: Validate would offer this PR a rebase first. Reads GitHub's settings when they are not known yet.
func (m *Merger) mergesByRebase(ctx context.Context, dir string, repo string, base string, head string) bool {
	return m.releaseKindOf(dir, head, base) == "" && rebasesWith(m.planMethods(ctx, dir, repo, base))
}

// lastKnownRepo and lastKnownRules: what GitHub last said, a merge it refused included. forgetMethods drops the answers
// so that the next plan reads them again; the card does not turn ready again meanwhile. known is false when they are to be
// read again, or never were: all methods and no rule then, as for a plan whose read failed.
func (m *Merger) lastKnownRepo(repo string) (repoMethods, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if r, ok := m.repoMethods[repo]; ok {
		return r, true
	}
	if r, ok := m.oldRepoMethods[repo]; ok {
		return r, false
	}
	return repoMethods{methods: append([]string{}, allMergeMethods...)}, false
}

func (m *Merger) lastKnownRules(key string) (branchRules, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	if r, ok := m.branchRules[key]; ok {
		return r, true
	}
	return m.oldBranchRules[key], false
}

// rebaseFact is what GitHub says of the rebase, for the check before a hand-off (mission.ReviewRebase…), "" when it did
// not answer.
func (r *Restarter) rebaseFact(ctx context.Context, k PrKey, dir string, pr ghGuardPr) string {
	return mission.ReviewRebaseOf(pr.Mergeable, pr.MergeStateStatus, json.RawMessage(rebaseableNow(ctx, r.env.Gh, dir, k)))
}

// readsRebase: the rebase is part of what the request is about, so the check before the hand-off asks GitHub for it: the
// card says GitHub refuses it, or the PR would merge by rebase (a card drawn before the refusal was known).
func (r *Restarter) readsRebase(ctx context.Context, req RestartRequest, asked bool) bool {
	return asked || (r.env.MergesByRebase != nil && r.env.MergesByRebase(ctx, req.Dir, req.Repo, req.BaseRef, req.HeadRef))
}

// rebaseNeed is why the branch has to be rebased now (InvestigateMerge…), "" when nothing asks for it any more. asked is
// what the card said, kept while GitHub is still computing or did not say: an answer missing proves nothing.
func (n prNow) rebaseNeed(asked string) string {
	switch {
	case n.conflicts:
		return InvestigateMergeConflicts
	case n.rebase == mission.ReviewRebaseRefused:
		return InvestigateMergeCannotRebase
	case n.computing || n.rebase == mission.ReviewRebaseComputing:
		return asked
	case asked == InvestigateMergeCannotRebase && n.rebase == "":
		return asked
	case n.behind:
		return InvestigateMergeBehind
	}
	return ""
}

// cannotRebaseSentence says in a brief why the PR waits, in words that hold for both causes.
func cannotRebaseSentence(base string) string {
	return fmt.Sprintf("GitHub cannot replay its commits on %s (it refuses the rebase although the merge itself is clean)", base)
}

// ownCommitsStep is how the agent rebases a branch GitHub cannot: only the PR's own commits go onto the base. The old
// copies of an already merged PR's commits, replayed, conflict with the ones the base holds.
func ownCommitsStep(repo string, base string) string {
	return fmt.Sprintf("`git fetch origin`, then find which commits are this pull request's own: `git log --oneline origin/%s..HEAD` lists the branch's, "+
		"`git cherry -v origin/%s` marks with `-` those %s already has. A branch built on another pull request that was merged since "+
		"still holds the old copies of that one's commits (`gh pr list -R %s --state merged --base %s` finds it): drop them, never replay them, with "+
		"`git rebase --onto origin/%s <the last of those old commits>`. Without old copies, `git rebase origin/%s`. "+
		"Never `--rebase-merges`: `git log --merges origin/%s..HEAD` must print nothing. "+
		"Never merge %s into the branch (no `git merge`, no `git pull` without `--rebase`). "+
		"Then check that `git diff origin/%s...HEAD` shows this pull request's changes and nothing else.",
		base, base, base, repo, base, base, base, base, base, base)
}
