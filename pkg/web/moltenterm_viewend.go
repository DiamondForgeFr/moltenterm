// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package web

import (
	"context"
	"fmt"
	"log"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// #2900: when Electron main closes a tab view (cache eviction, tab or window close, a superseded switch), the renderer
// goes without sending a close frame and its socket ends in 1006, which logReadEnd would report as a fault. Main asks
// this route first and closes the view once it is answered: the socket of that view, as it is now, then ends as a
// close. A later socket of the same tab (a new view) is not marked.

const (
	ViewEndRouteId       = "molten:tabviews"
	ViewEndingCommand    = "ending"
	viewEndRefusalReason = "only Electron main ends a tab view"
)

type ViewEndingRequest struct {
	TabId string `json:"tabid"`
}

type ViewEndingAnswer struct {
	Marked bool `json:"marked"`
}

// markViewEnding marks the current socket of stableId, false when it has none.
func markViewEnding(stableId string) bool {
	GlobalLock.Lock()
	defer GlobalLock.Unlock()
	info := RouteToConnMap[stableId]
	if info == nil || info.State == nil {
		return false
	}
	info.State.viewEnded.Store(true)
	return true
}

func handleViewEnd(_ context.Context, command string, caller localroute.Caller, data any) (any, error) {
	if command != ViewEndingCommand {
		return nil, fmt.Errorf("unknown tab view command %q", command)
	}
	if !caller.IsElectron {
		return nil, fmt.Errorf("%s", viewEndRefusalReason)
	}
	var req ViewEndingRequest
	if err := utilfn.ReUnmarshal(&req, data); err != nil {
		return nil, err
	}
	if req.TabId == "" {
		return nil, fmt.Errorf("a tab view to end needs its tab")
	}
	return ViewEndingAnswer{Marked: markViewEnding(wshutil.MakeTabRouteId(req.TabId))}, nil
}

func viewEndRoute() localroute.Route {
	return localroute.Route{Id: ViewEndRouteId, Policy: localroute.Policy{Default: localroute.AllowUi}, Handler: handleViewEnd}
}

var viewEndRouteOnce sync.Once

func startViewEndRoute() {
	viewEndRouteOnce.Do(func() {
		if _, err := localroute.Register(wshutil.DefaultRouter, viewEndRoute()); err != nil {
			log.Printf("molten: tab view end route not started: %v\n", err)
		}
	})
}
