// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentchoices

import (
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenttoolkit"
)

// Why a skill or a server has no switch, "" when it has one.
// must match frontend/moltenterm-shell/companion/companion-context-model.ts
const (
	// ReasonAgent: the agent takes no such choice for one start, only in its configuration, which MoltenTerm never writes.
	ReasonAgent = "agent"
	// ReasonPlugin: Claude Code's skillOverrides leaves the skills of a marketplace's plugin alone (/docs/en/skills).
	ReasonPlugin = "plugin"
	// ReasonConfig: the developer's own configuration turns it off, and nothing given at a start turns it on again.
	ReasonConfig = "config"
	// ReasonApproval: Claude Code asks before it uses a project's server, and it was not approved yet.
	ReasonApproval = "approval"
	// ReasonUnknown: its files do not tell MoltenTerm whether it runs (agenttoolkit.StateUnknown).
	ReasonUnknown = "unknown"
	// ReasonAlias: Claude Code also calls one of its own skills by this name, and a start's settings would turn off both.
	ReasonAlias = "alias"
	// ReasonName: its name cannot be handed to the agent as it is.
	ReasonName = "name"
	// ReasonUnlisted: the conversation used it, and none of the agent's files names it (an online connector).
	ReasonUnlisted = "unlisted"
)

// CanChoose tells whether an agent takes, for one start, what it must leave out: it needs a launcher that says so
// (pkg/molten/agentlaunch/turnedoff.go).
func CanChoose(agent string) bool {
	return agent == molten.AgentIdClaude || agent == molten.AgentIdCodex
}

// SkillItem is what turns a skill off for an agent, or why nothing can. all: every skill of the session, whose names a
// folder's name must not reach.
func SkillItem(agent string, s agenttoolkit.Skill, all []agenttoolkit.Skill) (Item, string) {
	it := Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartSkill, Name: s.Name, Plugin: s.Plugin}}
	switch {
	case !CanChoose(agent):
		return it, ReasonAgent
	case s.State == agenttoolkit.StateOff:
		return it, ReasonConfig
	case s.State == agenttoolkit.StateUnknown:
		return it, ReasonUnknown
	case agent == molten.AgentIdClaude && s.Plugin != "":
		return it, ReasonPlugin
	case agent == molten.AgentIdClaude && agenttoolkit.ClaudeAliasOf(s.Name) != "":
		return it, ReasonAlias
	}
	it.Keys = []string{s.Name}
	switch {
	case s.Plugin != "":
		it.Keys = []string{s.Plugin + ":" + s.Name}
	case agent == molten.AgentIdClaude && s.Folder != "" && s.Folder != s.Name && !nameTaken(s, all):
		// Claude Code calls a skill by its name and by its folder's, and its documentation does not say which of the two
		// skillOverrides reads.
		if agenttoolkit.ClaudeAliasOf(s.Folder) != "" {
			return Item{AgentPart: it.AgentPart}, ReasonAlias
		}
		it.Keys = append(it.Keys, s.Folder)
	}
	if !it.valid() {
		return it, ReasonName
	}
	return it, ""
}

func nameTaken(s agenttoolkit.Skill, all []agenttoolkit.Skill) bool {
	for _, other := range all {
		if other.Path != s.Path && other.Plugin == "" && (other.Name == s.Folder || other.Folder == s.Folder) {
			return true
		}
	}
	return false
}

// ServerItem is what turns a server off for an agent, or why nothing can.
func ServerItem(agent string, s agenttoolkit.McpServer) (Item, string) {
	it := Item{AgentPart: molten.AgentPart{Kind: molten.AgentPartServer, Name: s.Name, Plugin: s.Plugin}}
	switch {
	case !CanChoose(agent):
		return it, ReasonAgent
	case s.State == agenttoolkit.StateOff:
		return it, ReasonConfig
	case s.State == agenttoolkit.StateNeedsApproval:
		return it, ReasonApproval
	case s.State == agenttoolkit.StateUnknown:
		return it, ReasonUnknown
	}
	it.Keys = []string{s.Name}
	if s.Plugin != "" {
		if agent == molten.AgentIdClaude {
			it.Keys = []string{agenttoolkit.ClaudePluginServerName(s.Plugin, s.Name)}
		} else {
			it.PluginKey = s.PluginKey
		}
	}
	if !it.valid() {
		return it, ReasonName
	}
	return it, ""
}
