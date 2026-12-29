// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

func codeOf(t *testing.T, err error) string {
	t.Helper()
	var ui *uimsg.Error
	if !errors.As(err, &ui) || ui.Text == nil {
		t.Fatalf("%v is not a coded error", err)
	}
	return ui.Text.Code
}

func TestAddCreatesTheFolderPrivateAndSavesTheAccount(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	res, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Pro"})
	if err != nil {
		t.Fatal(err)
	}
	folder := f.folder(".claude-pro")
	if res.Account.Folder != folder || res.Account.Id != "acct01" || res.Account.State != StateNotSignedIn || res.Account.Var != "CLAUDE_CONFIG_DIR" {
		t.Fatalf("got %+v", res.Account)
	}
	if runtime.GOOS != "windows" {
		if got := modeOf(t, folder); got != 0o700 {
			t.Errorf("the folder is %04o, want 0700", got)
		}
	}
	if len(f.entries) != 1 || f.entries[0].Folder != folder || f.entries[0].CreatedAt == 0 {
		t.Errorf("saved %+v", f.entries)
	}
	if len(f.synced) != 1 || f.synced[0].Id != "acct01" {
		t.Errorf("the guides were not put in the new folder: %+v", f.synced)
	}
}

func TestAddProposesAFolderPerAgentAndKeepsATypedOne(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	for _, tt := range []struct{ agent, name, typed, want string }{
		{"codex", "Pro Équipe", "", ".codex-pro-quipe"},
		{"kimi", "Work", "", ".kimi-code-work"},
		{"claude", "Client", "~/clients/.claude-a", "clients/.claude-a"},
	} {
		res, err := f.svc.Add(context.Background(), AddRequest{Agent: tt.agent, Name: tt.name, Folder: tt.typed})
		if err != nil {
			t.Fatalf("%v: %v", tt, err)
		}
		if res.Account.Folder != f.folder(tt.want) {
			t.Errorf("%v: folder %q", tt, res.Account.Folder)
		}
	}
	if _, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "***"}); err == nil || codeOf(t, err) != "accounts.noSlug" {
		t.Errorf("a name no slug can be made of needs a folder: %v", err)
	}
}

func TestAddRefusesWhatTheRulesRefuse(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.addWorkspace("ws", waveobj.MetaMapType{"molten:project": f.folder("repos/app"), "molten:folder": f.folder("repos/app/src"), "molten:folderchosen": true})
	f.setContexts(contexts.Context{Id: "client", Name: "Client", Folder: f.folder("clients")})
	f.account("claude", "pro", "Pro", f.folder(".claude-pro"))
	tests := []struct {
		name string
		req  AddRequest
		code string
	}{
		{"an unknown agent", AddRequest{Agent: "gemini", Name: "X"}, "accounts.unknownAgent"},
		{"an empty name", AddRequest{Agent: "claude", Name: " "}, "accounts.badName"},
		{"a name with a slash", AddRequest{Agent: "claude", Name: "a/b"}, "accounts.badName"},
		{"a name used by the agent already", AddRequest{Agent: "claude", Name: "PRO", Folder: f.folder("elsewhere")}, "accounts.nameTaken"},
		{"a folder used already", AddRequest{Agent: "claude", Name: "Other", Folder: f.folder(".claude-pro")}, "accounts.folderTaken"},
		{"the agent's default folder as a second account", AddRequest{Agent: "claude", Name: "Other", Folder: f.folder(".claude")}, "accounts.defaultFolder"},
		{"a relative folder", AddRequest{Agent: "claude", Name: "Other", Folder: "dir/x"}, "accounts.badFolder"},
		{"a folder inside a project", AddRequest{Agent: "claude", Name: "Other", Folder: f.folder("repos/app/.claude-x")}, "accounts.insideProject"},
		{"a folder inside the workspace's folder", AddRequest{Agent: "claude", Name: "Other", Folder: f.folder("repos/app/src/.c")}, "accounts.insideProject"},
		{"a folder inside a context's folder", AddRequest{Agent: "claude", Name: "Other", Folder: f.folder("clients/acme/.claude")}, "accounts.insideProject"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before := len(f.entries)
			_, err := f.svc.Add(context.Background(), tt.req)
			if err == nil {
				t.Fatalf("accepted")
			}
			if got := codeOf(t, err); got != tt.code {
				t.Errorf("code %s, want %s (%v)", got, tt.code, err)
			}
			if len(f.entries) != before {
				t.Errorf("a refused account was saved")
			}
		})
	}
}

func TestAddRefusesAFolderOthersCanWriteAndMakesNoneOnRefusal(t *testing.T) {
	skipWithoutModes(t)
	t.Parallel()
	f := newFixture(t)
	open := f.folder(".claude-open")
	if err := os.MkdirAll(open, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(open, 0o777); err != nil {
		t.Fatal(err)
	}
	_, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Open", Folder: open})
	if err == nil || codeOf(t, err) != "accounts.folderUnusable" {
		t.Fatalf("got %v", err)
	}
	// A refusal for another reason leaves no folder behind.
	_, err = f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "x/y", Folder: f.folder(".claude-new")})
	if err == nil {
		t.Fatal("accepted")
	}
	if _, statErr := os.Stat(f.folder(".claude-new")); !os.IsNotExist(statErr) {
		t.Errorf("a refused account made its folder")
	}
}

func TestAddTheDefaultFolderAndTheFirstAccountWithItsDefaultName(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	res, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Pro", DefaultName: "Perso"})
	if err != nil {
		t.Fatal(err)
	}
	if res.Default == nil || res.Default.Name != "Perso" || !res.Default.DefaultFolder || res.Default.Folder != "" {
		t.Fatalf("got %+v", res.Default)
	}
	if len(f.entries) != 2 || f.entries[0].Folder != "" || f.entries[1].Name != "Pro" {
		t.Fatalf("saved %+v", f.entries)
	}
	// With accounts already, the default name is not asked again; naming the default folder twice is refused.
	res, err = f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Third", DefaultName: "Again"})
	if err != nil || res.Default != nil {
		t.Fatalf("got %+v %v", res.Default, err)
	}
	if _, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Again", DefaultFolder: true}); err == nil || codeOf(t, err) != "accounts.defaultNamed" {
		t.Errorf("got %v", err)
	}
	if _, err := os.Stat(f.folder(".claude")); !os.IsNotExist(err) {
		t.Errorf("naming the default folder made it")
	}
}

func TestAddKeepsTheEntriesItDoesNotUse(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.entries = []Account{{Id: "bad id", Agent: "claude", Name: "Hand edited", Folder: "relative"}}
	if _, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: "Pro"}); err != nil {
		t.Fatal(err)
	}
	if len(f.entries) != 2 || f.entries[0].Id != "bad id" {
		t.Errorf("an entry that is not used was dropped from the file: %+v", f.entries)
	}
	list, err := f.svc.List(context.Background())
	if err != nil || len(list.Accounts) != 1 || len(list.Ignored) != 1 || list.Ignored[0].Code != IgnoredBadId {
		t.Errorf("got %+v %v", list, err)
	}
}

func TestAddTwoAtOnceKeepsBoth(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	done := make(chan error, 2)
	for _, name := range []string{"One", "Two"} {
		go func() {
			_, err := f.svc.Add(context.Background(), AddRequest{Agent: "claude", Name: name})
			done <- err
		}()
	}
	for i := 0; i < 2; i++ {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if len(f.entries) != 2 {
		t.Errorf("two windows adding at once lost one: %+v", f.entries)
	}
}

func TestRenameKeepsTheIdSoBindingsSurvive(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	info, err := f.svc.Rename(context.Background(), RenameRequest{Id: "pro", Name: "Client Pro"})
	if err != nil || info.Id != "pro" || info.Name != "Client Pro" || len(info.UsedBy.Workspaces) != 1 {
		t.Fatalf("got %+v %v", info, err)
	}
	if c := f.resolve("ws", nil)["claude"]; c.AccountId != "pro" || c.Name != "Client Pro" {
		t.Errorf("the binding did not follow the rename: %+v", c)
	}
	if _, err := f.svc.Rename(context.Background(), RenameRequest{Id: "pro", Name: "perso"}); err == nil || codeOf(t, err) != "accounts.nameTaken" {
		t.Errorf("a name used by the other account: %v", err)
	}
	if _, err := f.svc.Rename(context.Background(), RenameRequest{Id: "nobody", Name: "X"}); err == nil || codeOf(t, err) != "accounts.notFound" {
		t.Errorf("an unknown account: %v", err)
	}
	if _, err := f.svc.Rename(context.Background(), RenameRequest{Id: "pro", Name: "a/b"}); err == nil || codeOf(t, err) != "accounts.badName" {
		t.Errorf("a bad name: %v", err)
	}
}

// Removing an account forgets it and nothing else: its folder, with whatever the agent keeps there, stays on disk.
func TestRemoveNeverDeletesTheFolder(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	secret := filepath.Join(pro.Folder, ".credentials.json")
	if err := os.WriteFile(secret, []byte("the agent's own file"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RecordSignIn(f.dataDir, RecordKey(Agent{ProfileId: "claude-code"}, pro), CheckedByStatus, f.svc.now()); err != nil {
		t.Fatal(err)
	}
	res, err := f.svc.Remove(context.Background(), RemoveRequest{Id: "pro"})
	if err != nil || !res.Removed || res.Folder != pro.Folder {
		t.Fatalf("got %+v %v", res, err)
	}
	if data, err := os.ReadFile(secret); err != nil || string(data) != "the agent's own file" {
		t.Errorf("the folder's content changed: %q %v", data, err)
	}
	if SignInRecorded(f.dataDir, "claude-code@pro") {
		t.Errorf("MoltenTerm's own record of the account stayed")
	}
	if len(f.entries) != 1 || f.entries[0].Id != "perso" {
		t.Errorf("saved %+v", f.entries)
	}
}

func TestRemoveAsksWhatTheUsersUseInstead(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.account("claude", "third", "Third", f.folder(".claude-third"))
	f.setContexts(contexts.Default(), inContext(map[string]string{"claude": "pro"}))
	f.addWorkspace("ws-a", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro", "codex": "x"}})
	f.addWorkspace("ws-b", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "perso"}})
	res, err := f.svc.Remove(context.Background(), RemoveRequest{Id: "pro"})
	if err != nil || res.Removed {
		t.Fatalf("an account in use was removed: %+v %v", res, err)
	}
	if len(res.InUse.Workspaces) != 1 || res.InUse.Workspaces[0].Id != "ws-a" || len(res.InUse.Contexts) != 1 || res.InUse.Contexts[0].Id != "client" {
		t.Errorf("in use by %+v", res.InUse)
	}
	if len(f.entries) != 3 || f.workspaceMeta("ws-a")[WorkspaceMetaKey] == nil {
		t.Fatal("a refused removal changed something")
	}
	for _, bad := range []string{"pro", "nobody", "codex-account"} {
		if _, err := f.svc.Remove(context.Background(), RemoveRequest{Id: "pro", Replacement: bad}); err == nil || codeOf(t, err) != "accounts.badReplacement" {
			t.Errorf("replacement %q: %v", bad, err)
		}
	}
	res, err = f.svc.Remove(context.Background(), RemoveRequest{Id: "pro", Replacement: "third"})
	if err != nil || !res.Removed {
		t.Fatalf("got %+v %v", res, err)
	}
	if got := f.workspaceMeta("ws-a")[WorkspaceMetaKey].(map[string]any); got["claude"] != "third" || got["codex"] != "x" {
		t.Errorf("ws-a now uses %v: only the removed account's agent moves", got)
	}
	if got := f.workspaceMeta("ws-b")[WorkspaceMetaKey].(map[string]any); got["claude"] != "perso" {
		t.Errorf("an unrelated workspace moved: %v", got)
	}
	state := contexts.MakeState(f.client, nil)
	if state.Contexts[1].Accounts["claude"] != "third" {
		t.Errorf("the context uses %v", state.Contexts[1].Accounts)
	}
}

func TestRemoveWithDefaultOrInheritReplacements(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.setContexts(contexts.Default(), inContext(map[string]string{"claude": "pro"}))
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	if _, err := f.svc.Remove(context.Background(), RemoveRequest{Id: "pro", Replacement: AccountDefault}); err != nil {
		t.Fatal(err)
	}
	if got := f.workspaceMeta("ws")[WorkspaceMetaKey].(map[string]any); got["claude"] != AccountDefault {
		t.Errorf("the default folder: %v", got)
	}
	f2 := newFixture(t)
	f2.twoClaudeAccounts()
	f2.setContexts(contexts.Default(), inContext(map[string]string{"claude": "pro"}))
	f2.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}})
	if _, err := f2.svc.Remove(context.Background(), RemoveRequest{Id: "pro", Replacement: ReplaceInherit}); err != nil {
		t.Fatal(err)
	}
	if _, has := f2.workspaceMeta("ws")[WorkspaceMetaKey]; has {
		t.Errorf("inherit leaves the workspace with no choice of its own: %v", f2.workspaceMeta("ws"))
	}
	if state := contexts.MakeState(f2.client, nil); len(state.Contexts[1].Accounts) != 0 {
		t.Errorf("the context kept %v", state.Contexts[1].Accounts)
	}
}

func TestBindWorkspaceAndContext(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.setContexts(contexts.Default(), inContext(nil))
	f.addWorkspace("ws", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client"})
	ctx := context.Background()
	if _, err := f.svc.Bind(ctx, BindRequest{Scope: Scope{ContextId: "client"}, Agent: "claude", Value: "pro"}); err != nil {
		t.Fatal(err)
	}
	if c := f.resolve("ws", nil)["claude"]; c.AccountId != "pro" || c.Source != SourceContext {
		t.Errorf("the context's account: %+v", c)
	}
	if _, err := f.svc.Bind(ctx, BindRequest{Scope: Scope{WorkspaceId: "ws"}, Agent: "claude", Value: "perso"}); err != nil {
		t.Fatal(err)
	}
	if c := f.resolve("ws", nil)["claude"]; c.AccountId != "perso" || c.Source != SourceWorkspace {
		t.Errorf("the workspace's own: %+v", c)
	}
	// Changing the context afterwards leaves the workspace on its own.
	if _, err := f.svc.Bind(ctx, BindRequest{Scope: Scope{ContextId: "client"}, Agent: "claude", Value: AccountDefault}); err != nil {
		t.Fatal(err)
	}
	if c := f.resolve("ws", nil)["claude"]; c.AccountId != "perso" {
		t.Errorf("the workspace followed its context: %+v", c)
	}
	// "" goes back to the context's.
	if _, err := f.svc.Bind(ctx, BindRequest{Scope: Scope{WorkspaceId: "ws"}, Agent: "claude", Value: ""}); err != nil {
		t.Fatal(err)
	}
	if c := f.resolve("ws", nil)["claude"]; !c.Default || c.Source != SourceContext {
		t.Errorf("back to the context's: %+v", c)
	}
	for _, bad := range []BindRequest{
		{Scope: Scope{WorkspaceId: "ws"}, Agent: "claude", Value: "gone"},
		{Scope: Scope{WorkspaceId: "ws"}, Agent: "codex", Value: "pro"},
		{Scope: Scope{WorkspaceId: "ws"}, Agent: "gemini", Value: "pro"},
		{Scope: Scope{}, Agent: "claude", Value: "pro"},
		{Scope: Scope{WorkspaceId: "ws", ContextId: "client"}, Agent: "claude", Value: "pro"},
		{Scope: Scope{WorkspaceId: "nobody"}, Agent: "claude", Value: "pro"},
		{Scope: Scope{ContextId: "nobody"}, Agent: "claude", Value: "pro"},
	} {
		if _, err := f.svc.Bind(ctx, bad); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

// Running terminals keep the account they started on: a binding changes what starts afterwards, and the answer counts
// the terminals that keep the old one.
func TestBindCountsThePanesThatKeepTheirAccount(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.addBlock("on-pro", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "pro"}})
	f.addBlock("on-perso", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "perso"}})
	f.addBlock("on-nothing", nil)
	f.addBlock("own-choice", waveobj.MetaMapType{BlockMetaKey: map[string]any{"claude": "perso"}, StartMetaKey: map[string]any{"claude": "perso"}})
	f.addBlock("browser", waveobj.MetaMapType{waveobj.MetaKey_View: "web"})
	f.addWorkspace("ws", nil, "on-pro", "on-perso", "on-nothing", "own-choice", "browser")
	res, err := f.svc.Bind(context.Background(), BindRequest{Scope: Scope{WorkspaceId: "ws"}, Agent: "claude", Value: "pro"})
	if err != nil {
		t.Fatal(err)
	}
	if res.PanesKept != 2 {
		t.Errorf("%d panes keep another account, want 2 (on-perso, on-nothing): the terminal on pro, the terminal with its own choice and the browser do not", res.PanesKept)
	}
	if got := f.blockMeta("on-perso")[StartMetaKey].(map[string]any)["claude"]; got != "perso" {
		t.Errorf("a running pane's recorded account changed: %v", got)
	}
}

func TestResolveViewSaysWhatEachLevelNames(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.account("codex", "only", "Only", f.folder(".codex-only"))
	f.setContexts(contexts.Default(), inContext(map[string]string{"claude": "pro"}))
	f.addWorkspace("ws", waveobj.MetaMapType{contexts.WorkspaceMetaKey: "client"})
	view, err := f.svc.ResolveView(context.Background(), "ws")
	if err != nil {
		t.Fatal(err)
	}
	var claude, codex ResolveAgent
	for _, a := range view.Agents {
		switch a.Agent {
		case "claude":
			claude = a
		case "codex":
			codex = a
		}
	}
	if !claude.Active || claude.Context != "pro" || claude.ContextId != "client" || claude.ContextName != "Client" || claude.Workspace != "" ||
		claude.Effective == nil || claude.Effective.AccountId != "pro" || claude.Effective.Source != SourceContext {
		t.Errorf("claude %+v", claude)
	}
	if codex.Active || codex.Effective != nil {
		t.Errorf("codex has one account: %+v", codex)
	}
	if _, err := f.svc.ResolveView(context.Background(), "nobody"); err == nil {
		t.Error("an unknown workspace")
	}
}

func TestListStatesAndUsers(t *testing.T) {
	skipWithoutModes(t)
	t.Parallel()
	f := newFixture(t)
	perso, pro := f.twoClaudeAccounts()
	missing := f.account("claude", "gone", "Gone", f.folder(".claude-gone"))
	if err := os.RemoveAll(missing.Folder); err != nil {
		t.Fatal(err)
	}
	f.account("claude", "signing", "Signing", f.folder(".claude-signing"))
	wide := f.account("claude", "wide", "Wide", f.folder(".claude-wide"))
	if err := os.Chmod(wide.Folder, 0o750); err != nil {
		t.Fatal(err)
	}
	f.account("claude", "inrepo", "In repo", f.folder("repos/app/.claude-x"))
	f.addWorkspace("ws", waveobj.MetaMapType{WorkspaceMetaKey: map[string]any{"claude": "pro"}, "molten:project": f.folder("repos/app")})
	f.svc.startSigningIn("signing", "block")
	if err := RecordSignIn(f.dataDir, RecordKey(Agent{ProfileId: "claude-code"}, pro), CheckedByStatus, f.svc.now()); err != nil {
		t.Fatal(err)
	}
	list, err := f.svc.List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	byId := map[string]AccountInfo{}
	for _, a := range list.Accounts {
		byId[a.Id] = a
	}
	want := map[string]string{"pro": StateSignedIn, "gone": StateMissingFolder, "signing": StateChecking, "wide": StateNotSignedIn, "perso": StateUnknown}
	for id, state := range want {
		if byId[id].State != state {
			t.Errorf("%s is %s, want %s", id, byId[id].State, state)
		}
	}
	if byId["wide"].Problem != ProblemOthersRead {
		t.Errorf("a folder its group can read: problem %q", byId["wide"].Problem)
	}
	if byId["inrepo"].Problem != ProblemInsideProject || byId["pro"].Problem != "" || len(byId["pro"].UsedBy.Workspaces) != 1 {
		t.Errorf("inrepo %+v, pro %+v: a folder inside a project is flagged, one outside is not, and the workspace is listed", byId["inrepo"], byId["pro"])
	}
	if !byId["perso"].DefaultFolder || byId["perso"].Folder != "" {
		t.Errorf("perso %+v", byId["perso"])
	}
	// The default account is signed in once the agent card's record says so; that record is not an account's.
	if err := RecordSignIn(f.dataDir, "claude-code", CheckedByStatus, f.svc.now()); err != nil {
		t.Fatal(err)
	}
	if list, _ = f.svc.List(context.Background()); list.Accounts[0].Id != perso.Id || list.Accounts[0].State != StateSignedIn {
		t.Errorf("the default account: %+v", list.Accounts[0])
	}
	counts := map[string]AgentInfo{}
	for _, a := range list.Agents {
		counts[a.Id] = a
	}
	if !counts["claude"].Active || counts["claude"].Accounts != 6 || counts["codex"].Active || counts["claude"].DefaultFolder != f.folder(".claude") {
		t.Errorf("agents %+v", counts)
	}
}

func TestListWhenTheSettingsCannotBeRead(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.readErr = errors.New("settings.json: invalid character")
	list, err := f.svc.List(context.Background())
	if err != nil || !list.Unreadable || len(list.Accounts) != 0 || len(list.Agents) == 0 {
		t.Errorf("got %+v %v", list, err)
	}
}

// #2702: with no account set up, a listing reads neither the workspaces nor the contexts.
func TestListWithNoAccountReadsNothingElse(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.svc.Source.Workspaces = func(context.Context) ([]*waveobj.Workspace, error) {
		t.Error("the workspaces were read")
		return nil, nil
	}
	f.svc.Source.ClientMeta = func(context.Context) (waveobj.MetaMapType, error) {
		t.Error("the contexts were read")
		return nil, nil
	}
	list, err := f.svc.List(context.Background())
	if err != nil || list.Unreadable || len(list.Accounts) != 0 || len(list.Agents) != len(Agents()) {
		t.Fatalf("got %+v %v", list, err)
	}
	for _, agent := range list.Agents {
		if agent.Accounts != 0 || agent.Active || agent.DefaultFolder == "" {
			t.Errorf("agent %+v", agent)
		}
	}
}

func TestAccountOfConfigDir(t *testing.T) {
	t.Parallel()
	claude, _ := FindAgent("claude")
	accounts := []Account{
		{Id: "perso", Agent: "claude", Name: "Perso"},
		{Id: "pro", Agent: "claude", Name: "Pro", Folder: "/home/dev/.claude-pro"},
		{Id: "cpro", Agent: "codex", Name: "Pro", Folder: "/home/dev/.codex-pro"},
	}
	tests := []struct {
		dir  string
		want string
		ok   bool
	}{
		{"", "perso", true},
		{"/home/dev/.claude", "perso", true},
		{"/home/dev/.claude/", "perso", true},
		{"/home/dev/.claude-pro", "pro", true},
		{"/home/dev/.codex-pro", "", false},
		{"/tmp/my-test-folder", "", false},
	}
	for _, tt := range tests {
		if id, ok := AccountOfConfigDir(accounts, claude, tt.dir, "/home/dev"); id != tt.want || ok != tt.ok {
			t.Errorf("%q: %q %v, want %q %v", tt.dir, id, ok, tt.want, tt.ok)
		}
	}
	if id, ok := AccountOfConfigDir(accounts[1:], claude, "", "/home/dev"); id != AccountDefault || !ok {
		t.Errorf("an unnamed default folder: %q %v", id, ok)
	}
}

// The pane's account for its header: the folder the launcher really saw (a hand-typed variable included), else the
// account the pane started on.
func TestPaneAccountOf(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	started := waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "perso"}}
	pro := f.folder(".claude-pro")
	test := f.folder("test-folder")
	for _, tt := range []struct {
		name string
		dir  *string
		meta waveobj.MetaMapType
		want PaneAccount
	}{
		{"a launcher on Pro, whatever the pane started on", &pro, started, PaneAccount{AccountId: "pro", ConfigDir: pro, Source: PaneSourceLauncher}},
		{"a launcher on the default folder", ptr(""), waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "pro"}}, PaneAccount{AccountId: "perso", Source: PaneSourceLauncher}},
		{"a hand-typed folder that is no account", &test, started, PaneAccount{ConfigDir: test, Unknown: true, Source: PaneSourceLauncher}},
		{"no launcher report: the account the pane started on", nil, started, PaneAccount{AccountId: "perso", Source: PaneSourceStart}},
		{"no report and nothing recorded", nil, nil, PaneAccount{}},
	} {
		got := f.svc.PaneAccountOf("b1", "claude", tt.dir, tt.meta)
		tt.want.BlockId, tt.want.Agent = "b1", "claude"
		if got != tt.want {
			t.Errorf("%s: got %+v, want %+v", tt.name, got, tt.want)
		}
	}
	f.readErr = errors.New("unreadable")
	if got := f.svc.PaneAccountOf("b1", "claude", &pro, nil); !got.Unknown || got.AccountId != "" {
		t.Errorf("unreadable list: %+v", got)
	}
	if got := f.svc.PaneAccountOf("b1", "gemini", &pro, nil); got.AccountId != "" || got.Source != "" {
		t.Errorf("an agent with no accounts: %+v", got)
	}
}

func ptr(s string) *string { return &s }

func TestEnvForBlockHoldsThePaneStartAccount(t *testing.T) {
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	f.addBlock("on-pro", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "pro"}})
	f.addBlock("on-default", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": AccountDefault}})
	f.addBlock("plain", nil)
	f.addBlock("unknown-account", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "gone"}})
	t.Setenv("CLAUDE_CONFIG_DIR", "/wavesrv/own")
	ctx := context.Background()
	env, err := f.svc.EnvForBlock(ctx, "on-pro")
	if err != nil || env.Getenv("CLAUDE_CONFIG_DIR") != pro.Folder || env.Home != f.home {
		t.Errorf("a pane on Pro: %q %v", env.Getenv("CLAUDE_CONFIG_DIR"), err)
	}
	if env.Getenv("PATH") == "" {
		t.Error("the rest of the environment is wavesrv's own")
	}
	if env, _ = f.svc.EnvForBlock(ctx, "on-default"); env.Getenv("CLAUDE_CONFIG_DIR") != "" {
		t.Errorf("a pane on the default folder: %q, want the variable removed", env.Getenv("CLAUDE_CONFIG_DIR"))
	}
	for _, id := range []string{"plain", "unknown-account", "nobody", ""} {
		if env, _ = f.svc.EnvForBlock(ctx, id); env.Getenv("CLAUDE_CONFIG_DIR") != "/wavesrv/own" {
			t.Errorf("%q: %q, want wavesrv's own", id, env.Getenv("CLAUDE_CONFIG_DIR"))
		}
	}
}

// FR-BOSS-018, AC-3: the account the agent of a terminal runs on is the one its shell started on, as the Choice a start gives
// it, so that what is asked about it and what is signed in are that account and no other.
func TestStartedChoicesAreWhatThePaneStartedOn(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	_, pro := f.twoClaudeAccounts()
	f.addBlock("on-pro", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "pro"}})
	f.addBlock("on-default", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": AccountDefault}})
	f.addBlock("on-gone", waveobj.MetaMapType{StartMetaKey: map[string]any{"claude": "gone"}})
	f.addBlock("plain", nil)
	ctx := context.Background()
	startedOn := func(id string) (Choice, bool) {
		choices, read := f.svc.StartedChoices(ctx, id)
		if !read {
			t.Errorf("%q should have been read", id)
		}
		return choices["claude"], read
	}
	got, _ := startedOn("on-pro")
	if got.AccountId != "pro" || got.Folder != pro.Folder || got.Default || got.Missing || got.Source != SourceBlock {
		t.Errorf("a pane on Pro: %+v", got)
	}
	if got, _ := startedOn("on-default"); !got.Default || got.Missing || got.Folder != "" {
		t.Errorf("a pane on the default folder: %+v", got)
	}
	if got, _ := startedOn("on-gone"); !got.Missing || got.AccountId != "" || got.Folder != "" {
		t.Errorf("an account that is gone is missing, never another: %+v", got)
	}
	if choices, read := f.svc.StartedChoices(ctx, "plain"); !read || len(choices) != 0 {
		t.Errorf("a pane that started on no account is read and holds none: %+v %v", choices, read)
	}
	for _, id := range []string{"nobody", ""} {
		if choices, read := f.svc.StartedChoices(ctx, id); read || len(choices) != 0 {
			t.Errorf("%q cannot be read, got %+v %v", id, choices, read)
		}
	}
	f.readErr = errors.New("unreadable")
	if choices, _ := f.svc.StartedChoices(ctx, "on-pro"); !choices["claude"].Missing {
		t.Errorf("a list that cannot be read tells nothing of the account: %+v", choices)
	}
}

// PinnedEnv is the pins of TokenEnv as the shell integration reads them: what is put back after the startup files.
func TestPinnedEnvIsWhatTheShellPutsBackAfterTheStartupFiles(t *testing.T) {
	t.Parallel()
	claude, _ := FindAgent("claude")
	pro := map[string]Choice{"claude": {Agent: "claude", AccountId: "pro", Folder: "/folders/pro"}}
	if got := PinnedEnv(pro); got.Set[claude.Var] != "/folders/pro" || len(got.Set) != 1 || len(got.Unset) != 0 {
		t.Errorf("an account: %+v", got)
	}
	usual := map[string]Choice{"claude": {Agent: "claude", Default: true}}
	if got := PinnedEnv(usual); len(got.Set) != 0 || len(got.Unset) != 1 || got.Unset[0] != claude.Var {
		t.Errorf("the default account removes the variable: %+v", got)
	}
	gone := map[string]Choice{"claude": {Agent: "claude", Missing: true}}
	if got := PinnedEnv(gone); len(got.Set) != 0 || len(got.Unset) != 0 {
		t.Errorf("an account that is not set up is no folder to ask about: %+v", got)
	}
	if got := PinnedEnv(nil); len(got.Set) != 0 || len(got.Unset) != 0 {
		t.Errorf("no choice, nothing put back: %+v", got)
	}
	// Every variable it puts back is one TokenEnv pins, and it puts none that TokenEnv does not.
	for _, choices := range []map[string]Choice{pro, usual} {
		pins := TokenEnv(choices).Set[PinnedVar]
		for name := range PinnedEnv(choices).Set {
			if !strings.Contains(pins, name) {
				t.Errorf("%s is put back but not pinned (%q)", name, pins)
			}
		}
		for _, name := range PinnedEnv(choices).Unset {
			if !strings.Contains(pins, name) {
				t.Errorf("%s is removed but not pinned (%q)", name, pins)
			}
		}
	}
}

func TestAccountFoldersFeedTheCompanion(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	f.account("codex", "c1", "One", f.folder(".codex-one"))
	f.account("codex", "c0", "Zero", "")
	got := f.svc.WithAccountFolders(map[string][]string{"claude": {f.folder(".claude-pro"), "/mine"}, "other": {"/x"}})
	if len(got["claude"]) != 2 || got["claude"][0] != f.folder(".claude-pro") || got["claude"][1] != "/mine" {
		t.Errorf("claude: %v, each folder once, the default folder never listed", got["claude"])
	}
	if len(got["codex"]) != 1 || got["codex"][0] != f.folder(".codex-one") || len(got["other"]) != 1 {
		t.Errorf("got %v", got)
	}
	settings := map[string][]string{"claude": {"/mine"}}
	f.svc.WithAccountFolders(settings)
	if len(settings["claude"]) != 1 {
		t.Errorf("the setting's own map was changed: %v", settings)
	}
}

func TestTerminalMetaChecksTheAccounts(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.twoClaudeAccounts()
	res, err := f.svc.TerminalMeta(TerminalMetaRequest{Choices: map[string]string{"claude": "pro", "codex": ""}})
	if err != nil {
		t.Fatal(err)
	}
	if got := res.Meta[BlockMetaKey].(map[string]any); len(got) != 1 || got["claude"] != "pro" {
		t.Errorf("got %v", res.Meta)
	}
	if res, _ = f.svc.TerminalMeta(TerminalMetaRequest{}); len(res.Meta) != 0 {
		t.Errorf("no choice: %v", res.Meta)
	}
	if res, err = f.svc.TerminalMeta(TerminalMetaRequest{Choices: map[string]string{"claude": AccountDefault}}); err != nil || res.Meta[BlockMetaKey].(map[string]any)["claude"] != AccountDefault {
		t.Errorf("the default folder: %v %v", res.Meta, err)
	}
	for _, bad := range []map[string]string{{"claude": "gone"}, {"codex": "pro"}, {"gemini": "pro"}} {
		if _, err := f.svc.TerminalMeta(TerminalMetaRequest{Choices: bad}); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
}

func TestRouteAnswersWindowsOnlyAndTerminalsMayList(t *testing.T) {
	t.Parallel()
	policy := Policy()
	window := localrouteCaller{window: true}
	terminal := localrouteCaller{terminal: true}
	electron := localrouteCaller{electron: true}
	for _, cmd := range []string{AddCommand, RenameCommand, RemoveCommand, BindCommand, ResolveCommand, SignInCommand, SignInDoneCommand, TerminalMetaCommand, ReopenCommand, PaneCommand} {
		if !policy.Admits(cmd, window.caller()) {
			t.Errorf("%s: a window is refused", cmd)
		}
		if policy.Admits(cmd, terminal.caller()) || policy.Admits(cmd, electron.caller()) {
			t.Errorf("%s: a terminal or Electron main may send it: no agent may add an account, bind a terminal, or start a sign-in", cmd)
		}
	}
	if !policy.Admits(ListCommand, terminal.caller()) || !policy.Admits(ListCommand, window.caller()) {
		t.Errorf("the list answers terminals (molten agent accounts) and windows")
	}
	if policy.Admits(ListCommand, localrouteCaller{}.caller()) {
		t.Errorf("an unverified caller may list")
	}
}

func TestHandleRoutesEveryCommand(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	if out, err := f.svc.handle(ctx, ListCommand, localrouteCaller{}.caller(), nil); err != nil || out == nil {
		t.Errorf("list: %v %v", out, err)
	}
	if _, err := f.svc.handle(ctx, "nothing", localrouteCaller{}.caller(), nil); err == nil || !strings.Contains(err.Error(), "unknown") {
		t.Errorf("unknown command: %v", err)
	}
	add := map[string]any{"agent": "claude", "name": "Pro", "defaultname": "Perso"}
	out, err := f.svc.handle(ctx, AddCommand, localrouteCaller{}.caller(), add)
	if err != nil {
		t.Fatal(err)
	}
	if res, ok := out.(AddResult); !ok || res.Default == nil || res.Account.Name != "Pro" {
		t.Errorf("add: %+v", out)
	}
	if _, err := f.svc.handle(ctx, BindCommand, localrouteCaller{}.caller(), map[string]any{"workspaceid": "nobody", "agent": "claude", "value": "acct01"}); err == nil {
		t.Error("bind in a workspace that is not there")
	}
}
