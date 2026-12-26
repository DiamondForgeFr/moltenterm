// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/onboarding"
)

const (
	verdictOut = onboarding.SignInVerdictSignedOut
	verdictIn  = onboarding.SignInVerdictSignedIn
)

// clockOf is a clock of the test: it moves only when the test moves it.
type clockOf struct {
	lock sync.Mutex
	at   time.Time
}

func (c *clockOf) now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.at
}

func (c *clockOf) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = c.at.Add(d)
}

// runs counts the status runs a check made, each one answering as the test says.
type runs struct {
	plain, inShell         int
	plainSays, inShellSays string
}

func (r *runs) check(c *signInChecker, key string, fresh bool) string {
	return c.verdict(key, fresh,
		func() string { r.plain++; return r.plainSays },
		func() string { r.inShell++; return r.inShellSays },
	)
}

func newChecker() (*signInChecker, *clockOf) {
	clock := &clockOf{at: time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)}
	return makeSignInChecker(clock.now), clock
}

// FR-BOSS-018 (AC-2, review of #3109): a refusal needs certainty. The status in wavesrv's environment says "signed out" when
// the developer's startup files hold what his agent signs in with, which his terminal reads and wavesrv does not; so the
// word is said only when the run made the way his terminal runs the agent says it too.
func TestAVerdictNeedsTheTerminalsRunToAgree(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		plain   string
		inShell string
		want    string
		shell   bool
	}{
		{"both say he is out", verdictOut, verdictOut, SignInSaysOut, true},
		{"only wavesrv's environment says it: his startup files sign him in", verdictOut, verdictIn, SignInSaysIn, true},
		{"his terminal could not be asked", verdictOut, "", "", true},
		{"signed in in wavesrv's environment: his terminal is not asked", verdictIn, verdictOut, SignInSaysIn, false},
		{"no word from wavesrv's environment: his terminal is not asked", "", verdictOut, "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			checker, _ := newChecker()
			r := &runs{plainSays: tc.plain, inShellSays: tc.inShell}
			got := r.check(checker, "claude|usual", false)
			if got != tc.want || (r.inShell > 0) != tc.shell {
				t.Errorf("verdict %q (want %q), terminal asked %d times (want asked: %v)", got, tc.want, r.inShell, tc.shell)
			}
		})
	}
}

// FR-BOSS-018 (review of #3109): a developer signed in from a startup file does not pay the shell run at every message. Its
// "signed in" is kept for a minute for the account; nothing else is: never a "signed out", never a doubt, never the plain
// run's word.
func TestTheShellRunsSignedInIsKeptForAMinutePerAccount(t *testing.T) {
	t.Parallel()
	checker, clock := newChecker()
	r := &runs{plainSays: verdictOut, inShellSays: verdictIn}
	if got := r.check(checker, "claude|acct-1", false); got != SignInSaysIn || r.plain != 1 || r.inShell != 1 {
		t.Fatalf("first message: %q after %d plain and %d shell runs", got, r.plain, r.inShell)
	}
	clock.advance(signInKeptFor - time.Second)
	if got := r.check(checker, "claude|acct-1", false); got != SignInSaysIn || r.plain != 1 || r.inShell != 1 {
		t.Errorf("within the minute: %q after %d plain and %d shell runs, want the kept verdict and no run", got, r.plain, r.inShell)
	}
	if got := r.check(checker, "claude|acct-2", false); got != SignInSaysIn || r.inShell != 2 {
		t.Errorf("another account: %q after %d shell runs, want its own run", got, r.inShell)
	}
	clock.advance(time.Second)
	if got := r.check(checker, "claude|acct-1", false); got != SignInSaysIn || r.inShell != 3 {
		t.Errorf("after the minute: %q after %d shell runs, want it asked again", got, r.inShell)
	}
	if got := r.check(checker, "claude|acct-1", false); got != SignInSaysIn || r.inShell != 3 {
		t.Errorf("kept again: %q after %d shell runs", got, r.inShell)
	}
}

func TestOnlyTheShellRunsSignedInIsKept(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name           string
		plain          string
		inShell        string
		want           string
		wantPlain      int
		wantShellAsked int
	}{
		{"signed out by both", verdictOut, verdictOut, SignInSaysOut, 2, 2},
		{"the shell run could not say", verdictOut, "", "", 2, 2},
		{"signed in by the plain run", verdictIn, verdictOut, SignInSaysIn, 2, 0},
		{"the plain run could not say", "", verdictIn, "", 2, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			checker, _ := newChecker()
			r := &runs{plainSays: tc.plain, inShellSays: tc.inShell}
			if got := r.check(checker, "claude|usual", false); got != tc.want {
				t.Fatalf("first: %q, want %q", got, tc.want)
			}
			if got := r.check(checker, "claude|usual", false); got != tc.want {
				t.Fatalf("second: %q, want %q", got, tc.want)
			}
			if r.plain != tc.wantPlain || r.inShell != tc.wantShellAsked {
				t.Errorf("%d plain and %d shell runs, want %d and %d: nothing but the shell run's signed in is kept", r.plain, r.inShell, tc.wantPlain, tc.wantShellAsked)
			}
		})
	}
}

// A refusal recorded for the agent drops the kept verdict and is answered by a fresh run, which keeps nothing: what the agent
// reported contradicts the status, so it is not the status that is trusted for a minute.
func TestARecordedRefusalDropsTheKeptVerdict(t *testing.T) {
	t.Parallel()
	checker, _ := newChecker()
	r := &runs{plainSays: verdictOut, inShellSays: verdictIn}
	r.check(checker, "claude|usual", false)
	if r.inShell != 1 {
		t.Fatalf("%d shell runs", r.inShell)
	}
	r.inShellSays = verdictOut
	if got := r.check(checker, "claude|usual", true); got != SignInSaysOut || r.inShell != 2 {
		t.Fatalf("fresh: %q after %d shell runs, want a run, not the kept verdict", got, r.inShell)
	}
	if got := r.check(checker, "claude|usual", false); got != SignInSaysOut || r.inShell != 3 {
		t.Errorf("after: %q after %d shell runs, want the kept verdict gone", got, r.inShell)
	}
	r.inShellSays = verdictIn
	if got := r.check(checker, "claude|usual", true); got != SignInSaysIn || r.inShell != 4 {
		t.Fatalf("fresh again: %q after %d shell runs", got, r.inShell)
	}
	if got := r.check(checker, "claude|usual", false); r.inShell != 5 {
		t.Errorf("a fresh run kept its verdict (%q after %d shell runs)", got, r.inShell)
	}
}

// The account is named the way the terminal runs the agent on it.
func TestSignInKeyNamesTheAccountTheAgentRunsOn(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		choice agentaccounts.Choice
		named  bool
		want   string
	}{
		{"nothing names one", agentaccounts.Choice{}, false, "claude|usual"},
		{"an account", agentaccounts.Choice{Agent: "claude", AccountId: "acct-2", Folder: "/x/acct-2"}, true, "claude|acct-2"},
		{"an account that is the default folder", agentaccounts.Choice{Agent: "claude", AccountId: "acct-1", Default: true}, true, "claude|acct-1"},
		{"the default folder, named", agentaccounts.Choice{Agent: "claude", Value: agentaccounts.AccountDefault, Default: true}, true, "claude|default"},
	}
	for _, c := range cases {
		if got := signInKeyOf("claude", c.choice, c.named); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	if signInKeyOf("claude", agentaccounts.Choice{}, false) == signInKeyOf("codex", agentaccounts.Choice{}, false) {
		t.Errorf("two agents on their usual folders share a key")
	}
}

// The words of the verdict are the ones Env.SignInCheck documents, and the ones of the status command the window sends them
// as.
func TestSignInWordsAreTheStatusCommandsOwn(t *testing.T) {
	t.Parallel()
	if SignInSaysOut != onboarding.SignInVerdictSignedOut || SignInSaysIn != onboarding.SignInVerdictSignedIn {
		t.Errorf("the verdict words differ: %q %q against %q %q", SignInSaysOut, SignInSaysIn, onboarding.SignInVerdictSignedOut, onboarding.SignInVerdictSignedIn)
	}
}
