// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"log"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/onboarding"
)

// wavesrv's side of "his agent must be signed in again" (FR-BOSS-018): where its error record and its account are read.

// liveSignedOut reads the run record of the agent in a terminal: the agent's id and name, and whether its own hook said its
// sign-in was refused.
func liveSignedOut(blockId string) (string, string, bool) {
	run, ok := attention.AgentRun(blockId)
	if !ok || run.Agent == "" {
		return "", "", false
	}
	return run.Agent, molten.AgentDisplayName(run.Agent), run.SignedOut
}

// accountChoiceOf is what the agent runs on in the scope. With his session's terminal it is the account that terminal's shell
// started on, as it recorded it: an agent it recorded none for runs on the usual folder, whatever its workspace names now. A
// terminal that cannot be read, or none, leaves the workspace: what a start there would give, the choice of the workspace or
// of its context, none when nothing names one (the usual folder).
func accountChoiceOf(ctx context.Context, agent string, scope SignInScope) (agentaccounts.Choice, bool) {
	if scope.BlockId != "" {
		if started, read := agentaccounts.Default().StartedChoices(ctx, scope.BlockId); read {
			choice, ok := started[agent]
			return choice, ok
		}
	}
	choices, err := agentaccounts.Default().Resolve(ctx, agentaccounts.ResolveInput{WorkspaceId: scope.WorkspaceId})
	if err != nil {
		log.Printf("[brokksession] his agent's account could not be read: %v\n", err)
	}
	choice, ok := choices[agent]
	return choice, ok
}

// liveSignInCheck says what the agent's documented status says of its sign-in on the account it runs on in the scope.
func liveSignInCheck(ctx context.Context, agent string, scope SignInScope) string {
	profile := molten.GuideProfileOfAgent(agent)
	if profile == "" {
		return ""
	}
	var start, after agentaccounts.EnvChange
	choice, named := accountChoiceOf(ctx, agent, scope)
	if named {
		// An account that is not set up here is no folder to ask about: nothing is known of it.
		if choice.Missing {
			return ""
		}
		choices := map[string]agentaccounts.Choice{agent: choice}
		start, after = agentaccounts.TokenEnv(choices), agentaccounts.PinnedEnv(choices)
	}
	return liveSignIns.verdict(signInKeyOf(agent, choice, named), scope.Fresh,
		func() string { return onboarding.StatusVerdict(ctx, profile, molten.LoginPath(), start) },
		func() string { return onboarding.StatusVerdictInShell(ctx, profile, start, after) },
	)
}

// signInKeptFor is how long the shell run's "signed in" is kept for an account. A developer who signs the agent in from a
// startup file (a token, a key, a cloud provider) is told "signed out" by the plain run at every message, and the shell run
// that sets it right costs a login shell: it is not paid at every message of a talk.
const signInKeptFor = time.Minute

// signInChecker says what Env.SignInCheck says, from the two runs of the status, and keeps the shell run's "signed in".
type signInChecker struct {
	lock sync.Mutex
	// kept: the account's key to the moment the shell run said "signed in".
	kept map[string]time.Time
	now  func() time.Time
}

func makeSignInChecker(now func() time.Time) *signInChecker {
	return &signInChecker{kept: map[string]time.Time{}, now: now}
}

var liveSignIns = makeSignInChecker(time.Now)

// signInKeyOf names the account an agent runs on: its account's id, "default" for the default folder named, "usual" when
// nothing names one.
func signInKeyOf(agent string, choice agentaccounts.Choice, named bool) string {
	switch {
	case !named:
		return agent + "|usual"
	case choice.AccountId != "":
		return agent + "|" + choice.AccountId
	}
	return agent + "|default"
}

func (c *signInChecker) isKept(key string) bool {
	c.lock.Lock()
	defer c.lock.Unlock()
	at, ok := c.kept[key]
	if ok && c.now().Sub(at) >= signInKeptFor {
		delete(c.kept, key)
		return false
	}
	return ok
}

func (c *signInChecker) keep(key string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.kept[key] = c.now()
}

func (c *signInChecker) drop(key string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	delete(c.kept, key)
}

// verdict is what Env.SignInCheck says from the two runs of the status: the plain one, in wavesrv's environment, and the
// one made the way his terminal runs the agent. A refusal needs certainty, so "signed out" is said only when both say it;
// the plain run saying "signed out" is no word until the terminal's run agrees, and a plain run that says "signed in" or
// nothing never asks the terminal's. Any doubt is "".
//
// Only the shell run's "signed in" is kept, and for a minute: never a "signed out", never a doubt, never the plain run's
// word (it costs nothing to ask again). A refusal recorded for the agent (fresh) drops the kept one and keeps nothing,
// because what the agent reported contradicts the status.
func (c *signInChecker) verdict(key string, fresh bool, plain func() string, inShell func() string) string {
	if fresh {
		c.drop(key)
	} else if c.isKept(key) {
		return SignInSaysIn
	}
	switch plain() {
	case onboarding.SignInVerdictSignedIn:
		return SignInSaysIn
	case onboarding.SignInVerdictSignedOut:
	default:
		return ""
	}
	switch inShell() {
	case onboarding.SignInVerdictSignedOut:
		return SignInSaysOut
	case onboarding.SignInVerdictSignedIn:
		if !fresh {
			c.keep(key)
		}
		return SignInSaysIn
	}
	return ""
}

// liveSignInTarget names the account the agent runs on in the scope.
func liveSignInTarget(ctx context.Context, agent string, name string, scope SignInScope) SignInTarget {
	choice, ok := accountChoiceOf(ctx, agent, scope)
	return SignInTarget{Agent: agent, AgentName: name, Profile: molten.GuideProfileOfAgent(agent), Account: signInAccountOf(choice, ok)}
}

// signInAccountOf is the account the agent runs on: an account id, the agent's usual folder when nothing names one, and
// nothing when the account named is not set up here (the window then guesses none, never another account).
func signInAccountOf(choice agentaccounts.Choice, named bool) string {
	switch {
	case !named:
		return AccountUsual
	case choice.Missing:
		return ""
	case choice.AccountId != "":
		return choice.AccountId
	}
	return AccountUsual
}
