// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// The pull requests of a branch in every state (#2962). The collector's snapshot holds only the newest closed pull
// requests (mergedPrsListLimit, by update): on a busy repository one merged the evening before is already out of it, and
// its squash-merged branch, whose commits never become ancestors of the target, looked unfinished: Upcoming, with Resume
// and a brief saying no pull request was open. Each candidate the snapshot names no closed pull request for is looked up
// by its head in every state, as `gh pr list --head <branch> --state all` does, in one GraphQL call for all of them, and
// once per branch tip. A local branch whose upstream is gone and whose code is all on the target is merged too, even
// when GitHub cannot say by which pull request: it is Clean branches' to remove, never Upcoming.

const (
	// A "none" or failed lookup is asked again after this; a found pull request is kept while the branch's tip stays.
	prLookupMaxAge = 5 * time.Minute
	// The pull requests read per branch, the newest updated first.
	prLookupPerBranch = 5
	ghPrStateOpen     = "OPEN"
)

type prLookup struct {
	pr    ghClosedPr
	found bool
	at    time.Time
}

// donePrsQuery reads each branch's pull requests by head name, whatever their state; the names are variables ($h0…),
// never text in the query.
func donePrsQuery(count int) string {
	var sb strings.Builder
	sb.WriteString("query($owner:String!,$name:String!")
	for i := 0; i < count; i++ {
		fmt.Fprintf(&sb, ",$h%d:String!", i)
	}
	sb.WriteString("){repository(owner:$owner,name:$name){")
	for i := 0; i < count; i++ {
		fmt.Fprintf(&sb, "b%d:pullRequests(headRefName:$h%d,first:%d,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{"+
			"number title url state headRefName headRefOid isCrossRepository mergedAt closedAt}}", i, i, prLookupPerBranch)
	}
	sb.WriteString("}}")
	return sb.String()
}

// newestDone is the newest pull request of the branch that is no longer open (merged or closed), from this repository.
func newestDone(branch string, prs []ghClosedPr) (ghClosedPr, bool) {
	best, found := ghClosedPr{}, false
	for _, pr := range prs {
		if pr.IsCrossRepository || pr.HeadRefName != branch || strings.EqualFold(pr.State, ghPrStateOpen) {
			continue
		}
		// RFC 3339 times in UTC compare as text.
		if found && best.endedAt() >= pr.endedAt() {
			continue
		}
		best, found = pr, true
	}
	return best, found
}

// ReadDonePrs asks GitHub, through the developer's gh, for the pull requests whose head is each branch, in every state,
// and answers with each branch's newest one that is no longer open. repoRef is [host/]owner/name; "" reads the
// repository of dir. ok is false when GitHub did not answer.
func ReadDonePrs(ctx context.Context, run Runner, dir string, repoRef string, branches []string) (map[string]ghClosedPr, bool) {
	rtn := map[string]ghClosedPr{}
	if len(branches) == 0 {
		return rtn, true
	}
	owner, name, host := "{owner}", "{repo}", ""
	if repoRef != "" {
		parts := strings.Split(repoRef, "/")
		if len(parts) < 2 {
			return nil, false
		}
		owner, name = parts[len(parts)-2], parts[len(parts)-1]
		if len(parts) == 3 {
			host = parts[0]
		}
	}
	args := []string{"api", "graphql", "-f", "query=" + donePrsQuery(len(branches)), "-f", "owner=" + owner, "-f", "name=" + name}
	for i, branch := range branches {
		args = append(args, "-f", fmt.Sprintf("h%d=%s", i, branch))
	}
	if host != "" {
		args = append(args, "--hostname", host)
	}
	out, err := run(ctx, dir, "gh", args...)
	if err != nil {
		return nil, false
	}
	var answer struct {
		Data struct {
			Repository map[string]*struct {
				Nodes []ghClosedPr `json:"nodes"`
			} `json:"repository"`
		} `json:"data"`
	}
	if json.Unmarshal(out, &answer) != nil || answer.Data.Repository == nil {
		return nil, false
	}
	for i, branch := range branches {
		node := answer.Data.Repository[fmt.Sprintf("b%d", i)]
		if node == nil {
			continue
		}
		if pr, ok := newestDone(branch, node.Nodes); ok {
			rtn[branch] = pr
		}
	}
	return rtn, true
}

// withLookedUpPrs adds to closed the done pull request of each candidate the snapshot did not name one for, from the
// last answers while the branch's tip is the same, else from GitHub. The lookups this answer used are kept, no others.
func (u *Upcoming) withLookedUpPrs(dir string, snap Snapshot, state *upcomingState, candidates []UpcomingBranch, closed map[string]ghClosedPr, shas map[string]string) map[string]ghClosedPr {
	gh := snap.Github
	if gh == nil || gh.State != GithubStateOk || gh.Repo == "" {
		return closed
	}
	rtn := make(map[string]ghClosedPr, len(closed))
	for branch, pr := range closed {
		rtn[branch] = pr
	}
	now := u.env.Now()
	keep := map[string]prLookup{}
	keys := map[string]string{}
	var ask []string
	u.lock.Lock()
	for _, c := range candidates {
		if _, ok := rtn[c.Branch]; ok {
			continue
		}
		key := c.Branch + "|" + shas[candidateRef(c)]
		keys[c.Branch] = key
		have, ok := state.prLookups[key]
		if ok && (have.found || now.Sub(have.at) < prLookupMaxAge) {
			keep[key] = have
			continue
		}
		ask = append(ask, c.Branch)
	}
	u.lock.Unlock()
	if len(ask) > 0 {
		ctx, cancel := context.WithTimeout(context.Background(), upcomingGhTimeout)
		defer cancel()
		found, _ := ReadDonePrs(ctx, u.env.Run, dir, ghRepoRef(gh.Repo, gh.Url), ask)
		// A failed read is kept as "none" too: GitHub is asked again after prLookupMaxAge, not at every refresh.
		for _, branch := range ask {
			pr, ok := found[branch]
			keep[keys[branch]] = prLookup{pr: pr, found: ok, at: now}
		}
	}
	for _, c := range candidates {
		if have, ok := keep[keys[c.Branch]]; ok && have.found {
			rtn[c.Branch] = have.pr
		}
	}
	u.lock.Lock()
	state.prLookups = keep
	u.lock.Unlock()
	return rtn
}

func candidateRef(c UpcomingBranch) string {
	if c.Remote {
		return "refs/remotes/origin/" + c.Branch
	}
	return "refs/heads/" + c.Branch
}

// goneMerged: a local branch whose upstream is gone (its pull request merged and GitHub deleted the branch) and whose
// code is all on the target brings nothing: Clean branches removes it (contentOnTrunk and patchesOnTrunk, its own
// test of "merged").
func goneMerged(g *gitReader, c UpcomingBranch, gone map[string]bool, targetRef string, ref string) bool {
	if c.Remote || !gone[c.Branch] {
		return false
	}
	on := BranchContentOn(g.ctx, g.run, g.dir, targetRef, ref)
	return on != nil && *on
}

func goneUpstreams(locals []localBranch) map[string]bool {
	rtn := map[string]bool{}
	for _, b := range locals {
		if b.gone {
			rtn[b.name] = true
		}
	}
	return rtn
}

// BranchDone is what a branch's pull requests say of it (#2962): Known false when GitHub could not be read; else Pr is
// its newest pull request that is no longer open (0: none), Merged whether it merged, Leftover whether the branch holds
// nothing after it (merged, or closed with its code on the target) and After its commits after that pull request's
// head (-1 when git cannot count them).
type BranchDone struct {
	Known    bool
	Pr       int
	Merged   bool
	Leftover bool
	After    int
}

// ReadBranchDone looks the branch's pull requests up in every state and reads what the branch holds after the newest
// one that is no longer open, as the Upcoming work does (classifyDone). targetRef is the PR target as git names it.
func ReadBranchDone(ctx context.Context, run Runner, dir string, branch string, targetRef string) BranchDone {
	found, ok := ReadDonePrs(ctx, run, dir, "", []string{branch})
	if !ok {
		return BranchDone{}
	}
	pr, ok := found[branch]
	if !ok {
		return BranchDone{Known: true}
	}
	g := &gitReader{ctx: ctx, run: run, dir: dir}
	c := UpcomingBranch{Branch: branch}
	if _, err := g.out("rev-parse", "--verify", "--quiet", "refs/heads/"+branch); err != nil {
		c.Remote = true
	}
	done := classifyDone(g, map[string]ghClosedPr{branch: pr}, c, candidateRef(c), targetRef)
	return BranchDone{Known: true, Pr: pr.Number, Merged: pr.merged(), Leftover: done.leftover, After: done.after}
}
