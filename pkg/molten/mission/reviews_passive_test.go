// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
)

// passivePr is a pull request of the test project at a head, ending on one check: SUCCESS, FAILURE, or "" for one that
// still runs.
func passivePr(number int, head string, updatedAt string, draft bool, check string) string {
	rollup := `{"name":"build","status":"IN_PROGRESS"}`
	if check != "" {
		rollup = fmt.Sprintf(`{"name":"build","status":"COMPLETED","conclusion":%q}`, check)
	}
	return fmt.Sprintf(`{"number":%d,"title":"pr %d","headRefName":"feature/%d-work","baseRefName":"develop","headRefOid":%q,"isDraft":%t,"updatedAt":%q,"mergeStateStatus":"CLEAN","statusCheckRollup":[%s]}`,
		number, number, number, head, draft, updatedAt, rollup)
}

func passiveList(prs ...string) string {
	return "[" + strings.Join(prs, ",") + "]"
}

const passiveDay = "2026-12-01T10:00:00Z"

// passiveFixture asks as the rail does, on a clock of the test, and ends the queries it starts the way readReports ends
// them, without GitHub.
type passiveFixture struct {
	t       *testing.T
	dir     string
	now     time.Time
	reviews *Reviews
}

func makePassiveFixture(t *testing.T) *passiveFixture {
	t.Helper()
	f := &passiveFixture{t: t, dir: reviewsProject(t, reviewsSfManifest), now: time.Unix(2_000_000, 0)}
	f.reviews = MakeReviews(nil, nil, nil)
	f.reviews.now = func() time.Time { return f.now }
	return f
}

func (f *passiveFixture) after(d time.Duration) {
	f.now = f.now.Add(d)
}

func (f *passiveFixture) ask(prs string) bool {
	f.t.Helper()
	answer := BuildReviews(reviewsSnapshot(f.dir, prs))
	return f.reviews.preparePassiveReports(&answer)
}

func (f *passiveFixture) state() *reviewReportsState {
	f.reviews.lock.Lock()
	defer f.reviews.lock.Unlock()
	return f.reviews.reports[f.dir]
}

func (f *passiveFixture) running() bool {
	f.reviews.lock.Lock()
	defer f.reviews.lock.Unlock()
	state := f.reviews.reports[f.dir]
	return state != nil && state.running
}

func (f *passiveFixture) again() bool {
	f.reviews.lock.Lock()
	defer f.reviews.lock.Unlock()
	state := f.reviews.reports[f.dir]
	return state != nil && state.again
}

// succeed ends the running query as readReports does when GitHub answered: every pull request it was asked for has its
// threads read at the head it had.
func (f *passiveFixture) succeed() {
	f.t.Helper()
	endPassiveQuery(f.t, f.reviews, f.dir, "")
}

// fail ends it as readReports does when GitHub did not answer.
func (f *passiveFixture) fail() {
	f.t.Helper()
	endPassiveQuery(f.t, f.reviews, f.dir, "the test reports could not be read")
}

func endPassiveQuery(t *testing.T, reviews *Reviews, dir string, failure string) {
	t.Helper()
	_, asked := reviews.takeQuery(dir)
	if len(asked) == 0 {
		t.Fatalf("no query is running for %s", dir)
	}
	if failure == "" {
		threads := map[int]ReviewThreads{}
		for _, pr := range asked {
			threads[pr.Number] = ReviewThreads{Read: true}
		}
		reviews.storeThreadsAndParts(dir, threads, nil, true, asked)
	} else {
		reviews.keepThreadsOfUnchangedHeads(dir, asked)
	}
	if again := reviews.storeReports(dir, nil, nil, failure); again {
		t.Fatalf("a query the rail started is followed by another one")
	}
}

func TestPassiveReadStartsOneQueryForAnUnreadGreenPr(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	if !f.ask(prs) {
		t.Fatal("a green pull request whose threads were never read starts the query")
	}
	state := f.state()
	if state == nil || !state.running || len(state.queryFor) != 1 || state.queryFor[0].Number != 10 || state.queryFor[0].HeadOid != "h1" {
		t.Fatalf("the query is the panel's own, for the listed pull requests: %+v", state)
	}
	if state.repoRef == "" || state.key == "" {
		t.Fatalf("the state is the one prepareReports makes: %+v", state)
	}
	f.after(time.Minute)
	if f.ask(prs) {
		t.Fatal("never two queries at once")
	}
	pushed := passiveList(passivePr(10, "h2", "2026-12-02T10:00:00Z", false, "SUCCESS"))
	if f.ask(pushed) {
		t.Fatal("a head pushed while the query runs waits for it to end")
	}
	if f.again() {
		t.Fatal("a rail ask that finds the query running asks for no other one to follow")
	}
	f.succeed()
	if !f.ask(pushed) {
		t.Fatal("the head pushed meanwhile is read at the next ask")
	}
	f.succeed()
}

func TestPassiveReadNeverRepeatsAtTheSameHead(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	if !f.ask(prs) {
		t.Fatal("the first ask starts the query")
	}
	f.succeed()
	for _, wait := range []time.Duration{time.Second, time.Minute, time.Hour, 48 * time.Hour} {
		f.after(wait)
		if f.ask(prs) {
			t.Fatalf("the threads were read at this head: nothing starts %v later", wait)
		}
	}
	commented := strings.Replace(prs, passiveDay, "2026-12-03T09:00:00Z", 1)
	if f.ask(commented) {
		t.Fatal("a comment that moved the update time of the pull request is no reason to read it again")
	}
	if f.running() {
		t.Fatal("no query runs")
	}
}

func TestPassiveReadStartsOneQueryForANewHead(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	first := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	next := passiveList(passivePr(10, "h2", "2026-12-02T10:00:00Z", false, "SUCCESS"))
	if !f.ask(first) {
		t.Fatal("the first head starts the query")
	}
	f.succeed()
	f.after(5 * time.Second)
	if f.ask(next) {
		t.Fatal("two queries of a project are 10 s apart at the least")
	}
	f.after(6 * time.Second)
	if !f.ask(next) {
		t.Fatal("a new commit is read once its checks are green")
	}
	f.succeed()
	f.after(time.Hour)
	if f.ask(next) {
		t.Fatal("and once only")
	}
}

func TestPassiveReadWaitsForTheChecksAndLeavesDraftsAlone(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		pr   string
		want bool
	}{
		{"a green pull request", passivePr(10, "h1", passiveDay, false, "SUCCESS"), true},
		{"a pull request without checks", `{"number":10,"title":"p","headRefName":"feature/10-work","baseRefName":"develop","headRefOid":"h1","updatedAt":"` + passiveDay + `","mergeStateStatus":"CLEAN"}`, true},
		{"a draft", passivePr(10, "h1", passiveDay, true, "SUCCESS"), false},
		{"a red check", passivePr(10, "h1", passiveDay, false, "FAILURE"), false},
		{"a check that runs", passivePr(10, "h1", passiveDay, false, ""), false},
		{"a head nobody knows", passivePr(10, "", passiveDay, false, "SUCCESS"), false},
	}
	for _, c := range cases {
		f := makePassiveFixture(t)
		if got := f.ask(passiveList(c.pr)); got != c.want {
			t.Errorf("%s: starts %v, want %v", c.name, got, c.want)
		}
		if !c.want && f.state() != nil {
			t.Errorf("%s: no state is made for a read that does not start", c.name)
		}
	}
}

func TestPassiveReadStartsForTheOneGreenPrAmongOthers(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	prs := passiveList(
		passivePr(10, "h1", "2026-12-03T10:00:00Z", false, "FAILURE"),
		passivePr(11, "h2", "2026-12-02T10:00:00Z", true, "SUCCESS"),
		passivePr(12, "h3", "2026-12-01T10:00:00Z", false, "SUCCESS"))
	if !f.ask(prs) {
		t.Fatal("the green one starts the query")
	}
	if got := len(f.state().queryFor); got != 3 {
		t.Fatalf("the query reads every listed pull request, as the panel's does: %d", got)
	}
	f.succeed()
	if f.ask(prs) {
		t.Fatal("every pull request of the query was read at its head")
	}
	turned := strings.Replace(prs, passivePr(10, "h1", "2026-12-03T10:00:00Z", false, "FAILURE"), passivePr(10, "h1", "2026-12-03T10:00:00Z", false, "SUCCESS"), 1)
	f.after(time.Hour)
	if f.ask(turned) {
		t.Fatal("a pull request whose checks turn green after the query read its threads at this head needs no other read")
	}
}

// The query reads the first maxReviewReportPrs pull requests: a green one past them would stay unread whatever the
// query did, and would start it again every ten minutes.
func TestPassiveReadLooksOnlyAtThePullRequestsTheQueryReads(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	list := []string{}
	for i := 0; i < maxReviewReportPrs; i++ {
		updated := fmt.Sprintf("2026-12-%02dT10:00:00Z", 28-i%27)
		list = append(list, passivePr(100+i, fmt.Sprintf("h%d", i), updated, false, "FAILURE"))
	}
	list = append(list, passivePr(10, "old", "2026-01-01T10:00:00Z", false, "SUCCESS"))
	if f.ask(passiveList(list...)) {
		t.Fatal("the green pull request is past the ones the query reads")
	}
}

func TestPassiveReadFailureWaitsTenMinutes(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	if !f.ask(prs) {
		t.Fatal("the first ask starts the query")
	}
	f.fail()
	if f.state().err == "" {
		t.Fatal("the failure is told as any failed read is")
	}
	for _, wait := range []time.Duration{time.Minute, 8 * time.Minute, 59 * time.Second} {
		f.after(wait)
		if f.ask(prs) {
			t.Fatalf("a failed read is not asked again after %v", wait)
		}
	}
	f.after(time.Second)
	if !f.ask(prs) {
		t.Fatal("ten minutes after, it is asked again")
	}
	f.fail()
	f.after(9 * time.Minute)
	if f.ask(prs) {
		t.Fatal("and ten minutes again after a second failure")
	}
	f.after(time.Minute)
	if !f.ask(prs) {
		t.Fatal("ten minutes after the second failure")
	}
	f.succeed()
	f.after(time.Hour)
	if f.ask(prs) {
		t.Fatal("a read that came is not asked again")
	}
}

// A pull request that was a draft when the query failed does not start another one the minute it is marked ready.
func TestPassiveReadFailureHoldsForTheDraftsOfTheQueryToo(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	if !f.ask(passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"), passivePr(11, "d1", "2026-11-30T10:00:00Z", true, "SUCCESS"))) {
		t.Fatal("the green pull request starts the query")
	}
	f.fail()
	f.after(time.Minute)
	if f.ask(passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"), passivePr(11, "d1", "2026-11-30T10:00:00Z", false, "SUCCESS"))) {
		t.Fatal("the draft marked ready was asked with the others a minute ago")
	}
}

func TestPassiveReadForgetsThePullRequestsThatLeft(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	if !f.ask(prs) {
		t.Fatal("the first ask starts the query")
	}
	f.succeed()
	f.reviews.lock.Lock()
	known := len(f.reviews.passiveAsked[f.dir])
	f.reviews.lock.Unlock()
	if known != 1 {
		t.Fatalf("the head asked is kept: %d", known)
	}
	f.after(time.Minute)
	if f.ask(passiveList()) {
		t.Fatal("no pull request, no read")
	}
	f.reviews.lock.Lock()
	_, kept := f.reviews.passiveAsked[f.dir]
	f.reviews.lock.Unlock()
	if kept {
		t.Fatal("a project with no pull request keeps no asked head")
	}
}

func TestPassiveAskedHeadsAreBounded(t *testing.T) {
	t.Parallel()
	reviews := MakeReviews(nil, nil, nil)
	now := time.Unix(2_000_000, 0)
	prs := []ReviewPr{{Number: 1, HeadOid: "h1"}}
	reviews.lock.Lock()
	defer reviews.lock.Unlock()
	for i := 0; i < maxPassiveProjects+3; i++ {
		reviews.markAskedLocked(fmt.Sprintf("/synthetic/project-%d", i), prs, now.Add(time.Duration(i)*time.Second))
	}
	if got := len(reviews.passiveAsked); got != maxPassiveProjects {
		t.Fatalf("%d projects kept, want %d", got, maxPassiveProjects)
	}
	if _, ok := reviews.passiveAsked["/synthetic/project-0"]; ok {
		t.Fatal("the project asked longest ago is the one forgotten")
	}
	if _, ok := reviews.passiveAsked[fmt.Sprintf("/synthetic/project-%d", maxPassiveProjects+2)]; !ok {
		t.Fatal("the newest is kept")
	}
}

// More followed projects than the table of reports holds: the rail's asks go round them every minute, and none of them
// evicts another, or the evicted one would read again at each round.
func TestPassiveReadOfMoreProjectsThanTheTableDoesNotLoop(t *testing.T) {
	t.Parallel()
	reviews := MakeReviews(nil, nil, nil)
	now := time.Unix(2_000_000, 0)
	reviews.now = func() time.Time { return now }
	base := reviewsProject(t, reviewsSfManifest)
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	dirs := make([]string, maxProjects+5)
	for i := range dirs {
		dirs[i] = fmt.Sprintf("/synthetic/project-%d", i)
	}
	starts := map[string]int{}
	for round := 0; round < 14; round++ {
		for _, dir := range dirs {
			answer := BuildReviews(reviewsSnapshot(base, prs))
			answer.Dir = dir
			if reviews.preparePassiveReports(&answer) {
				starts[dir]++
				endPassiveQuery(t, reviews, dir, "")
			}
		}
		now = now.Add(time.Minute)
	}
	total, repeated := 0, 0
	for _, n := range starts {
		total += n
		if n != 1 {
			repeated++
		}
	}
	if total != maxProjects || repeated != 0 {
		t.Fatalf("%d reads over 14 rounds of %d projects (%d read more than once), want one for each of the %d the table holds", total, len(dirs), repeated, maxProjects)
	}
	for _, dir := range dirs[maxProjects:] {
		if _, ok := reviews.reports[dir]; ok {
			t.Errorf("%s took a place of the table from a project", dir)
		}
	}
}

// What was asked survives evictLocked: a project the panel's asks pushed out of the table is not read again by the rail
// at its next round, only by the retry's rule.
func TestPassiveAskedHeadsSurviveTheEvictionOfTheReports(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	if !f.ask(prs) {
		t.Fatal("the first ask starts the query")
	}
	f.succeed()
	f.reviews.lock.Lock()
	f.reviews.evictLocked()
	gone := f.reviews.reports[f.dir] == nil
	f.reviews.lock.Unlock()
	if !gone {
		t.Fatal("the project was evicted")
	}
	f.after(2 * time.Minute)
	if f.ask(prs) {
		t.Fatal("the head was asked two minutes ago: the eviction does not make it asked again")
	}
	f.after(8 * time.Minute)
	if !f.ask(prs) {
		t.Fatal("ten minutes after it was asked, the threads that the eviction took are read again")
	}
}

// The state an ask creates is the table's: the panel's own ask finds a query that runs and joins it as it always did.
func TestPassiveQueryIsTheOneThePanelJoins(t *testing.T) {
	t.Parallel()
	f := makePassiveFixture(t)
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	if !f.ask(prs) {
		t.Fatal("the first ask starts the query")
	}
	answer := BuildReviews(reviewsSnapshot(f.dir, strings.Replace(prs, passiveDay, "2026-12-04T10:00:00Z", 1)))
	if f.reviews.prepareReports(&answer, false) {
		t.Fatal("the panel's ask does not start a second query while the rail's runs")
	}
	if !f.again() {
		t.Fatal("the panel's ask tells it that the pull requests changed meanwhile, as it does for its own query")
	}
}

// passiveGithub is a project whose origin is on GitHub, whose pull request 10 is green at the head h1, and a fake gh that
// counts the reports queries it answers.
type passiveGithub struct {
	dir       string
	reviews   *Reviews
	graphql   atomic.Int32
	published chan ReviewsAnswer
}

func makePassiveGithub(t *testing.T) *passiveGithub {
	t.Helper()
	dir := makeGitFlowRepo(t)
	os.WriteFile(filepath.Join(dir, ".saasfoundry.json"), []byte(reviewsSfManifest), 0644)
	gitRun(t, dir, "remote", "add", "origin", "https://github.com/acme/app.git")
	g := &passiveGithub{dir: dir, published: make(chan ReviewsAnswer, 16)}
	prs := passiveList(passivePr(10, "h1", passiveDay, false, "SUCCESS"))
	run := func(ctx context.Context, d string, name string, args ...string) ([]byte, error) {
		if name != "gh" {
			return plainRunner(ctx, d, name, args...)
		}
		switch {
		case args[0] == "repo":
			return []byte(`{"nameWithOwner":"acme/app","url":"https://github.com/acme/app"}`), nil
		case isCollectQuery(args):
			return collectAnswerFromGh(prs, "[]", "[]"), nil
		case args[0] == "pr":
			return []byte(prs), nil
		case args[0] == "api" && args[1] == "graphql":
			g.graphql.Add(1)
			return []byte(`{"data":{"repository":{"p10":{"comments":{"nodes":[]},"reviewThreads":{"totalCount":0,"nodes":[]}}}}}`), nil
		}
		return []byte(`[]`), nil
	}
	collector := testCollector(t, "", run, nil)
	g.reviews = MakeReviews(collector, run, func(a ReviewsAnswer) {
		select {
		case g.published <- a:
		default:
		}
	})
	// Generous: it only bounds a failing run.
	deadline := time.Now().Add(time.Minute)
	for time.Now().Before(deadline) {
		answer, err := g.reviews.Get(ReviewsRequest{Dir: dir, Passive: true})
		if err != nil {
			t.Fatal(err)
		}
		snap, _ := collector.Cached(filepath.Clean(dir))
		if answer.State == GithubStateOk && snap.Git != nil && !snap.Refreshing {
			return g
		}
		time.Sleep(testPoll)
	}
	t.Fatal("the collector did not read GitHub")
	return nil
}

func (g *passiveGithub) hasState() bool {
	g.reviews.lock.Lock()
	defer g.reviews.lock.Unlock()
	return g.reviews.reports[filepath.Clean(g.dir)] != nil
}

func (g *passiveGithub) askedAt() time.Time {
	g.reviews.lock.Lock()
	defer g.reviews.lock.Unlock()
	if state := g.reviews.reports[filepath.Clean(g.dir)]; state != nil {
		return state.askedAt
	}
	return time.Time{}
}

func (g *passiveGithub) waitPublished(t *testing.T) ReviewsAnswer {
	t.Helper()
	select {
	case answer := <-g.published:
		return answer
	case <-time.After(time.Minute):
		t.Fatal("the reports were not published")
	}
	return ReviewsAnswer{}
}

// FR-REV-039 AC-1: the rail's ask of a window brings the threads of a green pull request, and the answer that says them
// comes as the event every view already follows.
func TestPassiveAskOfAWindowReadsTheThreadsOnce(t *testing.T) {
	t.Parallel()
	g := makePassiveGithub(t)
	if g.hasState() || g.graphql.Load() != 0 {
		t.Fatalf("the polling asks of a program read nothing: %d queries", g.graphql.Load())
	}
	answer, err := g.reviews.Get(ReviewsRequest{Dir: g.dir, Passive: true, window: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(answer.Ready) != 1 || answer.Ready[0].Threads.Read {
		t.Fatalf("the answer of the ask is the collector's, the threads come after: %+v", answer.Ready)
	}
	published := g.waitPublished(t)
	if len(published.Ready) != 1 || !published.Ready[0].Threads.Read || published.Ready[0].Threads.Unresolved != 0 {
		t.Fatalf("the published answer has the threads read: %+v", published.Ready)
	}
	if g.graphql.Load() != 1 {
		t.Fatalf("one query: %d", g.graphql.Load())
	}
	before := g.askedAt()
	if again, _ := g.reviews.Get(ReviewsRequest{Dir: g.dir, Passive: true, window: true}); !again.Ready[0].Threads.Read {
		t.Fatalf("the next ask has the threads: %+v", again.Ready)
	}
	if g.askedAt() != before {
		t.Fatal("the next ask starts no query")
	}
}

// A request says nothing of who sent it: the route reads that from the link, and only a window's rail ask reads.
func TestPassiveAskOfAProgramInATerminalStartsNoRead(t *testing.T) {
	t.Parallel()
	g := makePassiveGithub(t)
	handler := (&routeLink{reviews: g.reviews}).route().Handler
	for name, caller := range map[string]localroute.Caller{"terminal": terminalCaller, "electron": electronCaller, "nobody": {}} {
		answer, err := handler(context.Background(), ReviewsCommand, caller, map[string]any{"dir": g.dir, "passive": true, "window": true})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if reviews, ok := answer.(ReviewsAnswer); !ok || len(reviews.Ready) != 1 {
			t.Fatalf("%s still reads what the collector knows: %#v", name, answer)
		}
		if g.hasState() || g.graphql.Load() != 0 {
			t.Fatalf("%s started a read: %d queries", name, g.graphql.Load())
		}
	}
	if _, err := handler(context.Background(), ReviewsCommand, windowCaller, map[string]any{"dir": g.dir, "passive": true}); err != nil {
		t.Fatal(err)
	}
	published := g.waitPublished(t)
	if len(published.Ready) != 1 || !published.Ready[0].Threads.Read || g.graphql.Load() != 1 {
		t.Fatalf("a window's ask reads once: %d queries, %+v", g.graphql.Load(), published.Ready)
	}
}
