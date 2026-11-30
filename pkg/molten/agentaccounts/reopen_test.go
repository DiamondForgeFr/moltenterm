// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// A terminal opened on another account than its workspace's keeps that choice when its shell restarts, whatever happens to the
// workspace's and the context's meanwhile (FR-ACCT-003): the choice lives in the block's meta, read at every start.
func TestReopenedPaneKeepsItsOwnChoiceAcrossRestarts(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.setContexts(contexts.Default(), inContext(map[string]string{"claude": "pro"}))
	f.addBlock("term", nil)
	f.addWorkspace("ws", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client"}, "term")
	ctx := context.Background()
	start := func() Choice { return f.resolve("ws", f.blockMeta("term"))["claude"] }
	if c := start(); c.AccountId != "pro" || c.Source != SourceContext {
		t.Fatalf("before: %+v", c)
	}
	res, err := f.svc.Reopen(ctx, ReopenRequest{BlockId: "term", Choices: map[string]string{"claude": "perso"}})
	if err != nil || !res.Reopened || res.NeedsConfirm {
		t.Fatalf("got %+v %v", res, err)
	}
	if len(f.restarted) != 1 || f.restarted[0] != "term" {
		t.Errorf("the shell was not restarted: %v", f.restarted)
	}
	if c := start(); c.AccountId != "perso" || c.Source != SourceBlock {
		t.Fatalf("after the reopen: %+v", c)
	}
	// The workspace and the context change; the pane restarts again, and keeps its own.
	if _, err := f.svc.Bind(ctx, BindRequest{Scope: Scope{WorkspaceId: "ws"}, Agent: "claude", Value: "pro"}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.Bind(ctx, BindRequest{Scope: Scope{ContextId: "client"}, Agent: "claude", Value: AccountDefault}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		if c := start(); c.AccountId != "perso" || c.Source != SourceBlock {
			t.Fatalf("restart %d: %+v", i, c)
		}
	}
	// A new terminal of the same workspace is not touched by it.
	if c := f.resolve("ws", nil)["claude"]; c.AccountId != "pro" || c.Source != SourceWorkspace {
		t.Errorf("a new terminal: %+v", c)
	}
	// Clearing the choice sends the pane back to its workspace's.
	if _, err := f.svc.Reopen(ctx, ReopenRequest{BlockId: "term", Choices: map[string]string{"claude": ""}}); err != nil {
		t.Fatal(err)
	}
	if _, has := f.blockMeta("term")[BlockMetaKey]; has {
		t.Errorf("the choice stayed in the meta: %v", f.blockMeta("term"))
	}
	if c := start(); c.AccountId != "pro" || c.Source != SourceWorkspace {
		t.Errorf("after clearing: %+v", c)
	}
}

func TestReopenAsksFirstWhenAnAgentRuns(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("term", waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "pro"}})
	f.running["term"] = [2]string{"claude", "working"}
	ctx := context.Background()
	res, err := f.svc.Reopen(ctx, ReopenRequest{BlockId: "term", Choices: map[string]string{"claude": "perso"}})
	if err != nil || res.Reopened || !res.NeedsConfirm || res.Agent != "claude" || res.AgentState != "working" {
		t.Fatalf("got %+v %v", res, err)
	}
	if len(f.restarted) != 0 {
		t.Error("the shell restarted before the developer answered")
	}
	if got := f.blockMeta("term")[BlockMetaKey].(map[string]any)["claude"]; got != "pro" {
		t.Errorf("the choice changed before the developer answered: %v", got)
	}
	res, err = f.svc.Reopen(ctx, ReopenRequest{BlockId: "term", Choices: map[string]string{"claude": "perso"}, Confirmed: true})
	if err != nil || !res.Reopened {
		t.Fatalf("got %+v %v", res, err)
	}
	if got := f.blockMeta("term")[BlockMetaKey].(map[string]any)["claude"]; got != "perso" || len(f.restarted) != 1 {
		t.Errorf("after the answer: %v, restarted %v", got, f.restarted)
	}
}

func TestReopenRefusesWhatIsNotALocalTerminalOrAnAccount(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("browser", waveobj.MetaMapType{waveobj.MetaKey_View: "web"})
	f.addBlock("remote", waveobj.MetaMapType{waveobj.MetaKey_Connection: "user@host"})
	f.addBlock("local", waveobj.MetaMapType{waveobj.MetaKey_Connection: "local:dev"})
	ctx := context.Background()
	for _, tt := range []struct {
		block string
		value string
		code  string
	}{
		{"nobody", "pro", "accounts.terminalGone"},
		{"browser", "pro", "accounts.notTerminal"},
		{"remote", "pro", "accounts.remoteTerminal"},
		{"local", "gone", "accounts.notFound"},
	} {
		_, err := f.svc.Reopen(ctx, ReopenRequest{BlockId: tt.block, Choices: map[string]string{"claude": tt.value}})
		if err == nil || codeOf(t, err) != tt.code {
			t.Errorf("%s: %v, want %s", tt.block, err, tt.code)
		}
	}
	if len(f.restarted) != 0 {
		t.Errorf("a refused reopen restarted %v", f.restarted)
	}
	if _, err := f.svc.Reopen(ctx, ReopenRequest{BlockId: "local", Choices: map[string]string{"claude": "pro"}}); err != nil {
		t.Errorf("a local terminal by its connection name: %v", err)
	}
}

func TestPaneRouteReportsWhatTheLauncherSaw(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("term", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "perso"}})
	f.running["term"] = [2]string{"claude", "idle"}
	got, err := f.svc.Pane(context.Background(), "term")
	if err != nil || got.Agent != "claude" || got.AccountId != "perso" || got.Source != PaneSourceStart {
		t.Errorf("no launcher report: %+v %v", got, err)
	}
	if got, _ := f.svc.Pane(context.Background(), "empty"); got.Agent != "" || got.AccountId != "" {
		t.Errorf("no agent: %+v", got)
	}
}
