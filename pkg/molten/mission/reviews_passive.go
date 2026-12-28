// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import "time"

// What the rail's ask reads for a pull request that waits on it (FR-REV-039, #3140). The Integration panel calls a pull
// request ready to merge only once the reports query read its review threads at its head, and that query started only
// when the panel asked. The explanation written ahead (prexplain) hangs on "ready to merge", so a pull request that
// became ready while the panel was closed stayed "threads not read" and waited for the panel to open. The rail asks every
// project passively from every window, panel open or not, so a window's passive ask starts the same query, once per
// pull request and head, and nothing else: no timer, no second reader, no read for a program in a terminal, and none of
// the ships or security reads, which stay with the panel.

const (
	// A pull request whose threads the query a rail ask started did not bring back at its head is tried again after
	// this, at the earliest, so a failing read costs one attempt per ten minutes and not one per rail answer.
	reviewPassiveRetry = 10 * time.Minute
	// The projects whose asked heads are kept; past it the project asked longest ago is forgotten.
	maxPassiveProjects = 2 * maxProjects
)

// askedHead is a pull request at one of its heads: a new commit is a new ask.
type askedHead struct {
	number int
	head   string
}

// reviewChecksClear says nothing of the checks stands in the way: a failing check, a running one, or a local CI nothing
// runs keeps the pull request from being ready whatever its threads say, so the read waits for them.
func reviewChecksClear(ci ReviewCi) bool {
	switch ci.State {
	case ReviewCheckSuccess, ReviewCheckNeutral, ReviewCheckNone:
		return true
	}
	return false
}

// waitsOnThreads: a pull request that could be ready but for the read of its threads at its head.
func waitsOnThreads(pr ReviewPr, state *reviewReportsState) bool {
	if pr.Draft || pr.HeadOid == "" || !reviewChecksClear(pr.Ci) {
		return false
	}
	return state == nil || state.threadHeads[pr.Number] != pr.HeadOid
}

// preparePassiveReports says whether a window's passive ask starts the reports query now, and when it does it makes the
// same state prepareReports makes for a query it starts. It starts one when a listed pull request waits on its threads
// (waitsOnThreads) and the rail did not ask for that head lately: a head asked is not asked again before
// reviewPassiveRetry, which is also how long a failed read waits. What is read does not depend on the minute rule of the
// panel's asks, nor on a comment that changed a pull request's update time.
//
// A query that runs is never joined (the `again` of prepareReports would turn a rail's ask every minute into a chain of
// reads), the interval between two queries of a project holds, and a project the table has no room for is left to the
// panel: a rail ask never evicts another project's reports, or projects past the table would read each other's away at
// every round.
func (r *Reviews) preparePassiveReports(answer *ReviewsAnswer) bool {
	if answer.State != GithubStateOk || answer.Repo == "" || answer.PrsError != "" {
		return false
	}
	prs := reviewReportPrs(*answer)
	r.lock.Lock()
	defer r.lock.Unlock()
	asked := r.keepListedAskedLocked(answer.Dir, prs)
	state := r.reports[answer.Dir]
	if state != nil && state.running {
		return false
	}
	now := r.now()
	if !passiveWanted(state, asked, prs, now) {
		return false
	}
	if state == nil {
		if len(r.reports) >= maxProjects {
			return false
		}
		state = &reviewReportsState{}
		r.reports[answer.Dir] = state
	} else if now.Sub(state.askedAt) < reviewReportsMinInterval {
		return false
	}
	repoRef := ghRepoRef(answer.Repo, answer.Url)
	state.usedAt, state.askedAt, state.running = now, now, true
	state.key, state.repoRef, state.queryFor = reviewReportsKey(repoRef, prs), repoRef, prs
	r.markAskedLocked(answer.Dir, prs, now)
	return true
}

func passiveWanted(state *reviewReportsState, asked map[askedHead]time.Time, prs []ReviewPr, now time.Time) bool {
	for _, pr := range prs {
		if !waitsOnThreads(pr, state) {
			continue
		}
		if at, ok := asked[askedHead{pr.Number, pr.HeadOid}]; ok && now.Sub(at) < reviewPassiveRetry {
			continue
		}
		return true
	}
	return false
}

// keepListedAskedLocked forgets the heads of a project that its pull requests no longer have (a merged pull request, a
// new commit) and returns what is left, so the memory never holds more than the query's own list.
func (r *Reviews) keepListedAskedLocked(dir string, prs []ReviewPr) map[askedHead]time.Time {
	asked := r.passiveAsked[dir]
	if asked == nil {
		return nil
	}
	listed := make(map[askedHead]bool, len(prs))
	for _, pr := range prs {
		listed[askedHead{pr.Number, pr.HeadOid}] = true
	}
	for key := range asked {
		if !listed[key] {
			delete(asked, key)
		}
	}
	if len(asked) == 0 {
		delete(r.passiveAsked, dir)
		return nil
	}
	return asked
}

// markAskedLocked records every pull request the query reads, not only the ones that waited on it: a pull request that
// was a draft when the query failed must not start another one the minute it is marked ready.
func (r *Reviews) markAskedLocked(dir string, prs []ReviewPr, now time.Time) {
	asked := r.passiveAsked[dir]
	if asked == nil {
		if len(r.passiveAsked) >= maxPassiveProjects {
			r.forgetOldestAskedLocked()
		}
		asked = map[askedHead]time.Time{}
		r.passiveAsked[dir] = asked
	}
	for _, pr := range prs {
		if pr.HeadOid != "" {
			asked[askedHead{pr.Number, pr.HeadOid}] = now
		}
	}
}

func (r *Reviews) forgetOldestAskedLocked() {
	var oldest string
	var oldestAt time.Time
	for dir, asked := range r.passiveAsked {
		var newest time.Time
		for _, at := range asked {
			if at.After(newest) {
				newest = at
			}
		}
		if oldest == "" || newest.Before(oldestAt) {
			oldest, oldestAt = dir, newest
		}
	}
	delete(r.passiveAsked, oldest)
}
