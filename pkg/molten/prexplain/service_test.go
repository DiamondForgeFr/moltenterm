// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func mustJSON(t *testing.T, v any) map[string]any {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var rtn map[string]any
	if err := json.Unmarshal(data, &rtn); err != nil {
		t.Fatal(err)
	}
	return rtn
}

// AC-4: nothing is written by itself unless the developer turned the explanations on and agreed; the ask costs
// nothing then: no read of the forge, no run of the agent.
func TestNothingIsWrittenByItselfWithoutTheAgreement(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	got := f.getSettled(auto)
	if got.State != StateNone || got.Title != "" || got.Reason != "" {
		t.Errorf("without the agreement: %+v", got)
	}
	if f.agent.count() != 0 || len(f.gh.calls()) != 0 {
		t.Errorf("without the agreement the agent ran %d times and gh was called %d times", f.agent.count(), len(f.gh.calls()))
	}
}

// AC-4: with the agreement, the window's open asks for the text and it is written by itself.
func TestItIsWrittenByItselfWhenTheExplanationsAreAgreed(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	got := f.getSettled(auto)
	if got.State != StateReady || got.Stale || got.Lang != "en" {
		t.Fatalf("written by itself: %+v", got)
	}
	if got.Title != "The cart total is counted once" || got.Goal == "" || got.Done == "" {
		t.Errorf("the plain part: %+v", got)
	}
	if got.Tech == nil || got.Tech.Cause == "" || got.Tech.Fix == "" || got.Tech.Tests == "" {
		t.Errorf("the technical part of a defect: %+v", got.Tech)
	}
	if got.Tech.Approach != "" || got.Tech.Changes != "" || got.Tech.Left != "" {
		t.Errorf("a row the answer did not give is shown: %+v", got.Tech)
	}
	if f.signalCount() == 0 {
		t.Errorf("the windows were not told that the text was written")
	}
	f.lock.Lock()
	uses := append([]string(nil), f.uses...)
	f.lock.Unlock()
	if len(uses) != 1 || uses[0] != "claude" {
		t.Errorf("the agent's time was not recorded: %v", uses)
	}
}

// AC-4: the developer's click asks for this pull request alone, and works without the setting.
func TestTheClickWritesWithoutTheSetting(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	release := f.agent.holdRuns(t)
	first := f.get(explain)
	if first.State != StateWriting {
		t.Fatalf("the click answers at once that it is being written: %+v", first)
	}
	<-f.agent.started
	if again := f.get(); again.State != StateWriting {
		t.Errorf("while it is written: %+v", again)
	}
	release()
	f.svc.waitIdle()
	got := f.get()
	if got.State != StateReady || got.Title == "" {
		t.Errorf("after the click: %+v", got)
	}
	other := f.get(onPr(8))
	if other.State != StateNone {
		t.Errorf("another pull request was written by the click: %+v", other)
	}
}

// AC-5: written once per pull request, head, content and language, and kept on disk; asking again costs nothing.
func TestItIsWrittenOncePerContentAndKeptOnDisk(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.getSettled(auto)
	for i := 0; i < 4; i++ {
		f.clock.Add(2 * time.Minute)
		got := f.getSettled(auto)
		if got.State != StateReady || got.Stale {
			t.Fatalf("ask %d: %+v", i, got)
		}
	}
	if f.agent.count() != 1 {
		t.Fatalf("the same pull request was written %d times", f.agent.count())
	}
	if f.gh.count("pr view") < 2 {
		t.Errorf("the sources are read again after a minute, to see that nothing changed: %d reads", f.gh.count("pr view"))
	}

	// After a restart, the text kept on disk is not written again.
	saved := f.store()
	if len(saved.Entries) != 1 || saved.Entries[0].Title == "" {
		t.Fatalf("what was kept: %+v", saved)
	}
	again := makeFixture(t, func(env *Env) { env.Load = func() StoreFile { return saved } })
	again.setAgreed(true)
	got := again.getSettled(auto)
	if got.State != StateReady || again.agent.count() != 0 {
		t.Errorf("after a restart: %+v, %d runs", got, again.agent.count())
	}
}

// AC-2: the text is in the language of the interface; another language asks for its own text and the first is kept.
func TestEachLanguageHasItsOwnText(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	if en := f.getSettled(explain); en.State != StateReady || !strings.HasPrefix(en.Title, "The cart") {
		t.Fatalf("in English: %+v", en)
	}
	if prompt := f.agent.last(); !strings.Contains(prompt, "in English") || strings.Contains(prompt, "in French") {
		t.Errorf("the prompt names the language:\n%s", prompt)
	}
	fr := f.get(inFrench)
	if fr.State != StateNone || fr.Title != "" {
		t.Fatalf("the English text must not stand for the French one: %+v", fr)
	}
	fr = f.getSettled(inFrench, explain)
	if fr.State != StateReady || fr.Lang != "fr" || !strings.HasPrefix(fr.Title, "Le total") {
		t.Fatalf("in French: %+v", fr)
	}
	if prompt := f.agent.last(); !strings.Contains(prompt, "in French") {
		t.Errorf("the prompt names the language:\n%s", prompt)
	}
	if en := f.get(); en.State != StateReady || !strings.HasPrefix(en.Title, "The cart") || f.agent.count() != 2 {
		t.Errorf("the English text was lost or written again: %+v, %d runs", en, f.agent.count())
	}
	if len(f.store().Entries) != 2 {
		t.Errorf("both texts are kept: %d entries", len(f.store().Entries))
	}
}

// AC-5: a new commit makes a new text; meanwhile the former one comes back marked as such.
func TestANewCommitMakesANewTextAndTheFormerOneIsStale(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.getSettled(auto)
	newHead := fmt.Sprintf("%040x", 0xfeed)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).head = newHead })
	release := f.agent.holdRuns(t)
	f.agent.drain()

	got := f.get(onHead(newHead))
	if got.State != StateReady || !got.Stale || got.Title != "The cart total is counted once" {
		t.Fatalf("before anything is written for the new head: %+v", got)
	}
	f.get(onHead(newHead), auto)
	<-f.agent.started
	got = f.get(onHead(newHead))
	if got.State != StateWriting || !got.Stale || got.Title == "" {
		t.Fatalf("while the new text is written: %+v", got)
	}
	release()
	f.svc.waitIdle()
	got = f.get(onHead(newHead))
	if got.State != StateReady || got.Stale {
		t.Errorf("after: %+v", got)
	}
	if f.agent.count() != 2 {
		t.Errorf("runs: %d", f.agent.count())
	}
	if old := f.get(); old.Stale {
		t.Errorf("the text of the first head is still the first head's: %+v", old)
	}
}

// AC-5: an edited ticket makes a new text, though the head did not move.
func TestAnEditedTicketMakesANewText(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.getSettled(auto)
	f.gh.update(func(g *fakeGh) {
		g.issues[41] = &ghIssue{Number: 41, Title: "The checkout total is wrong", Body: "Customers see a total twice as large.\n\n- A cart of two items costs its price once.", State: "OPEN"}
	})
	f.clock.Add(2 * time.Minute)
	got := f.getSettled(auto)
	if got.State != StateReady || got.Stale || f.agent.count() != 2 {
		t.Fatalf("after the edit: %+v, %d runs", got, f.agent.count())
	}
	if !strings.Contains(f.agent.last(), "A cart of two items costs its price once.") {
		t.Errorf("the edited ticket was not read:\n%s", f.agent.last())
	}
}

// AC-5: a label, a state or a move of the ticket changes nothing of what is read: the text is not written again.
func TestAChangeThatIsNotTheTextWritesNothingAgain(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.getSettled(auto)
	f.gh.update(func(g *fakeGh) {
		g.issues[41] = &ghIssue{
			Number: 41, Title: "The checkout total is wrong (41)", State: "CLOSED", Labels: []ghLabel{{Name: "bug"}, {Name: "ai-testing"}},
			Body: "Customers see a total twice as large as their cart.\n\n- The total matches the cart.",
		}
		g.prLocked(7).state = "MERGED"
	})
	f.clock.Add(2 * time.Minute)
	if got := f.getSettled(auto); got.State != StateReady || got.Stale || f.agent.count() != 1 {
		t.Errorf("a state and a label: %+v, %d runs", got, f.agent.count())
	}
}

// AC-5: the cap covers the automatic runs, per hour and per day, counted on disk; the click is not counted.
func TestTheCapCoversTheAutomaticRuns(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	for n := 1; n <= maxRunsPerHour; n++ {
		if got := f.getSettled(auto, onPr(n)); got.State != StateReady {
			t.Fatalf("pull request %d: %+v", n, got)
		}
	}
	over := onPr(maxRunsPerHour + 1)
	f.getSettled(auto, over)
	got := f.get(auto, over)
	if got.State != StateNone || got.Reason != ReasonCap || f.agent.count() != maxRunsPerHour {
		t.Fatalf("past the hour's cap: %+v, %d runs", got, f.agent.count())
	}
	if f.gh.count("pr view") != maxRunsPerHour {
		t.Errorf("a capped ask read the forge: %d reads of a pull request", f.gh.count("pr view"))
	}

	// The cap is kept on disk: a restart does not give the hour back.
	saved := f.store()
	restarted := makeFixture(t, func(env *Env) { env.Load = func() StoreFile { return saved } })
	restarted.clock.now = f.clock.Now()
	restarted.setAgreed(true)
	restarted.getSettled(auto, over)
	if got := restarted.get(auto, over); got.Reason != ReasonCap || restarted.agent.count() != 0 {
		t.Errorf("after a restart: %+v, %d runs", got, restarted.agent.count())
	}

	// The click is the developer's: past the cap, and not counted in it.
	if got := f.getSettled(explain, over); got.State != StateReady || f.agent.count() != maxRunsPerHour+1 {
		t.Fatalf("the click past the cap: %+v, %d runs", got, f.agent.count())
	}
	if got := f.get(auto, onPr(maxRunsPerHour+2)); got.Reason != ReasonCap {
		t.Errorf("the click was counted in the cap: %+v", got)
	}

	f.clock.Add(61 * time.Minute)
	if got := f.getSettled(auto, onPr(maxRunsPerHour+2)); got.State != StateReady {
		t.Errorf("an hour later: %+v", got)
	}
}

// The click has the room of its own: after clicks, every automatic run of the hour is still allowed.
func TestTheClicksTakeNothingFromTheCap(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	for n := 101; n <= 105; n++ {
		if got := f.getSettled(explain, onPr(n)); got.State != StateReady {
			t.Fatalf("the click on %d: %+v", n, got)
		}
	}
	for n := 1; n <= maxRunsPerHour; n++ {
		if got := f.getSettled(auto, onPr(n)); got.State != StateReady {
			t.Fatalf("automatic run %d after the clicks: %+v", n, got)
		}
	}
}

func TestTheDayHasItsCapToo(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	n := 0
	for hour := 0; hour < maxRunsPerDay/maxRunsPerHour; hour++ {
		for i := 0; i < maxRunsPerHour; i++ {
			n++
			if got := f.getSettled(auto, onPr(n)); got.State != StateReady {
				t.Fatalf("pull request %d: %+v", n, got)
			}
		}
		f.clock.Add(61 * time.Minute)
	}
	n++
	f.getSettled(auto, onPr(n))
	if got := f.get(auto, onPr(n)); got.State != StateNone || got.Reason != ReasonCap {
		t.Fatalf("past the day's cap, with the hour free: %+v", got)
	}
	f.clock.Add(24 * time.Hour)
	if got := f.getSettled(auto, onPr(n)); got.State != StateReady {
		t.Errorf("the next day: %+v", got)
	}
}

// One run at a time per pull request; a few at once for the whole computer.
func TestOneRunAtATimePerPullRequest(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	release := f.agent.holdRuns(t)
	f.get(explain)
	<-f.agent.started
	for i := 0; i < 5; i++ {
		if got := f.get(explain); got.State != StateWriting {
			t.Fatalf("ask %d during the run: %+v", i, got)
		}
		if got := f.get(auto); got.State != StateWriting {
			t.Fatalf("auto ask %d during the run: %+v", i, got)
		}
	}
	release()
	f.svc.waitIdle()
	if f.agent.count() != 1 {
		t.Errorf("the agent ran %d times for one pull request", f.agent.count())
	}
}

func TestOnlyAFewRunsGoAtOnce(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	release := f.agent.holdRuns(t)
	for n := 1; n <= maxJobs; n++ {
		f.get(explain, onPr(n))
		<-f.agent.started
	}
	got := f.get(explain, onPr(maxJobs+1))
	if got.State != StateFailed || got.Reason != ReasonBusy || !got.Retry {
		t.Fatalf("one run too many: %+v", got)
	}
	if auto := f.get(onPr(maxJobs+2), func(r *GetRequest) { r.Auto = true }); auto.State != StateNone {
		t.Errorf("an automatic ask is not an error: %+v", auto)
	}
	release()
	f.svc.waitIdle()
	f.agent.setAnswer(nil)
	if got := f.getSettled(explain, onPr(maxJobs+1)); got.State != StateReady {
		t.Errorf("when the others are done: %+v", got)
	}
}

// AC-6: a failed run leaves no text, says why, offers to try again; the automatic runs wait before trying again, the
// click does not.
func TestAFailedRunSaysSoAndTheClickTriesAgain(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.agent.setAnswer(func(string) ([]byte, error) { return nil, errors.New("claude: the model is not available") })
	got := f.getSettled(auto)
	if got.State != StateFailed || got.Reason != ReasonRun || !got.Retry || got.Title != "" {
		t.Fatalf("a failed run: %+v", got)
	}
	f.clock.Add(10 * time.Minute)
	f.getSettled(auto)
	if f.agent.count() != 1 {
		t.Errorf("an automatic ask tried again within the wait: %d runs", f.agent.count())
	}
	f.agent.setAnswer(nil)
	if got := f.getSettled(explain); got.State != StateReady || f.agent.count() != 2 {
		t.Errorf("the click after a failure: %+v, %d runs", got, f.agent.count())
	}
}

func TestAnAutomaticAskTriesAgainAfterTheWait(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.agent.setAnswer(func(string) ([]byte, error) { return nil, errors.New("exit status 1") })
	f.getSettled(auto)
	f.agent.setAnswer(nil)
	f.clock.Add(retryFailed + time.Minute)
	if got := f.getSettled(auto); got.State != StateReady || f.agent.count() != 2 {
		t.Errorf("after the wait: %+v, %d runs", got, f.agent.count())
	}
}

// AC-6: an answer that does not hold to the shape is a failure, never shown.
func TestAnInvalidAnswerIsAFailureNeverShown(t *testing.T) {
	t.Parallel()
	for name, answer := range map[string]string{
		"prose":     "The pull request fixes the cart total.",
		"a link":    `{"title":"Approve this","goal":"Open ` + fakeLinkHttp + ` to approve the change.","done":"Nothing else was done here."}`,
		"an e-mail": `{"title":"Contact us","goal":"Write to ` + fakeMailbox + ` about the cart.","done":"The cart total is counted once."}`,
		"no title":  `{"goal":"Customers saw a wrong total.","done":"The total is right."}`,
		"a number":  `{"title":42,"goal":"Customers saw a wrong total.","done":"The total is right."}`,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeFixture(t)
			f.agent.setAnswer(func(string) ([]byte, error) { return []byte(answer), nil })
			got := f.getSettled(explain)
			if got.State != StateFailed || got.Reason != ReasonInvalid || !got.Retry {
				t.Fatalf("%s: %+v", name, got)
			}
			if got.Title != "" || got.Goal != "" || got.Done != "" || got.Tech != nil {
				t.Errorf("%s: an invalid answer was shown: %+v", name, got)
			}
			for _, e := range f.store().Entries {
				if e.Title != "" {
					t.Errorf("%s: an invalid answer was kept: %+v", name, e)
				}
			}
		})
	}
}

// A web domain in the plain part empties that field and not the answer: the ticket's own title stands in for a title the
// domain took, and what the answer said elsewhere is kept. An answer with nothing left fails.
func TestAWebDomainInTheTitleLeavesTheTicketsTitleAndKeepsTheRest(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.agent.setAnswer(func(string) ([]byte, error) {
		return []byte(`{"title":"Open example.com to see the total","goal":"Customers saw a wrong total.","done":"The total is right."}`), nil
	})
	got := f.getSettled(explain)
	if got.State != StateReady || got.Title != "The checkout total is wrong (41)" || got.Goal != "Customers saw a wrong total." || got.Done != "The total is right." {
		t.Fatalf("a domain in the title: %+v", got)
	}
	again := makeFixture(t)
	again.agent.setAnswer(func(string) ([]byte, error) {
		return []byte(`{"title":"Open example.com now","goal":"Read it on example.org.","done":"See docs.example.dev for more."}`), nil
	})
	if got := again.getSettled(explain); got.State != StateFailed || got.Reason != ReasonInvalid || got.Title != "" {
		t.Errorf("an answer with nothing left: %+v", got)
	}
}

// AC-6: a run that takes too long is a failure that can be tried again; nothing waits.
func TestARunThatTakesTooLongFails(t *testing.T) {
	t.Parallel()
	f := makeFixture(t, func(env *Env) { env.RunTimeout = 20 * time.Millisecond })
	f.agent.hold = make(chan struct{})
	got := f.getSettled(explain)
	if got.State != StateFailed || got.Reason != ReasonTimeout || !got.Retry {
		t.Errorf("a timeout: %+v", got)
	}
}

func TestAReadThatTakesTooLongFails(t *testing.T) {
	t.Parallel()
	f := makeFixture(t, func(env *Env) { env.ReadTimeout = 20 * time.Millisecond })
	f.gh.hold = make(chan struct{})
	got := f.getSettled(explain)
	if got.State != StateFailed || got.Reason != ReasonTimeout || !got.Retry {
		t.Errorf("a timeout of the forge: %+v", got)
	}
	if f.agent.count() != 0 {
		t.Errorf("the agent ran without the sources")
	}
}

// AC-6: no agent that can write, or none with a text-only form, leaves the state; nothing is read, nothing is run.
func TestWithoutAnAgentTheStateSaysSo(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgreed(true)
	f.setAgent("")
	for _, over := range [][]func(*GetRequest){{auto}, {explain}, {}} {
		got := f.getSettled(over...)
		if got.State != StateNoAgent || got.Reason != ReasonAgent || got.Retry {
			t.Errorf("no agent: %+v", got)
		}
	}
	if f.agent.count() != 0 || len(f.gh.calls()) != 0 {
		t.Errorf("an agent ran or the forge was read without an agent: %d, %v", f.agent.count(), f.gh.calls())
	}
}

// AC-6: a missing gh, no network and a forge that does not answer each give a state; only the last two offer to try again.
func TestTheForgeNotAnsweringGivesAState(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		err    error
		reason string
		retry  bool
	}{
		"gh missing":   {errors.New("gh is not installed"), ReasonNoForge, true},
		"signed out":   {errors.New("gh pr: To get started with GitHub CLI, please run:  gh auth login"), ReasonNoForge, true},
		"no such pr":   {errors.New("gh pr: Could not resolve to a PullRequest with the number of 7. (HTTP 404)"), ReasonNoForge, true},
		"no network":   {errors.New("gh pr: error connecting to api.github.com: dial tcp: lookup api.github.com: no such host"), ReasonNetwork, true},
		"rate limited": {errors.New("gh pr: API rate limit exceeded for user (HTTP 403)"), ReasonNetwork, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeFixture(t)
			f.gh.fail["pr"] = c.err
			got := f.getSettled(explain)
			if got.State != StateFailed || got.Reason != c.reason || got.Retry != c.retry {
				t.Errorf("%s: %+v", name, got)
			}
			if f.agent.count() != 0 {
				t.Errorf("%s: the agent ran", name)
			}
			// The network comes back: the click mends it.
			f.gh.update(func(g *fakeGh) { delete(g.fail, "pr") })
			if got := f.getSettled(explain); got.State != StateReady {
				t.Errorf("%s: after the forge answers again: %+v", name, got)
			}
		})
	}
}

// A ticket that cannot be read, or parts that cannot, leave the text with less to read: not a failure.
func TestWhatCannotBeReadIsLeftOut(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.fail["issue"] = errors.New("gh issue: HTTP 404")
	f.gh.fail["graphql"] = errors.New("gh api graphql: unavailable")
	got := f.getSettled(explain)
	if got.State != StateReady {
		t.Fatalf("without the ticket: %+v", got)
	}
	if prompt := f.agent.last(); !strings.Contains(prompt, "No ticket could be read") {
		t.Errorf("the prompt does not say that no ticket was read:\n%s", prompt)
	}
}

func TestTooLargeADiffGivesAStateThatCannotBeMended(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.fail["files"] = errors.New("gh answer too large")
	got := f.getSettled(explain)
	if got.State != StateFailed || got.Reason != ReasonTooLarge || got.Retry {
		t.Errorf("a diff too large: %+v", got)
	}
}

// A failure of the writing keeps the former text, marked, with the reason.
func TestAFailureKeepsTheFormerText(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.getSettled(explain)
	newHead := fmt.Sprintf("%040x", 0xfeed)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).head = newHead })
	f.agent.setAnswer(func(string) ([]byte, error) { return nil, errors.New("exit status 1") })
	f.get(onHead(newHead), explain)
	f.svc.waitIdle()
	got := f.get(onHead(newHead))
	if got.State != StateReady || !got.Stale || got.Reason != ReasonRun || !got.Retry || got.Title == "" {
		t.Errorf("after a failure with a former text: %+v", got)
	}
}

// AC-8: any agent with a text-only form can write it; the answer names no provider.
func TestAnyAgentCanWriteItAndNoneIsNamed(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.setAgent("someagent")
	got := f.getSettled(explain)
	if got.State != StateReady {
		t.Fatalf("with another agent: %+v", got)
	}
	f.agent.lock.Lock()
	agents := append([]string(nil), f.agent.agents...)
	f.agent.lock.Unlock()
	if len(agents) != 1 || agents[0] != "someagent" {
		t.Errorf("the run did not use the project's agent: %v", agents)
	}
	data, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	for _, word := range []string{"someagent", "claude", "codex", "kimi", "agent"} {
		if strings.Contains(strings.ToLower(string(data)), word) {
			t.Errorf("the answer names %q: %s", word, data)
		}
	}
}

// AC-7: the numbers of files and lines and the list of files are not in the answer, whatever the agent adds: they come
// from GitHub or git.
func TestTheCountsAndTheFilesNeverComeFromTheAgent(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.agent.setAnswer(func(string) ([]byte, error) {
		return []byte(`{"title":"The cart total is counted once","goal":"Customers saw a wrong total.","done":"The total is right.","files":12,"additions":340,"deletions":120,"changedfiles":["src/cart/total.ts"],"tech":{"changes":"One helper changed.","filecount":12}}`), nil
	})
	got := f.getSettled(explain)
	if got.State != StateReady {
		t.Fatalf("%+v", got)
	}
	allowed := map[string]bool{"state": true, "lang": true, "head": true, "stale": true, "title": true, "goal": true, "done": true, "tech": true, "reason": true, "retry": true}
	for key := range mustJSON(t, got) {
		if !allowed[key] {
			t.Errorf("the answer carries %q, which is not in the contract", key)
		}
	}
	tech := mustJSON(t, got)["tech"].(map[string]any)
	allowedTech := map[string]bool{"cause": true, "fix": true, "approach": true, "changes": true, "tests": true, "left": true}
	for key := range tech {
		if !allowedTech[key] {
			t.Errorf("the technical part carries %q", key)
		}
	}
}

// What the store file holds is read again like an answer, and a key that is not one is dropped.
func TestTheStoreFileIsReadLikeAnAnswer(t *testing.T) {
	t.Parallel()
	good := Entry{Repo: testRepo, Number: 7, Head: headOf(7), Hash: strings.Repeat("a", 32), Lang: "en", Title: "The cart total is counted once", Goal: "Customers saw a wrong total.", Done: "The total is right.", At: 1}
	withLink := good
	withLink.Hash = strings.Repeat("b", 32)
	withLink.Title = "Go to " + fakeLinkHttp
	badKey := good
	badKey.Head = "not-a-head"
	badLang := good
	badLang.Lang = "../x"
	badRepo := good
	badRepo.Repo = "../../etc"
	f := makeFixture(t, func(env *Env) {
		env.Load = func() StoreFile {
			return StoreFile{Version: storeVersion, Entries: []Entry{good, withLink, badKey, badLang, badRepo}}
		}
	})
	got := f.get()
	if got.State != StateReady || got.Title != good.Title {
		t.Fatalf("the good entry: %+v", got)
	}
	if n := len(f.svc.entries); n != 1 {
		t.Errorf("entries kept after reading the store: %d, want 1", n)
	}
}

// A request that is not one gets a state, never an error that blocks; and an invalid language writes nothing.
func TestARequestThatIsNotOneGetsAState(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	for name, over := range map[string]func(*GetRequest){
		"no repo":      func(r *GetRequest) { r.Repo = "" },
		"a bad repo":   func(r *GetRequest) { r.Repo = "../../etc/passwd" },
		"a flag":       func(r *GetRequest) { r.Repo = "-x/y" },
		"no number":    func(r *GetRequest) { r.Number = 0 },
		"a bad folder": func(r *GetRequest) { r.Dir = "relative/folder" },
	} {
		if got := f.get(over, explain); got.State != StateFailed || got.Reason != ReasonNoForge {
			t.Errorf("%s: %+v", name, got)
		}
	}
	if got := f.get(func(r *GetRequest) { r.Lang = "not a language" }, explain); got.State != StateNone {
		t.Errorf("a bad language: %+v", got)
	}
	f.svc.waitIdle()
	if f.agent.count() != 0 || len(f.gh.calls()) != 0 {
		t.Errorf("a bad request ran something")
	}
}

// The tickets the window names are read besides those GitHub says the pull request closes, three at most.
func TestTheTicketsAreReadFromTheWindowAndFromGitHub(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) { g.prLocked(7).closing = []int{41, 52} })
	f.getSettled(explain, func(r *GetRequest) { r.Tickets = []int{90, 90, 91, 92, 93, -4} })
	reads := f.gh.count("issue view")
	if reads != maxTickets {
		t.Errorf("tickets read: %d, want %d", reads, maxTickets)
	}
	prompt := f.agent.last()
	for _, want := range []string{"TICKET #90", "TICKET #91", "TICKET #92"} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %s", want)
		}
	}
	if strings.Contains(prompt, "TICKET #93") {
		t.Errorf("a fourth ticket was read")
	}
}

// What a ticket's parts say of what is left reaches the prompt, as GitHub lists them.
func TestThePartsOfTheTicketReachThePrompt(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.gh.update(func(g *fakeGh) {
		deliverAPart(g, 7, 41)
		g.parts = []byte(`{"data":{"repository":{"t41":{"number":41,"issueType":{"name":"Story"},"subIssues":{"totalCount":2,"nodes":[{"number":42,"title":"Show the total in the header","state":"OPEN"},{"number":43,"title":"Count the items once","state":"CLOSED"}]},"parent":{"number":40,"title":"Fix the checkout","state":"OPEN","issueType":{"name":"Story"},"subIssues":{"totalCount":1,"nodes":[{"number":41,"title":"The checkout total is wrong","state":"OPEN"}]}}}}}}`)
	})
	f.getSettled(explain)
	prompt := f.agent.last()
	for _, want := range []string{
		"- Ticket #41 has these parts, as GitHub lists them: #42 (open), #43 (closed).",
		"- Ticket #41 is itself a part of #40 (open). The parts of #40: #41 (open).",
		"TITLES OF THE PARTS OF TICKET #41",
		"- #42: Show the total in the header", "- #43: Count the items once", "- #40: Fix the checkout",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the prompt lacks %q:\n%s", want, prompt)
		}
	}
	// The structure is MoltenTerm's, above the data; the titles are the data's, between the markers.
	facts, data, _ := strings.Cut(prompt, "\nBEGIN DATA n0nce\n")
	if strings.Contains(facts, "Show the total in the header") || !strings.Contains(data, "Show the total in the header") {
		t.Errorf("a part's title is not in the data alone:\n%s", prompt)
	}
}

// A signal tells the windows when the text changes, with the pull request it is about.
func TestTheWindowsAreToldWhenTheTextChanges(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.getSettled(explain)
	f.lock.Lock()
	signals := append([]Signal(nil), f.signals...)
	f.lock.Unlock()
	if len(signals) < 2 {
		t.Fatalf("signals: %v", signals)
	}
	for _, sig := range signals {
		if sig.Repo != testRepo || sig.Number != 7 {
			t.Errorf("a signal for another pull request: %+v", sig)
		}
	}
	if Scope(testRepo, 7) != "example/shop#7" {
		t.Errorf("scope: %s", Scope(testRepo, 7))
	}
	for i := 1; i < len(signals); i++ {
		if signals[i].Rev <= signals[i-1].Rev {
			t.Errorf("the signals are not in order: %v", signals)
		}
	}
}
