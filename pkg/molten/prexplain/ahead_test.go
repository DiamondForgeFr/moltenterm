// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

// item is a pull request Mission Control saw ready to merge, as the window's trigger sends it.
func (f *fixture) item(n int, updated string) AheadItem {
	return AheadItem{Dir: f.dir, Repo: testRepo, Number: n, HeadOid: headOf(n), UpdatedAt: updated, Tickets: []int{41}}
}

func (f *fixture) ahead(lang string, items ...AheadItem) AheadAnswer {
	return f.svc.Ahead(AheadRequest{Lang: lang, Items: items})
}

// aheadSettled asks, then waits for the runs the ask started.
func (f *fixture) aheadSettled(lang string, items ...AheadItem) AheadAnswer {
	f.t.Helper()
	got := f.ahead(lang, items...)
	f.svc.waitIdle()
	return got
}

var promptPr = regexp.MustCompile(`of pull request (\d+)`)

// ranOn are the pull requests the agent was asked about, in order.
func (a *fakeAgent) ranOn() []int {
	a.lock.Lock()
	defer a.lock.Unlock()
	var rtn []int
	for _, prompt := range a.prompts {
		var n int
		if m := promptPr.FindStringSubmatch(prompt); m != nil {
			fmt.Sscanf(m[1], "%d", &n)
		}
		rtn = append(rtn, n)
	}
	return rtn
}

func (f *fixture) hourSpent() int {
	return len(f.store().Hour)
}

const (
	aWhileAgo  = "2026-12-20T08:00:00Z"
	lessAgo    = "2026-12-20T11:00:00Z"
	justUpdate = "2026-12-20T12:00:00Z"
)

// AC-1: a pull request MoltenTerm sees ready to merge is written with no window open on it and no click: the ask names it,
// and the text is there when a window opens later, with nothing asked of the agent again.
func TestAReadyPullRequestIsWrittenBeforeAnyWindowOpens(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	got := f.aheadSettled("en", f.item(7, justUpdate))
	if got.Started != 1 || got.Waiting != 0 {
		t.Fatalf("the ask: %+v", got)
	}
	if f.agent.count() != 1 {
		t.Fatalf("the agent ran %d times", f.agent.count())
	}
	if f.signalCount() == 0 {
		t.Errorf("the windows were not told that a text was written")
	}
	window := f.get()
	if window.State != StateReady || window.Stale || window.Title != "The cart total is counted once" || window.Head != headOf(7) {
		t.Fatalf("a window that opens later: %+v", window)
	}
	if again := f.getSettled(auto); again.State != StateReady || f.agent.count() != 1 {
		t.Errorf("the window's own open wrote it again: %+v, %d runs", again, f.agent.count())
	}
}

// AC-2: the text is written in the language the interface shows; when the language changes, a ready pull request gets its
// text in the new one, and the first is kept.
func TestTheLanguageOfTheAskIsTheLanguageOfTheText(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	item := f.item(7, justUpdate)
	f.aheadSettled("fr", item)
	if got := f.get(inFrench); got.State != StateReady || !strings.HasPrefix(got.Title, "Le total") || got.Lang != "fr" {
		t.Fatalf("in French: %+v", got)
	}
	if got := f.get(); got.State != StateNone {
		t.Errorf("English was written before it was asked: %+v", got)
	}
	if got := f.aheadSettled("en", item); got.Started != 1 {
		t.Fatalf("the language changed and the ask did not write: %+v", got)
	}
	if got := f.get(); got.State != StateReady || !strings.HasPrefix(got.Title, "The cart") {
		t.Errorf("in English: %+v", got)
	}
	if got := f.get(inFrench); got.State != StateReady || !strings.HasPrefix(got.Title, "Le total") {
		t.Errorf("French was lost: %+v", got)
	}
	if got := f.aheadSettled("fr", item); got != (AheadAnswer{}) || f.agent.count() != 2 {
		t.Errorf("a text that is there was asked again: %+v, %d runs", got, f.agent.count())
	}
}

// AC-3: one text per pull request, head, content and language, whatever asks: many windows at once, refreshes and a restart
// never ask the agent twice, and a new commit makes a new text.
func TestOneTextWhateverAsksAndAnewCommitMakesAnewOne(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	item := f.item(7, justUpdate)
	var windows sync.WaitGroup
	for i := 0; i < 8; i++ {
		windows.Add(1)
		go func() {
			defer windows.Done()
			f.ahead("en", item)
		}()
	}
	windows.Wait()
	f.svc.waitIdle()
	if f.agent.count() != 1 {
		t.Fatalf("eight windows asked, the agent ran %d times", f.agent.count())
	}
	reads := f.gh.count("pr view")
	for i := 0; i < 5; i++ {
		f.clock.Add(2 * time.Minute)
		if got := f.aheadSettled("en", item); got != (AheadAnswer{}) {
			t.Fatalf("refresh %d: %+v", i, got)
		}
	}
	if f.agent.count() != 1 || f.gh.count("pr view") != reads {
		t.Errorf("refreshes asked again: %d runs, %d reads", f.agent.count(), f.gh.count("pr view")-reads)
	}

	saved := f.store()
	restarted := makeFixture(t, func(env *Env) { env.Load = func() StoreFile { return saved } })
	if got := restarted.aheadSettled("en", item); got != (AheadAnswer{}) || restarted.agent.count() != 0 || len(restarted.gh.calls()) != 0 {
		t.Errorf("after a restart: %+v, %d runs, %v", got, restarted.agent.count(), restarted.gh.calls())
	}

	f.gh.update(func(g *fakeGh) { g.prLocked(7).head = headOf(70) })
	moved := item
	moved.HeadOid = headOf(70)
	if got := f.aheadSettled("en", moved); got.Started != 1 || f.agent.count() != 2 {
		t.Fatalf("a new commit: %+v, %d runs", got, f.agent.count())
	}
	if got := f.get(onHead(headOf(70))); got.State != StateReady || got.Stale || got.Head != headOf(70) {
		t.Errorf("the text of the new head: %+v", got)
	}
	if got := f.aheadSettled("en", item); got != (AheadAnswer{}) || f.agent.count() != 2 {
		t.Errorf("the former head was written again: %+v, %d runs", got, f.agent.count())
	}
}

// AC-3: a window that opens while the run started ahead is going joins it: one run, one text.
func TestAWindowThatOpensWhileTheRunGoesJoinsIt(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	release := f.agent.holdRuns(t)
	f.ahead("en", f.item(7, justUpdate))
	<-f.agent.started
	if got := f.get(auto); got.State != StateWriting {
		t.Fatalf("the window while it is written: %+v", got)
	}
	if got := f.ahead("en", f.item(7, justUpdate)); got != (AheadAnswer{Waiting: 1}) {
		t.Errorf("a second ask started another run, or did not say the first one may still fail: %+v", got)
	}
	release()
	f.svc.waitIdle()
	if f.agent.count() != 1 {
		t.Errorf("the agent ran %d times", f.agent.count())
	}
	if got := f.get(); got.State != StateReady {
		t.Errorf("after the run: %+v", got)
	}
}

// AC-4: with the setting turned off nothing is written ahead, nothing is read, and the window's own open writes nothing
// either; the click still works. Unset, it is on (TestAReadyPullRequestIsWrittenBeforeAnyWindowOpens).
func TestTurnedOffNothingIsWrittenAheadAndTheClickStillWorks(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.turnOff()
	if got := f.aheadSettled("en", f.item(7, justUpdate), f.item(8, justUpdate)); got != (AheadAnswer{Waiting: 2}) {
		t.Fatalf("the ask, which the developer may turn on later: %+v", got)
	}
	if got := f.getSettled(auto); got.State != StateNone {
		t.Errorf("the window's open wrote it: %+v", got)
	}
	if f.agent.count() != 0 || len(f.gh.calls()) != 0 {
		t.Fatalf("turned off, the agent ran %d times and gh was called %d times", f.agent.count(), len(f.gh.calls()))
	}
	if got := f.getSettled(explain); got.State != StateReady || f.agent.count() != 1 {
		t.Errorf("the click: %+v, %d runs", got, f.agent.count())
	}
}

// A service with no way to ask the setting writes nothing by itself: the safe side.
func TestWithoutASettingToAskNothingIsWrittenAhead(t *testing.T) {
	t.Parallel()
	f := makeFixture(t, func(env *Env) { env.ExplainOn = nil })
	if got := f.aheadSettled("en", f.item(7, justUpdate)); got != (AheadAnswer{Waiting: 1}) || f.agent.count() != 0 || len(f.gh.calls()) != 0 {
		t.Errorf("%+v, %d runs, %v", got, f.agent.count(), f.gh.calls())
	}
}

// AC-6: the most recently updated are written first; the ones left out for the two runs that go at once are picked up by
// the next ask, with no loop of the service's own.
func TestTheMostRecentlyUpdatedGoFirstAndTheRestAreLeftForTheNextAsk(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	release := f.agent.holdRuns(t)
	items := []AheadItem{f.item(11, aWhileAgo), f.item(12, justUpdate), f.item(13, "2026-12-20T10:00:00Z"), f.item(14, lessAgo)}
	got := f.ahead("en", items...)
	if got.Started != maxJobs || got.Waiting != len(items)-maxJobs {
		t.Fatalf("the ask: %+v", got)
	}
	for i := 0; i < maxJobs; i++ {
		<-f.agent.started
	}
	ran := f.agent.ranOn()
	sort.Ints(ran)
	if fmt.Sprint(ran) != "[12 14]" {
		t.Errorf("the two written first: %v, want the two most recently updated, 12 and 14", ran)
	}
	if again := f.ahead("en", items...); again.Started != 0 || again.Waiting != len(items) {
		t.Errorf("while both run, the others wait and the two that run may still fail: %+v", again)
	}
	release()
	f.svc.waitIdle()
	if next := f.aheadSettled("en", items...); next.Started != 2 || next.Waiting != 0 {
		t.Fatalf("the next ask: %+v", next)
	}
	if f.agent.count() != 4 {
		t.Errorf("%d runs for four pull requests", f.agent.count())
	}
	if last := f.ahead("en", items...); last != (AheadAnswer{}) {
		t.Errorf("an ask with nothing left started something: %+v", last)
	}
}

// AC-6: the caps stay: past the hour's cap nothing is written ahead and nothing is read, the ones left are counted as
// waiting, and an hour later the next ask writes them; the day's cap holds the same.
func TestTheCapsHoldAheadToo(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	for n := 1; n <= maxRunsPerHour; n++ {
		f.getSettled(auto, onPr(n))
	}
	reads := f.gh.count("pr view")
	items := []AheadItem{f.item(50, lessAgo), f.item(51, justUpdate)}
	if got := f.aheadSettled("en", items...); got.Started != 0 || got.Waiting != 2 {
		t.Fatalf("past the hour's cap: %+v", got)
	}
	if f.gh.count("pr view") != reads || f.agent.count() != maxRunsPerHour {
		t.Errorf("a capped ask read the forge or ran the agent: %d reads, %d runs", f.gh.count("pr view")-reads, f.agent.count())
	}
	f.clock.Add(61 * time.Minute)
	if got := f.aheadSettled("en", items...); got.Started != 2 || got.Waiting != 0 {
		t.Fatalf("an hour later: %+v", got)
	}
	if f.hourSpent() != 2 {
		t.Errorf("the hour counts %d automatic runs, want the 2 of the last hour", f.hourSpent())
	}

	day := makeFixture(t)
	n := 0
	for hour := 0; hour < maxRunsPerDay/maxRunsPerHour; hour++ {
		for i := 0; i < maxRunsPerHour; i++ {
			n++
			day.getSettled(auto, onPr(n))
		}
		day.clock.Add(61 * time.Minute)
	}
	if got := day.aheadSettled("en", day.item(900, justUpdate)); got.Started != 0 || got.Waiting != 1 {
		t.Errorf("past the day's cap, with the hour free: %+v", got)
	}
	day.clock.Add(24 * time.Hour)
	if got := day.aheadSettled("en", day.item(900, justUpdate)); got.Started != 1 {
		t.Errorf("the next day: %+v", got)
	}
}

// The click is the developer's: it is not counted in the cap, so a click never takes the room of the ones ahead.
func TestAClickTakesNothingFromWhatIsWrittenAhead(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	for n := 101; n <= 105; n++ {
		f.getSettled(explain, onPr(n))
	}
	for n := 1; n <= maxRunsPerHour; n++ {
		if got := f.aheadSettled("en", f.item(n, justUpdate)); got.Started != 1 || got.Waiting != 0 {
			t.Fatalf("pull request %d after the clicks: %+v", n, got)
		}
	}
}

// AC-6: a failure waits for the wait of any automatic run before it is tried again, and is never a loop: a head is tried
// maxAheadTries times at most, however long the asks go on. The window's open and the click are not bound by that.
func TestAFailureIsNotTriedAgainAheadInALoop(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.agent.setAnswer(func(string) ([]byte, error) { return nil, errors.New("exit status 1") })
	item := f.item(7, justUpdate)
	if got := f.aheadSettled("en", item); got.Started != 1 {
		t.Fatalf("the first try: %+v", got)
	}
	reads := f.gh.count("pr view")
	for i := 0; i < 5; i++ {
		f.clock.Add(time.Minute)
		if got := f.aheadSettled("en", item); got != (AheadAnswer{Waiting: 1}) {
			t.Fatalf("ask %d within the wait: %+v", i, got)
		}
	}
	if f.gh.count("pr view") != reads || f.agent.count() != 1 {
		t.Errorf("a failure was tried again within the wait: %d reads, %d runs", f.gh.count("pr view")-reads, f.agent.count())
	}
	for i := 0; i < 6; i++ {
		f.clock.Add(retryFailed + time.Minute)
		f.aheadSettled("en", item)
	}
	if f.agent.count() != maxAheadTries {
		t.Fatalf("%d tries in all, want %d", f.agent.count(), maxAheadTries)
	}
	reads = f.gh.count("pr view")
	f.clock.Add(24 * time.Hour)
	if got := f.aheadSettled("en", item); got != (AheadAnswer{}) || f.gh.count("pr view") != reads {
		t.Errorf("a head that was tried %d times was tried again: %+v", maxAheadTries, got)
	}

	f.agent.setAnswer(nil)
	if got := f.getSettled(auto); got.State != StateReady {
		t.Errorf("the window's own open, after the wait, does not write: %+v", got)
	}
}

// A final failure (a diff too large) is not tried again ahead, however long after.
func TestAFinalFailureIsNotTriedAgainAhead(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.fail["files"] = errors.New("gh answer too large")
	item := f.item(7, justUpdate)
	f.aheadSettled("en", item)
	if got := f.get(); got.State != StateFailed || got.Reason != ReasonTooLarge || got.Retry {
		t.Fatalf("the failure: %+v", got)
	}
	reads := f.gh.count("api repos/")
	for i := 0; i < 3; i++ {
		f.clock.Add(retryFailed + time.Hour)
		if got := f.aheadSettled("en", item); got != (AheadAnswer{}) {
			t.Fatalf("ask %d: %+v", i, got)
		}
	}
	if f.gh.count("api repos/") != reads || f.agent.count() != 0 {
		t.Errorf("a final failure was tried again ahead")
	}
}

// A failure to read the forge (no network) is waited out the same way, and no cap was spent for it.
func TestAForgeThatDoesNotAnswerIsWaitedOutAhead(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.fail["pr"] = errors.New("gh pr: error connecting to api.github.com")
	item := f.item(7, justUpdate)
	f.aheadSettled("en", item)
	reads := f.gh.count("pr view")
	for i := 0; i < 4; i++ {
		f.clock.Add(time.Minute)
		f.aheadSettled("en", item)
	}
	if f.gh.count("pr view") != reads || f.hourSpent() != 0 {
		t.Errorf("the forge was read again within the wait, or the cap was spent: %d reads, %d spent", f.gh.count("pr view")-reads, f.hourSpent())
	}
	f.gh.update(func(g *fakeGh) { delete(g.fail, "pr") })
	f.clock.Add(retryFailed + time.Minute)
	if got := f.aheadSettled("en", item); got.Started != 1 || f.agent.count() != 1 {
		t.Errorf("after the wait: %+v, %d runs", got, f.agent.count())
	}
}

// AC-7: a pull request from a fork is never written ahead, whether gh says it is one or does not say it is not (a stranger
// must not spend the developer's subscription), it is not tried again, no cap is spent, and its window writes it as it opens.
func TestAPullRequestFromAForkIsNotWrittenAheadButIsWhenItsWindowOpens(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]func(p *fakePr){
		"a fork":                   func(p *fakePr) { p.fork = true },
		"gh does not say it isn't": func(p *fakePr) { p.forkUnsaid = true },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeFixture(t)
			f.gh.update(func(g *fakeGh) { change(g.prLocked(7)) })
			item := f.item(7, justUpdate)
			if got := f.aheadSettled("en", item); got.Started != 1 {
				t.Fatalf("the ask cannot know before it reads: %+v", got)
			}
			if f.agent.count() != 0 || f.hourSpent() != 0 {
				t.Fatalf("a fork was written ahead: %d runs, %d spent", f.agent.count(), f.hourSpent())
			}
			reads := f.gh.count("pr view")
			for i := 0; i < 4; i++ {
				f.clock.Add(retryFailed + time.Minute)
				if got := f.aheadSettled("en", item); got != (AheadAnswer{}) {
					t.Fatalf("ask %d: %+v", i, got)
				}
			}
			if f.gh.count("pr view") != reads {
				t.Errorf("a fork was read again by the ahead asks")
			}
			if got := f.getSettled(auto); got.State != StateReady || f.agent.count() != 1 {
				t.Errorf("the window's open on the fork: %+v, %d runs", got, f.agent.count())
			}
		})
	}
}

// A click that joins the run started ahead is the developer's: it goes on whatever the run reads.
func TestAClickOnAForkThatJoinsTheRunAheadIsNotLost(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).fork = true })
	release := f.holdGh(t)
	f.ahead("en", f.item(7, justUpdate))
	if got := f.get(explain); got.State != StateWriting {
		t.Fatalf("the click: %+v", got)
	}
	release()
	f.svc.waitIdle()
	if got := f.get(); got.State != StateReady || f.agent.count() != 1 {
		t.Errorf("the click was lost: %+v, %d runs", got, f.agent.count())
	}
}

// What the run reads must be the pull request Mission Control saw: a head that moved, a draft, a closed or a merged one end
// the run with no text and no cap spent. A head that was replaced is not read again for that head, and the new head, seen
// by the next read of the projects, is written.
func TestARunAheadWritesOnlyWhatMissionControlSaw(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]func(p *fakePr){
		"a draft": func(p *fakePr) { p.draft = true },
		"closed":  func(p *fakePr) { p.state = "CLOSED" },
		"merged":  func(p *fakePr) { p.state = "MERGED" },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeFixture(t)
			f.gh.update(func(g *fakeGh) { change(g.prLocked(7)) })
			f.aheadSettled("en", f.item(7, justUpdate))
			if f.agent.count() != 0 || f.hourSpent() != 0 {
				t.Errorf("written: %d runs, %d spent", f.agent.count(), f.hourSpent())
			}
		})
	}

	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).head = headOf(99) })
	old := f.item(7, justUpdate)
	f.aheadSettled("en", old)
	if f.agent.count() != 0 || f.hourSpent() != 0 {
		t.Fatalf("a text was written for a head that was not the one seen: %d runs, %d spent", f.agent.count(), f.hourSpent())
	}
	reads := f.gh.count("pr view")
	if got := f.aheadSettled("en", old); got != (AheadAnswer{}) || f.gh.count("pr view") != reads {
		t.Errorf("a head that was replaced was read again: %+v", got)
	}
	seen := old
	seen.HeadOid = headOf(99)
	if got := f.aheadSettled("en", seen); got.Started != 1 || f.agent.count() != 1 {
		t.Errorf("the head Mission Control sees next: %+v, %d runs", got, f.agent.count())
	}
}

// A draft, retried by every ask, is read at most maxAheadTries times: Mission Control's word can be older than gh's, never
// a reason to read for ever.
func TestWhatIsNotReadyIsReadAtMostAFewTimes(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).draft = true })
	for i := 0; i < 10; i++ {
		f.aheadSettled("en", f.item(7, justUpdate))
	}
	if got := f.gh.count("pr view"); got != maxAheadTries {
		t.Errorf("%d reads of a pull request that is not ready, want %d", got, maxAheadTries)
	}
}

// AC-8: the trigger adds no polling of GitHub: a pull request that has its text, that is being written, or that failed
// lately costs no call, however often it is asked about.
func TestAskingAboutWhatNeedsNothingCostsNoCall(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.aheadSettled("en", f.item(7, justUpdate))
	calls := len(f.gh.calls())
	for i := 0; i < 20; i++ {
		f.clock.Add(time.Minute)
		f.ahead("en", f.item(7, justUpdate))
	}
	f.svc.waitIdle()
	if n := len(f.gh.calls()) - calls; n != 0 {
		t.Errorf("a pull request that has its text cost %d calls", n)
	}

	busy := makeFixture(t)
	release := busy.agent.holdRuns(t)
	busy.ahead("en", busy.item(7, justUpdate))
	<-busy.agent.started
	calls = len(busy.gh.calls())
	for i := 0; i < 20; i++ {
		busy.ahead("en", busy.item(7, justUpdate))
	}
	if n := len(busy.gh.calls()) - calls; n != 0 {
		t.Errorf("a pull request being written cost %d calls", n)
	}
	release()
	busy.svc.waitIdle()
}

// AC-9: the run started ahead is the window's own run: the same prompt, from the same sources, cleaned and cut the same
// way, to the project's agent in its text-only form, so what #3129 leaves out stays out.
func TestTheRunAheadSendsWhatTheWindowsRunSends(t *testing.T) {
	t.Parallel()
	body := "The total of a cart was added twice at checkout.\n\napi key: " + fakeAwsKey + "\n\nTests: added one."
	build := func() *fixture {
		f := makeFixture(t)
		f.gh.update(func(g *fakeGh) { g.prLocked(7).body = body })
		return f
	}
	ahead, click := build(), build()
	ahead.aheadSettled("en", ahead.item(7, justUpdate))
	click.getSettled(explain)
	if ahead.agent.count() != 1 || click.agent.count() != 1 {
		t.Fatalf("%d runs ahead, %d for the click", ahead.agent.count(), click.agent.count())
	}
	if ahead.agent.last() != click.agent.last() {
		t.Errorf("the prompt of the run ahead is not the window's:\n%s\n---\n%s", ahead.agent.last(), click.agent.last())
	}
	if strings.Contains(ahead.agent.last(), fakeAwsKey) {
		t.Errorf("a secret reached the agent")
	}
	ahead.agent.lock.Lock()
	defer ahead.agent.lock.Unlock()
	if ahead.agent.agents[0] != "claude" {
		t.Errorf("the project's agent was not the one asked: %v", ahead.agent.agents)
	}
}

// AC-9: a program in a terminal cannot start the writing, nor a remote host; only the windows can.
func TestOnlyTheWindowsMayAskAhead(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	f := makeFixture(t)
	link, err := localroute.MakeLink(e.Router, f.svc.route())
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]any{"lang": "en", "items": []map[string]any{{"dir": f.dir, "repo": testRepo, "number": 7, "headoid": headOf(7), "updatedat": justUpdate}}}
	routetest.MustRefuse(t, link, e.NonWindows(), AheadCommand, data)
	f.svc.waitIdle()
	if f.agent.count() != 0 || len(f.gh.calls()) != 0 {
		t.Fatalf("a refused caller ran something: %d runs, %d calls of gh", f.agent.count(), len(f.gh.calls()))
	}
	answer, errStr := routetest.Ask(t, link, e.Window(), AheadCommand, data)
	if errStr != "" {
		t.Fatalf("the window: %s", errStr)
	}
	got, ok := answer.(map[string]any)
	if !ok || got["started"] != float64(1) || got["waiting"] != float64(0) {
		t.Fatalf("the answer: %#v", answer)
	}
	f.svc.waitIdle()
	if f.agent.count() != 1 {
		t.Errorf("the window's ask ran the agent %d times", f.agent.count())
	}
	if AheadCommand != "moltenprexplainahead" {
		t.Errorf("the name the window's client uses changed: %s", AheadCommand)
	}
}

// An ask that is not well formed starts nothing and reads nothing, and a long list is cut.
func TestAnAskThatIsNotWellFormedStartsNothing(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	good := f.item(7, justUpdate)
	with := func(change func(*AheadItem)) AheadItem {
		it := good
		change(&it)
		return it
	}
	bad := []AheadItem{
		with(func(it *AheadItem) { it.Dir = "relative/folder" }),
		with(func(it *AheadItem) { it.Dir = "" }),
		with(func(it *AheadItem) { it.Repo = "not a repository" }),
		with(func(it *AheadItem) { it.Repo = "../escape/repo" }),
		with(func(it *AheadItem) { it.Number = 0 }),
		with(func(it *AheadItem) { it.Number = -4 }),
		with(func(it *AheadItem) { it.HeadOid = "" }),
		with(func(it *AheadItem) { it.HeadOid = "not-a-commit" }),
	}
	if got := f.aheadSettled("en", bad...); got != (AheadAnswer{}) || len(f.gh.calls()) != 0 || f.agent.count() != 0 {
		t.Errorf("a malformed ask: %+v, %v", got, f.gh.calls())
	}
	for _, lang := range []string{"", "!!", "english please"} {
		if got := f.aheadSettled(lang, good); got != (AheadAnswer{}) || len(f.gh.calls()) != 0 {
			t.Errorf("language %q: %+v", lang, got)
		}
	}
	if got := f.aheadSettled("en"); got != (AheadAnswer{}) {
		t.Errorf("an empty ask: %+v", got)
	}
	f.setAgent("")
	if got := f.aheadSettled("en", good); got != (AheadAnswer{Waiting: 1}) || len(f.gh.calls()) != 0 {
		t.Errorf("a project with no agent that can write, which may get one: %+v, %v", got, f.gh.calls())
	}
}

func TestALongAskIsCutAndEachPullRequestCountsOnce(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	release := f.agent.holdRuns(t)
	var items []AheadItem
	for n := 1; n <= 3*maxAheadItems; n++ {
		items = append(items, f.item(n, justUpdate), f.item(n, justUpdate))
	}
	got := f.ahead("en", items...)
	if got.Started != maxJobs || got.Waiting != maxAheadItems-maxJobs {
		t.Errorf("the ask: %+v, want %d started and %d waiting", got, maxJobs, maxAheadItems-maxJobs)
	}
	release()
	f.svc.waitIdle()
}

// The answer's words are lowercase JSON, as the window's client reads them, and lists reach it as lists.
func TestTheAnswerSpeaksLowercaseJson(t *testing.T) {
	t.Parallel()
	got := mustJSON(t, AheadAnswer{Started: 2, Waiting: 3})
	if got["started"] != float64(2) || got["waiting"] != float64(3) || len(got) != 2 {
		t.Errorf("the answer: %v", got)
	}
	req := mustJSON(t, AheadRequest{Lang: "en", Items: []AheadItem{{Dir: "/p", Repo: testRepo, Number: 7, HeadOid: headOf(7), UpdatedAt: justUpdate, Tickets: []int{41}}}})
	items, ok := req["items"].([]any)
	if !ok || len(items) != 1 {
		t.Fatalf("the request: %v", req)
	}
	item := items[0].(map[string]any)
	for _, key := range []string{"dir", "repo", "number", "headoid", "updatedat", "tickets"} {
		if _, has := item[key]; !has {
			t.Errorf("the item lacks %q: %v", key, item)
		}
	}
}
