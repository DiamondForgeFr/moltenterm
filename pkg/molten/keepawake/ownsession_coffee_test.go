// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #3108 (second review, N1): the terminal of a session of his and the one given back to the developer from it are both
// "his to answer": a coffee and the ordinary path never approve their requests. An ordinary terminal is not.
func TestAGivenBackTerminalIsReadAsTheDevelopersToAnswerLikeHisOwn(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		meta waveobj.MetaMapType
		own  bool
	}{
		"his own session":        {waveobj.MetaMapType{molten.OwnSessionMetaKey: true}, true},
		"a terminal given back":  {waveobj.MetaMapType{molten.ReleasedSessionMetaKey: true}, true},
		"an ordinary terminal":   {waveobj.MetaMapType{}, false},
		"a mark that is not set": {waveobj.MetaMapType{molten.ReleasedSessionMetaKey: false}, false},
	} {
		if got := blockInfoOf(&waveobj.Block{OID: "b", Meta: tc.meta}, "ws-a"); got.Own != tc.own || got.WorkspaceId != "ws-a" {
			t.Errorf("%s: read as %+v, want Own %v", name, got, tc.own)
		}
	}
}

// #3108: a terminal with Brokk's marker is never answered by the ordinary path, a coffee included, whatever his asker said
// about it: none, one that leaves the request to the ordinary path (a session left that nobody follows any more), or one
// that leaves it to the agent's own prompt. A terminal without the marker still gets its coffee.
func TestACoffeeNeverApprovesATerminalWithHisMarker(t *testing.T) {
	requests := map[string]map[string]any{
		"a command":                   {"blockid": "block-1", "agent": "claude", "toolname": "Bash", "toolinput": map[string]any{"command": "go test ./..."}},
		"an edit outside his folder":  {"blockid": "block-1", "agent": "claude", "toolname": "Write", "toolinput": map[string]any{"file_path": "/work/elsewhere/notes.txt", "content": "x"}},
		"a web fetch":                 {"blockid": "block-1", "agent": "claude", "toolname": "WebFetch", "toolinput": map[string]any{"url": "https://example.test/page"}},
		"a request held for the hook": {"blockid": "block-1", "agent": "claude", "toolname": "Bash", "toolinput": map[string]any{"command": "go test ./..."}, "holdms": 120000},
	}
	askers := map[string]OwnSessionAsker{
		"no asker": nil,
		"an asker that leaves it to the ordinary path": func(context.Context, PermissionRequest) (PermissionAnswer, bool) {
			return PermissionAnswer{}, false
		},
		"an asker that leaves it to the agent's own prompt": func(context.Context, PermissionRequest) (PermissionAnswer, bool) {
			return PermissionAnswer{}, true
		},
	}
	for askerName, asker := range askers {
		for requestName, data := range requests {
			t.Run(askerName+" / "+requestName, func(t *testing.T) {
				UseOwnSessionAsker(asker)
				t.Cleanup(func() { UseOwnSessionAsker(nil) })
				g := makeGateService(t)
				g.env.work.Workspaces["ws-a"] = true
				if _, err := g.keeper.SetCoffee(context.Background(), "ws-a", true); err != nil {
					t.Fatal(err)
				}
				link := &routeLink{s: g.s}
				caller := localroute.Caller{IsLocalTerminal: true, BlockId: "block-1"}

				g.setBlock("block-1", BlockInfo{WorkspaceId: "ws-a", Own: true})
				out, err := link.handle(context.Background(), PermissionCommand, caller, data)
				if err != nil || out.(PermissionAnswer).Decision != "" {
					t.Fatalf("a terminal with his marker got %+v %v: the ordinary path answered it", out, err)
				}
				if got := g.keeper.State().Approvals; len(got) != 0 {
					t.Fatalf("approvals %+v: a coffee approved what his layer would have asked", got)
				}

				// The same request from a terminal that is not his is approved, which is what the coffee is for (his asker
				// answers for his own terminals alone, so a real one leaves this to the ordinary path).
				g.setBlock("block-1", BlockInfo{WorkspaceId: "ws-a"})
				if requestName == "a command" && askerName != "an asker that leaves it to the agent's own prompt" {
					out, err = link.handle(context.Background(), PermissionCommand, caller, data)
					if err != nil || out.(PermissionAnswer).Decision != PermissionAllow {
						t.Fatalf("an ordinary terminal got %+v %v, want its coffee's allow", out, err)
					}
				}
			})
		}
	}
}
