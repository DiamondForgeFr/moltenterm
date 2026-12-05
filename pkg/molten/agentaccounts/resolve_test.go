// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

func inContext(accounts map[string]string) contexts.Context {
	return contexts.Context{Id: "client", Name: "Client", Accounts: accounts}
}

// The order of precedence: the terminal's own choice, then its workspace's, then its context's, then nothing (the
// developer's own environment, left alone).
func TestResolvePrecedence(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.account("claude", "other", "Other", f.folder(".claude-other"))
	f.setContexts(contexts.Default(), inContext(map[string]string{"claude": "other"}))
	f.addWorkspace("ws-client", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client"})
	f.addWorkspace("ws-own", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client", WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	f.addWorkspace("ws-default", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client", WorkspaceMetaKey: map[string]any{"claude": AccountDefault}})
	f.addWorkspace("ws-free", nil)

	tests := []struct {
		name      string
		ws        string
		block     waveobj.MetaMapType
		wantId    string
		wantSrc   string
		wantNone  bool
		wantReset bool
	}{
		{name: "the context's account when the workspace names none", ws: "ws-client", wantId: "other", wantSrc: SourceContext},
		{name: "the workspace's account over its context's", ws: "ws-own", wantId: "pro", wantSrc: SourceWorkspace},
		{name: "the default folder named by the workspace over its context's", ws: "ws-default", wantReset: true, wantSrc: SourceWorkspace},
		{name: "the terminal's own over the workspace's", ws: "ws-own", block: waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "perso"}}, wantId: "perso", wantReset: true, wantSrc: SourceBlock},
		{name: "the terminal's own over the context's", ws: "ws-client", block: waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "pro"}}, wantId: "pro", wantSrc: SourceBlock},
		{name: "the terminal's default over a workspace's account", ws: "ws-own", block: waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": AccountDefault}}, wantReset: true, wantSrc: SourceBlock},
		{name: "nothing named anywhere", ws: "ws-free", wantNone: true},
		{name: "a terminal of no known workspace", ws: "", block: waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "pro"}}, wantId: "pro", wantSrc: SourceBlock},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			choices := f.resolve(tt.ws, tt.block)
			c, ok := choices["claude"]
			if tt.wantNone {
				if ok {
					t.Fatalf("got %+v, want the environment left alone", c)
				}
				return
			}
			if !ok || c.Source != tt.wantSrc || c.AccountId != tt.wantId || c.Default != tt.wantReset || c.Missing {
				t.Fatalf("got %+v, want account %q from the %s (default %v)", c, tt.wantId, tt.wantSrc, tt.wantReset)
			}
		})
	}
}

func TestResolveKeepsEachAgentApart(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.account("codex", "cperso", "Perso", "")
	codexPro := f.account("codex", "cpro", "Pro", f.folder(".codex-pro"))
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro", "codex": "cpro"}})
	choices := f.resolve("ws", nil)
	if choices["claude"].Folder != f.folder(".claude-pro") || choices["codex"].Folder != codexPro.Folder {
		t.Fatalf("got %+v", choices)
	}
	if _, ok := choices["kimi"]; ok {
		t.Errorf("an agent no level names has no choice: %+v", choices["kimi"])
	}
	f.addWorkspace("ws-claude-only", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	if _, ok := f.resolve("ws-claude-only", nil)["codex"]; ok {
		t.Error("codex took claude's account")
	}
	// An account id of another agent never resolves for this one.
	f.addWorkspace("ws-crossed", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"codex": "pro"}})
	if c := f.resolve("ws-crossed", nil)["codex"]; !c.Missing {
		t.Errorf("claude's account id for codex: %+v, want it missing", c)
	}
}

// One account is today's behaviour: with fewer than two, nothing is set and nothing is removed, whatever is left bound.
func TestResolveNeedsTwoAccounts(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	block := waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": AccountDefault}}
	if got := f.resolve("ws", block); len(got) != 0 {
		t.Errorf("no account: %+v", got)
	}
	f.account("claude", "pro", "Pro", f.folder(".claude-pro"))
	if got := f.resolve("ws", block); len(got) != 0 {
		t.Errorf("one account: %+v", got)
	}
	change := TokenEnv(f.resolve("ws", block))
	if len(change.Set) != 0 || len(change.Unset) != 0 {
		t.Errorf("one account sets %v and removes %v: the agent must start as it always did", change.Set, change.Unset)
	}
	f.account("claude", "perso", "Perso", "")
	if got := f.resolve("ws", nil); got["claude"].AccountId != "pro" {
		t.Errorf("two accounts: %+v", got)
	}
	// Another agent's accounts do not count for this one.
	f2 := newFixture(t)
	f2.account("claude", "pro", "Pro", f2.folder(".claude-pro"))
	f2.account("codex", "x", "X", f2.folder(".codex-x"))
	f2.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro", "codex": "x"}})
	if got := f2.resolve("ws", nil); len(got) != 0 {
		t.Errorf("one account each: %+v", got)
	}
}

// With no account set up (FR-ACCT-001 AC1) a terminal starts as it always did, and nobody pays for a look at the
// workspaces: the objects are not even read.
func TestResolveWithNoAccountReadsNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.svc.Source = Source{
		Workspace: func(context.Context, string) (*waveobj.Workspace, error) {
			t.Error("a workspace was read")
			return nil, nil
		},
		ClientMeta: func(context.Context) (waveobj.MetaMapType, error) { t.Error("the contexts were read"); return nil, nil },
	}
	block := waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "pro"}}
	if got, err := f.svc.Resolve(context.Background(), ResolveInput{WorkspaceId: "ws", BlockMeta: block}); err != nil || len(got) != 0 {
		t.Errorf("got %v %v", got, err)
	}
}

// An account that is gone is never replaced by another: the terminal exports nothing and says so.
func TestResolveNeverFallsBackToAnotherAccount(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "gone"}})
	c := f.resolve("ws", nil)["claude"]
	if !c.Missing || c.Folder != "" || c.AccountId != "" {
		t.Fatalf("got %+v", c)
	}
	change := TokenEnv(map[string]Choice{"claude": c})
	if _, set := change.Set["CLAUDE_CONFIG_DIR"]; set || !slices.Equal(change.Unset, []string{"CLAUDE_CONFIG_DIR"}) {
		t.Errorf("a missing account sets %v and removes %v: it exports no folder and removes the variable, so no inherited folder slips through", change.Set, change.Unset)
	}
	if change.Set["MOLTENTERM_PIN_CLAUDE_CONFIG_DIR"] != "?Claude Code" {
		t.Errorf("the pin %q must make the shell say it", change.Set["MOLTENTERM_PIN_CLAUDE_CONFIG_DIR"])
	}
	// The list itself cannot be read: every bound agent is missing, none starts on the default folder.
	f.readErr = errors.New("settings.json: unexpected end of JSON input")
	choices, err := f.svc.Resolve(context.Background(), ResolveInput{WorkspaceId: "ws"})
	if err == nil || !choices["claude"].Missing {
		t.Errorf("unreadable list: %+v %v, want the account missing and the error told", choices, err)
	}
	f.addWorkspace("ws-default", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": AccountDefault}})
	choices, _ = f.svc.Resolve(context.Background(), ResolveInput{WorkspaceId: "ws-default"})
	if c := choices["claude"]; !c.Default || c.Missing {
		t.Errorf("the default folder needs no list: %+v", c)
	}
}

func TestResolveGivesRemoteConnectionsNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	for conn, local := range map[string]bool{"": true, "local": true, "local:build": true, "user@host": false, "wsl://Ubuntu": false, "ssh://x": false} {
		got, err := f.svc.Resolve(context.Background(), ResolveInput{WorkspaceId: "ws", ConnName: conn, BlockMeta: waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "perso"}}})
		if err != nil {
			t.Fatal(err)
		}
		if local && len(got) != 1 || !local && len(got) != 0 {
			t.Errorf("connection %q: %+v", conn, got)
		}
	}
}

func TestResolveReadsAnAnyJSONShape(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]string{"claude": "pro"}})
	if c := f.resolve("ws", nil)["claude"]; c.AccountId != "pro" {
		t.Errorf("a map of strings: %+v", c)
	}
	f.addWorkspace("ws-bad", waveobj.MetaMapType{WorkspaceMetaKey: "pro"})
	if got := f.resolve("ws-bad", waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": 7, "nobody": "pro", "codex": ""}}); len(got) != 0 {
		t.Errorf("a hand-edited meta that names no usable account: %+v", got)
	}
}

func TestTokenEnv(t *testing.T) {
	t.Parallel()
	pro := Choice{Agent: "claude", AccountId: "pro", Folder: "/home/dev/.claude-pro"}
	reset := Choice{Agent: "codex", Default: true, Value: AccountDefault}
	change := TokenEnv(map[string]Choice{"claude": pro, "codex": reset})
	want := map[string]string{
		"CLAUDE_CONFIG_DIR":                "/home/dev/.claude-pro",
		"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": "/home/dev/.claude-pro",
		"MOLTENTERM_PIN_CODEX_HOME":        "-",
		"MOLTENTERM_PINNED":                "CLAUDE_CONFIG_DIR CODEX_HOME",
	}
	if len(change.Set) != len(want) {
		t.Fatalf("set %v", change.Set)
	}
	for k, v := range want {
		if change.Set[k] != v {
			t.Errorf("%s = %q, want %q", k, change.Set[k], v)
		}
	}
	if !slices.Equal(change.Unset, []string{"CODEX_HOME"}) {
		t.Errorf("unset %v: the default account is the variable removed", change.Unset)
	}
	if got := TokenEnv(nil); len(got.Set) != 0 || len(got.Unset) != 0 {
		t.Errorf("no choice: %+v", got)
	}
	// The default folder is never exported as a path, whatever the account is called.
	namedDefault := TokenEnv(map[string]Choice{"claude": {Agent: "claude", AccountId: "perso", Default: true}})
	for k, v := range namedDefault.Set {
		if strings.Contains(v, ".claude") && k != "MOLTENTERM_PINNED" {
			t.Errorf("the default account exports %s=%s", k, v)
		}
	}
	if _, set := namedDefault.Set["CLAUDE_CONFIG_DIR"]; set {
		t.Error("CLAUDE_CONFIG_DIR set for the default account")
	}
}

func TestStartAccounts(t *testing.T) {
	t.Parallel()
	got := StartAccounts(map[string]Choice{
		"claude": {AccountId: "pro", Folder: "/x"},
		"codex":  {Default: true, Value: AccountDefault},
		"kimi":   {Missing: true, Value: "gone"},
	})
	if len(got) != 2 || got["claude"] != "pro" || got["codex"] != AccountDefault {
		t.Errorf("got %v", got)
	}
	if got := StartAccounts(nil); len(got) != 0 {
		t.Errorf("none: %v", got)
	}
}

// The folder is exported exactly as stored, so the keychain item (hashed on its characters) is always the same one.
func TestTheFolderIsExportedByteForByte(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.account("claude", "perso", "Perso", "")
	folder := f.folder("client dir/.claude pro")
	f.account("claude", "pro", "Pro", folder)
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	change := TokenEnv(f.resolve("ws", nil))
	if change.Set["CLAUDE_CONFIG_DIR"] != folder || change.Set["MOLTENTERM_PIN_CLAUDE_CONFIG_DIR"] != folder {
		t.Errorf("exported %q and %q, stored %q", change.Set["CLAUDE_CONFIG_DIR"], change.Set["MOLTENTERM_PIN_CLAUDE_CONFIG_DIR"], folder)
	}
}

func TestSignInChoicesRunOnTheAccountWhateverTheWorkspaceNames(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	// One account only: a binding does nothing, but a sign-in must still land in its folder.
	pro := f.account("claude", "pro", "Pro", f.folder(".claude-pro"))
	c, ok := f.svc.SignInChoices(waveobj.MetaMapType{SignInMetaKey: "pro"})["claude"]
	if !ok || c.Folder != pro.Folder || c.Default {
		t.Fatalf("got %+v", c)
	}
	if change := TokenEnv(map[string]Choice{"claude": c}); change.Set["CLAUDE_CONFIG_DIR"] != pro.Folder {
		t.Errorf("the sign-in terminal runs on %q", change.Set["CLAUDE_CONFIG_DIR"])
	}
	f.account("claude", "perso", "Perso", "")
	c = f.svc.SignInChoices(waveobj.MetaMapType{SignInMetaKey: "perso"})["claude"]
	if !c.Default || TokenEnv(map[string]Choice{"claude": c}).Unset[0] != "CLAUDE_CONFIG_DIR" {
		t.Errorf("the default folder's sign-in removes the variable: %+v", c)
	}
	if got := f.svc.SignInChoices(waveobj.MetaMapType{}); got != nil {
		t.Errorf("not a sign-in terminal: %v", got)
	}
}
