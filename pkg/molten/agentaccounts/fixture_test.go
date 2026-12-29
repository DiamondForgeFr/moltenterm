// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// fixture is a Service on a temporary home, with the settings, the workspaces, the contexts and the blocks in memory:
// no test reads or writes the developer's configuration, home, sign-ins or keychain, and every test runs in parallel.
type fixture struct {
	t       *testing.T
	home    string
	dataDir string
	svc     *Service

	lock       sync.Mutex
	entries    []Account
	readErr    error
	client     waveobj.MetaMapType
	workspaces map[string]*waveobj.Workspace
	tabs       map[string]*waveobj.Tab
	blocks     map[string]*waveobj.Block
	nextId     int

	synced     []Account
	restarted  []string
	running    map[string][2]string
	signedOut  []string
	checkReply SignInCheck
	checkCalls []string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	root := t.TempDir()
	f := &fixture{
		t:          t,
		home:       filepath.Join(root, "home"),
		dataDir:    filepath.Join(root, "data"),
		client:     waveobj.MetaMapType{},
		workspaces: map[string]*waveobj.Workspace{},
		tabs:       map[string]*waveobj.Tab{},
		blocks:     map[string]*waveobj.Block{},
		running:    map[string][2]string{},
	}
	for _, dir := range []string{f.home, f.dataDir} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	f.svc = &Service{
		Settings: SettingsStore{Read: f.readEntries, Write: f.writeEntries},
		Source: Source{
			ClientMeta: func(ctx context.Context) (waveobj.MetaMapType, error) { return f.cloneMeta(f.client), nil },
			Workspace:  f.workspace,
			Workspaces: f.allWorkspaces,
			Tab: func(ctx context.Context, id string) (*waveobj.Tab, error) {
				f.lock.Lock()
				defer f.lock.Unlock()
				return f.tabs[id], nil
			},
			Block: f.block,
		},
		Writer: Writer{
			UpdateWorkspaceMeta: f.updateWorkspaceMeta,
			UpdateBlockMeta:     f.updateBlockMeta,
			ApplyContexts:       f.applyContexts,
		},
		Home:    func() (string, error) { return f.home, nil },
		DataDir: func() string { return f.dataDir },
		Now:     func() time.Time { return time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC) },
		NewId: func() (string, error) {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.nextId++
			return fmt.Sprintf("acct%02d", f.nextId), nil
		},
		SyncGuides: func(a Account) {
			f.lock.Lock()
			defer f.lock.Unlock()
			f.synced = append(f.synced, a)
		},
		SignIn: SignInHooks{
			BlockMeta: func(a Agent, account Account, note string) (waveobj.MetaMapType, error) {
				return waveobj.MetaMapType{waveobj.MetaKey_View: "term", waveobj.MetaKey_Cmd: a.ProfileId + " login", "note": note}, nil
			},
			Procedure: func(a Agent) SignInProcedure {
				return SignInProcedure{Kind: "command", Opens: "browser", Command: a.ProfileId + " login"}
			},
			Check: func(ctx context.Context, a Agent, account Account, blockId string) (SignInCheck, error) {
				f.lock.Lock()
				defer f.lock.Unlock()
				f.checkCalls = append(f.checkCalls, account.Id+"@"+blockId)
				return f.checkReply, nil
			},
		},
		Terminal: TerminalHooks{
			Running: func(blockId string) (string, string, bool) {
				f.lock.Lock()
				defer f.lock.Unlock()
				r, ok := f.running[blockId]
				return r[0], r[1], ok
			},
			Restart: func(ctx context.Context, blockId string, notice string) error {
				f.lock.Lock()
				defer f.lock.Unlock()
				f.restarted = append(f.restarted, blockId)
				return nil
			},
		},
	}
	return f
}

func (f *fixture) cloneMeta(m waveobj.MetaMapType) waveobj.MetaMapType {
	return waveobj.MergeMeta(m, nil, false)
}

func (f *fixture) readEntries() ([]Account, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	if f.readErr != nil {
		return nil, f.readErr
	}
	return append([]Account(nil), f.entries...), nil
}

func (f *fixture) writeEntries(accounts []Account) error {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.entries = append([]Account(nil), accounts...)
	return nil
}

func (f *fixture) workspace(ctx context.Context, id string) (*waveobj.Workspace, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	ws := f.workspaces[id]
	if ws == nil {
		return nil, nil
	}
	copied := *ws
	copied.Meta = f.cloneMeta(ws.Meta)
	return &copied, nil
}

func (f *fixture) allWorkspaces(ctx context.Context) ([]*waveobj.Workspace, error) {
	f.lock.Lock()
	ids := make([]string, 0, len(f.workspaces))
	for id := range f.workspaces {
		ids = append(ids, id)
	}
	f.lock.Unlock()
	var rtn []*waveobj.Workspace
	for _, id := range ids {
		ws, _ := f.workspace(ctx, id)
		rtn = append(rtn, ws)
	}
	return rtn, nil
}

func (f *fixture) block(ctx context.Context, id string) (*waveobj.Block, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	b := f.blocks[id]
	if b == nil {
		return nil, nil
	}
	copied := *b
	copied.Meta = f.cloneMeta(b.Meta)
	return &copied, nil
}

func (f *fixture) updateWorkspaceMeta(ctx context.Context, id string, meta waveobj.MetaMapType) error {
	f.lock.Lock()
	defer f.lock.Unlock()
	ws := f.workspaces[id]
	if ws == nil {
		return fmt.Errorf("no workspace %s", id)
	}
	ws.Meta = waveobj.MergeMeta(ws.Meta, meta, false)
	return nil
}

func (f *fixture) updateBlockMeta(ctx context.Context, id string, meta waveobj.MetaMapType) error {
	f.lock.Lock()
	defer f.lock.Unlock()
	b := f.blocks[id]
	if b == nil {
		return fmt.Errorf("no block %s", id)
	}
	b.Meta = waveobj.MergeMeta(b.Meta, meta, false)
	return nil
}

func (f *fixture) applyContexts(ctx context.Context, change contexts.Change) (contexts.State, error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	metas := map[string]waveobj.MetaMapType{}
	for id, ws := range f.workspaces {
		metas[id] = ws.Meta
	}
	state := contexts.MakeState(f.client, metas)
	next, moved, err := change(state)
	if err != nil {
		return state, err
	}
	for _, id := range moved {
		f.workspaces[id].Meta = waveobj.MergeMeta(f.workspaces[id].Meta, waveobj.MetaMapType{contexts.WorkspaceMetaKey: next.Of[id]}, false)
	}
	f.client = waveobj.MergeMeta(f.client, waveobj.MetaMapType{contexts.ClientMetaKey: contexts.MetaValue(next.Contexts)}, false)
	return next, nil
}

// addWorkspace makes a workspace with a tab holding the blocks; meta may be nil.
func (f *fixture) addWorkspace(id string, meta waveobj.MetaMapType, blockIds ...string) {
	f.lock.Lock()
	defer f.lock.Unlock()
	if meta == nil {
		meta = waveobj.MetaMapType{}
	}
	tabId := "tab-" + id
	f.workspaces[id] = &waveobj.Workspace{OID: id, Name: "Workspace " + id, TabIds: []string{tabId}, Meta: meta}
	f.tabs[tabId] = &waveobj.Tab{OID: tabId, BlockIds: blockIds}
}

func (f *fixture) addBlock(id string, meta waveobj.MetaMapType) {
	f.lock.Lock()
	defer f.lock.Unlock()
	if meta == nil {
		meta = waveobj.MetaMapType{}
	}
	if _, ok := meta[waveobj.MetaKey_View]; !ok {
		meta[waveobj.MetaKey_View] = "term"
	}
	f.blocks[id] = &waveobj.Block{OID: id, Meta: meta}
}

func (f *fixture) setContexts(list ...contexts.Context) {
	f.lock.Lock()
	defer f.lock.Unlock()
	f.client = waveobj.MetaMapType{contexts.ClientMetaKey: contexts.MetaValue(list)}
}

// account adds an entry to the list and returns it; the folder is made too, readable by the developer only.
func (f *fixture) account(agent string, id string, name string, folder string) Account {
	f.t.Helper()
	if folder != "" {
		if err := os.MkdirAll(folder, 0700); err != nil {
			f.t.Fatal(err)
		}
	}
	a := Account{Id: id, Agent: agent, Name: name, Folder: folder}
	f.lock.Lock()
	defer f.lock.Unlock()
	f.entries = append(f.entries, a)
	return a
}

func (f *fixture) folder(name string) string {
	return filepath.Join(f.home, name)
}

// twoClaudeAccounts is the usual list: the default folder named Perso, and Pro in its own folder.
func (f *fixture) twoClaudeAccounts() (perso Account, pro Account) {
	perso = f.account("claude", "perso", "Perso", "")
	pro = f.account("claude", "pro", "Pro", f.folder(".claude-pro"))
	return perso, pro
}

func (f *fixture) resolve(ws string, blockMeta waveobj.MetaMapType) map[string]Choice {
	f.t.Helper()
	choices, err := f.svc.Resolve(context.Background(), ResolveInput{WorkspaceId: ws, BlockMeta: blockMeta})
	if err != nil {
		f.t.Fatalf("resolve: %v", err)
	}
	return choices
}

func (f *fixture) workspaceMeta(id string) waveobj.MetaMapType {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.cloneMeta(f.workspaces[id].Meta)
}

func (f *fixture) blockMeta(id string) waveobj.MetaMapType {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.cloneMeta(f.blocks[id].Meta)
}
