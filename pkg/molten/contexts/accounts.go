// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package contexts

import (
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// A context names, per agent, the account its workspaces use (FR-ACCT-014, #2687), the way its folder bounds them: a
// workspace that names no account of its own takes its context's. This file holds the pure rules; the accounts
// themselves, and the resolution of a terminal's account, are pkg/molten/agentaccounts'. The ids kept here are not
// checked against the account list, which this package does not know: an id that names no account resolves to "not
// set up on this computer" there, and never falls back to another account.

// must match pkg/molten/agentaccounts and frontend/moltenterm-shell/contexts/context-model.ts
const AccountDefault = "default"

var accountValuePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

// AccountMap is a context's accounts: agent id to account id. It reads leniently, since the client meta can be edited by
// hand: an entry that is not a text, or a map that is not an object, is dropped and never fails the whole list of contexts
// (which would show the developer one default context, as if the others were gone).
type AccountMap map[string]string

func (m *AccountMap) UnmarshalJSON(data []byte) error {
	var raw map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		*m = nil
		return nil
	}
	rtn := make(AccountMap, len(raw))
	for agent, value := range raw {
		if text, ok := value.(string); ok {
			rtn[agent] = text
		}
	}
	*m = rtn
	return nil
}

// cleanAccounts keeps the entries that are an agent id and an account id (or AccountDefault); nil when none is left.
func cleanAccounts(accounts AccountMap) AccountMap {
	var rtn AccountMap
	for agent, value := range accounts {
		value = strings.TrimSpace(value)
		if !molten.ValidAgentId(agent) || !accountValuePattern.MatchString(value) {
			continue
		}
		if rtn == nil {
			rtn = make(AccountMap, len(accounts))
		}
		rtn[agent] = value
	}
	return rtn
}

// AccountsOf is the accounts of the context a workspace is in; nil when it names none.
func AccountsOf(list []Context, workspaceMeta waveobj.MetaMapType) map[string]string {
	id := ContextOf(list, workspaceMeta)
	for _, c := range list {
		if c.Id == id {
			return maps.Clone(c.Accounts)
		}
	}
	return nil
}

// SetAccount sets the account of a context's workspaces for an agent: an account id, AccountDefault, or "" to name none
// (its workspaces then keep the developer's own environment).
func (s State) SetAccount(contextId string, agent string, value string) (State, error) {
	at := s.indexOf(contextId)
	if at < 0 {
		return s, fmt.Errorf("context %q does not exist", contextId)
	}
	if !molten.ValidAgentId(agent) {
		return s, fmt.Errorf("invalid agent name %q", agent)
	}
	value = strings.TrimSpace(value)
	if value != "" && !accountValuePattern.MatchString(value) {
		return s, fmt.Errorf("%q is not an account id", value)
	}
	rtn := s.clone()
	rtn.Contexts[at].Accounts = withAccount(rtn.Contexts[at].Accounts, agent, value)
	return rtn, nil
}

// ReplaceAccount moves every context that names the account from for the agent to to ("" names none). The contexts that
// changed are listed by id.
func (s State) ReplaceAccount(agent string, from string, to string) (State, []string) {
	rtn := s.clone()
	var changed []string
	for i, c := range rtn.Contexts {
		if from == "" || c.Accounts[agent] != from {
			continue
		}
		rtn.Contexts[i].Accounts = withAccount(c.Accounts, agent, to)
		changed = append(changed, c.Id)
	}
	return rtn, changed
}

// UsingAccount lists the contexts that name the account for the agent.
func (s State) UsingAccount(agent string, accountId string) []Context {
	var rtn []Context
	for _, c := range s.Contexts {
		if accountId != "" && c.Accounts[agent] == accountId {
			rtn = append(rtn, c)
		}
	}
	return rtn
}

// withAccount is accounts with the agent's entry set, or dropped for ""; the map it was given is never changed (the
// states share their entries).
func withAccount(accounts AccountMap, agent string, value string) AccountMap {
	rtn := maps.Clone(accounts)
	if value == "" {
		delete(rtn, agent)
	} else {
		if rtn == nil {
			rtn = make(AccountMap, 1)
		}
		rtn[agent] = value
	}
	if len(rtn) == 0 {
		return nil
	}
	return rtn
}
