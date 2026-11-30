// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"errors"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// M2: a level that could not be read may have named an account. Never start the agent on the developer's own
// environment as if none had: each agent that has a choice and no choice of the terminal's own is Missing, with its
// variable removed and its line said.
func TestAnUnreadableWorkspaceOrContextIsNeverSilent(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, tt := range []struct {
		name string
		set  func(f *fixture) ResolveInput
	}{
		{"a workspace that cannot be read", func(f *fixture) ResolveInput {
			f.svc.Source.Workspace = func(context.Context, string) (*waveobj.Workspace, error) { return nil, errors.New("timeout") }
			return ResolveInput{WorkspaceId: "ws"}
		}},
		{"a workspace that is not there", func(f *fixture) ResolveInput { return ResolveInput{WorkspaceId: "nobody"} }},
		{"contexts that cannot be read", func(f *fixture) ResolveInput {
			f.addWorkspace("ws", waveobj.MetaMapType{})
			f.svc.Source.ClientMeta = func(context.Context) (waveobj.MetaMapType, error) { return nil, errors.New("timeout") }
			return ResolveInput{WorkspaceId: "ws"}
		}},
		{"a tab whose workspace was not found", func(f *fixture) ResolveInput { return ResolveInput{WorkspaceUnreadable: true} }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t)
			f.twoClaudeAccounts()
			f.account("codex", "only", "Only", f.folder(".codex-only"))
			in := tt.set(f)
			choices, err := f.svc.Resolve(ctx, in)
			if err == nil {
				t.Error("the read error was not told")
			}
			if c := choices["claude"]; !c.Missing {
				t.Errorf("claude has two accounts and nothing could say which: %+v", c)
			}
			if c, ok := choices["codex"]; ok {
				t.Errorf("codex has one account, so it has no choice to be unsure of: %+v", c)
			}
			change := TokenEnv(choices)
			if _, set := change.Set["CLAUDE_CONFIG_DIR"]; set || !slices.Equal(change.Unset, []string{"CLAUDE_CONFIG_DIR"}) || change.Set["MOLTENTERM_PIN_CLAUDE_CONFIG_DIR"] != "?Claude Code" {
				t.Errorf("env %v unset %v", change.Set, change.Unset)
			}
		})
	}
}

func TestAnUnreadableLevelKeepsWhatWasNamedAbove(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.account("codex", "cperso", "Perso", "")
	f.account("codex", "cpro", "Pro", f.folder(".codex-pro"))
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	f.svc.Source.ClientMeta = func(context.Context) (waveobj.MetaMapType, error) { return nil, errors.New("timeout") }
	choices, err := f.svc.Resolve(context.Background(), ResolveInput{WorkspaceId: "ws", BlockMeta: waveobj.MetaMapType{BlockMetaKey: map[string]any{"codex": "cpro"}}})
	if err == nil {
		t.Error("the read error was not told")
	}
	if c := choices["claude"]; c.AccountId != "pro" || c.Missing || c.Source != SourceWorkspace {
		t.Errorf("the workspace's own choice was read: %+v", c)
	}
	if c := choices["codex"]; c.AccountId != "cpro" || c.Missing || c.Source != SourceBlock {
		t.Errorf("the terminal's own choice needs no read: %+v", c)
	}
}

func TestNoAccountMeansNothingEvenWhenTheWorkspaceIsUnreadable(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.account("claude", "pro", "Pro", f.folder(".claude-pro"))
	choices, err := f.svc.Resolve(context.Background(), ResolveInput{WorkspaceUnreadable: true})
	if err != nil || len(choices) != 0 {
		t.Errorf("one account is today's behaviour: %v %v", choices, err)
	}
}

// #2702: an unparseable settings.json and a workspace that cannot be read name no account anywhere: the terminal starts as
// it would with no account, and no agent loses its own folder. An account named by the terminal itself is still unsure.
func TestAnUnreadableListAndWorkspaceWithNothingNamedResolveToNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.readErr = errors.New("settings.json: unexpected end of JSON input")
	choices, err := f.svc.Resolve(context.Background(), ResolveInput{WorkspaceUnreadable: true})
	if err == nil {
		t.Error("the read errors were not told")
	}
	if len(choices) != 0 {
		t.Errorf("every agent was marked Missing, which strips its folder: %+v", choices)
	}
	if change := TokenEnv(choices); len(change.Set) != 0 || len(change.Unset) != 0 {
		t.Errorf("env %v unset %v", change.Set, change.Unset)
	}
	choices, err = f.svc.Resolve(context.Background(), ResolveInput{WorkspaceUnreadable: true, BlockMeta: waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "pro"}}})
	if err == nil || !choices["claude"].Missing {
		t.Errorf("a terminal's own account with the list unreadable: %+v %v", choices, err)
	}
}

// L6: a folder is exported, its guides written and its sessions read only when it is the developer's and others cannot
// write to it (the agent runs what its folder holds).
func TestAFolderOthersCanWriteIsNeitherExportedNorGivenGuides(t *testing.T) {
	skipWithoutModes(t)
	t.Parallel()
	f := newFixture(t)
	f.account("claude", "perso", "Perso", "")
	open := f.account("claude", "open", "Open", f.folder(".claude-open"))
	if err := os.Chmod(open.Folder, 0o777); err != nil {
		t.Fatal(err)
	}
	good := f.account("claude", "good", "Good", f.folder(".claude-good"))
	absent := Account{Id: "absent", Agent: "claude", Name: "Absent", Folder: f.folder(".claude-absent")}
	f.entries = append(f.entries, absent)
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "open"}})
	if c := f.resolve("ws", nil)["claude"]; !c.Missing || c.Folder != "" {
		t.Errorf("a folder others can write to is exported: %+v", c)
	}
	f.addWorkspace("ws-good", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "good"}})
	if c := f.resolve("ws-good", nil)["claude"]; c.Missing || c.Folder != good.Folder {
		t.Errorf("a good folder: %+v", c)
	}
	f.addWorkspace("ws-absent", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "absent"}})
	if c := f.resolve("ws-absent", nil)["claude"]; c.Missing || c.Folder != absent.Folder {
		t.Errorf("a folder that is not there yet is exported (the agent makes it; falling back would mix accounts): %+v", c)
	}
	claude, _ := FindAgent("claude")
	if got := f.svc.Folders(claude); !slices.Equal(got, []string{good.Folder}) {
		t.Errorf("folders %v, want only the existing usable one", got)
	}
	f.svc.SyncAccountGuides(open, "1.0.0")
	f.svc.SyncAccountGuides(absent, "1.0.0")
	if exists(guideFile(open.Folder)) || exists(absent.Folder) {
		t.Error("a guide was written in a folder others can write to, or a folder that is not there")
	}
	f.svc.SyncAccountGuides(good, "1.0.0")
	if !exists(guideFile(good.Folder)) {
		t.Error("the good folder got no guide")
	}
}

// L1: a sign-in terminal whose account cannot be found starts on no inherited folder.
func TestASignInTerminalWhoseAccountIsGoneStartsOnNoFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	gone := waveobj.MetaMapType{SignInMetaKey: "gone", SignInAgentMetaKey: "codex"}
	choices := f.svc.SignInChoices(gone)
	if c := choices["codex"]; !c.Missing || len(choices) != 1 {
		t.Errorf("got %+v", choices)
	}
	if change := TokenEnv(choices); !slices.Equal(change.Unset, []string{"CODEX_HOME"}) {
		t.Errorf("unset %v", change.Unset)
	}
	choices = f.svc.SignInChoices(waveobj.MetaMapType{SignInMetaKey: "gone"})
	if len(choices) != len(Agents()) {
		t.Errorf("without the agent, every agent is unsure: %+v", choices)
	}
	f.readErr = errors.New("unreadable")
	if c := f.svc.SignInChoices(waveobj.MetaMapType{SignInMetaKey: "pro", SignInAgentMetaKey: "claude"})["claude"]; !c.Missing {
		t.Errorf("an unreadable list: %+v", c)
	}
	f.readErr = nil
	res, err := f.svc.SignInStart(context.Background(), SignInRequest{Id: "pro"})
	if err != nil || res.Meta[SignInAgentMetaKey] != "claude" {
		t.Errorf("the sign-in terminal names its agent: %v %v", res.Meta, err)
	}
}

// L7: what a decision rests on is unknown when the workspaces cannot be read: the add refuses.
func TestAddRefusesWhenTheWorkspacesCannotBeRead(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.svc.Source.Workspaces = func(context.Context) ([]*waveobj.Workspace, error) { return nil, errors.New("database is locked") }
	_, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Pro"})
	if err == nil || codeOf(t, err) != "accounts.workspacesUnreadable" {
		t.Fatalf("got %v", err)
	}
	if len(f.entries) != 0 {
		t.Error("an account was saved without knowing whether its folder lies in a project")
	}
	if _, statErr := os.Stat(f.folder(".claude-pro")); !os.IsNotExist(statErr) {
		t.Error("its folder was made")
	}
	f.svc.Source.Workspaces = f.allWorkspaces
	f.svc.Source.ClientMeta = func(context.Context) (waveobj.MetaMapType, error) { return nil, errors.New("timeout") }
	f.addWorkspace("ws", nil)
	if _, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Pro"}); err == nil || codeOf(t, err) != "accounts.workspacesUnreadable" {
		t.Errorf("contexts that cannot be read: %v", err)
	}
	// A listing goes on with what it has.
	if _, err := f.svc.List(context.Background()); err != nil {
		t.Errorf("list: %v", err)
	}
}

// L9: the hook offer follows the folder the launcher reported, a typed variable included.
func TestTheRunsEnvironmentPrefersTheLaunchersReport(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	f.addBlock("on-perso", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": AccountDefault}})
	typed := f.folder("typed-by-hand")
	ctx := context.Background()
	env, err := f.svc.EnvForRun(ctx, "on-perso", "claude", &pro.Folder)
	if err != nil || env.Getenv("CLAUDE_CONFIG_DIR") != pro.Folder {
		t.Errorf("a typed CLAUDE_CONFIG_DIR=… claude in a pane started on Perso: %q %v", env.Getenv("CLAUDE_CONFIG_DIR"), err)
	}
	if env, _ = f.svc.EnvForRun(ctx, "on-perso", "claude", &typed); env.Getenv("CLAUDE_CONFIG_DIR") != typed {
		t.Errorf("a folder that is no account: %q", env.Getenv("CLAUDE_CONFIG_DIR"))
	}
	empty := ""
	f.addBlock("on-pro", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "pro"}})
	if env, _ = f.svc.EnvForRun(ctx, "on-pro", "claude", &empty); env.Getenv("CLAUDE_CONFIG_DIR") != "" {
		t.Errorf("a run on the default folder in a pane started on Pro: %q", env.Getenv("CLAUDE_CONFIG_DIR"))
	}
	if env, _ = f.svc.EnvForRun(ctx, "on-pro", "claude", nil); env.Getenv("CLAUDE_CONFIG_DIR") != pro.Folder {
		t.Errorf("without a report the pane's start account stands in: %q", env.Getenv("CLAUDE_CONFIG_DIR"))
	}
}

// L10: reopening a terminal has the route's time, not a read's.
func TestReopenHasTheRoutesTime(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("term", nil)
	var remaining time.Duration
	f.svc.Terminal.Restart = func(ctx context.Context, blockId string, notice string) error {
		deadline, ok := ctx.Deadline()
		if !ok {
			t.Error("no deadline")
		}
		remaining = time.Until(deadline)
		return nil
	}
	if _, err := f.svc.Reopen(context.Background(), ReopenRequest{BlockId: "term", Choices: map[string]string{"claude": "pro"}}); err != nil {
		t.Fatal(err)
	}
	if remaining < routeTimeout-3*time.Second || remaining > routeTimeout {
		t.Errorf("the restart has %s, want about %s", remaining, routeTimeout)
	}
}

// L2: the cache keeps a list under the stat taken before it was read, so a write that lands during the read is read
// again next time.
func TestTheReadCacheIsKeyedByTheStatTakenBeforeTheRead(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := dir + "/settings.json"
	if err := os.WriteFile(path, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	before, _ := os.Stat(path)
	cache := &readCache{}
	cache.put(before, []Account{{Id: "old"}}, nil)
	// The file is written after the stat and before the content was read: its stat is not the key.
	if err := os.WriteFile(path, []byte(`{"agent:accounts": []}`), 0o600); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Add(time.Second)
	if err := os.Chtimes(path, now, now); err != nil {
		t.Fatal(err)
	}
	after, _ := os.Stat(path)
	if _, ok, _ := cache.get(after); ok {
		t.Error("a list read before a write was served for the file after it")
	}
	if got, ok, err := cache.get(before); !ok || err != nil || got[0].Id != "old" {
		t.Errorf("the key itself: %v %v %v", got, ok, err)
	}
	if _, ok, _ := cache.get(nil); ok {
		t.Error("no file is never cached")
	}
	cache.put(nil, []Account{{Id: "x"}}, nil)
	if got, _, _ := cache.get(before); got[0].Id != "old" {
		t.Error("a put with no stat replaced the cache")
	}
	// #2702: an unparseable file is kept as its error under its stat, and a change of the file reads it again.
	cache.put(after, nil, errors.New("unparseable"))
	if got, ok, err := cache.get(after); !ok || err == nil || len(got) != 0 {
		t.Errorf("the error was not kept: %v %v %v", got, ok, err)
	}
	if _, ok, _ := cache.get(before); ok {
		t.Error("the error was served for another stat")
	}
}
