// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// One quota budget for every GitHub reader of wavesrv (#2850). GitHub counts per account, not per project or per reader,
// and says what is left in the headers of every answer: the budget keeps the last word it heard for each resource
// (core, graphql, search) of each host, and a read that would run while the budget is low waits its turn instead of
// failing once GitHub refuses it. Writes are never held back.
const (
	// A read is spaced out below this share of the limit (10 %), and never below this many calls left.
	quotaLowShare = 10
	quotaLowFloor = 100
	// Under this share of the limit (1 %), and under quotaSpentFloor calls, reads stop until the budget is read again.
	quotaSpentShare = 100
	quotaSpentFloor = 5
	// What the budget heard about a spent resource is believed for this long; after it one read is let through to hear
	// again, so a quota renewed or an account switched is noticed.
	quotaRecheckAfter = 2 * time.Minute
	// The longest a read waits for its turn (less than the deadline of the shortest read, cicdGhCallTimeout: a read the
	// budget would hold longer is refused, and the reader backs off as it does from GitHub's own rate limit), and the
	// longest gap the budget asks between two reads.
	quotaMaxWait    = 15 * time.Second
	quotaMaxSpacing = time.Minute
)

const (
	GithubResourceCore    = "core"
	GithubResourceGraphql = "graphql"
	GithubResourceSearch  = "search"
)

// QuotaLowError is a read refused because waiting for its turn would take longer than a read may wait.
type QuotaLowError struct {
	Resource  string
	Remaining int
	Limit     int
}

// The messages say "rate limit": the CI/CD reader's backoff (isRateLimited) knows a failure by those words.
func (e *QuotaLowError) Error() string {
	return fmt.Sprintf("GitHub's %s rate limit is nearly reached (%d of %d left): reads are spaced out until it resets", e.Resource, e.Remaining, e.Limit)
}

// QuotaSpentError is a read not started because the quota is spent: GitHub would refuse it.
type QuotaSpentError struct {
	Resource  string
	Remaining int
	Limit     int
}

func (e *QuotaSpentError) Error() string {
	return fmt.Sprintf("GitHub's %s rate limit is reached (%d of %d left): reads resume when it resets", e.Resource, e.Remaining, e.Limit)
}

type quotaBucket struct {
	limit     int
	remaining int
	reset     time.Time
	seen      time.Time
	// The earliest start of the next read the budget lets through: reads are spaced out while the budget is low.
	next time.Time
}

type githubBudget struct {
	lock    sync.Mutex
	buckets map[string]*quotaBucket
	now     func() time.Time
	sleep   func(ctx context.Context, d time.Duration) error
}

func makeGithubBudget() *githubBudget {
	return &githubBudget{buckets: map[string]*quotaBucket{}, now: time.Now, sleep: sleepContext}
}

func sleepContext(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func quotaKey(host string, resource string) string {
	if host == "" {
		host = "github.com"
	}
	return host + "/" + resource
}

// observe keeps what the headers of an answer say about the quota: X-RateLimit-Limit, -Remaining, -Reset (epoch
// seconds) and -Resource, which names the bucket the call was counted in.
func (b *githubBudget) observe(host string, header http.Header) {
	resource := header.Get("X-Ratelimit-Resource")
	limit, errLimit := strconv.Atoi(header.Get("X-Ratelimit-Limit"))
	remaining, errRemaining := strconv.Atoi(header.Get("X-Ratelimit-Remaining"))
	reset, errReset := strconv.ParseInt(header.Get("X-Ratelimit-Reset"), 10, 64)
	if resource == "" || errLimit != nil || errRemaining != nil || errReset != nil || limit <= 0 {
		return
	}
	b.lock.Lock()
	defer b.lock.Unlock()
	b.buckets[quotaKey(host, resource)] = &quotaBucket{limit: limit, remaining: remaining, reset: time.Unix(reset, 0), seen: b.now(),
		next: b.nextOf(quotaKey(host, resource))}
}

func (b *githubBudget) nextOf(key string) time.Time {
	if prev := b.buckets[key]; prev != nil {
		return prev.next
	}
	return time.Time{}
}

// reserve counts a read against the bucket and says how long it waits for its turn: nothing while the budget is fine,
// a spacing that spreads what is left over the time to the reset while it is low. The read is counted before it runs, so
// readers that start together do not all see the same figure.
func (b *githubBudget) reserve(host string, resource string) (time.Duration, error) {
	b.lock.Lock()
	defer b.lock.Unlock()
	key := quotaKey(host, resource)
	q := b.buckets[key]
	now := b.now()
	if q == nil {
		return 0, nil
	}
	if !now.Before(q.reset) {
		delete(b.buckets, key)
		return 0, nil
	}
	if q.remaining <= max(quotaSpentFloor, q.limit/quotaSpentShare) {
		if now.Sub(q.seen) < quotaRecheckAfter {
			return 0, &QuotaSpentError{Resource: resource, Remaining: q.remaining, Limit: q.limit}
		}
		q.seen = now
		q.remaining = max(0, q.remaining-1)
		return 0, nil
	}
	q.remaining--
	if q.remaining > max(quotaLowFloor, q.limit/quotaLowShare) {
		return 0, nil
	}
	start := q.next
	if start.Before(now) {
		start = now
	}
	wait := start.Sub(now)
	if wait > quotaMaxWait {
		q.remaining++
		return 0, &QuotaLowError{Resource: resource, Remaining: q.remaining, Limit: q.limit}
	}
	spacing := q.reset.Sub(now) / time.Duration(max(1, q.remaining))
	q.next = start.Add(min(spacing, quotaMaxSpacing))
	return wait, nil
}

// admit holds a read back until the budget has room for it, or says why it will not run.
func (b *githubBudget) admit(ctx context.Context, host string, resource string) (bool, error) {
	if resource == "" {
		return false, nil
	}
	wait, err := b.reserve(host, resource)
	if err != nil {
		return false, err
	}
	if wait <= 0 {
		return false, nil
	}
	return true, b.sleep(ctx, wait)
}

// left is what the budget last heard for a resource, for the tests and the diagnostics: the calls left and the limit.
func (b *githubBudget) left(host string, resource string) (int, int, bool) {
	b.lock.Lock()
	defer b.lock.Unlock()
	q := b.buckets[quotaKey(host, resource)]
	if q == nil {
		return 0, 0, false
	}
	return q.remaining, q.limit, true
}
