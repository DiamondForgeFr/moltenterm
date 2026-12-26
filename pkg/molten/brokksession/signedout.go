// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import "context"

// His agent signed out (FR-BOSS-018). The state comes from the agent's own evidence, never from silence or from the words of
// an answer: the error record its hook reports (a Claude Code turn the server refused as unauthenticated), or its
// documented status command run before a session starts (Env.SignInCheck). Whatever else is not known keeps the message's
// ordinary failure. Nothing the agent printed, no account address and no code crosses this file: the verdict is a word of
// two, and the only names carried are the agent's display name and an account id.
//
// A refusal needs certainty (SignInSaysOut): the status is asked in wavesrv's environment and again the way his terminal
// runs the agent, and an agent that either run finds signed in, or that cannot be told, is let start.

const (
	// SignInCommand names the agent and the account a start would use, for "Sign in again" (its request is a Request: the
	// Kind of the talk and the WorkspaceId his tab would be made in); SignedInCommand tells that the developer signed in
	// again. They must match frontend/moltenterm-shell/boss/brokk-session.ts.
	SignInCommand   = "moltenbrokksignin"
	SignedInCommand = "moltenbrokksignedin"

	// AccountUsual is SignInTarget.Account for the agent's usual folder, where no account of the developer's is set up: the
	// value of agentaccounts.AccountDefault (a test holds them together) and of the window's own word for it.
	AccountUsual = "default"

	// SignInSaysOut and SignInSaysIn are what Env.SignInCheck says: the agent must be signed in again (certain), the agent is
	// signed in. Anything else, "", is no verdict.
	SignInSaysOut = "signedout"
	SignInSaysIn  = "signedin"

	signedOutMessage = "His agent must be signed in again: nothing was typed."
)

// SignInScope is where an agent runs, for the account it runs on. BlockId is his session's terminal when there is one: the
// agent runs on the account its shell started on, which is not what its workspace names now, nor the window's workspace.
// Without a terminal it is the account a start in WorkspaceId would run on.
type SignInScope struct {
	WorkspaceId string
	BlockId     string
	// Fresh: a refusal of the agent is recorded, so a verdict kept from before is not to be taken for the answer (livesignin.go).
	Fresh bool
}

// SignInTarget is where "Sign in again" goes: the agent his session starts, and the account it runs on. Never a token, a code
// or an address.
type SignInTarget struct {
	// Agent is the runtime id of the agent ("claude"), Profile its id in the sign-in catalog ("claude-code"), AgentName what
	// the windows call it.
	Agent     string `json:"agent,omitempty"`
	AgentName string `json:"agentname,omitempty"`
	Profile   string `json:"profile,omitempty"`
	// Account is an account id, AccountUsual for the agent's usual folder, or "" when the account cannot be told (an account
	// that is not set up on this computer): the window then guesses none.
	Account string `json:"account,omitempty"`
}

// signedOutState is the state of a message whose agent reported that its sign-in was refused. It links to no terminal: there
// is nothing to see there that the sign-in does not say.
func signedOutState(state TalkState, name string) TalkState {
	if name == "" {
		name = state.AgentName
	}
	return TalkState{Phase: PhaseFailed, Reason: ReasonSignedOut, AgentName: name, Started: state.Started, Restarted: state.Restarted}
}

// signedOutIn: the agent of a terminal of his, its id and its name (empty when none is known), and whether it reported that
// its sign-in was refused.
func (s *Service) signedOutIn(blockId string) (string, string, bool) {
	if s.env.SignedOut == nil || blockId == "" {
		return "", "", false
	}
	return s.env.SignedOut(blockId)
}

// signInChecked: what the status of the agent says in the scope, SignInSaysOut, SignInSaysIn or "".
func (s *Service) signInChecked(ctx context.Context, agent string, scope SignInScope) string {
	if s.env.SignInCheck == nil {
		return ""
	}
	return s.env.SignInCheck(ctx, agent, scope)
}

// refusedIn: his session's agent reported that its sign-in was refused, and nothing says otherwise now. The refusal is
// remembered while the agent's status does not say it is signed in: a sign-in done another way than Brokk's sheet (its Try
// again, Settings, /login in his terminal) is found here, the refusal is taken off, and the message goes to the session.
func (s *Service) refusedIn(ctx context.Context, found Found) (string, bool) {
	agent, name, out := s.signedOutIn(found.BlockId)
	if !out {
		return "", false
	}
	scope := SignInScope{WorkspaceId: found.WorkspaceId, BlockId: found.BlockId, Fresh: true}
	if s.signInChecked(ctx, agent, scope) == SignInSaysIn {
		if s.env.ForgetSignedOut != nil {
			s.env.ForgetSignedOut(found.BlockId)
		}
		return "", false
	}
	return name, true
}

func (s *Service) signInPending(kind string) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.signedIn[kindOf(kind)]
}

func (s *Service) signInDone(kind string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	delete(s.signedIn, kindOf(kind))
}

func (s *Service) signInMark(kind string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.signedIn[kindOf(kind)] = true
}

// SignedIn is told that the developer signed in again: each session whose agent reported its sign-in refused is left at the
// next message, which starts a new one. A session that reported nothing is never touched, so signing in again from his menu
// while nothing is wrong keeps his conversation.
func (s *Service) SignedIn(ctx context.Context) {
	if s.env.Find == nil {
		return
	}
	for _, kind := range Kinds {
		found, ok, err := s.env.Find(ctx, kind)
		if err != nil || !ok {
			continue
		}
		if _, _, out := s.signedOutIn(found.BlockId); out {
			s.signInMark(kind)
		}
	}
}

// SignInOf says where "Sign in again" goes for the talk of the kind: the agent and the account of its session when it has
// one (its terminal's start accounts, else its own workspace), else the agent a start would use now and the account it would
// run on in the window's workspace. An empty target: no agent can start.
func (s *Service) SignInOf(ctx context.Context, kind string, workspaceId string) SignInTarget {
	if s.env.Folder == nil || s.env.PickAgent == nil {
		return SignInTarget{}
	}
	dir, err := s.env.Folder()
	if err != nil {
		return SignInTarget{}
	}
	agent, name, _ := s.env.PickAgent(dir)
	scope := SignInScope{WorkspaceId: workspaceId}
	if s.env.Find != nil {
		if found, ok, err := s.env.Find(ctx, kindOf(kind)); err == nil && ok {
			scope = SignInScope{WorkspaceId: found.WorkspaceId, BlockId: found.BlockId}
			// What runs in his terminal is the agent that was refused, whatever a start would pick today.
			if ranAgent, ranName, _ := s.signedOutIn(found.BlockId); ranAgent != "" {
				agent, name = ranAgent, ranName
			}
		}
	}
	if agent == "" {
		return SignInTarget{}
	}
	if s.env.SignInTarget == nil {
		return SignInTarget{Agent: agent, AgentName: name}
	}
	return s.env.SignInTarget(ctx, agent, name, scope)
}
