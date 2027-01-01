// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthandoff

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// A request MoltenTerm queued for a lead is the developer's click of a moment, not of the hour it may wait (#2145,
// FR-REV-022 AC22): it is not queued twice, it is dropped without a word when its PR changed meanwhile, and when it
// expires it is told calmly, with Resend, only if it still applies.

func (e *fakeEnv) endRun(blockId string) {
	e.lock.Lock()
	defer e.lock.Unlock()
	r := e.runs[blockId]
	r.Running = false
	e.runs[blockId] = r
}

func TestAQueuedAppRequestIsNotQueuedTwice(t *testing.T) {
	m, env, _, _ := makeFixture(t)
	env.setState("blockB", molten.AgentStateWorking)
	first, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Resume PR #9.", Key: "finish|acme/app#9|0123"})
	if err != nil || first.Status != StatusQueued {
		t.Fatalf("first: %+v %v", first, err)
	}
	again, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Resume PR #9.", Key: "finish|acme/app#9|0123"})
	if err != nil || again.Status != StatusQueued || again.BriefPath != first.BriefPath {
		t.Fatalf("the same task: %+v %v", again, err)
	}
	other, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Resume PR #9.", Key: "finish|acme/app#9|4567"})
	if err != nil || other.BriefPath == first.BriefPath {
		t.Fatalf("a new head is another task: %+v %v", other, err)
	}
	env.setState("blockB", molten.AgentStateIdle)
	waitFor(t, "the two requests typed", func() bool { return len(env.typedLines()) == 2 })
}

func TestAQueuedAppRequestThatNoLongerAppliesIsDroppedSilently(t *testing.T) {
	m, env, _, _ := makeFixture(t)
	m.appliesEvery = 0
	var applies atomic.Bool
	applies.Store(true)
	env.setState("blockB", molten.AgentStateWorking)
	sent, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Resume PR #9.",
		Applies: func(ctx context.Context) bool { return applies.Load() }})
	if err != nil || sent.Status != StatusQueued {
		t.Fatalf("queued: %+v %v", sent, err)
	}
	applies.Store(false)
	waitFor(t, "the request dropped", func() bool { return !m.hasQueue("blockB") })
	env.setState("blockB", molten.AgentStateIdle)
	if len(env.typedLines()) != 0 || len(env.notifications()) != 0 {
		t.Fatalf("a request that no longer applies is neither typed nor told: %+v %+v", env.typedLines(), env.notifications())
	}
}

// Asked again right before it is typed, a request that stopped applying while its receiver worked is not typed.
func TestAQueuedAppRequestIsCheckedBeforeItIsTyped(t *testing.T) {
	m, env, _, _ := makeFixture(t)
	m.appliesEvery = time.Hour
	var asked atomic.Int32
	env.setState("blockB", molten.AgentStateWorking)
	if _, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Resume PR #9.",
		Applies: func(ctx context.Context) bool { return asked.Add(1) == 1 }}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the first check", func() bool { return asked.Load() >= 1 })
	env.setState("blockB", molten.AgentStateIdle)
	waitFor(t, "the request dropped", func() bool { return !m.hasQueue("blockB") })
	if len(env.typedLines()) != 0 || len(env.notifications()) != 0 {
		t.Fatalf("typed %+v told %+v", env.typedLines(), env.notifications())
	}
}

func TestAnExpiredAppRequestThatStillAppliesIsCalmWithResend(t *testing.T) {
	m, env, _, _ := makeFixture(t)
	m.queueTimeout = -1
	resend := molten.NotificationAction{Id: "resend", Label: "Send again", Kind: "gesture", Gesture: "reviews:resend", Args: map[string]any{"number": 9}}
	env.setState("blockB", molten.AgentStateWorking)
	sent, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Bring PR #9 up to date.",
		Applies: func(ctx context.Context) bool { return true }, Resend: &resend,
		About: agentrequest.Request{Kind: agentrequest.KindRebase, Params: map[string]string{"pr": "9"}, Click: true}})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the notice", func() bool { return len(env.notifications()) == 1 })
	note := env.notifications()[0]
	if note.Kind != "info" || !note.Boss || note.TitleText == nil || note.TitleText.Code != "handoff.expired.title" || note.TitleText.Vars["receiver"] != "Jérôme" ||
		note.MessageText == nil || note.MessageText.Code != "handoff.still.message" || note.MessageText.Parts["reason"].Code != "handoff.still.busy" ||
		note.MessageText.Parts["still"].Code != "handoff.still.rebase" || note.MessageText.Parts["still"].Vars["pr"] != "9" {
		t.Fatalf("notice: %+v", note)
	}
	if len(note.Actions) != 1 || note.Actions[0].Gesture != "reviews:resend" || note.Actions[0].Args["number"] != 9 {
		t.Fatalf("the action that sends it again: %+v", note.Actions)
	}
	if note.Message != "Jérôme had no free moment for an hour. Bringing PR #9 up to date is still useful." {
		t.Fatalf("english: %q", note.Message)
	}
	if sent.BriefPath == "" || strings.Contains(fmt.Sprintf("%+v %+v", note, note.MessageText), sent.BriefPath) {
		t.Fatalf("the notice must not show the brief's path: %+v", note)
	}
}

// What would be done is named when the request names it, and never guessed when it does not.
func TestWhatIsStillUsefulIsNamedFromTheRecord(t *testing.T) {
	t.Parallel()
	pr := map[string]string{"pr": "9"}
	for _, tc := range []struct {
		about agentrequest.Request
		code  string
	}{
		{agentrequest.Request{Kind: agentrequest.KindRebase, Params: pr}, "handoff.still.rebase"},
		{agentrequest.Request{Kind: agentrequest.KindRebaseSecurity, Params: pr}, "handoff.still.rebase"},
		{agentrequest.Request{Kind: agentrequest.KindChecks, Params: pr}, "handoff.still.checks"},
		{agentrequest.Request{Kind: agentrequest.KindUnblock, Params: pr}, "handoff.still.unblock"},
		{agentrequest.Request{Kind: agentrequest.KindPrResume, Params: pr}, "handoff.still.finish"},
		{agentrequest.Request{Kind: agentrequest.KindReviewRound, Params: pr}, "handoff.still.finish"},
		{agentrequest.Request{Kind: agentrequest.KindWorktree, Params: pr}, "handoff.still.worktree"},
		{agentrequest.Request{Kind: agentrequest.KindSubagent, Params: map[string]string{"branch": "feature/9-x"}}, "handoff.still.subagent"},
		{agentrequest.Request{Kind: agentrequest.KindRebase}, "handoff.still.request"},
		{agentrequest.Request{Kind: agentrequest.KindLog}, "handoff.still.request"},
		{agentrequest.Request{}, "handoff.still.request"},
	} {
		english, text := stillUseful(tc.about)
		if text.Code != tc.code || english == "" {
			t.Errorf("%s: %q %+v", tc.about.Kind, english, text)
		}
	}
}

// A request MoltenTerm typed behind the developer's own words, or could not type, is told as Brokk's and keeps the brief's
// path to itself; a hand-off between two agents is not his.
func TestTheNoticesOfMoltenTermsRequestAreBrokks(t *testing.T) {
	m, env, _, _ := makeFixture(t)
	env.typeOut = func(string) TypeResult { return TypeResult{Sent: true} }
	if _, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Look into it."}); err != nil {
		t.Fatal(err)
	}
	typed := env.notifications()[0]
	if !typed.Boss || typed.Kind != "warning" || typed.Key != TypedKeyPrefix+"blockB" || typed.TitleText.Code != "handoff.typed.request" ||
		typed.MessageText.Code != "handoff.typed.requestmessage" || strings.Contains(typed.Message, "/") || len(typed.Actions) != 1 {
		t.Fatalf("typed: %+v", typed)
	}

	m, env, _, _ = makeFixture(t)
	env.setState("blockB", molten.AgentStateWorking)
	env.typeOut = func(string) TypeResult { return TypeResult{Message: "broken pipe."} }
	if _, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Look into it."}); err != nil {
		t.Fatal(err)
	}
	env.setState("blockB", molten.AgentStateIdle)
	waitFor(t, "the notice", func() bool { return len(env.notifications()) == 1 })
	failed := env.notifications()[0]
	if !failed.Boss || failed.Kind != "error" || failed.TitleText.Code != "handoff.undelivered.request" ||
		failed.MessageText.Parts["reason"].Code != "handoff.still.failed" || strings.Contains(failed.Message, "brief") || len(failed.Actions) != 0 {
		t.Fatalf("not typed: %+v", failed)
	}

	m, env, _, _ = makeFixture(t)
	answerWith(m, env, DecisionOnce)
	env.typeOut = func(string) TypeResult { return TypeResult{Sent: true} }
	if _, err := m.Send(context.Background(), SendRequest{Token: "tokA", To: "Jérôme", Brief: Brief{Goal: "x"}}); err != nil {
		t.Fatal(err)
	}
	for _, note := range env.notifications() {
		if note.Boss {
			t.Fatalf("a hand-off between agents is not Brokk's: %+v", note)
		}
	}
}

// Asked first, a request whose state changed while it waited says nothing when it expires.
func TestAnExpiredAppRequestThatNoLongerAppliesSaysNothing(t *testing.T) {
	m, env, _, _ := makeFixture(t)
	m.queueTimeout = -1
	m.appliesEvery = time.Hour
	var asked atomic.Int32
	env.setState("blockB", molten.AgentStateWorking)
	if _, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Resume PR #9.",
		Applies: func(ctx context.Context) bool { return asked.Add(1) == 1 }}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the request out of the queue", func() bool { return !m.hasQueue("blockB") && asked.Load() >= 2 })
	if len(env.notifications()) != 0 || len(env.typedLines()) != 0 {
		t.Fatalf("told %+v typed %+v", env.notifications(), env.typedLines())
	}
}

// A receiver that ended before its prompt was idle is told the same calm way, or not at all.
func TestAnAppRequestWhoseReceiverEndedIsToldCalmlyOrNotAtAll(t *testing.T) {
	for _, applies := range []bool{true, false} {
		m, env, _, _ := makeFixture(t)
		m.appliesEvery = time.Hour
		var asked atomic.Int32
		env.setState("blockB", molten.AgentStateWorking)
		if _, err := m.SendFromApp(context.Background(), AppRequest{ToBlockId: "blockB", Goal: "Resume PR #9.",
			Applies: func(ctx context.Context) bool { return asked.Add(1) == 1 || applies }}); err != nil {
			t.Fatal(err)
		}
		waitFor(t, "the first check", func() bool { return asked.Load() >= 1 })
		env.endRun("blockB")
		waitFor(t, "the request out of the queue", func() bool { return !m.hasQueue("blockB") && asked.Load() >= 2 })
		notes := env.notifications()
		if applies && (len(notes) != 1 || notes[0].Kind != "info" || notes[0].MessageText.Parts["reason"].Code != "handoff.still.ended") {
			t.Fatalf("still applies: %+v", notes)
		}
		if !applies && len(notes) != 0 {
			t.Fatalf("no longer applies: %+v", notes)
		}
	}
}
