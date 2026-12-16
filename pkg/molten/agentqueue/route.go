// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"context"
	"fmt"
	"log"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// `molten agent queue` and the windows reach the queue through a leaf of wavesrv's router answering plain command names,
// like the agent states (pkg/molten/attention/agentroute.go): nothing is declared in pkg/wshrpc. This computer's windows
// and local terminals only: a launch starts an agent on this computer.

func (r *Runner) route() localroute.Route {
	return localroute.Route{
		Id: RouteId,
		Policy: localroute.Policy{
			Default: localroute.AllowUi,
			Commands: map[string]string{
				AddCommand:      localroute.AllowLocal,
				ListCommand:     localroute.AllowLocal,
				MoveCommand:     localroute.AllowLocal,
				RemoveCommand:   localroute.AllowLocal,
				StartNowCommand: localroute.AllowLocal,
			},
		},
		Handler: func(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
			return r.handle(ctx, command, caller, data)
		},
	}
}

func decode[T any](data any) (T, error) {
	var req T
	if data == nil {
		return req, nil
	}
	err := utilfn.ReUnmarshal(&req, data)
	return req, err
}

func (r *Runner) handle(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
	switch command {
	case AddCommand:
		req, err := decode[AddRequest](data)
		if err != nil {
			return nil, err
		}
		return r.Add(ctx, req)
	case ListCommand:
		req, err := decode[ListRequest](data)
		if err != nil {
			return nil, err
		}
		return r.Snapshot(req.Dir), nil
	case MoveCommand:
		req, err := decode[MoveRequest](data)
		if err != nil {
			return nil, err
		}
		return r.Move(req)
	case RemoveCommand:
		req, err := decode[IdRequest](data)
		if err != nil {
			return nil, err
		}
		return r.Remove(req)
	case StartNowCommand:
		req, err := decode[StartNowRequest](data)
		if err != nil {
			return nil, err
		}
		who := ""
		if caller.IsLocalTerminal {
			who = caller.BlockId
		}
		return r.StartNow(ctx, who, req)
	}
	return nil, fmt.Errorf("unknown agent queue command %q", command)
}

// Start makes the runner, registers its route on wavesrv's router and starts its loop; wavesrv calls it once at startup,
// with the launcher (pkg/molten/review).
func Start(env Env) *Runner {
	r := MakeRunner(env)
	if _, err := localroute.Register(wshutil.DefaultRouter, r.route()); err != nil {
		log.Printf("%s route not started: %v\n", logPrefix, err)
	}
	r.Run()
	return r
}
