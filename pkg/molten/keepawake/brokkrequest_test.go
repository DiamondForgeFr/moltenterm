// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"testing"
	"time"
)

// #3108 (third review): an asker that leaves a request of a terminal with his marker, or one given back to the developer, to
// the ordinary path, with a coffee in the workspace of his hidden tab, must not see it approved by that coffee: his
// terminals' requests are the developer's to answer, retired, left or given back. readBlockInfo marks both Own
// (molten.AsksTheDeveloper), as here.
func TestAnUnhandledBrokkRequestIsNotApprovedByACoffee(t *testing.T) {
	UseOwnSessionAsker(func(ctx context.Context, req PermissionRequest) (PermissionAnswer, bool) {
		return PermissionAnswer{}, false
	})
	t.Cleanup(func() { UseOwnSessionAsker(nil) })
	f := makeFakeEnv()
	k := f.keeper()
	f.work.Workspaces["ws-a"] = true
	if _, err := k.SetCoffee(context.Background(), "ws-a", true); err != nil {
		t.Fatal(err)
	}
	s := &service{keeper: k, locate: makeTtlCache[BlockInfo](), tabs: makeTtlCache[string](), runApproval: func(func()) {}}
	s.locate.put("brokk-retired", BlockInfo{WorkspaceId: "ws-a", Own: true}, true, time.Now().Add(time.Hour))
	s.locate.put("brokk-released", BlockInfo{WorkspaceId: "ws-a", Own: true}, true, time.Now().Add(time.Hour))
	for _, block := range []string{"brokk-retired", "brokk-released"} {
		for name, req := range map[string]PermissionRequest{
			"an edit outside his folder": {BlockId: block, ToolName: "Edit", FromBlock: true, Cwd: "/data/brokk",
				ToolInput: map[string]any{"file_path": "/work/project/main.go"}},
			"a web fetch": {BlockId: block, ToolName: "WebFetch", FromBlock: true, Cwd: "/data/brokk",
				ToolInput: map[string]any{"url": "https://example.invalid/"}},
		} {
			if answer := s.permission(context.Background(), req); answer.Decision == PermissionAllow {
				t.Errorf("%s of %s was approved by the coffee: %+v", name, block, answer)
			}
		}
	}
}
