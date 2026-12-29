// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"errors"
	"testing"
	"time"
)

// reached waits for a run to arrive where a test holds it. The deadline only bounds a run that never comes.
func reached(t *testing.T, arrived <-chan struct{}) {
	t.Helper()
	select {
	case <-arrived:
	case <-time.After(time.Minute):
		t.Fatalf("no run reached the place the test holds it")
	}
}

// #3140 review finding 2: the explanations turned off stop a run that was started before: before it takes a place in the
// cap, and again before the agent starts. It ends with no text, no place in the cap, no try counted and no failure shown, so
// turned on again the pull request is written as if nothing had happened.
func TestTurnedOffWhileARunGoesItStopsCleanly(t *testing.T) {
	t.Parallel()
	item := func(f *fixture) AheadItem { return f.item(7, justUpdate) }
	settled := func(t *testing.T, f *fixture) {
		t.Helper()
		f.svc.waitIdle()
		if f.agent.count() != 0 {
			t.Fatalf("the agent ran %d times after the setting was turned off", f.agent.count())
		}
		if f.hourSpent() != 0 || f.store().Runs != 0 {
			t.Errorf("the run kept its place in the cap: %d in the hour, %d in the day", f.hourSpent(), f.store().Runs)
		}
		if got := f.get(); got.State != StateNone || got.Reason != "" {
			t.Errorf("a window shows a failure or a text for a run that was stopped: %+v", got)
		}
		if n := f.tries(7, "en"); n != 0 {
			t.Errorf("the stopped run counted %d tries", n)
		}
	}

	t.Run("while it reads the pull request, whatever the number of times", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		for i := 0; i <= maxAheadTries; i++ {
			release := f.holdGh(t)
			if got := f.ahead("en", item(f)); got.Started != 1 {
				t.Fatalf("stop %d: the ask started %+v", i, got)
			}
			f.turnOff()
			release()
			settled(t, f)
			if n := f.gh.count("api repos/"); n != 0 {
				t.Fatalf("stop %d: the run went on to take a place and read the diff: %d reads", i, n)
			}
			f.turnOn()
			f.clock.Add(time.Minute)
		}
		f.gh.update(func(g *fakeGh) { g.hold = nil })
		if got := f.aheadSettled("en", item(f)); got.Started != 1 || f.agent.count() != 1 {
			t.Fatalf("turned on again, the pull request is not written: %+v, %d runs", got, f.agent.count())
		}
	})

	t.Run("while it reads the diff, after it took its place", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		release, arrived := f.holdFiles(t)
		if got := f.ahead("en", item(f)); got.Started != 1 {
			t.Fatalf("the ask: %+v", got)
		}
		reached(t, arrived)
		if f.hourSpent() != 1 {
			t.Fatalf("the run is at the diff and holds %d places", f.hourSpent())
		}
		f.turnOff()
		release()
		settled(t, f)
		f.turnOn()
		f.gh.update(func(g *fakeGh) { g.holdFiles = nil })
		if got := f.aheadSettled("en", item(f)); got.Started != 1 || f.agent.count() != 1 || f.hourSpent() != 1 {
			t.Errorf("turned on again: %+v, %d runs, %d places", got, f.agent.count(), f.hourSpent())
		}
	})

	t.Run("the run a window started as it opened", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		release := f.holdGh(t)
		if got := f.get(auto); got.State != StateNone {
			t.Fatalf("the window: %+v", got)
		}
		f.turnOff()
		release()
		settled(t, f)
	})

	t.Run("a click that joined the run goes on, whatever the setting says", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		release := f.holdGh(t)
		f.ahead("en", item(f))
		f.turnOff()
		if got := f.get(explain); got.State != StateWriting {
			t.Fatalf("the click: %+v", got)
		}
		release()
		f.svc.waitIdle()
		if got := f.get(); got.State != StateReady || f.agent.count() != 1 {
			t.Errorf("the developer's click was lost: %+v, %d runs", got, f.agent.count())
		}
		if f.hourSpent() != 0 {
			t.Errorf("a click took a place in the cap: %d", f.hourSpent())
		}
	})
}

// #3140 review finding 3: what an ask leaves for a later one is told as waiting, so the window asks again on the next answer
// of the rail: the setting turned on again, an agent that appears, a failure whose wait has passed. What will never be
// written is not waiting, so the window does not ask for ever.
func TestWhatALaterAskMayWriteIsToldAsWaiting(t *testing.T) {
	t.Parallel()
	t.Run("turned off, then on", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		f.turnOff()
		if got := f.aheadSettled("en", f.item(7, justUpdate)); got != (AheadAnswer{Waiting: 1}) {
			t.Fatalf("off: %+v", got)
		}
		f.turnOn()
		if got := f.aheadSettled("en", f.item(7, justUpdate)); got.Started != 1 || f.agent.count() != 1 {
			t.Errorf("on again: %+v, %d runs", got, f.agent.count())
		}
	})

	t.Run("no agent, then one", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		f.setAgent("")
		if got := f.aheadSettled("en", f.item(7, justUpdate)); got != (AheadAnswer{Waiting: 1}) {
			t.Fatalf("no agent: %+v", got)
		}
		f.setAgent("claude")
		if got := f.aheadSettled("en", f.item(7, justUpdate)); got.Started != 1 || f.agent.count() != 1 {
			t.Errorf("an agent: %+v, %d runs", got, f.agent.count())
		}
	})

	t.Run("a failure, until its wait has passed", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		f.agent.setAnswer(func(string) ([]byte, error) { return nil, errors.New("exit status 1") })
		item := f.item(7, justUpdate)
		if got := f.aheadSettled("en", item); got.Started != 1 {
			t.Fatalf("the first try: %+v", got)
		}
		f.clock.Add(time.Minute)
		if got := f.aheadSettled("en", item); got != (AheadAnswer{Waiting: 1}) {
			t.Fatalf("within the wait: %+v", got)
		}
		f.agent.setAnswer(nil)
		f.clock.Add(retryFailed)
		if got := f.aheadSettled("en", item); got.Started != 1 || f.agent.count() != 2 {
			t.Errorf("after the wait: %+v, %d runs", got, f.agent.count())
		}
		if got := f.aheadSettled("en", item); got != (AheadAnswer{}) {
			t.Errorf("a pull request that has its text is still waiting: %+v", got)
		}
	})

	t.Run("a forge that did not answer, until its wait has passed", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		f.gh.fail["pr"] = errors.New("gh pr: error connecting to api.github.com")
		item := f.item(7, justUpdate)
		f.aheadSettled("en", item)
		f.clock.Add(time.Minute)
		if got := f.aheadSettled("en", item); got != (AheadAnswer{Waiting: 1}) {
			t.Errorf("within the wait: %+v", got)
		}
	})

	t.Run("what will not be written is not waiting", func(t *testing.T) {
		t.Parallel()
		f := makeFixture(t)
		f.gh.fail["files"] = errors.New("gh answer too large")
		item := f.item(7, justUpdate)
		f.aheadSettled("en", item)
		if got := f.ahead("en", item); got != (AheadAnswer{}) {
			t.Errorf("a final failure is waiting: %+v", got)
		}
		fork := makeFixture(t)
		fork.gh.update(func(g *fakeGh) { g.prLocked(7).fork = true })
		fork.aheadSettled("en", fork.item(7, justUpdate))
		if got := fork.ahead("en", fork.item(7, justUpdate)); got != (AheadAnswer{}) {
			t.Errorf("a fork is waiting: %+v", got)
		}
	})
}

// #3140 review finding 6: a head is tried maxAheadTries times in a language, not in all of them: the interface changing
// language does not use up the tries of the language it had, and a pull request that could not be written in one language
// is still tried in the other. A fork is a fork in every language.
func TestTriesAreCountedPerHeadAndLanguage(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).draft = true })
	for _, lang := range []string{"en", "fr"} {
		for i := 0; i < 10; i++ {
			f.aheadSettled(lang, f.item(7, justUpdate))
		}
	}
	if got := f.gh.count("pr view"); got != 2*maxAheadTries {
		t.Errorf("%d reads of a pull request that is not ready, want %d in each of two languages", got, 2*maxAheadTries)
	}
	if f.tries(7, "en") != maxAheadTries || f.tries(7, "fr") != maxAheadTries {
		t.Errorf("tries: %d in English, %d in French", f.tries(7, "en"), f.tries(7, "fr"))
	}

	fork := makeFixture(t)
	fork.gh.update(func(g *fakeGh) { g.prLocked(7).fork = true })
	fork.aheadSettled("en", fork.item(7, justUpdate))
	reads := fork.gh.count("pr view")
	if got := fork.aheadSettled("fr", fork.item(7, justUpdate)); got != (AheadAnswer{}) || fork.gh.count("pr view") != reads {
		t.Errorf("a fork found in English was read again in French: %+v", got)
	}
}

// The tries of a pull request stay bounded however many heads and languages it goes through, and the head being tried keeps
// its count when the bound is passed.
func TestTheTriesOfAPullRequestStayBounded(t *testing.T) {
	t.Parallel()
	p := &prState{}
	for i := 0; i < 200; i++ {
		for _, lang := range []string{"en", "fr", "de"} {
			p.tryAhead(headOf(i), lang)
		}
		if len(p.aheadTries) > maxOlderHeads+1 {
			t.Fatalf("%d counts after %d heads", len(p.aheadTries), i+1)
		}
	}
	head := headOf(1000)
	full := &prState{aheadTries: map[aheadKey]int{}}
	for i := 0; i < maxOlderHeads-1; i++ {
		full.aheadTries[aheadKey{head: headOf(i), lang: "en"}] = 1
	}
	full.aheadTries[aheadKey{head: head, lang: "en"}] = maxAheadTries - 1
	full.tryAhead(head, "en")
	if full.aheadTried(head, "en") != maxAheadTries || len(full.aheadTries) != 1 {
		t.Errorf("the head being tried lost its count when the bound was passed: %d, %v", full.aheadTried(head, "en"), full.aheadTries)
	}
	p.tryAhead(head, "en")
	p.giveUpAhead(head)
	if p.aheadTried(head, "fr") != maxAheadTries {
		t.Errorf("a head given up is tried in another language: %d", p.aheadTried(head, "fr"))
	}
	p.refundAhead(head, "fr")
	if p.aheadTried(head, "fr") != maxAheadTries {
		t.Errorf("a refund took a try off the head that was given up")
	}
}

// #3140 review finding 7: two runs that both saw room for one more in the cap are told apart when they claim it: the one that
// is refused wrote nothing, took no place and keeps all its tries.
func TestARunRefusedAtTheCapKeepsItsTry(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	for n := 1; n < maxRunsPerHour; n++ {
		f.getSettled(auto, onPr(n))
	}
	if f.hourSpent() != maxRunsPerHour-1 {
		t.Fatalf("%d places spent, want %d", f.hourSpent(), maxRunsPerHour-1)
	}
	release := f.holdGh(t)
	got := f.ahead("en", f.item(50, lessAgo), f.item(51, justUpdate))
	if got.Started != 2 || got.Waiting != 0 {
		t.Fatalf("both saw room: %+v", got)
	}
	release()
	f.svc.waitIdle()
	if f.hourSpent() != maxRunsPerHour {
		t.Errorf("%d places spent, want the cap's %d and no more", f.hourSpent(), maxRunsPerHour)
	}
	written, refused := 0, 0
	for _, n := range []int{50, 51} {
		switch tries := f.tries(n, "en"); tries {
		case 1:
			written++
		case 0:
			refused++
		default:
			t.Errorf("pull request %d counted %d tries", n, tries)
		}
	}
	if written != 1 || refused != 1 || f.agent.count() != maxRunsPerHour {
		t.Errorf("%d written, %d refused with their try given back, %d runs of the agent", written, refused, f.agent.count())
	}
	f.clock.Add(61 * time.Minute)
	if got := f.aheadSettled("en", f.item(50, lessAgo), f.item(51, justUpdate)); got.Started != 1 || got.Waiting != 0 {
		t.Errorf("an hour later the refused one is written: %+v", got)
	}
}
