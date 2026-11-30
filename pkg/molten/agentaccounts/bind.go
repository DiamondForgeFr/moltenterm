// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"fmt"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// checkValue validates a binding's value for an agent: "" (none), AccountDefault, or an account of that agent.
func (s *Service) checkValue(agent string, value string) error {
	if _, ok := FindAgent(agent); !ok {
		return uimsg.Errorf(uimsg.Make("accounts.unknownAgent", "agent", agent), "%q has no accounts", agent)
	}
	if value == "" || value == AccountDefault {
		return nil
	}
	accounts, err := s.effective()
	if err != nil {
		return uimsg.Errorf(uimsg.Make("accounts.unreadable"), "the accounts could not be read: %w", err)
	}
	account, ok := Find(accounts, value)
	if !ok || account.Agent != agent {
		return uimsg.Errorf(uimsg.Make("accounts.notFound", "id", value), "no account %q of that agent", value)
	}
	return nil
}

// Bind sets the account a workspace or a context uses for an agent (FR-ACCT-003, FR-ACCT-014). It changes what starts
// afterwards: a running terminal keeps the account it started on.
func (s *Service) Bind(ctx context.Context, req BindRequest) (BindResult, error) {
	if (req.WorkspaceId == "") == (req.ContextId == "") {
		return BindResult{}, uimsg.Errorf(uimsg.Make("accounts.badScope"), "name a workspace or a context, not both")
	}
	if err := s.checkValue(req.Agent, req.Value); err != nil {
		return BindResult{}, err
	}
	s.bindLock.Lock()
	defer s.bindLock.Unlock()
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	if req.WorkspaceId != "" {
		if err := s.setWorkspaceAccount(ctx, req.WorkspaceId, req.Agent, req.Value); err != nil {
			return BindResult{}, err
		}
	} else {
		if s.Writer.ApplyContexts == nil {
			return BindResult{}, fmt.Errorf("the contexts cannot be written")
		}
		if _, err := s.Writer.ApplyContexts(ctx, func(state contexts.State) (contexts.State, []string, error) {
			next, err := state.SetAccount(req.ContextId, req.Agent, req.Value)
			return next, nil, err
		}); err != nil {
			return BindResult{}, uimsg.Errorf(uimsg.Make("accounts.contextNotFound", "id", req.ContextId), "the context %q could not be changed: %w", req.ContextId, err)
		}
	}
	return BindResult{PanesKept: s.panesKept(ctx, req.Scope, req.Agent)}, nil
}

// startValue is what a pane records for an agent: an account id, AccountDefault, or "" for no account of ours.
func startValue(c Choice, named bool) string {
	switch {
	case !named || c.Missing:
		return ""
	case c.AccountId != "":
		return c.AccountId
	case c.Default:
		return AccountDefault
	}
	return ""
}

// panesKept counts the terminals of the workspace (of every workspace of the context) that started on another account
// than a new terminal gets now: they keep it until they restart.
func (s *Service) panesKept(ctx context.Context, scope Scope, agent string) int {
	workspaces, err := s.allWorkspaces(ctx)
	if err != nil {
		return 0
	}
	var ids []string
	if scope.WorkspaceId != "" {
		ids = []string{scope.WorkspaceId}
	} else if state, err := s.contextState(ctx, workspaces); err == nil {
		ids = state.Members(scope.ContextId)
	}
	kept := 0
	for _, id := range ids {
		kept += s.panesOtherThanNow(ctx, id, agent)
	}
	return kept
}

func (s *Service) panesOtherThanNow(ctx context.Context, workspaceId string, agent string) int {
	if s.Source.Workspace == nil || s.Source.Tab == nil || s.Source.Block == nil {
		return 0
	}
	ws, err := s.Source.Workspace(ctx, workspaceId)
	if err != nil || ws == nil {
		return 0
	}
	choices, _ := s.Resolve(ctx, ResolveInput{WorkspaceId: workspaceId})
	now, named := choices[agent]
	want := startValue(now, named)
	count := 0
	for _, tabId := range ws.TabIds {
		tab, err := s.Source.Tab(ctx, tabId)
		if err != nil || tab == nil {
			continue
		}
		for _, blockId := range tab.BlockIds {
			block, err := s.Source.Block(ctx, blockId)
			if err != nil || block == nil || block.Meta.GetString(waveobj.MetaKey_View, "") != "term" {
				continue
			}
			if _, own := metaStrings(block.Meta, BlockMetaKey)[agent]; own {
				continue
			}
			if metaStrings(block.Meta, StartMetaKey)[agent] != want {
				count++
			}
		}
	}
	return count
}

// ResolveView is what a new terminal of a workspace gets, and what each level names, for every agent (the workspace
// sheet's "Like the context (Client · Pro)").
func (s *Service) ResolveView(ctx context.Context, workspaceId string) (ResolveResult, error) {
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	rtn := ResolveResult{Agents: []ResolveAgent{}}
	accounts, listErr := s.effective()
	var ws *waveobj.Workspace
	if s.Source.Workspace != nil {
		var err error
		if ws, err = s.Source.Workspace(ctx, workspaceId); err != nil || ws == nil {
			return rtn, uimsg.Errorf(uimsg.Make("accounts.workspaceNotFound", "id", workspaceId), "no workspace %q", workspaceId)
		}
	}
	var wsMeta waveobj.MetaMapType
	if ws != nil {
		wsMeta = ws.Meta
	}
	var contextId, contextName string
	var contextAccounts map[string]string
	if s.Source.ClientMeta != nil {
		if clientMeta, err := s.Source.ClientMeta(ctx); err == nil {
			list := contexts.ReadContexts(clientMeta)
			contextId = contexts.ContextOf(list, wsMeta)
			for _, c := range list {
				if c.Id == contextId {
					contextName = c.Name
				}
			}
			contextAccounts = contexts.AccountsOf(list, wsMeta)
		}
	}
	choices, _ := s.Resolve(ctx, ResolveInput{WorkspaceId: workspaceId})
	own := metaStrings(wsMeta, WorkspaceMetaKey)
	for _, agent := range Agents() {
		entry := ResolveAgent{
			Agent:       agent.Id,
			Active:      listErr == nil && len(OfAgent(accounts, agent.Id)) >= MinAccounts,
			Workspace:   own[agent.Id],
			ContextId:   contextId,
			ContextName: contextName,
			Context:     contextAccounts[agent.Id],
		}
		if choice, ok := choices[agent.Id]; ok {
			c := choice
			entry.Effective = &c
		}
		rtn.Agents = append(rtn.Agents, entry)
	}
	return rtn, nil
}

// TerminalMeta is the meta a terminal is created with to start on accounts of its own (FR-ACCT-003): the window adds it
// to the block definition. It checks the accounts exist; wavesrv reads the meta again at every start of the terminal, so
// a restarted pane keeps its choice.
func (s *Service) TerminalMeta(req TerminalMetaRequest) (TerminalMetaResult, error) {
	choices := map[string]any{}
	for agent, value := range req.Choices {
		if value == "" {
			continue
		}
		if err := s.checkValue(agent, value); err != nil {
			return TerminalMetaResult{}, err
		}
		choices[agent] = value
	}
	if len(choices) == 0 {
		return TerminalMetaResult{Meta: waveobj.MetaMapType{}}, nil
	}
	return TerminalMetaResult{Meta: waveobj.MetaMapType{BlockMetaKey: choices}}, nil
}

// ReopenNotice is the line printed in the new shell of a reopened terminal; shell output stays English.
const ReopenNotice = "MoltenTerm: this terminal was reopened on another agent account"

// Reopen sets a terminal's own accounts and restarts its shell (FR-ACCT-003). An agent running in it makes the first
// answer NeedsConfirm, with nothing changed: the window asks as closing a pane does, then sends the request again with
// Confirmed.
func (s *Service) Reopen(ctx context.Context, req ReopenRequest) (ReopenResult, error) {
	// The route's own time, not a read's: replacing a shell waits for the old one to go and the new one to start.
	ctx, cancel := context.WithTimeout(ctx, routeTimeout)
	defer cancel()
	if s.Source.Block == nil || s.Writer.UpdateBlockMeta == nil {
		return ReopenResult{}, fmt.Errorf("the terminals cannot be changed")
	}
	block, err := s.Source.Block(ctx, req.BlockId)
	if err != nil || block == nil {
		return ReopenResult{}, uimsg.Errorf(uimsg.Make("accounts.terminalGone"), "the terminal is gone")
	}
	if block.Meta.GetString(waveobj.MetaKey_View, "") != "term" {
		return ReopenResult{}, uimsg.Errorf(uimsg.Make("accounts.notTerminal"), "the panel is not a terminal")
	}
	if !isLocalConn(block.Meta.GetString(waveobj.MetaKey_Connection, "")) {
		return ReopenResult{}, uimsg.Errorf(uimsg.Make("accounts.remoteTerminal"), "a remote terminal has no agent account of MoltenTerm")
	}
	for agent, value := range req.Choices {
		if err := s.checkValue(agent, value); err != nil {
			return ReopenResult{}, err
		}
	}
	if agent, state, running := s.runningIn(req.BlockId); running && !req.Confirmed {
		return ReopenResult{NeedsConfirm: true, Agent: agent, AgentState: state}, nil
	}
	own := metaStrings(block.Meta, BlockMetaKey)
	for agent, value := range req.Choices {
		if value == "" {
			delete(own, agent)
			continue
		}
		if own == nil {
			own = map[string]string{}
		}
		own[agent] = value
	}
	var stored any
	if len(own) > 0 {
		m := make(map[string]any, len(own))
		for agent, value := range own {
			m[agent] = value
		}
		stored = m
	}
	if err := s.Writer.UpdateBlockMeta(ctx, req.BlockId, waveobj.MetaMapType{BlockMetaKey: stored}); err != nil {
		return ReopenResult{}, fmt.Errorf("the terminal's account could not be saved: %w", err)
	}
	restart := s.restartFn()
	if restart == nil {
		return ReopenResult{}, fmt.Errorf("the terminal cannot be restarted")
	}
	if err := restart(ctx, req.BlockId, ReopenNotice); err != nil {
		return ReopenResult{}, uimsg.Errorf(uimsg.Make("accounts.restartFailed"), "the terminal's shell could not be restarted: %w", err)
	}
	return ReopenResult{Reopened: true}, nil
}

// The hooks wavesrv's other packages register at start: the block controllers restart a shell (pkg/blockcontroller),
// the agent states say what runs in a terminal and what the launcher reported (pkg/molten/attention). They cannot be
// imported here, they import this package.
var hooksLock sync.Mutex
var registeredRestart func(ctx context.Context, blockId string, notice string) error
var registeredRunning func(blockId string) (agent string, state string, running bool)
var registeredReported func(blockId string) (agent string, dir *string, ok bool)

// UseRestart sets how a terminal's shell is replaced.
func UseRestart(fn func(ctx context.Context, blockId string, notice string) error) {
	hooksLock.Lock()
	defer hooksLock.Unlock()
	registeredRestart = fn
}

// UseRuns sets how the agent running in a terminal, and the folder its launcher reported, are read.
func UseRuns(running func(blockId string) (string, string, bool), reported func(blockId string) (string, *string, bool)) {
	hooksLock.Lock()
	defer hooksLock.Unlock()
	registeredRunning, registeredReported = running, reported
}

func restartHook() func(ctx context.Context, blockId string, notice string) error {
	return func(ctx context.Context, blockId string, notice string) error {
		hooksLock.Lock()
		fn := registeredRestart
		hooksLock.Unlock()
		if fn == nil {
			return fmt.Errorf("no controller restarts shells")
		}
		return fn(ctx, blockId, notice)
	}
}

func (s *Service) restartFn() func(ctx context.Context, blockId string, notice string) error {
	if s.Terminal.Restart != nil {
		return s.Terminal.Restart
	}
	return restartHook()
}

func (s *Service) runningIn(blockId string) (string, string, bool) {
	if s.Terminal.Running != nil {
		return s.Terminal.Running(blockId)
	}
	hooksLock.Lock()
	fn := registeredRunning
	hooksLock.Unlock()
	if fn == nil {
		return "", "", false
	}
	return fn(blockId)
}

func (s *Service) reportedIn(blockId string) (string, *string, bool) {
	hooksLock.Lock()
	fn := registeredReported
	hooksLock.Unlock()
	if fn == nil {
		return "", nil, false
	}
	return fn(blockId)
}

// AccountOfConfigDir maps the folder an agent runs on to an account (FR-ACCT-007, the chip): the default folder, or
// the variable unset, is the account that names the default folder, else AccountDefault; a folder an account stores is
// that account; any other folder is unknown (ok false).
func AccountOfConfigDir(accounts []Account, agent Agent, dir string, home string) (id string, ok bool) {
	if dir == "" || (home != "" && SamePath(dir, agent.DefaultFolder(home))) {
		for _, a := range OfAgent(accounts, agent.Id) {
			if a.Folder == "" {
				return a.Id, true
			}
		}
		return AccountDefault, true
	}
	for _, a := range OfAgent(accounts, agent.Id) {
		if a.Folder != "" && SamePath(a.Folder, dir) {
			return a.Id, true
		}
	}
	return "", false
}

// PaneAccountOf is the account the agent of a pane really uses: the folder its launcher reported (which also sees a
// typed CLAUDE_CONFIG_DIR=… claude, and a pane started before accounts were set up), mapped to an account; failing a
// report, the account the pane's shell started on. dir is nil when the launcher reported none.
func (s *Service) PaneAccountOf(blockId string, agent string, dir *string, blockMeta waveobj.MetaMapType) PaneAccount {
	rtn := PaneAccount{BlockId: blockId, Agent: agent}
	a, ok := FindAgent(agent)
	if !ok {
		return rtn
	}
	if dir != nil {
		rtn.ConfigDir, rtn.Source = *dir, PaneSourceLauncher
		accounts, err := s.effective()
		if err != nil {
			rtn.Unknown = true
			return rtn
		}
		if id, known := AccountOfConfigDir(accounts, a, *dir, s.home()); known {
			rtn.AccountId = id
		} else {
			rtn.Unknown = true
		}
		return rtn
	}
	if start := metaStrings(blockMeta, StartMetaKey)[agent]; start != "" {
		rtn.AccountId, rtn.Source = start, PaneSourceStart
	}
	return rtn
}

// Pane answers PaneCommand: the account of the agent running in a terminal.
func (s *Service) Pane(ctx context.Context, blockId string) (PaneAccount, error) {
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	agent, dir, reported := s.reportedIn(blockId)
	if !reported {
		agent, _, _ = s.runningIn(blockId)
	}
	if agent == "" {
		return PaneAccount{BlockId: blockId}, nil
	}
	var meta waveobj.MetaMapType
	if s.Source.Block != nil {
		if block, err := s.Source.Block(ctx, blockId); err == nil && block != nil {
			meta = block.Meta
		}
	}
	if !reported {
		dir = nil
	}
	return s.PaneAccountOf(blockId, agent, dir, meta), nil
}
