// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package metaguard_test

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/metaguard"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// The account a terminal starts on is the developer's choice, never an agent's (#2687, FR-ACCT-003): a terminal, so any
// agent running in it, cannot bind a workspace, a context or a terminal to an account, nor change the account a pane
// says it started on, on any object, its own or another's, nor open a terminal on one.
func TestNoTerminalChoosesAnAccount(t *testing.T) {
	keys := map[string]any{
		agentaccounts.WorkspaceMetaKey: map[string]any{"claude": "pro"},
		agentaccounts.BlockMetaKey:     map[string]any{"claude": "pro"},
		agentaccounts.StartMetaKey:     map[string]any{"claude": "default"},
		agentaccounts.SignInMetaKey:    "pro",
		contexts.ClientMetaKey:         []any{map[string]any{"id": "client", "accounts": map[string]any{"claude": "pro"}}},
		contexts.WorkspaceMetaKey:      "client",
	}
	targets := map[string]waveobj.ORef{
		"its own workspace": waveobj.MakeORef(waveobj.OType_Workspace, ownWs),
		"another workspace": waveobj.MakeORef(waveobj.OType_Workspace, otherWs),
		"its own block":     waveobj.MakeORef(waveobj.OType_Block, routetest.TerminalBlock),
		"another block":     waveobj.MakeORef(waveobj.OType_Block, "other-block"),
		"the client":        waveobj.MakeORef(waveobj.OType_Client, "client-1"),
	}
	for key, value := range keys {
		meta := waveobj.MetaMapType{key: value}
		for _, who := range untrusted() {
			for what, oref := range targets {
				mustRefuse(t, who.name+" writing "+key+" on "+what, metaguard.CheckWrite(who.c, oref, meta))
			}
			mustRefuse(t, who.name+" opening a terminal with "+key, metaguard.CheckCreateBlock(who.c, true, meta))
		}
		for what, oref := range targets {
			if err := metaguard.CheckWrite(metaguard.Caller{Trusted: true}, oref, meta); err != nil {
				t.Errorf("a window writing %s on %s: %v", key, what, err)
			}
		}
		if err := metaguard.CheckCreateBlock(metaguard.Caller{Trusted: true}, true, meta); err != nil {
			t.Errorf("a window opening a terminal with %s: %v", key, err)
		}
	}
}

// A terminal reads another workspace's blocks without their account choices, and the client's contexts hold the accounts
// of each: they reach a terminal only through the list the route answers.
func TestATerminalDoesNotReadAnotherWorkspacesAccountChoices(t *testing.T) {
	meta := waveobj.MetaMapType{agentaccounts.BlockMetaKey: map[string]any{"claude": "pro"}, agentaccounts.StartMetaKey: map[string]any{"claude": "pro"}, "cmd:cwd": "/p"}
	got := metaguard.ReadBlockMeta(terminal(), false, meta)
	if _, has := got[agentaccounts.BlockMetaKey]; has || got["cmd:cwd"] != "/p" {
		t.Errorf("got %v", got)
	}
	if _, has := metaguard.ListedWorkspaceMeta(terminal(), otherWs, waveobj.MetaMapType{agentaccounts.WorkspaceMetaKey: map[string]any{"claude": "pro"}})[agentaccounts.WorkspaceMetaKey]; has {
		t.Error("a terminal reads another workspace's accounts")
	}
	if _, has := metaguard.ListedWorkspaceMeta(terminal(), ownWs, waveobj.MetaMapType{agentaccounts.WorkspaceMetaKey: map[string]any{"claude": "pro"}})[agentaccounts.WorkspaceMetaKey]; has {
		t.Error("a terminal reads its own workspace's accounts: only the project link is its to read")
	}
}
