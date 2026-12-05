// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"sync"
	"testing"
	"time"
)

// quotaClock is the clock of the budget in a test: waiting moves it, so a wait costs nothing.
type quotaClock struct {
	lock  sync.Mutex
	at    time.Time
	waits []time.Duration
}

func (c *quotaClock) now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.at
}

func (c *quotaClock) sleep(ctx context.Context, d time.Duration) error {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.waits = append(c.waits, d)
	c.at = c.at.Add(d)
	return nil
}

func (c *quotaClock) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = c.at.Add(d)
}

func (c *quotaClock) waited() []time.Duration {
	c.lock.Lock()
	defer c.lock.Unlock()
	return append([]time.Duration(nil), c.waits...)
}

func budgetOn(clock *quotaClock) *githubBudget {
	budget := makeGithubBudget()
	budget.now, budget.sleep = clock.now, clock.sleep
	return budget
}

func quotaHeaders(limit int, remaining int, reset time.Time, resource string) http.Header {
	header := http.Header{}
	header.Set("X-Ratelimit-Limit", strconv.Itoa(limit))
	header.Set("X-Ratelimit-Remaining", strconv.Itoa(remaining))
	header.Set("X-Ratelimit-Reset", strconv.FormatInt(reset.Unix(), 10))
	header.Set("X-Ratelimit-Resource", resource)
	return header
}

func TestBudgetLetsReadsThroughWhileTheQuotaIsFine(t *testing.T) {
	t.Parallel()
	clock := &quotaClock{at: time.Unix(1_000_000, 0)}
	budget := budgetOn(clock)
	if waited, err := budget.admit(context.Background(), "", GithubResourceCore); waited || err != nil {
		t.Fatalf("nothing heard yet: %v, %v", waited, err)
	}
	budget.observe("", quotaHeaders(5000, 4800, clock.now().Add(time.Hour), GithubResourceCore))
	for i := 0; i < 20; i++ {
		if waited, err := budget.admit(context.Background(), "", GithubResourceCore); waited || err != nil {
			t.Fatalf("read %d with %d calls left: %v, %v", i, 4800-i, waited, err)
		}
	}
	if len(clock.waited()) != 0 {
		t.Fatalf("waits: %v", clock.waited())
	}
	if left, limit, ok := budget.left("", GithubResourceCore); !ok || left != 4780 || limit != 5000 {
		t.Fatalf("each read counts before it runs: %d of %d (%v)", left, limit, ok)
	}
}

// A low quota slows the readers down before a failure (#2850): the calls that are left are spread over the time to the
// reset, and the last ones are kept for the writes.
func TestLowQuotaSpacesReadsOutBeforeTheQuotaIsSpent(t *testing.T) {
	t.Parallel()
	clock := &quotaClock{at: time.Unix(1_000_000, 0)}
	budget := budgetOn(clock)
	reset := clock.now().Add(30 * time.Minute)
	remaining := 500
	budget.observe("", quotaHeaders(5000, remaining, reset, GithubResourceCore))
	reads, refused := 0, 0
	for i := 0; i < 600; i++ {
		_, err := budget.admit(context.Background(), "", GithubResourceCore)
		var spent *QuotaSpentError
		if errors.As(err, &spent) {
			refused++
			continue
		}
		if err != nil {
			t.Fatalf("read %d: %v", i, err)
		}
		reads++
		// What the answer of the read says: one call fewer.
		remaining--
		budget.observe("", quotaHeaders(5000, remaining, reset, GithubResourceCore))
	}
	if refused == 0 || reads == 0 {
		t.Fatalf("%d reads ran and %d were refused", reads, refused)
	}
	if left, _, _ := budget.left("", GithubResourceCore); left != 50 {
		t.Fatalf("the reads stop at the floor of 1 %%, which is kept for the writes: %d left", left)
	}
	elapsed := clock.now().Sub(time.Unix(1_000_000, 0))
	if elapsed < 20*time.Minute || elapsed > 30*time.Minute {
		t.Fatalf("%d reads were spread over %v: the 450 calls above the floor take most of the 30 minutes to the reset", reads, elapsed)
	}
	waits := clock.waited()
	if len(waits) < reads/2 {
		t.Fatalf("%d reads waited %d times", reads, len(waits))
	}
	for _, wait := range waits {
		if wait <= 0 || wait > quotaMaxWait {
			t.Fatalf("a wait of %v", wait)
		}
	}
}

func TestSpentQuotaRefusesReadsBeforeGhDoes(t *testing.T) {
	t.Parallel()
	clock := &quotaClock{at: time.Unix(1_000_000, 0)}
	gh := makeFakeGhApi()
	client := MakeGithubClient(gh.run)
	client.budget.now, client.budget.sleep = clock.now, clock.sleep
	client.budget.observe("", quotaHeaders(5000, 12, clock.now().Add(20*time.Minute), GithubResourceGraphql))
	_, err := client.Run(context.Background(), t.TempDir(), "gh", "pr", "list")
	var spent *QuotaSpentError
	if !errors.As(err, &spent) || spent.Resource != GithubResourceGraphql || spent.Remaining != 12 {
		t.Fatalf("a read with the quota spent: %v", err)
	}
	if len(gh.callLines()) != 0 || client.Stats().Refused != 1 {
		t.Fatalf("gh was started: %v, stats %+v", gh.callLines(), client.Stats())
	}
	// The core quota is another one: a read of it goes through.
	if _, err := client.Run(context.Background(), t.TempDir(), "gh", "api", "repos/a/b/milestones"); err != nil {
		t.Fatalf("another resource: %v", err)
	}
	// What gh writes is never held back.
	if _, err := client.Run(context.Background(), t.TempDir(), "gh", "pr", "ready", "12"); err != nil {
		t.Fatalf("a write: %v", err)
	}
}

// The CI/CD reader backs off from a failure it knows by its words: a read the budget refuses must be one it knows.
func TestTheBudgetsErrorsAreRateLimitsToTheCicdReader(t *testing.T) {
	t.Parallel()
	for _, err := range []error{&QuotaSpentError{Resource: GithubResourceCore, Remaining: 3, Limit: 5000}, &QuotaLowError{Resource: GithubResourceCore, Remaining: 90, Limit: 5000}} {
		if !isRateLimited(err) {
			t.Errorf("%T is not a rate limit to the reader: %v", err, err)
		}
	}
}

func TestSpentQuotaIsHeardAgainAndForgottenAtTheReset(t *testing.T) {
	t.Parallel()
	clock := &quotaClock{at: time.Unix(1_000_000, 0)}
	budget := budgetOn(clock)
	budget.observe("", quotaHeaders(5000, 3, clock.now().Add(30*time.Minute), GithubResourceCore))
	if _, err := budget.admit(context.Background(), "", GithubResourceCore); err == nil {
		t.Fatal("refused while the quota is spent")
	}
	clock.advance(quotaRecheckAfter + time.Second)
	if waited, err := budget.admit(context.Background(), "", GithubResourceCore); waited || err != nil {
		t.Fatalf("one read is let through to hear the quota again: %v, %v", waited, err)
	}
	if _, err := budget.admit(context.Background(), "", GithubResourceCore); err == nil {
		t.Fatal("and the next waits for what that read heard")
	}
	clock.advance(time.Hour)
	if waited, err := budget.admit(context.Background(), "", GithubResourceCore); waited || err != nil {
		t.Fatalf("after the reset: %v, %v", waited, err)
	}
	if _, _, ok := budget.left("", GithubResourceCore); ok {
		t.Fatal("a quota that reset is forgotten")
	}
}

func TestEveryAnswerFeedsTheOneBudget(t *testing.T) {
	t.Parallel()
	clock := &quotaClock{at: time.Now()}
	gh := makeFakeGhApi()
	gh.remaining, gh.reset = 480, clock.now().Add(30*time.Minute)
	client := MakeGithubClient(gh.run)
	client.budget.now, client.budget.sleep = clock.now, clock.sleep
	if _, err := client.Run(context.Background(), t.TempDir(), "gh", "api", "repos/a/b/milestones"); err != nil {
		t.Fatal(err)
	}
	if left, limit, ok := client.budget.left("", GithubResourceCore); !ok || left != 479 || limit != 5000 {
		t.Fatalf("what the answer said: %d of %d (%v)", left, limit, ok)
	}
	// Another reader of the same resource, which gets no headers of its own, waits its turn.
	if _, err := client.Run(context.Background(), t.TempDir(), "gh", "run", "list"); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Run(context.Background(), t.TempDir(), "gh", "run", "list", "--branch", "x"); err != nil {
		t.Fatal(err)
	}
	if got := client.Stats(); got.Waited == 0 || len(clock.waited()) == 0 {
		t.Fatalf("a reader waited for the budget: %+v, waits %v", got, clock.waited())
	}
	// A read of the other resource has no word of its own yet: it goes through.
	waits := len(clock.waited())
	if _, err := client.Run(context.Background(), t.TempDir(), "gh", "pr", "list"); err != nil {
		t.Fatal(err)
	}
	if len(clock.waited()) != waits {
		t.Fatalf("the graphql budget is not the core one")
	}
}
