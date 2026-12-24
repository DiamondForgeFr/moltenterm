// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
)

const (
	// The pairs (an open pull request, the branch of a sub-agent at work) compared per answer, and the time all the
	// comparisons of an answer have together: what is not compared in time is not known, and not known keeps the hold.
	upcomingCarriesMaxPairs = 24
	upcomingCarriesTimeout  = 5 * time.Second
)

// UpcomingCarry (FR-REV-037, AC-5) is what git says about a sub-agent at work on another branch of an open pull request's
// ticket: whether that branch carries the pull request's work, as far as local git can tell. The panel holds a pull request
// for such a sub-agent when it does (a retry that pushes to the pull request, or builds on it) and not when it does not (a
// next part started from the trunk). A pair git could not answer for has no entry: unknown keeps the hold.
type UpcomingCarry struct {
	Pr int `json:"pr"`
	// Head: the pull request's head the fact was read for; the panel uses the fact only for that head.
	Head   string `json:"head"`
	Branch string `json:"branch"`
	// Carries: one of the pull request's own commits is on the branch (or on its worktree's HEAD), as itself or as a
	// commit with the same patch (a retry that rebased it).
	Carries bool `json:"carries"`
}

type carryPair struct {
	pr    ghReviewPr
	agent BranchAgent
}

// openPrList: the repository's open PRs of the snapshot that have a head, cross-repository ones left out; nil when GitHub
// was not read.
func openPrList(snap Snapshot) []ghReviewPr {
	gh := snap.Github
	if gh == nil || gh.State != GithubStateOk || gh.Errors["prs"] != "" || len(gh.Prs) == 0 {
		return nil
	}
	var all []ghReviewPr
	if err := json.Unmarshal(gh.Prs, &all); err != nil {
		return nil
	}
	rtn := make([]ghReviewPr, 0, len(all))
	for _, pr := range all {
		if !pr.IsCrossRepository && pr.HeadRefOid != "" && pr.Number > 0 {
			rtn = append(rtn, pr)
		}
	}
	sort.SliceStable(rtn, func(i, j int) bool { return rtn[i].Number < rtn[j].Number })
	return rtn
}

// namesWorkOf: a sub-agent's task names the ticket ("#1821") or the PR ("PR #1824", "#1824", "PR 1824"); must match
// namesWork in frontend/moltenterm-shell/reviews/reviews-upcoming-model.ts.
func namesWorkOf(text string, numbers ...int) bool {
	for _, n := range numbers {
		if n <= 0 {
			continue
		}
		if regexp.MustCompile(`(?i)(?:#|\bPR\s*#?)` + strconv.Itoa(n) + `(?:\D|$)`).MatchString(text) {
			return true
		}
	}
	return false
}

// carryPairs: each sub-agent at work on a branch of its own with each open pull request it may work for, that is one of
// its branch's ticket or one its task names. A sub-agent on the branch of an open pull request works for that one.
func carryPairs(prs []ghReviewPr, agents []BranchAgent, res *ticketref.Resolver) []carryPair {
	heads := map[string]bool{}
	tickets := make(map[int]int, len(prs))
	for _, pr := range prs {
		heads[pr.HeadRefName] = true
		tickets[pr.Number], _ = prTicket(res, pr.ClosingIssuesReferences, pr.HeadRefName)
	}
	var rtn []carryPair
	for _, a := range agents {
		if a.Kind != UpcomingAgentSubagent || a.Branch == "" || a.Worktree == "" || heads[a.Branch] ||
			a.State == companion.SubagentQuiet || a.State == companion.SubagentDone {
			continue
		}
		branchTicket := res.Branch(a.Branch)
		for _, pr := range prs {
			ticket := tickets[pr.Number]
			if (ticket > 0 && branchTicket == ticket) || namesWorkOf(a.Description, ticket, pr.Number) {
				rtn = append(rtn, carryPair{pr: pr, agent: a})
				if len(rtn) >= upcomingCarriesMaxPairs {
					return rtn
				}
			}
		}
	}
	return rtn
}

// carriesOf answers, for each (open pull request, sub-agent's branch) pair that may matter, whether the branch carries the
// pull request's work. It reads local git only (no fetch, no network), for the commits already here, bounded in pairs and
// in time, and each answer is kept by the commits it was read for, so a pair nobody touched costs no git call.
func (u *Upcoming) carriesOf(g *gitReader, state *upcomingState, snap Snapshot, res *ticketref.Resolver, agents []BranchAgent, shas map[string]string) []UpcomingCarry {
	pairs := carryPairs(openPrList(snap), agents, res)
	if len(pairs) == 0 {
		u.keepCarries(state, nil)
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), upcomingCarriesTimeout)
	defer cancel()
	cg := &gitReader{ctx: ctx, run: g.run, dir: g.dir}
	used := map[string]bool{}
	var rtn []UpcomingCarry
	for _, p := range pairs {
		carries, ok := u.carryOf(cg, state, used, p, shas)
		if !ok {
			continue
		}
		rtn = append(rtn, UpcomingCarry{Pr: p.pr.Number, Head: p.pr.HeadRefOid, Branch: p.agent.Branch, Carries: carries})
	}
	u.keepCarries(state, used)
	return rtn
}

// carryBase: the ref the pull request's own commits are counted from: its base branch as git here knows it.
func carryBase(base string, shas map[string]string) (string, string) {
	for _, ref := range []string{"refs/remotes/origin/" + base, "refs/heads/" + base} {
		if sha := shas[ref]; sha != "" && base != "" {
			return ref, sha
		}
	}
	return "", ""
}

// carryTips: the commits the sub-agent's work is at: its branch (local and on origin) and its worktree's HEAD.
func carryTips(g *gitReader, a BranchAgent, shas map[string]string) []string {
	var tips []string
	add := func(sha string) {
		if sha = strings.TrimSpace(sha); sha != "" && !slices.Contains(tips, sha) {
			tips = append(tips, sha)
		}
	}
	add(shas["refs/heads/"+a.Branch])
	add(shas["refs/remotes/origin/"+a.Branch])
	if out, err := g.run(g.ctx, a.Worktree, "git", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); err == nil {
		add(string(out))
	}
	sort.Strings(tips)
	return tips
}

// carryOf: whether one pair's branch carries the pull request's work; ok is false when git cannot say. A pull request's own
// commits are those of its head that its base does not have. git cherry lists, among them, the ones the tip does not have
// as commits (a "+" when its patch is not there either, a "-" when it is: a retry that rebased), so a commit that is
// neither listed nor a "-" is one the tip has itself.
func (u *Upcoming) carryOf(g *gitReader, state *upcomingState, used map[string]bool, p carryPair, shas map[string]string) (bool, bool) {
	baseRef, baseSha := carryBase(p.pr.BaseRefName, shas)
	if baseRef == "" {
		return false, false
	}
	tips := carryTips(g, p.agent, shas)
	if len(tips) == 0 {
		return false, false
	}
	key := p.pr.HeadRefOid + ":" + baseSha + ":" + strings.Join(tips, ",")
	u.lock.Lock()
	carries, known := state.carries[key]
	u.lock.Unlock()
	if known {
		used[key] = carries
		return carries, true
	}
	out, err := g.out("rev-list", "--count", baseRef+".."+p.pr.HeadRefOid)
	own, _ := strconv.Atoi(strings.TrimSpace(out))
	if err != nil || own == 0 {
		return false, false
	}
	for _, tip := range tips {
		lines, err := g.out("cherry", tip, p.pr.HeadRefOid, baseRef)
		if err != nil {
			return false, false
		}
		listed, equivalent := 0, 0
		for _, line := range strings.Split(lines, "\n") {
			switch {
			case strings.HasPrefix(line, "- "):
				listed++
				equivalent++
			case strings.HasPrefix(line, "+ "):
				listed++
			}
		}
		if listed < own || equivalent > 0 {
			carries = true
			break
		}
	}
	used[key] = carries
	return carries, true
}

// keepCarries keeps the answers this computation used, and none of the others.
func (u *Upcoming) keepCarries(state *upcomingState, used map[string]bool) {
	u.lock.Lock()
	defer u.lock.Unlock()
	state.carries = used
}
