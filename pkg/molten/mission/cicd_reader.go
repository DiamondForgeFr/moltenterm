// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// The reader of GitHub's active runs (#2695, NFR-MC-009): one per project, started by a panel's ask while a run is
// active, ended when nothing is, when nobody shows the project, or when GitHub keeps failing. A failure is not retried at
// the next ask: the reader waits longer after each one, until a read works.

const (
	// NFR-MC-009: GitHub's active runs and their jobs are read this often, only while a CI/CD panel shows the project.
	cicdGithubEvery = 20 * time.Second
	// A read of GitHub is called live this long after it: the reader's period, three times.
	cicdLiveLease = 3 * cicdGithubEvery
	// The whole read of a project (the list, the jobs, the usual durations) ends by itself after this long; each call of gh
	// has its own, shorter, deadline.
	cicdReadTimeout = 2 * time.Minute
	// The reader gives up after this many failed reads in a row, and leaves GitHub to the collector's cadence.
	cicdReadFailuresMax = 5
	// After a failed read the reader waits twice as long as after the one before, from its period to this.
	cicdBackoffMax = 10 * time.Minute
	// GitHub's rate limit: the reader waits for what gh or GitHub says, else this long; never more than the maximum.
	cicdRateLimitPause = 5 * time.Minute
	cicdRateLimitMax   = time.Hour
)

var (
	retryAfterRe = regexp.MustCompile(`(?i)retry[- ]after:?\s*(\d+)`)
	tryAgainRe   = regexp.MustCompile(`(?i)(?:try again|wait|retry) (?:in|for) (?:about )?(\d+)\s*(second|minute|hour)`)
)

// backoffAfter is how long the reader waits before its next read, after this many failed reads in a row.
func backoffAfter(failures int) time.Duration {
	return min(cicdGithubEvery<<min(max(failures-1, 0), 6), cicdBackoffMax)
}

func isRateLimited(err error) bool {
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "rate limit") || strings.Contains(text, "retry-after") || strings.Contains(text, "http 429") || strings.Contains(text, "abuse detection")
}

// retryAfterOf reads how long GitHub asks to wait from gh's own words.
func retryAfterOf(text string) time.Duration {
	if m := retryAfterRe.FindStringSubmatch(text); m != nil {
		seconds, _ := strconv.Atoi(m[1])
		return time.Duration(seconds) * time.Second
	}
	if m := tryAgainRe.FindStringSubmatch(text); m != nil {
		count, _ := strconv.Atoi(m[1])
		unit := map[string]time.Duration{"second": time.Second, "minute": time.Minute, "hour": time.Hour}[strings.ToLower(m[2])]
		return time.Duration(count) * unit
	}
	return 0
}

// ratePause is how long to leave GitHub alone after a rate limit: Retry-After, else the reset time GitHub names (a
// call that does not count against the limit), else a default. 0 when the failure is no rate limit.
func ratePause(ctx context.Context, gh cicdGh, err error, now time.Time) time.Duration {
	if err == nil || !isRateLimited(err) {
		return 0
	}
	if pause := retryAfterOf(err.Error()); pause > 0 {
		return min(pause, cicdRateLimitMax)
	}
	if reset, ok := gh.rateReset(ctx); ok && reset.After(now) {
		return min(reset.Sub(now), cicdRateLimitMax)
	}
	return cicdRateLimitPause
}

// lacksFailureJobs tells whether a red run has no jobs read yet, and none asked for in vain lately: they say which step
// failed.
func lacksFailureJobs(p *cicdProject, now time.Time) bool {
	for _, run := range p.runs {
		if !ghIsRed(run) {
			continue
		}
		key := ghRunKey(run)
		if entry, ok := p.jobs[key]; (!ok || !entry.completed) && !recentlyTried(p.tried, key, now) {
			return true
		}
	}
	return false
}

// claimReads says what the project needs read, and marks the reader as started: the loop while a run is active, else a
// single read of what a red run lacks. Nothing while the reader waits out a failure or GitHub's rate limit.
func (c *Cicd) claimReads(dir string) (loop bool, once bool) {
	c.withProject(dir, func(p *cicdProject) {
		now := c.now()
		shown := !p.looping && p.watched(now) && p.ghState == GithubStateOk && !now.Before(p.retryAt)
		loop = shown && hasActiveRun(p.runs)
		once = shown && !loop && lacksFailureJobs(p, now)
		if loop || once {
			p.looping = true
		}
	})
	return loop, once
}

// ensureReads starts the reader of GitHub's active runs when a panel shows the project and a run is active: it reads
// them every 20 s until none is, or until nobody shows the project. Otherwise GitHub keeps the collector's cadence, and
// only a red run whose jobs are not known yet is read, once.
func (c *Cicd) ensureReads(dir string) {
	loop, once := c.claimReads(dir)
	switch {
	case loop:
		c.start("molten:mission:cicd:github", func() { c.loop(dir) })
	case once:
		c.start("molten:mission:cicd:github:once", func() {
			defer c.endReads(dir, false)
			c.readGithub(dir, false)
		})
	}
}

// endReads frees the project for another reader, and when the loop was the live one says its rows are no longer so.
func (c *Cicd) endReads(dir string, wasLoop bool) {
	c.withProject(dir, func(p *cicdProject) {
		p.looping = false
		if wasLoop {
			p.runsLive, p.dirty = false, true
		}
	})
	if wasLoop {
		c.refresh(dir)
	}
}

// loopEnds tells whether the reader's loop is over: nobody shows the project any more, or after a read, nothing is
// active (the collector's cadence is enough again), GitHub cannot be read or keeps failing.
func (c *Cicd) loopEnds(dir string, afterRead bool) bool {
	ends := false
	c.withProject(dir, func(p *cicdProject) {
		ends = !p.watched(c.now())
		if afterRead {
			ends = ends || p.ghState != GithubStateOk || !hasActiveRun(p.runs) || p.failures >= cicdReadFailuresMax
		}
	})
	return ends
}

// nextWait is how long the loop waits before it reads again: its period, or longer while it backs off.
func (c *Cicd) nextWait(dir string) time.Duration {
	wait := cicdGithubEvery
	c.withProject(dir, func(p *cicdProject) { wait = max(wait, p.retryAt.Sub(c.now())) })
	return wait
}

func (c *Cicd) loop(dir string) {
	defer c.endReads(dir, true)
	for {
		c.readGithub(dir, true)
		if c.loopEnds(dir, true) {
			return
		}
		select {
		case <-c.after(c.nextWait(dir)):
		case <-c.stop:
			return
		}
		if c.loopEnds(dir, false) {
			return
		}
	}
}

func sortedActive(runs []cicdGhRun) []int {
	var order []int
	for i, run := range runs {
		if ghIsActive(run.Status) {
			order = append(order, i)
		}
	}
	sort.SliceStable(order, func(a, b int) bool {
		running := func(i int) bool { return strings.EqualFold(runs[i].Status, "in_progress") }
		if running(order[a]) != running(order[b]) {
			return running(order[a])
		}
		return false
	})
	return order
}

// cicdReadInput is what a read starts from: a copy of what the project knows, taken under the lock.
type cicdReadInput struct {
	ok        bool
	repoRef   string
	runs      []cicdGhRun
	known     map[int64]bool
	jobs      map[string]cicdJobsEntry
	usual     map[string]cicdUsualEntry
	tried     map[string]time.Time
	snapAt    int64
	startedAt time.Time
}

func (c *Cicd) readInputOf(dir string) cicdReadInput {
	var in cicdReadInput
	c.withProject(dir, func(p *cicdProject) {
		in = cicdReadInput{ok: p.ghState == GithubStateOk, repoRef: ghRepoRef(p.repo, p.repoUrl), runs: append([]cicdGhRun(nil), p.runs...),
			snapAt: p.snapAt, startedAt: c.now(),
			known: make(map[int64]bool, len(p.known)), jobs: make(map[string]cicdJobsEntry, len(p.jobs)),
			usual: make(map[string]cicdUsualEntry, len(p.usual)), tried: make(map[string]time.Time, len(p.tried))}
		for id := range p.known {
			in.known[id] = true
		}
		for key, entry := range p.jobs {
			in.jobs[key] = entry
		}
		for key, entry := range p.usual {
			in.usual[key] = entry
		}
		for key, at := range p.tried {
			in.tried[key] = at
		}
	})
	return in
}

// readGithub reads GitHub for a project and publishes what changed. With the list it reads the latest runs, then the
// jobs and steps of the active ones; without, it reads only what the runs already known lack: why a red run failed.
func (c *Cicd) readGithub(dir string, withList bool) {
	in := c.readInputOf(dir)
	if !in.ok {
		c.refresh(dir)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), cicdReadTimeout)
	defer cancel()
	gh := cicdGh{run: c.run, repoRef: in.repoRef, dir: dir}
	read := cicdRead{runs: in.runs, jobs: in.jobs, usual: in.usual, known: in.known, tried: in.tried, now: in.startedAt}
	listErr := read.fetch(ctx, gh, withList)
	// A read of which every call failed worked no better than a list that failed.
	failure := listErr
	if failure == nil && read.allFailed() {
		failure = read.soft
	}
	c.applyRead(dir, in, read, withList, listErr, failure, ratePause(ctx, gh, failure, in.startedAt))
	c.refresh(dir)
}

// applyRead keeps what a read found: its runs (unless a snapshot newer than the read's start came meanwhile), its jobs,
// and how it went: a read that worked starts the back-off over, a failure makes the reader wait longer.
func (c *Cicd) applyRead(dir string, in cicdReadInput, read cicdRead, withList bool, listErr error, failure error, rate time.Duration) {
	c.withProject(dir, func(p *cicdProject) {
		now := c.now()
		if failure == nil {
			p.failures, p.readError, p.retryAt = 0, "", time.Time{}
		} else {
			p.failures++
			p.readError = failure.Error()
			p.retryAt = now.Add(max(backoffAfter(p.failures), rate))
			var missing *MissingProgramError
			switch {
			case errors.As(failure, &missing):
				p.ghState, p.stateAt = GithubStateNoGh, now
			case isLoggedOutError(failure):
				p.ghState, p.stateAt = GithubStateLoggedOut, now
			}
		}
		snapshotNewer := p.snapAt > in.snapAt && time.UnixMilli(p.snapAt).After(in.startedAt)
		if withList && listErr == nil && !snapshotNewer {
			sortGhRunsNewest(read.runs)
			p.runs, p.runsAt, p.runsLive = read.runs, now, true
			p.known = read.active()
		}
		for key, entry := range read.fresh {
			p.jobs[key] = entry
		}
		if len(p.jobs) > cicdGhJobsCacheMax {
			kept := map[string]cicdJobsEntry{}
			for _, run := range p.runs {
				if entry, ok := p.jobs[ghRunKey(run)]; ok {
					kept[ghRunKey(run)] = entry
				}
			}
			p.jobs = kept
		}
		for key, entry := range read.usual {
			p.usual[key] = entry
		}
		for key, at := range read.tried {
			p.tried[key] = at
		}
	})
}

// rateReset is when GitHub's core rate limit resets: `gh api rate_limit` does not count against it.
func (g cicdGh) rateReset(ctx context.Context) (time.Time, bool) {
	out, err := g.json(ctx, "api", "rate_limit")
	if err != nil {
		return time.Time{}, false
	}
	var limits struct {
		Resources struct {
			Core struct {
				Reset int64 `json:"reset"`
			} `json:"core"`
		} `json:"resources"`
	}
	if json.Unmarshal(out, &limits) != nil || limits.Resources.Core.Reset <= 0 {
		return time.Time{}, false
	}
	return time.Unix(limits.Resources.Core.Reset, 0), true
}
