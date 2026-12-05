// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentaccounts holds the accounts of the coding agents (FR-ACCT-001 to 014, #2687): one configuration folder
// of one agent, with a short name. A terminal, a workspace or a context names the account its terminals start on, and
// wavesrv gives the agent's folder variable (CLAUDE_CONFIG_DIR, CODEX_HOME, KIMI_CODE_HOME) to every local terminal it
// starts there. The agent's own sign-in keeps the credentials in that folder or in the keychain entry keyed to it:
// MoltenTerm never reads, stores, copies, types or prints one (guard_test.go fails on any code that tries).
//
// The default account is the variable removed, never the default path set: Claude Code keeps another keychain item
// for CLAUDE_CONFIG_DIR set to ~/.claude, even to that very path, and would ask to sign in again (FR-ACCT-006).
//
// An agent with fewer than two accounts runs as it always did: nothing is set and nothing is removed, whatever
// bindings are left in a terminal, a workspace or a context.
package agentaccounts

import (
	"github.com/wavetermdev/waveterm/pkg/molten/agentconfig"
)

// Agent is a coding agent that has accounts (pkg/molten/agentconfig).
type Agent = agentconfig.Agent

// Agents lists the agents that have accounts, in a fixed order.
func Agents() []Agent { return agentconfig.Agents() }

// FindAgent is the catalog entry of a runtime agent id.
func FindAgent(id string) (Agent, bool) { return agentconfig.Find(id) }

// MinAccounts is how many accounts an agent needs before a binding does anything: with one, the developer has no
// choice to make, and the agent starts as it always did.
const MinAccounts = 2

// The pins of the shell integration (pkg/molten/agentconfig).
const (
	PinPrefix  = agentconfig.PinPrefix
	PinnedVar  = agentconfig.PinnedVar
	PinUnset   = agentconfig.PinUnset
	PinMissing = agentconfig.PinMissing
)

// PinVar is the exported variable that makes the shell integration put the account back after the user's startup files.
func PinVar(a Agent) string {
	return PinPrefix + a.Var
}

// Meta keys. The workspace and block ones are written by MoltenTerm's windows and wavesrv only: pkg/molten/metaguard
// refuses every molten: key from a terminal, so no agent can bind a terminal to an account (NFR-FORK-001).
const (
	// WorkspaceMetaKey is a workspace's choice per agent: an account id, or AccountDefault. A missing agent means "like
	// the context".
	WorkspaceMetaKey = "molten:accounts"
	// BlockMetaKey is a single terminal's choice, set when the window creates it or reopens it (same shape): it wins over
	// the workspace's, which wins over the context's.
	BlockMetaKey = "molten:account"
	// StartMetaKey is what a terminal started on, per agent: an account id, or AccountDefault. Written by wavesrv at each
	// start; a pane keeps its account until it restarts.
	StartMetaKey = "molten:startaccounts"
	// SignInMetaKey marks the sign-in terminal of an account with the account's id.
	SignInMetaKey = "molten:agentsigninaccount"
	// SignInAgentMetaKey names the agent of that account, so a terminal whose account cannot be found still knows whose
	// folder variable it must not inherit.
	SignInAgentMetaKey = "molten:agentsigninagent"

	// AccountDefault is "the agent's default folder, the variable removed". It overrides a context's account.
	AccountDefault = "default"
	// ReplaceInherit is a replacement that names no account: the workspace or context goes back to "like the parent".
	ReplaceInherit = "inherit"
)
