// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Sign in on an account (FR-ACCT-002): a one-shot terminal runs the vendor's documented sign-in with the account's
// folder in its environment, then ends; no shell stays open on the account. The command comes from the catalog by the
// agent's id and the window sends the account's id only. MoltenTerm never sees the credential: it asks the agent's own
// status command (or, for an agent with none, whether its credentials file exists, without opening it) and keeps its
// own record.

// SignInStart is the sign-in terminal's block meta for an account. A folder that is not there is made first (0700): the
// agent would make it with the default mode.
func (s *Service) SignInStart(ctx context.Context, req SignInRequest) (SignInResult, error) {
	account, agent, err := s.findAccount(req.Id)
	if err != nil {
		return SignInResult{}, err
	}
	if s.SignIn.BlockMeta == nil {
		return SignInResult{}, uimsg.Errorf(uimsg.Make("accounts.noSignIn", "agent", agent.Name), "%s has no sign-in in MoltenTerm's catalog", agent.Name)
	}
	if account.Folder != "" {
		if err := CreateFolder(account.Folder, false); err != nil {
			return SignInResult{}, uimsg.Errorf(uimsg.Make("accounts.folderUnusable", "folder", account.Folder), "the folder %s cannot be used: %w", account.Folder, err)
		}
	}
	meta, err := s.SignIn.BlockMeta(agent, account, req.Note)
	if err != nil {
		return SignInResult{}, err
	}
	meta[SignInMetaKey] = account.Id
	meta[SignInAgentMetaKey] = agent.Id
	s.startSigningIn(account.Id, "")
	rtn := SignInResult{Meta: meta}
	if s.SignIn.Procedure != nil {
		rtn.Procedure = s.SignIn.Procedure(agent)
	}
	return rtn, nil
}

// SignInCancel is the window's word that it stopped an account's sign-in (#2904): the developer closed the sheet and the
// terminal is gone. The account stops reading as signing in; the record is not touched, so a sign-in that was confirmed
// before stays, and nothing is recorded for the one that was stopped.
func (s *Service) SignInCancel(req SignInCancelRequest) (SignInCancelResult, error) {
	if _, _, err := s.findAccount(req.Id); err != nil {
		return SignInCancelResult{}, err
	}
	stopped := s.isSigningIn(req.Id)
	s.stopSigningIn(req.Id)
	return SignInCancelResult{Stopped: stopped}, nil
}

// SignInDone checks the end of an account's sign-in terminal and records a confirmed sign-in. The block must be that
// account's sign-in terminal. With a workspace in the request, the account is also selected for it.
func (s *Service) SignInDone(ctx context.Context, req SignInDoneRequest) (SignInDoneResult, error) {
	account, agent, err := s.findAccount(req.Id)
	if err != nil {
		return SignInDoneResult{}, err
	}
	if s.Source.Block == nil || s.SignIn.Check == nil {
		return SignInDoneResult{}, uimsg.Errorf(uimsg.Make("accounts.noSignIn", "agent", agent.Name), "%s has no sign-in in MoltenTerm's catalog", agent.Name)
	}
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	block, err := s.Source.Block(ctx, req.BlockId)
	if err != nil || block == nil || block.Meta.GetString(SignInMetaKey, "") != account.Id {
		return SignInDoneResult{}, uimsg.Errorf(uimsg.Make("accounts.notSignInBlock", "account", account.Name), "block %s is not the sign-in terminal of %q", req.BlockId, account.Name)
	}
	check, err := s.SignIn.Check(ctx, agent, account, req.BlockId)
	if err != nil {
		return SignInDoneResult{}, err
	}
	rtn := SignInDoneResult{Ended: check.Ended, ExitCode: check.ExitCode}
	key := RecordKey(agent, account)
	if check.Ended || check.SignedIn {
		s.stopSigningIn(account.Id)
	}
	if !check.SignedIn {
		if check.Ended {
			if err := ClearSignIn(s.dataDir(), key); err != nil {
				return rtn, err
			}
		}
		return rtn, nil
	}
	if err := RecordSignIn(s.dataDir(), key, check.CheckedBy, s.now()); err != nil {
		return rtn, fmt.Errorf("the sign-in could not be recorded: %w", err)
	}
	rtn.SignedIn, rtn.CheckedBy = true, check.CheckedBy
	if s.SyncGuides != nil {
		s.SyncGuides(account)
	}
	if req.WorkspaceId != "" {
		if _, err := s.Bind(ctx, BindRequest{Scope: Scope{WorkspaceId: req.WorkspaceId}, Agent: account.Agent, Value: account.Id}); err != nil {
			return rtn, err
		}
		rtn.Bound = true
	}
	return rtn, nil
}
