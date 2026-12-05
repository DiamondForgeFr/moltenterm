// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package blockcontroller

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// accountSetup is a service on a temporary home with Perso (the default folder) and Pro for Claude Code, and Perso and Pro
// for Codex, the workspaces and contexts in memory.
type accountSetup struct {
	svc        *agentaccounts.Service
	proClaude  string
	proCodex   string
	workspaces map[string]*waveobj.Workspace
	client     waveobj.MetaMapType
	recorded   []map[string]agentaccounts.Choice
}

func newAccountSetup(t *testing.T) *accountSetup {
	t.Helper()
	home := t.TempDir()
	s := &accountSetup{
		proClaude:  filepath.Join(home, ".claude-pro"),
		proCodex:   filepath.Join(home, ".codex-pro"),
		workspaces: map[string]*waveobj.Workspace{},
		client:     waveobj.MetaMapType{},
	}
	accounts := []agentaccounts.Account{
		{Id: "perso", Agent: "claude", Name: "Perso"},
		{Id: "pro", Agent: "claude", Name: "Pro", Folder: s.proClaude},
		{Id: "cperso", Agent: "codex", Name: "Perso"},
		{Id: "cpro", Agent: "codex", Name: "Pro", Folder: s.proCodex},
	}
	s.svc = &agentaccounts.Service{
		Settings: agentaccounts.SettingsStore{Read: func() ([]agentaccounts.Account, error) { return accounts, nil }},
		Source: agentaccounts.Source{
			ClientMeta: func(ctx context.Context) (waveobj.MetaMapType, error) { return s.client, nil },
			Workspace:  func(ctx context.Context, id string) (*waveobj.Workspace, error) { return s.workspaces[id], nil },
		},
		Home:    func() (string, error) { return home, nil },
		DataDir: func() string { return filepath.Join(home, "data") },
		Now:     time.Now,
	}
	return s
}

func (s *accountSetup) workspace(id string, meta waveobj.MetaMapType) {
	s.workspaces[id] = &waveobj.Workspace{OID: id, Meta: meta}
}

func (s *accountSetup) record(ctx context.Context, blockId string, blockMeta waveobj.MetaMapType, choices map[string]agentaccounts.Choice) {
	s.recorded = append(s.recorded, choices)
}

func (s *accountSetup) token(workspaceId string) *shellutil.TokenSwapEntry {
	return &shellutil.TokenSwapEntry{Env: map[string]string{"WAVETERM_WORKSPACEID": workspaceId, "WAVETERM_BLOCKID": "block-1"}}
}

func (s *accountSetup) apply(token *shellutil.TokenSwapEntry, blockMeta waveobj.MetaMapType, conn string, own map[string]string) {
	applyAccountEnv(context.Background(), s.svc, s.record, "block-1", blockMeta, conn, token, own)
}

func bound(agent string, value string) waveobj.MetaMapType {
	return waveobj.MetaMapType{agentaccounts.WorkspaceMetaKey: map[string]any{agent: value}}
}

func TestTheSwapTokenCarriesTheWorkspacesAccount(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	s.workspace("ws", waveobj.MetaMapType{agentaccounts.WorkspaceMetaKey: map[string]any{"claude": "pro", "codex": "cperso"}})
	token := s.token("ws")
	s.apply(token, waveobj.MetaMapType{}, "", nil)
	want := map[string]string{
		"CLAUDE_CONFIG_DIR":                s.proClaude,
		"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": s.proClaude,
		"MOLTENTERM_PIN_CODEX_HOME":        "-",
		"MOLTENTERM_PINNED":                "CLAUDE_CONFIG_DIR CODEX_HOME",
		"WAVETERM_BLOCKID":                 "block-1",
	}
	for k, v := range want {
		if token.Env[k] != v {
			t.Errorf("%s = %q, want %q", k, token.Env[k], v)
		}
	}
	if _, set := token.Env["CODEX_HOME"]; set {
		t.Error("the default account exported CODEX_HOME")
	}
	if !slices.Equal(token.UnsetEnv, []string{"CODEX_HOME"}) {
		t.Errorf("unset %v: the default account is the variable removed", token.UnsetEnv)
	}
	if len(s.recorded) != 1 || s.recorded[0]["claude"].AccountId != "pro" || !s.recorded[0]["codex"].Default {
		t.Errorf("recorded %+v", s.recorded)
	}
}

// The default account is never "~/.claude set": no token of MoltenTerm carries the agent's default path.
func TestNoTokenEverExportsADefaultPath(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	home, _ := s.svc.Home()
	for _, value := range []string{"cperso", "default"} {
		s.workspace("ws", bound("codex", value))
		token := s.token("ws")
		s.apply(token, waveobj.MetaMapType{}, "", nil)
		for k, v := range token.Env {
			if strings.HasPrefix(v, filepath.Join(home, ".codex")) && k != "MOLTENTERM_PIN_CODEX_HOME" {
				t.Errorf("%s=%s", k, v)
			}
		}
		if token.Env["CODEX_HOME"] != "" || token.Env["MOLTENTERM_PIN_CODEX_HOME"] != "-" {
			t.Errorf("%q: %v", value, token.Env)
		}
	}
}

func TestTheWorkspaceWinsOverItsContextAndTheTerminalOverBoth(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	s.client = waveobj.MetaMapType{contexts.ClientMetaKey: contexts.MetaValue([]contexts.Context{contexts.Default(), {Id: "client", Accounts: map[string]string{"claude": "pro"}}})}
	s.workspace("ws-ctx", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client"})
	s.workspace("ws-own", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client", agentaccounts.WorkspaceMetaKey: map[string]any{"claude": "perso"}})
	for _, tt := range []struct {
		ws    string
		block waveobj.MetaMapType
		want  string
	}{
		{"ws-ctx", waveobj.MetaMapType{}, s.proClaude},
		{"ws-own", waveobj.MetaMapType{}, ""},
		{"ws-own", waveobj.MetaMapType{agentaccounts.BlockMetaKey: map[string]any{"claude": "pro"}}, s.proClaude},
		{"ws-ctx", waveobj.MetaMapType{agentaccounts.BlockMetaKey: map[string]any{"claude": "default"}}, ""},
	} {
		token := s.token(tt.ws)
		s.apply(token, tt.block, "", nil)
		if got := token.Env["CLAUDE_CONFIG_DIR"]; got != tt.want {
			t.Errorf("%s %v: CLAUDE_CONFIG_DIR %q, want %q", tt.ws, tt.block, got, tt.want)
		}
	}
}

// SSH and WSL terminals get nothing (FR-ACCT-012): the agent's folder is another computer's business.
func TestRemoteTerminalsAreLeftAlone(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	s.workspace("ws", bound("claude", "pro"))
	block := waveobj.MetaMapType{agentaccounts.BlockMetaKey: map[string]any{"codex": "cpro"}}
	for _, conn := range []string{"user@example.com", "ssh://dev@host:2222", "wsl://Ubuntu"} {
		token := s.token("ws")
		before := len(token.Env)
		s.apply(token, block, conn, nil)
		if len(token.Env) != before || len(token.UnsetEnv) != 0 {
			t.Errorf("%s: env %v unset %v", conn, token.Env, token.UnsetEnv)
		}
	}
	for _, conn := range []string{"", "local", "local:dev"} {
		token := s.token("ws")
		s.apply(token, block, conn, nil)
		if token.Env["CLAUDE_CONFIG_DIR"] != s.proClaude || token.Env["CODEX_HOME"] != s.proCodex {
			t.Errorf("%q: %v", conn, token.Env)
		}
	}
}

// A block's own environment (its cmd:env, the connection's) is its own choice: the account leaves that variable alone.
func TestTheBlocksOwnEnvironmentWins(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	s.workspace("ws", waveobj.MetaMapType{agentaccounts.WorkspaceMetaKey: map[string]any{"claude": "pro", "codex": "cpro"}})
	token := s.token("ws")
	token.Env["CLAUDE_CONFIG_DIR"] = "/its/own"
	s.apply(token, waveobj.MetaMapType{}, "", map[string]string{"CLAUDE_CONFIG_DIR": "/its/own"})
	if token.Env["CLAUDE_CONFIG_DIR"] != "/its/own" || token.Env["MOLTENTERM_PIN_CLAUDE_CONFIG_DIR"] != "" || slices.Contains(token.UnsetEnv, "CLAUDE_CONFIG_DIR") {
		t.Errorf("the block's own value was touched: %v unset %v", token.Env, token.UnsetEnv)
	}
	if token.Env["CODEX_HOME"] != s.proCodex || token.Env["MOLTENTERM_PINNED"] != "CODEX_HOME" {
		t.Errorf("another agent lost its account: %v", token.Env)
	}
	if _, has := s.recorded[0]["claude"]; has {
		t.Errorf("a block on its own folder recorded an account: %+v", s.recorded[0])
	}
}

// The sign-in terminal of an account runs on that account, with one account or two, whatever its workspace names.
func TestASignInTerminalRunsOnItsAccount(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	s.workspace("ws", bound("claude", "perso"))
	token := s.token("ws")
	s.apply(token, waveobj.MetaMapType{agentaccounts.SignInMetaKey: "pro"}, "", nil)
	if token.Env["CLAUDE_CONFIG_DIR"] != s.proClaude {
		t.Errorf("the sign-in of Pro runs on %q", token.Env["CLAUDE_CONFIG_DIR"])
	}
	token = s.token("ws")
	s.apply(token, waveobj.MetaMapType{agentaccounts.SignInMetaKey: "perso"}, "", nil)
	if _, has := token.Env["CLAUDE_CONFIG_DIR"]; has || !slices.Contains(token.UnsetEnv, "CLAUDE_CONFIG_DIR") {
		t.Errorf("the sign-in of the default folder: %v unset %v", token.Env, token.UnsetEnv)
	}
	// Pro alone (one account): a binding does nothing, the sign-in still lands in Pro's folder.
	one := newAccountSetup(t)
	one.svc.Settings.Read = func() ([]agentaccounts.Account, error) {
		return []agentaccounts.Account{{Id: "pro", Agent: "claude", Name: "Pro", Folder: one.proClaude}}, nil
	}
	one.workspace("ws", bound("claude", "pro"))
	token = one.token("ws")
	one.apply(token, waveobj.MetaMapType{}, "", nil)
	if _, has := token.Env["CLAUDE_CONFIG_DIR"]; has {
		t.Errorf("one account is today's behaviour: %v", token.Env)
	}
	token = one.token("ws")
	one.apply(token, waveobj.MetaMapType{agentaccounts.SignInMetaKey: "pro"}, "", nil)
	if token.Env["CLAUDE_CONFIG_DIR"] != one.proClaude {
		t.Errorf("the sign-in of the only account: %v", token.Env)
	}
}

// M2: a block in a tab whose workspace was not found has bindings nobody could read: its agents with a choice to make
// start on no inherited folder and say so; a block in no tab at all (Brokk's own session can be) keeps the developer's.
func TestABlockWhoseWorkspaceWasNotFoundIsNeverSilent(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	token := &shellutil.TokenSwapEntry{Env: map[string]string{"WAVETERM_BLOCKID": "block-1", "WAVETERM_TABID": "tab-1"}}
	s.apply(token, waveobj.MetaMapType{}, "", nil)
	for _, agent := range []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME"} {
		if token.Env["MOLTENTERM_PIN_"+agent] == "" || token.Env["MOLTENTERM_PIN_"+agent][0] != '?' || !slices.Contains(token.UnsetEnv, agent) {
			t.Errorf("%s: pin %q unset %v", agent, token.Env["MOLTENTERM_PIN_"+agent], token.UnsetEnv)
		}
		if _, set := token.Env[agent]; set {
			t.Errorf("%s was exported", agent)
		}
	}
	if len(s.recorded) != 1 || len(s.recorded[0]) != 2 {
		t.Errorf("recorded %+v", s.recorded)
	}
	noTab := &shellutil.TokenSwapEntry{Env: map[string]string{"WAVETERM_BLOCKID": "block-2"}}
	s.apply(noTab, waveobj.MetaMapType{}, "", nil)
	if len(noTab.Env) != 1 || len(noTab.UnsetEnv) != 0 {
		t.Errorf("a block in no tab: %v unset %v", noTab.Env, noTab.UnsetEnv)
	}
	// The terminal's own choice needs no workspace.
	own := &shellutil.TokenSwapEntry{Env: map[string]string{"WAVETERM_TABID": "tab-1"}}
	s.apply(own, waveobj.MetaMapType{agentaccounts.BlockMetaKey: map[string]any{"claude": "pro"}}, "", nil)
	if own.Env["CLAUDE_CONFIG_DIR"] != s.proClaude || own.Env["MOLTENTERM_PIN_CODEX_HOME"] == "" || own.Env["MOLTENTERM_PIN_CODEX_HOME"][0] != '?' {
		t.Errorf("own choice for claude, codex unknown: %v", own.Env)
	}
}

func TestNothingNamedLeavesTheEnvironmentAlone(t *testing.T) {
	t.Parallel()
	s := newAccountSetup(t)
	s.workspace("ws", waveobj.MetaMapType{})
	token := s.token("ws")
	s.apply(token, waveobj.MetaMapType{}, "", nil)
	for k := range token.Env {
		if strings.Contains(k, "CONFIG_DIR") || strings.Contains(k, "CODEX_HOME") || strings.HasPrefix(k, "MOLTENTERM_PIN") {
			t.Errorf("%s set with no account named", k)
		}
	}
	if len(token.UnsetEnv) != 0 {
		t.Errorf("unset %v", token.UnsetEnv)
	}
}

// What a terminal started on is recorded in its meta at each start and cleared when it starts on none.
func TestStartAccountsUpdate(t *testing.T) {
	t.Parallel()
	pro := map[string]agentaccounts.Choice{"claude": {Agent: "claude", AccountId: "pro", Folder: "/x"}}
	perso := map[string]agentaccounts.Choice{"claude": {Agent: "claude", AccountId: "perso", Default: true}}
	onPro := waveobj.MetaMapType{agentaccounts.StartMetaKey: map[string]any{"claude": "pro"}}
	for _, tt := range []struct {
		name      string
		meta      waveobj.MetaMapType
		choices   map[string]agentaccounts.Choice
		wantWrite bool
		wantValue map[string]any
	}{
		{"no account before or after", waveobj.MetaMapType{}, nil, false, nil},
		{"the first start on an account", waveobj.MetaMapType{}, pro, true, map[string]any{"claude": "pro"}},
		{"the same account again", onPro, pro, false, nil},
		{"another account", onPro, perso, true, map[string]any{"claude": "perso"}},
		{"no account any more", onPro, nil, true, nil},
	} {
		value, write := startAccountsUpdate(tt.meta, tt.choices)
		if write != tt.wantWrite {
			t.Errorf("%s: write %v, want %v", tt.name, write, tt.wantWrite)
			continue
		}
		if tt.wantValue == nil {
			if value != nil {
				t.Errorf("%s: value %v, want the key deleted", tt.name, value)
			}
			continue
		}
		got, _ := value.(map[string]any)
		if len(got) != len(tt.wantValue) || got["claude"] != tt.wantValue["claude"] {
			t.Errorf("%s: value %v, want %v", tt.name, value, tt.wantValue)
		}
	}
}

// A rebase onto a newer Wave must not drop the one line that gives a terminal its account.
func TestMakeSwapTokenGivesTheAccountAfterTheBlocksOwnEnvironment(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("blockcontroller.go")
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	start := strings.Index(text, "func makeSwapToken(")
	end := strings.Index(text[start:], "\n}\n")
	body := text[start : start+end]
	envAt := strings.Index(body, "resolveEnvMap(")
	accountAt := strings.Index(body, "moltenAccountEnv(ctx, blockId, blockMeta, remoteName, token, envMap)")
	scriptAt := strings.Index(body, "token.ScriptText")
	if envAt < 0 || accountAt < envAt || scriptAt < accountAt {
		t.Errorf("makeSwapToken must call moltenAccountEnv after the block's own environment is in the token (resolveEnvMap at %d, moltenAccountEnv at %d, ScriptText at %d)", envAt, accountAt, scriptAt)
	}
}
