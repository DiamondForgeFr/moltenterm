// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filegive

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/fileconfine"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// The windows reach the give through a leaf of wavesrv's router answering plain command names, like the panel move
// (pkg/molten/panelmove/route.go): nothing is declared in pkg/wshrpc. Only a window gives files, from its own dialog:
// it types into a terminal, so an agent, a page or a remote host never asks it (the router's links prove who sends).

const (
	// Typing waits for the terminal's own steps; the bound only stops a request nothing answers.
	giveTimeout  = 30 * time.Second
	checkTimeout = 10 * time.Second
)

func route(giver *Giver) localroute.Route {
	return localroute.Route{
		Id:     RouteId,
		Policy: localroute.Policy{Default: localroute.AllowWindow},
		Handler: func(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
			return handle(ctx, giver, caller, command, data)
		},
	}
}

// handle answers a window of one tab: the panel and the agents are those of that tab, and the request never says which
// tab it is (the router proves it).
func handle(ctx context.Context, giver *Giver, caller localroute.Caller, command string, data any) (any, error) {
	if !caller.IsWindow || caller.TabId == "" {
		return nil, fmt.Errorf("only a window gives files, from the tab it shows")
	}
	switch command {
	case CheckCommand:
		var req CheckRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.PanelBlockId == "" {
			return nil, fmt.Errorf("a check of files to give needs the panel's block")
		}
		req.CallerTab = caller.TabId
		ctx, cancel := context.WithTimeout(ctx, checkTimeout)
		defer cancel()
		return giver.Check(ctx, req), nil
	case GiveCommand:
		var req GiveRequest
		if err := utilfn.ReUnmarshal(&req, data); err != nil {
			return nil, err
		}
		if req.PanelBlockId == "" || req.AgentBlockId == "" {
			return nil, fmt.Errorf("giving files needs the panel's block and the agent's")
		}
		req.CallerTab = caller.TabId
		ctx, cancel := context.WithTimeout(ctx, giveTimeout)
		defer cancel()
		return giver.Give(ctx, req), nil
	}
	return nil, fmt.Errorf("unknown file give command %q", command)
}

func loadJob(ctx context.Context, blockId string) (*waveobj.Block, *waveobj.Job, error) {
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil {
		return nil, nil, err
	}
	if block == nil || block.JobId == "" {
		return block, nil, nil
	}
	job, err := wstore.DBGet[*waveobj.Job](ctx, block.JobId)
	if err != nil {
		return block, nil, err
	}
	return block, job, nil
}

// RealEnv is wavesrv's own: its store, its agent states and the typing path every message to an agent takes.
func RealEnv() Env {
	return Env{
		TabOf:      wstore.DBFindTabForBlockId,
		LoadJob:    loadJob,
		AgentRun:   attention.AgentRun,
		HasAdapter: func(agent string) bool { return agentcontinuity.Find(agent) != nil },
		Inside:     fileconfine.Check,
		Type:       termupdate.TypeMessageLine,
	}
}

// StartRoute registers the route; wavesrv calls it once.
func StartRoute() {
	if _, err := localroute.Register(wshutil.DefaultRouter, route(MakeGiver(RealEnv()))); err != nil {
		log.Printf("molten: file give route not started: %v\n", err)
	}
}
