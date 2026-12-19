// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

const routeTimeout = 15 * time.Second

// Policy is who may send each command: the reads of the list come from the windows and from this computer's terminals
// (`molten agent accounts` lists and changes nothing); every command that changes an account, a binding, a terminal or
// starts a sign-in answers MoltenTerm's windows only. A terminal, so an agent, cannot add an account, point one at a
// folder, bind a terminal to one or reopen it on another (FR-ACCT-002, NFR-FORK-001).
func Policy() localroute.Policy {
	return localroute.Policy{
		Default:  localroute.AllowWindow,
		Commands: map[string]string{ListCommand: localroute.AllowLocal},
	}
}

// Route is the route of a service.
func (s *Service) Route() localroute.Route {
	return localroute.Route{Id: RouteId, Policy: Policy(), Handler: s.handle}
}

func decode[T any](data any) (T, error) {
	var req T
	if data == nil {
		return req, nil
	}
	err := utilfn.ReUnmarshal(&req, data)
	return req, err
}

func (s *Service) handle(ctx context.Context, command string, _ localroute.Caller, data any) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, routeTimeout)
	defer cancel()
	switch command {
	case ListCommand:
		return s.List(ctx)
	case AddCommand:
		req, err := decode[AddRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Add(ctx, req)
	case RenameCommand:
		req, err := decode[RenameRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Rename(ctx, req)
	case IdentityCommand:
		req, err := decode[IdentityRequest](data)
		if err != nil {
			return nil, err
		}
		return s.SetIdentity(ctx, req)
	case RemoveCommand:
		req, err := decode[RemoveRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Remove(ctx, req)
	case BindCommand:
		req, err := decode[BindRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Bind(ctx, req)
	case ResolveCommand:
		req, err := decode[ResolveRequest](data)
		if err != nil {
			return nil, err
		}
		return s.ResolveView(ctx, req.WorkspaceId)
	case SignInCommand:
		req, err := decode[SignInRequest](data)
		if err != nil {
			return nil, err
		}
		return s.SignInStart(ctx, req)
	case SignInDoneCommand:
		req, err := decode[SignInDoneRequest](data)
		if err != nil {
			return nil, err
		}
		return s.SignInDone(ctx, req)
	case SignInCancelCommand:
		req, err := decode[SignInCancelRequest](data)
		if err != nil {
			return nil, err
		}
		return s.SignInCancel(req)
	case TerminalMetaCommand:
		req, err := decode[TerminalMetaRequest](data)
		if err != nil {
			return nil, err
		}
		return s.TerminalMeta(req)
	case ReopenCommand:
		req, err := decode[ReopenRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Reopen(ctx, req)
	case PaneCommand:
		req, err := decode[PaneRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Pane(ctx, req.BlockId)
	}
	return nil, fmt.Errorf("unknown agent accounts command %q", command)
}

// StartRoute registers the route on wavesrv's router; wavesrv calls it once.
func StartRoute(s *Service) {
	if _, err := localroute.Register(wshutil.DefaultRouter, s.Route()); err != nil {
		log.Printf("molten: agent accounts route not started: %v\n", err)
	}
}
