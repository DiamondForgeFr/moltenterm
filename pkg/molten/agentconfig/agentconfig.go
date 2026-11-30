// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package agentconfig is the catalog of the coding agents that keep their configuration in a folder the environment
// names (CLAUDE_CONFIG_DIR, CODEX_HOME, KIMI_CODE_HOME): the agents that can have accounts (FR-ACCT-013, #2687). It is
// a table and nothing else, so the launcher in wsh reads it without the database of wavesrv; the accounts themselves
// are pkg/molten/agentaccounts'.
package agentconfig

import (
	"path/filepath"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Agent is a coding agent that has accounts: its catalog entry names the variable that holds its configuration folder.
// Nothing outside this table compares agent ids for accounts, so another agent with such a variable (COPILOT_HOME)
// joins by one more row here and its sign-in in the onboarding catalog.
type Agent struct {
	// Id is the runtime id every package uses for the agent (molten.AgentIdClaude).
	Id   string
	Name string
	// Var is the environment variable that holds the agent's configuration folder.
	Var string
	// DefaultDir is the agent's default folder, under the home folder: the one it uses with the variable unset.
	DefaultDir string
	// ProfileId is the agent's id in the guides' and sign-in catalogs (molten.AgentProfiles).
	ProfileId string
	// Launcher: MoltenTerm's launcher starts the agent in a terminal, so it reports the folder the run really uses.
	Launcher bool
	// GuidesInFolder: the molten guides live in the configuration folder (Claude Code's skills/, Kimi Code's), so each
	// account's folder gets them. Codex reads ~/.agents/skills, which every home shares.
	GuidesInFolder bool
}

// The pins: exported variables that make the shell integration put an account back after the developer's startup files
// (pkg/util/shellutil/shellintegration). MOLTENTERM_PIN_<variable> is the folder, "-" to unset the variable, or "?" and the
// agent's name for an account that is not set up on this computer; MOLTENTERM_PINNED lists, space separated, the variables
// that have a pin. must match the shell integration scripts
const (
	PinPrefix  = "MOLTENTERM_PIN_"
	PinnedVar  = "MOLTENTERM_PINNED"
	PinUnset   = "-"
	PinMissing = "?"
)

var catalog = []Agent{
	{Id: molten.AgentIdClaude, Name: "Claude Code", Var: "CLAUDE_CONFIG_DIR", DefaultDir: ".claude", ProfileId: "claude-code", Launcher: true, GuidesInFolder: true},
	{Id: molten.AgentIdCodex, Name: "Codex", Var: "CODEX_HOME", DefaultDir: ".codex", ProfileId: "codex", Launcher: true},
	{Id: molten.AgentIdKimi, Name: "Kimi Code", Var: "KIMI_CODE_HOME", DefaultDir: ".kimi-code", ProfileId: "kimi", GuidesInFolder: true},
}

// Agents lists the agents that have accounts, in a fixed order.
func Agents() []Agent {
	return append([]Agent(nil), catalog...)
}

// Find is the catalog entry of a runtime agent id.
func Find(id string) (Agent, bool) {
	for _, a := range catalog {
		if a.Id == id {
			return a, true
		}
	}
	return Agent{}, false
}

// DefaultFolder is the folder the agent uses with its variable unset.
func (a Agent) DefaultFolder(home string) string {
	return filepath.Join(home, a.DefaultDir)
}

// ConfigDirOf is the folder the agent runs on in an environment: the variable's value, "" when it is unset (the
// agent's default folder).
func ConfigDirOf(agent string, getenv func(string) string) string {
	a, ok := Find(agent)
	if !ok || getenv == nil {
		return ""
	}
	return getenv(a.Var)
}
