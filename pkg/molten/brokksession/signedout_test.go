// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

// signedOutEnv gives the fake session what MoltenTerm reads of his agent's sign-in: the block whose agent reported it
// refused, and the word of its status command, which the test changes between messages.
type signedOutEnv struct {
	lock   sync.Mutex
	blocks map[string]bool
	// says is what the status command says for every scope, SignInSaysOut, SignInSaysIn or "".
	says  string
	asked []string
	// fresh: whether each of the questions was asked because a refusal is recorded.
	fresh  []bool
	lifted []string
}

func (e *signedOutEnv) set(fn func()) {
	e.lock.Lock()
	defer e.lock.Unlock()
	fn()
}

func (e *signedOutEnv) env(f *fake) (Env, *[]string) {
	env, retired := retiring(f, f.env())
	env.SignedOut = func(blockId string) (string, string, bool) {
		e.lock.Lock()
		defer e.lock.Unlock()
		return "claude", "Claude Code", e.blocks[blockId]
	}
	env.ForgetSignedOut = func(blockId string) {
		e.lock.Lock()
		defer e.lock.Unlock()
		delete(e.blocks, blockId)
		e.lifted = append(e.lifted, blockId)
	}
	env.SignInCheck = func(_ context.Context, agent string, scope SignInScope) string {
		e.lock.Lock()
		defer e.lock.Unlock()
		e.asked = append(e.asked, agent+"@"+scope.WorkspaceId+"/"+scope.BlockId)
		e.fresh = append(e.fresh, scope.Fresh)
		return e.says
	}
	return env, retired
}

// FR-BOSS-018 (AC-1, AC-2, AC-6): his agent's own evidence says its sign-in was refused, and then nothing is typed and no
// session is made, over and over, until the developer signs in again.
func TestSignedOutAgentIsSaidFromItsOwnEvidence(t *testing.T) {
	t.Parallel()
	// Its status command says it at the start: no tab, no terminal, nothing typed, however many messages come.
	f := &fake{agent: "claude", folder: "/data/brokk", answers: []TypeOutcome{{Sent: true}}}
	e := &signedOutEnv{says: SignInSaysOut}
	env, _ := e.env(f)
	s := MakeService(env)
	for i := 0; i < 3; i++ {
		got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "hello"})
		if got.Status != StatusFailed || got.Reason != ReasonSignedOut || got.AgentName != "Claude Code" || got.Started || got.BlockId != "" {
			t.Fatalf("message %d: got %+v, want a failure for his agent signed out, with no session", i+1, got)
		}
	}
	if len(f.tabs) != 0 || len(f.opened) != 0 || len(f.typed) != 0 {
		t.Fatalf("a session was made over a sign-in refused: tabs %v, terminals %v, typed %v", f.tabs, f.opened, f.typed)
	}
	if got := e.asked[0]; got != "claude@ws-1/" || e.fresh[0] {
		t.Errorf("the status command was asked for %q (afresh: %v), want his agent in the workspace his tab goes in, no refusal being recorded", got, e.fresh[0])
	}

	// The status command could not say (no answer, an error that is not its words), or says he is signed in (his shell's
	// startup files hold what the agent signs in with): the message is as it was, sent.
	e.set(func() { e.says = "" })
	got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "hello"})
	if got.Status != StatusSent || !got.Started || got.Reason != "" {
		t.Fatalf("got %+v, want an agent whose sign-in nothing says is out to start as it always did", got)
	}

	// Its own error record says it, on the session that runs: nothing is typed in it, nothing starts beside it.
	e.set(func() { e.blocks = map[string]bool{"block-1": true} })
	typed, tabs := len(f.typed), len(f.tabs)
	for i := 0; i < 3; i++ {
		got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "and now?"})
		if got.Status != StatusFailed || got.Reason != ReasonSignedOut || got.AgentName != "Claude Code" || got.BlockId != "" {
			t.Fatalf("message %d: got %+v, want a failure for his agent signed out", i+1, got)
		}
	}
	if len(f.typed) != typed || len(f.tabs) != tabs {
		t.Errorf("typed %v, tabs %v: nothing is typed in an agent that reported its sign-in refused, nor started beside it", f.typed, f.tabs)
	}
}

// FR-BOSS-018 (AC-4): once the developer signed in again, the next message starts a new session and goes once; the session
// that reported the refusal is left, never typed into.
func TestSignedInAgainStartsANewSessionOnce(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk", found: &Found{BlockId: "block-9", TabId: "tab-9", WorkspaceId: "ws-9"}, answers: []TypeOutcome{{Sent: true}}}
	e := &signedOutEnv{blocks: map[string]bool{"block-9": true}}
	env, retired := e.env(f)
	s := MakeService(env)
	if got := s.Say(context.Background(), Request{Text: "hello"}); got.Reason != ReasonSignedOut {
		t.Fatalf("got %+v, want his agent said signed out", got)
	}
	s.SignedIn(context.Background())
	got := s.Say(context.Background(), Request{Text: "hello"})
	if got.Status != StatusSent || !got.Started || !got.Restarted || got.BlockId != "block-1" {
		t.Fatalf("got %+v, want the message sent once to a new session", got)
	}
	if len(f.typed) != 1 || f.typed[0] != "block-1:hello" {
		t.Errorf("typed %v, want the message once, in the new session", f.typed)
	}
	if len(*retired) != 1 || (*retired)[0] != "block-9" || len(f.tabs) != 1 || f.tabs[0] != "ws-9/Brokk" {
		t.Errorf("retired %v, tabs %v, want the session that reported it left, and one new tab where his tab was", *retired, f.tabs)
	}
	// The mark is used up: the next message goes to the session that runs, which starts nothing.
	if got := s.Say(context.Background(), Request{Text: "and then?"}); got.Status != StatusSent || got.Started || got.BlockId != "block-1" {
		t.Errorf("got %+v, want the next message to the new session, not a third one", got)
	}
	if len(f.tabs) != 1 || len(f.typed) != 2 {
		t.Errorf("tabs %v, typed %v: signing in again made one session, no more", f.tabs, f.typed)
	}
}

// Signing in again while nothing was reported keeps his conversation: the session that runs is not left.
func TestSigningInAgainFromTheMenuKeepsAHealthySession(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk", found: &Found{BlockId: "block-9", TabId: "tab-9"}, answers: []TypeOutcome{{Sent: true}}}
	e := &signedOutEnv{}
	env, retired := e.env(f)
	s := MakeService(env)
	s.SignedIn(context.Background())
	got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "hello"})
	if got.Status != StatusSent || got.Started || got.Restarted || got.BlockId != "block-9" {
		t.Fatalf("got %+v, want the session that runs to take the message", got)
	}
	if len(*retired) != 0 || len(f.tabs) != 0 {
		t.Errorf("retired %v, tabs %v: a session that reported nothing was left", *retired, f.tabs)
	}
}

// A sign-in that did not take (the status command still says it is out) leaves the old session where it is, and the next
// message asks again.
func TestASignInThatDidNotTakeStartsNothing(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk", found: &Found{BlockId: "block-9", TabId: "tab-9", WorkspaceId: "ws-9"}, answers: []TypeOutcome{{Sent: true}}}
	e := &signedOutEnv{blocks: map[string]bool{"block-9": true}, says: SignInSaysOut}
	env, retired := e.env(f)
	s := MakeService(env)
	s.SignedIn(context.Background())
	if got := s.Say(context.Background(), Request{Text: "hello"}); got.Reason != ReasonSignedOut || got.Started {
		t.Fatalf("got %+v, want his agent said signed out, with nothing started", got)
	}
	if len(*retired) != 0 || len(f.tabs) != 0 || len(f.typed) != 0 {
		t.Fatalf("retired %v, tabs %v, typed %v: the old session was left for a sign-in that did not take", *retired, f.tabs, f.typed)
	}
	e.set(func() { e.says = SignInSaysIn })
	if got := s.Say(context.Background(), Request{Text: "hello"}); got.Status != StatusSent || !got.Restarted {
		t.Fatalf("got %+v, want the new session once the sign-in took", got)
	}
}

// Where "Sign in again" goes with no session: the agent a start would use, in the window's workspace, with what the account
// hook says.
func TestSignInOfNamesTheAgentAndItsAccount(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk"}
	env := f.env()
	var asked []string
	env.SignInTarget = func(_ context.Context, agent string, name string, scope SignInScope) SignInTarget {
		asked = append(asked, agent+"/"+name+"@"+scope.WorkspaceId+"/"+scope.BlockId)
		return SignInTarget{Agent: agent, AgentName: name, Profile: "claude-code", Account: "acct-2"}
	}
	s := MakeService(env)
	got := s.SignInOf(context.Background(), KindMain, "ws-3")
	if got.Agent != "claude" || got.Profile != "claude-code" || got.Account != "acct-2" || len(asked) != 1 || asked[0] != "claude/Claude Code@ws-3/" {
		t.Errorf("got %+v after %v, want his agent and its account, in the workspace of the window, with no terminal", got, asked)
	}
	none := &fake{folder: "/data/brokk"}
	if got := MakeService(none.env()).SignInOf(context.Background(), KindMain, "ws-3"); got != (SignInTarget{}) {
		t.Errorf("got %+v, want nothing when no agent can start", got)
	}
}

// FR-BOSS-018 (AC-3, review of #3109): his session lives in the workspace where his tab was made (ws-pro, on acct-pro); the
// developer talks to him from another workspace (ws-perso, on acct-perso). "Sign in again" opens the account his session's
// agent runs on, and once that sign-in is confirmed the message goes. The window's workspace is for no session only.
func TestSignInAgainTargetsTheSessionsAccount(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk", found: &Found{BlockId: "block-9", TabId: "tab-9", WorkspaceId: "ws-pro"}, answers: []TypeOutcome{{Sent: true}}}
	accountOf := map[string]string{"ws-pro": "acct-pro", "ws-perso": "acct-perso"}
	var lock sync.Mutex
	out := map[string]bool{"acct-pro": true}
	e := &signedOutEnv{blocks: map[string]bool{"block-9": true}}
	env, _ := e.env(f)
	env.SignInCheck = func(_ context.Context, _ string, scope SignInScope) string {
		lock.Lock()
		defer lock.Unlock()
		// Asked in the window's workspace, as the review's proof had it, his agent would look signed in.
		if scope.BlockId == "block-9" && out[accountOf[scope.WorkspaceId]] {
			return SignInSaysOut
		}
		return SignInSaysIn
	}
	env.SignInTarget = func(_ context.Context, agent string, name string, scope SignInScope) SignInTarget {
		return SignInTarget{Agent: agent, AgentName: name, Profile: "claude-code", Account: accountOf[scope.WorkspaceId]}
	}
	s := MakeService(env)
	ctx := context.Background()
	if got := s.Say(ctx, Request{WorkspaceId: "ws-perso", Text: "hello"}); got.Reason != ReasonSignedOut {
		t.Fatalf("got %+v, want his agent said signed out", got)
	}
	// The window asks where the sign-in goes, the way brokk-signin.ts does: with the kind of its talk and its own workspace.
	target := s.SignInOf(ctx, KindMain, "ws-perso")
	if target.Account != "acct-pro" {
		t.Errorf("Sign in again opened the sign-in of %q; his agent runs on acct-pro", target.Account)
	}
	// The developer completes the sign-in that opened, and the window tells it.
	lock.Lock()
	delete(out, target.Account)
	lock.Unlock()
	s.SignedIn(ctx)
	if got := s.Say(ctx, Request{WorkspaceId: "ws-perso", Text: "hello"}); got.Status != StatusSent {
		t.Errorf("after the sign-in that opened was confirmed, the message got %+v", got)
	}
}

// Each talk has its own session: the target is the one of the talk the window is in, and the window's workspace only for a
// talk with no session.
func TestSignInOfAsksTheSessionOfTheTalk(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk"}
	env := f.env()
	sessions := map[string]Found{KindBrainstorm: {BlockId: "block-b", TabId: "tab-b", WorkspaceId: "ws-b"}}
	env.Find = func(_ context.Context, kind string) (Found, bool, error) {
		found, ok := sessions[kind]
		return found, ok, nil
	}
	env.SignedOut = func(blockId string) (string, string, bool) {
		if blockId == "block-b" {
			return "codex", "Codex", false
		}
		return "", "", false
	}
	var asked []SignInScope
	var agents []string
	env.SignInTarget = func(_ context.Context, agent string, _ string, scope SignInScope) SignInTarget {
		asked = append(asked, scope)
		agents = append(agents, agent)
		return SignInTarget{Agent: agent}
	}
	s := MakeService(env)
	ctx := context.Background()
	s.SignInOf(ctx, KindMain, "ws-window")
	s.SignInOf(ctx, "", "ws-window")
	s.SignInOf(ctx, KindBrainstorm, "ws-window")
	want := []SignInScope{{WorkspaceId: "ws-window"}, {WorkspaceId: "ws-window"}, {WorkspaceId: "ws-b", BlockId: "block-b"}}
	if len(asked) != len(want) {
		t.Fatalf("asked %+v", asked)
	}
	for i := range want {
		if asked[i] != want[i] {
			t.Errorf("target %d was asked for %+v, want %+v", i, asked[i], want[i])
		}
	}
	if agents[2] != "codex" || agents[0] != "claude" {
		t.Errorf("agents %v: the agent that runs in his session is the one signed in, a start's choice only without a session", agents)
	}
}

// FR-BOSS-018 (AC-2, the lift): a sign-in made another way than Brokk's sheet (its Try again, Settings, /login in his
// terminal) is found by the agent's own status: the refusal is taken off and the message goes to the session, once. A status
// that cannot say, or says it is out, keeps it.
func TestASignInMadeAnotherWayLiftsTheRefusal(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk", found: &Found{BlockId: "block-9", TabId: "tab-9", WorkspaceId: "ws-9"}, answers: []TypeOutcome{{Sent: true}}}
	e := &signedOutEnv{blocks: map[string]bool{"block-9": true}}
	env, retired := e.env(f)
	s := MakeService(env)
	ctx := context.Background()
	for _, says := range []string{"", SignInSaysOut} {
		e.set(func() { e.says = says })
		if got := s.Say(ctx, Request{Text: "hello"}); got.Status != StatusFailed || got.Reason != ReasonSignedOut || got.AgentName != "Claude Code" {
			t.Fatalf("status %q: got %+v, want the refusal kept", says, got)
		}
	}
	if len(e.lifted) != 0 || len(f.typed) != 0 {
		t.Fatalf("lifted %v, typed %v: nothing says he is signed in", e.lifted, f.typed)
	}

	e.set(func() { e.says = SignInSaysIn })
	got := s.Say(ctx, Request{Text: "hello"})
	if got.Status != StatusSent || got.Started || got.BlockId != "block-9" {
		t.Fatalf("got %+v, want the message sent to the session that runs once the status says he is signed in", got)
	}
	if len(e.lifted) != 1 || e.lifted[0] != "block-9" || len(f.typed) != 1 || f.typed[0] != "block-9:hello" {
		t.Errorf("lifted %v, typed %v, want the refusal taken off that session and the message typed once", e.lifted, f.typed)
	}
	if len(*retired) != 0 || len(f.tabs) != 0 {
		t.Errorf("retired %v, tabs %v: a sign-in that took leaves his conversation where it is", *retired, f.tabs)
	}
	// It was asked in the session's own scope, as a refusal is recorded there: a verdict kept from before is not the answer.
	last := len(e.asked) - 1
	if e.asked[last] != "claude@ws-9/block-9" || !e.fresh[last] {
		t.Errorf("asked %v (fresh %v), want the scope of his session, asked afresh", e.asked, e.fresh)
	}
	// The refusal is gone: the next message does not ask again.
	asked := len(e.asked)
	if got := s.Say(ctx, Request{Text: "and then?"}); got.Status != StatusSent {
		t.Errorf("got %+v", got)
	}
	if len(e.asked) != asked {
		t.Errorf("asked %v: a refusal that was lifted is not asked about again", e.asked)
	}
}

// The status says he is out on a session that reported nothing: the message is typed, as before; the session's own record is
// what refuses, and its status is not asked for it.
func TestAStatusIsAskedOnlyWhereARefusalIsRemembered(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk", found: &Found{BlockId: "block-9", TabId: "tab-9"}, answers: []TypeOutcome{{Sent: true}}}
	e := &signedOutEnv{says: SignInSaysOut}
	env, _ := e.env(f)
	s := MakeService(env)
	if got := s.Say(context.Background(), Request{Text: "hello"}); got.Status != StatusSent || got.Started {
		t.Fatalf("got %+v, want the message typed in the session that runs", got)
	}
	if len(e.asked) != 0 {
		t.Errorf("asked %v: a session that reported nothing is never asked about", e.asked)
	}
}

// The account of a start: an account of the developer's, his agent's usual folder, or none when it cannot be told; never
// another account's.
func TestSignInAccountIsTheOneTheAgentRunsOn(t *testing.T) {
	t.Parallel()
	if AccountUsual != agentaccounts.AccountDefault {
		t.Fatalf("AccountUsual = %q, agentaccounts.AccountDefault = %q: the window sends the first, the accounts' own word is the second", AccountUsual, agentaccounts.AccountDefault)
	}
	cases := []struct {
		name   string
		choice agentaccounts.Choice
		named  bool
		want   string
	}{
		{"nothing names one: the usual folder", agentaccounts.Choice{}, false, AccountUsual},
		{"the usual folder, named", agentaccounts.Choice{Agent: "claude", Value: agentaccounts.AccountDefault, Default: true}, true, AccountUsual},
		{"an account", agentaccounts.Choice{Agent: "claude", AccountId: "acct-2", Folder: "/x/acct-2"}, true, "acct-2"},
		{"an account that is the default folder", agentaccounts.Choice{Agent: "claude", AccountId: "acct-1", Default: true}, true, "acct-1"},
		{"an account not set up here", agentaccounts.Choice{Agent: "claude", Value: "acct-9", Missing: true}, true, ""},
	}
	for _, c := range cases {
		if got := signInAccountOf(c.choice, c.named); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// FR-BOSS-018 (AC-2): in the middle of an answer, only his agent's own record says it. Silence, or the words of an answer
// about signing in, never do.
func TestSignedOutMidAnswerIsSaidNeverGuessedFromSilence(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.set(func() { f.facts = TalkFacts{Working: true} })
	talk.Say(TalkSayRequest{Text: "clean the old branches", Origin: "tab-a"})
	f.set(func() { f.facts = TalkFacts{SignedOut: true, AgentName: "Claude Code"} })
	f.reading(t)
	eventually(t, "his sign-in is said refused", func() bool { return talk.View().State.Reason == ReasonSignedOut })
	view := talk.View()
	if view.State.Phase != PhaseFailed || view.State.AgentName != "Claude Code" || view.State.Where != nil {
		t.Fatalf("state %+v, want a failure that names his agent and links to no terminal", view.State)
	}
	if len(view.Main) != 1 || view.Main[0].Cut {
		t.Errorf("main %+v, want the message as it was taken, and no cut said over it", view.Main)
	}
	if got, _ := talk.Op(TalkOpRequest{Op: TalkOpTake}); got.Text != "clean the old branches" {
		t.Errorf("the field got %q back, want the message, so that signing in again sends it once", got.Text)
	}
	if f.sayCount() != 1 {
		t.Errorf("%d messages sent: a message is never sent again by itself from here", f.sayCount())
	}

	// The same silence with no record behind it is an answer that does not come, as it always was.
	g := makeFakeTalk()
	silent := g.talk(t)
	g.set(func() { g.facts = TalkFacts{} })
	silent.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	for i := 0; i < IdleReadingsForNoReply; i++ {
		g.reading(t)
	}
	eventually(t, "the silence is an answer that does not come", phaseIs(silent, PhaseNoReply))
	if silent.View().State.Reason == ReasonSignedOut {
		t.Errorf("silence was said to be a sign-in refused")
	}

	// An answer whose words are about signing in is an answer.
	h := makeFakeTalk()
	words := h.talk(t)
	h.answers("You have to sign in again to see that.", 1)
	words.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	h.set(func() { h.facts = TalkFacts{} })
	for i := 0; i < IdleReadingsForAnswered; i++ {
		h.reading(t)
	}
	eventually(t, "the answer is whole", phaseIs(words, PhaseAnswered))
	if words.View().State.Reason == ReasonSignedOut {
		t.Errorf("an answer about signing in was said to be his agent signed out")
	}

	// A message answered before the refusal keeps its answer.
	k := makeFakeTalk()
	kept := k.talk(t)
	k.answers("Done.", 1)
	kept.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	k.set(func() { k.facts = TalkFacts{SignedOut: true, AgentName: "Claude Code"} })
	k.reading(t)
	eventually(t, "the answer is kept", func() bool { return len(kept.View().Main) == 2 && kept.View().Main[1].Markdown == "Done." })
	if kept.View().State.Reason == ReasonSignedOut {
		t.Errorf("a message answered was said refused")
	}
}

// FR-BOSS-018 (AC-8): what crosses is a reason and names, never what the agent printed. The wire of the state and of the
// target holds the fields the window reads, and nothing else.
func TestSignedOutCarriesNoSecret(t *testing.T) {
	t.Parallel()
	state := signedOutState(TalkState{Phase: PhaseAnswering, Where: &TalkWhere{BlockId: "block-9"}}, "Claude Code")
	raw, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	if len(fields) != 3 || fields["phase"] != PhaseFailed || fields["reason"] != ReasonSignedOut || fields["agentname"] != "Claude Code" {
		t.Errorf("the state is %s, want a phase, a reason and the agent's name", raw)
	}
	raw, err = json.Marshal(SignInTarget{Agent: "claude", AgentName: "Claude Code", Profile: "claude-code", Account: "acct-2"})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"agent"`, `"agentname"`, `"profile"`, `"account"`} {
		if !strings.Contains(string(raw), key) {
			t.Errorf("the target %s lacks %s", raw, key)
		}
	}
	if strings.Count(string(raw), `":`) != 4 {
		t.Errorf("the target %s holds more than the agent, its name, its profile and its account", raw)
	}
	if strings.Contains(signedOutMessage, "@") || strings.Contains(strings.ToLower(signedOutMessage), "token") {
		t.Errorf("the message %q may carry a secret", signedOutMessage)
	}
}

// FR-BOSS-018 (AC-3, AC-5): only the windows and Electron main ask where a sign-in goes, or tell that it was made.
func TestSignInRouteAnswersTheWindowsOnly(t *testing.T) {
	t.Parallel()
	f := &fake{agent: "claude", folder: "/data/brokk", answers: []TypeOutcome{{Sent: true}}}
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, MakeService(f.env()).route())
	if err != nil {
		t.Fatal(err)
	}
	refused := append([]routetest.From{e.Terminal()}, e.Forged()...)
	routetest.MustRefuse(t, link, refused, SignInCommand, map[string]any{"workspaceid": "ws-1", "kind": KindMain})
	routetest.MustRefuse(t, link, refused, SignedInCommand, map[string]any{})
	for _, from := range []routetest.From{e.Window(), e.Electron()} {
		for _, command := range []string{SignInCommand, SignedInCommand} {
			if data, errStr := routetest.Ask(t, link, from, command, map[string]any{"workspaceid": "ws-1", "kind": KindBrainstorm}); errStr != "" || data == nil {
				t.Errorf("%s was not answered for %s: %v %q", command, from.Name, data, errStr)
			}
		}
	}
	// A talk that does not exist is no talk to look a session of up.
	if _, errStr := routetest.Ask(t, link, e.Window(), SignInCommand, map[string]any{"workspaceid": "ws-1", "kind": "elsewhere"}); errStr == "" {
		t.Errorf("a sign-in for a talk that does not exist was answered")
	}
}
