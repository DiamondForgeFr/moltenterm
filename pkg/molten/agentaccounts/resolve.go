// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"fmt"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// Where a terminal's account comes from, narrowest first: the terminal's own choice (FR-ACCT-003, a terminal opened on
// another account than its workspace's), else its workspace's, else its context's (FR-ACCT-014). Nothing named at any
// level leaves the developer's own environment alone.
const (
	SourceBlock     = "block"
	SourceWorkspace = "workspace"
	SourceContext   = "context"
)

// Choice is the account an agent starts on in one terminal.
type Choice struct {
	Agent string `json:"agent"`
	// Source is SourceBlock, SourceWorkspace or SourceContext.
	Source string `json:"source"`
	// Value is what was named: an account id, or AccountDefault.
	Value     string `json:"value"`
	AccountId string `json:"accountid,omitempty"`
	Name      string `json:"name,omitempty"`
	Folder    string `json:"folder,omitempty"`
	// Default: the agent's default folder, the variable removed (AccountDefault, or an account named for it).
	Default bool `json:"default,omitempty"`
	// Missing: Value names no account of this computer (an account removed, a workspace restored elsewhere, a list that
	// cannot be read). The terminal exports nothing for the agent and says so; it never falls back to another account.
	Missing bool `json:"missing,omitempty"`
}

// ResolveInput is the terminal whose environment is made.
type ResolveInput struct {
	WorkspaceId string
	// ConnName is the block's connection: only a local one gets accounts (FR-ACCT-012).
	ConnName  string
	BlockMeta waveobj.MetaMapType
}

// isLocalConn: the block's connection is this computer (the rule of conncontroller.IsLocalConnName, which this package
// cannot import).
func isLocalConn(name string) bool {
	return name == "" || name == "local" || strings.HasPrefix(name, "local:")
}

// metaStrings reads a meta value of agent ids to account ids; anything else in it is dropped.
func metaStrings(meta waveobj.MetaMapType, key string) map[string]string {
	var rtn map[string]string
	set := func(agent string, value any) {
		text, ok := value.(string)
		text = strings.TrimSpace(text)
		if _, known := FindAgent(agent); !known || !ok || text == "" {
			return
		}
		if rtn == nil {
			rtn = map[string]string{}
		}
		rtn[agent] = text
	}
	switch m := meta[key].(type) {
	case map[string]any:
		for agent, value := range m {
			set(agent, value)
		}
	case map[string]string:
		for agent, value := range m {
			set(agent, value)
		}
	}
	return rtn
}

// named is an account named at one level.
type named struct {
	value  string
	source string
}

// bindings are the accounts named for a terminal, per agent: the narrowest level that names one wins.
func (s *Service) bindings(ctx context.Context, in ResolveInput) (map[string]named, error) {
	rtn := map[string]named{}
	for agent, value := range metaStrings(in.BlockMeta, BlockMetaKey) {
		rtn[agent] = named{value, SourceBlock}
	}
	if in.WorkspaceId == "" || s.Source.Workspace == nil {
		return rtn, nil
	}
	ws, err := s.Source.Workspace(ctx, in.WorkspaceId)
	if err != nil || ws == nil {
		return rtn, fmt.Errorf("reading workspace %q: %v", in.WorkspaceId, err)
	}
	for agent, value := range metaStrings(ws.Meta, WorkspaceMetaKey) {
		if _, taken := rtn[agent]; !taken {
			rtn[agent] = named{value, SourceWorkspace}
		}
	}
	if s.Source.ClientMeta == nil {
		return rtn, nil
	}
	clientMeta, err := s.Source.ClientMeta(ctx)
	if err != nil {
		return rtn, fmt.Errorf("reading the contexts: %v", err)
	}
	for agent, value := range contexts.AccountsOf(contexts.ReadContexts(clientMeta), ws.Meta) {
		if _, taken := rtn[agent]; !taken {
			rtn[agent] = named{value, SourceContext}
		}
	}
	return rtn, nil
}

// Resolve is the account each agent starts on in a terminal (FR-ACCT-003, FR-ACCT-014): the terminal's own choice, else
// its workspace's, else its context's. An agent no level names is left out, and so is every agent of a remote
// connection. It reads wavesrv's own state, never a variable a shell can change. The error says what could not be read;
// the choices are then the ones that could be told, and an account that cannot be looked up is Missing, never another.
func (s *Service) Resolve(ctx context.Context, in ResolveInput) (map[string]Choice, error) {
	if !isLocalConn(in.ConnName) {
		return nil, nil
	}
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	// Nobody who set up no account pays for a look at the workspaces and the contexts: with no agent that has two, the
	// terminal starts as it always did.
	accounts, listErr := s.effective()
	if listErr == nil && !anyAgentHasChoices(accounts) {
		return nil, nil
	}
	bound, bindErr := s.bindings(ctx, in)
	if len(bound) == 0 {
		return nil, bindErr
	}
	rtn := make(map[string]Choice, len(bound))
	for agent, n := range bound {
		if listErr == nil && len(OfAgent(accounts, agent)) < MinAccounts {
			continue
		}
		rtn[agent] = chooseAccount(agent, n, accounts, listErr)
	}
	if bindErr != nil {
		return rtn, bindErr
	}
	return rtn, listErr
}

// anyAgentHasChoices: some agent has the two accounts a binding needs to do anything.
func anyAgentHasChoices(accounts []Account) bool {
	for _, agent := range Agents() {
		if len(OfAgent(accounts, agent.Id)) >= MinAccounts {
			return true
		}
	}
	return false
}

func chooseAccount(agent string, n named, accounts []Account, listErr error) Choice {
	choice := Choice{Agent: agent, Source: n.source, Value: n.value}
	if n.value == AccountDefault {
		choice.Default = true
		return choice
	}
	if listErr != nil {
		choice.Missing = true
		return choice
	}
	account, ok := Find(accounts, n.value)
	if !ok || account.Agent != agent {
		choice.Missing = true
		return choice
	}
	choice.AccountId, choice.Name, choice.Folder = account.Id, account.Name, account.Folder
	choice.Default = account.Folder == ""
	return choice
}

// EnvChange is what a terminal's environment gets from its choices: variables to set, and variables to remove from
// the environment the shell starts from (the default account never inherits an account's folder from wavesrv).
type EnvChange struct {
	Set   map[string]string
	Unset []string
}

// TokenEnv is the environment of the choices (DS-ACCT-002, the one function that makes it):
//   - an account: the agent's variable set to its folder, byte for byte as stored, and its pin, which the shell
//     integration puts back after the user's startup files;
//   - the default account: the variable removed, and the pin "-" that removes it again after them;
//   - an account that is not set up here: no variable, and the pin "?" that makes the shell say so.
func TokenEnv(choices map[string]Choice) EnvChange {
	rtn := EnvChange{Set: map[string]string{}}
	var pinned []string
	for _, agent := range Agents() {
		choice, ok := choices[agent.Id]
		if !ok {
			continue
		}
		pinned = append(pinned, agent.Var)
		switch {
		case choice.Missing:
			rtn.Set[PinVar(agent)] = PinMissing + agent.Name
		case choice.Default:
			rtn.Set[PinVar(agent)] = PinUnset
			rtn.Unset = append(rtn.Unset, agent.Var)
		default:
			rtn.Set[agent.Var] = choice.Folder
			rtn.Set[PinVar(agent)] = choice.Folder
		}
	}
	if len(pinned) == 0 {
		return EnvChange{}
	}
	rtn.Set[PinnedVar] = strings.Join(pinned, " ")
	return rtn
}

// StartAccounts is what a terminal starts on, for its meta (StartMetaKey): an account id, or AccountDefault. An agent
// whose account is not set up here is left out, as an agent no level names: that terminal runs on no account of ours.
func StartAccounts(choices map[string]Choice) map[string]any {
	rtn := map[string]any{}
	for agent, choice := range choices {
		switch {
		case choice.Missing:
		case choice.AccountId != "":
			rtn[agent] = choice.AccountId
		case choice.Default:
			rtn[agent] = AccountDefault
		}
	}
	return rtn
}
