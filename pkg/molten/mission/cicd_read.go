// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"sort"
	"strings"
	"time"
)

// One read of GitHub for the live answer (#2695, NFR-MC-009): the latest runs, the jobs and steps of the active ones,
// the runs that ended since the last read, and the jobs that say why a run is red. Only the latest runs are listed; the
// rest is asked for the runs that need it, a completed run's jobs once, and every call counts, whether it worked or not.

// cicdGhSettleMax is how many runs that left the latest runs are read where they stand, per read.
const cicdGhSettleMax = 8

type cicdRead struct {
	runs  []cicdGhRun
	jobs  map[string]cicdJobsEntry
	usual map[string]cicdUsualEntry
	known map[int64]bool
	// When the jobs of a red run were last asked for in vain: they are not asked again before cicdGhUsualRetry.
	tried map[string]time.Time
	now   time.Time
	// The jobs read now, which the project keeps.
	fresh map[string]cicdJobsEntry
	// The calls made besides the list, how many failed, and the first failure.
	calls  int
	failed int
	soft   error
}

func recentlyTried(tried map[string]time.Time, key string, now time.Time) bool {
	at, ok := tried[key]
	return ok && now.Sub(at) < cicdGhUsualRetry
}

// spend takes one call of the read's budget; false when it is spent. A call is spent when it is made, whatever comes of it.
func (r *cicdRead) spend() bool {
	if r.calls >= cicdGhCallsMax {
		return false
	}
	r.calls++
	return true
}

func (r *cicdRead) fail(err error) {
	r.failed++
	if r.soft == nil {
		r.soft = err
	}
}

// allFailed: it asked GitHub for something besides the list and nothing came back.
func (r *cicdRead) allFailed() bool {
	return r.calls > 0 && r.failed >= r.calls
}

func (r *cicdRead) cachedEntry(key string) (cicdJobsEntry, bool) {
	if entry, ok := r.fresh[key]; ok {
		return entry, true
	}
	entry, ok := r.jobs[key]
	return entry, ok
}

func (r *cicdRead) active() map[int64]bool {
	rtn := map[int64]bool{}
	for _, run := range r.runs {
		if ghIsActive(run.Status) {
			rtn[run.DatabaseId] = true
		}
	}
	return rtn
}

// fetch reads GitHub. Only a failed list is an error here: every other call is a better answer when it works and no
// worse than the last one when it does not, and the caller asks allFailed.
func (r *cicdRead) fetch(ctx context.Context, gh cicdGh, withList bool) error {
	r.fresh = map[string]cicdJobsEntry{}
	if withList {
		list, err := gh.list(ctx)
		if err != nil {
			return err
		}
		r.runs = list
		r.readActive(ctx, gh)
		r.settle(ctx, gh)
	}
	sortGhRunsNewest(r.runs)
	r.readFailures(ctx, gh)
	r.readUsual(ctx, gh)
	return nil
}

// readActive reads the active runs as they are now, with their jobs and the step of each job: a running run each time,
// a queued or waiting one when it changed since its jobs were read.
func (r *cicdRead) readActive(ctx context.Context, gh cicdGh) {
	order := sortedActive(r.runs)
	asked := 0
	for _, i := range order {
		if asked >= cicdGhActiveJobsMax {
			return
		}
		run := r.runs[i]
		entry, cached := r.cachedEntry(ghRunKey(run))
		if !strings.EqualFold(run.Status, "in_progress") && cached && entry.updatedAt == run.UpdatedAt {
			continue
		}
		if !r.spend() {
			return
		}
		asked++
		view, err := gh.view(ctx, run.DatabaseId)
		if err != nil {
			r.fail(err)
			continue
		}
		fresh := view.cicdGhRun
		if fresh.DatabaseId == 0 {
			fresh = run
		}
		r.runs[i] = fresh
		r.fresh[ghRunKey(fresh)] = cicdJobsEntry{updatedAt: fresh.UpdatedAt, completed: !ghIsActive(fresh.Status), jobs: view.Jobs}
	}
}

// settle reads the runs that were active at the last read and are not any more: a run that left the latest runs is
// read where it stands, one that ended in them has its jobs read once, as they ended.
func (r *cicdRead) settle(ctx context.Context, gh cicdGh) {
	index := map[int64]int{}
	for i, run := range r.runs {
		index[run.DatabaseId] = i
	}
	ids := make([]int64, 0, len(r.known))
	for id := range r.known {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] > ids[j] })
	asked := 0
	for _, id := range ids {
		i, listed := index[id]
		if listed && (ghIsActive(r.runs[i].Status) || r.hasCompletedJobs(r.runs[i])) {
			continue
		}
		if asked >= cicdGhSettleMax || !r.spend() {
			return
		}
		asked++
		if !listed {
			view, err := gh.view(ctx, id)
			if err != nil {
				r.fail(err)
				continue
			}
			if view.DatabaseId == 0 {
				continue
			}
			r.runs = append(r.runs, view.cicdGhRun)
			r.fresh[ghRunKey(view.cicdGhRun)] = cicdJobsEntry{updatedAt: view.UpdatedAt, completed: !ghIsActive(view.Status), jobs: view.Jobs}
			continue
		}
		run := r.runs[i]
		jobs, err := gh.jobs(ctx, id)
		if err != nil {
			r.fail(err)
			continue
		}
		r.fresh[ghRunKey(run)] = cicdJobsEntry{updatedAt: run.UpdatedAt, completed: true, jobs: jobs}
	}
}

func (r *cicdRead) hasCompletedJobs(run cicdGhRun) bool {
	entry, ok := r.cachedEntry(ghRunKey(run))
	return ok && entry.completed
}

// readFailures reads the jobs of the latest red runs, once each: they say which step failed.
func (r *cicdRead) readFailures(ctx context.Context, gh cicdGh) {
	asked := 0
	for _, run := range r.runs {
		if !ghIsRed(run) {
			continue
		}
		key := ghRunKey(run)
		if r.hasCompletedJobs(run) || recentlyTried(r.tried, key, r.now) {
			continue
		}
		if asked >= cicdGhFailureJobsMax || !r.spend() {
			return
		}
		asked++
		jobs, err := gh.jobs(ctx, run.DatabaseId)
		if err != nil {
			r.tried[key] = r.now
			r.fail(err)
			continue
		}
		r.fresh[key] = cicdJobsEntry{updatedAt: run.UpdatedAt, completed: true, jobs: jobs}
	}
}

func (r *cicdRead) usualStale(workflow string) bool {
	entry, ok := r.usual[workflow]
	if !ok {
		return true
	}
	ttl := time.Hour
	if len(entry.jobs) == 0 {
		ttl = cicdGhUsualRetry
	}
	return r.now.Sub(entry.at) >= ttl
}

// readUsual reads, for each workflow that has a run going, the jobs of its last green runs once, whichever event started
// them: each job's usual duration is the median of their durations, which "Backend · 62 %" is measured against.
func (r *cicdRead) readUsual(ctx context.Context, gh cicdGh) {
	seen := map[string]bool{}
	for _, run := range r.runs {
		if !ghIsActive(run.Status) || seen[run.WorkflowName] {
			continue
		}
		seen[run.WorkflowName] = true
		if !r.usualStale(run.WorkflowName) {
			continue
		}
		var earlier [][]cicdGhJob
		for _, other := range r.runs {
			if len(earlier) >= cicdGhUsualRuns {
				break
			}
			if other.WorkflowName != run.WorkflowName || !strings.EqualFold(other.Status, "completed") || !strings.EqualFold(other.Conclusion, "success") {
				continue
			}
			key := ghRunKey(other)
			if entry, ok := r.cachedEntry(key); ok && entry.completed {
				earlier = append(earlier, entry.jobs)
				continue
			}
			if !r.spend() {
				break
			}
			jobs, err := gh.jobs(ctx, other.DatabaseId)
			if err != nil {
				r.fail(err)
				continue
			}
			r.fresh[key] = cicdJobsEntry{updatedAt: other.UpdatedAt, completed: true, jobs: jobs}
			earlier = append(earlier, jobs)
		}
		r.usual[run.WorkflowName] = cicdUsualEntry{jobs: usualJobsOf(earlier), at: r.now}
	}
}
