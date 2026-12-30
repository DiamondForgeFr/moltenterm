// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A part of an agent's context that the developer can turn off for one agent (FR-LRN-009, #3041).
const (
	AgentPartSkill  = "skill"
	AgentPartServer = "server"
)

const maxAgentPartName = 256

// AgentPart names a skill or an MCP server of an agent, as its files name it. Plugin: the plugin that brings it, "" for
// one of the developer's or the project's.
type AgentPart struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Plugin string `json:"plugin,omitempty"`
}

// AgentPartOff is a part a start left out, or could not leave out (Reason says why).
type AgentPartOff struct {
	AgentPart
	Reason     string      `json:"reason,omitempty"`
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
}

// ValidAgentPartName tells whether a name can be handed to an agent's own settings as it is: one line of printable text
// with no space at its ends. A name is written in JSON or in TOML, never in a shell's line, so quotes, dollars and the
// like are ordinary characters.
func ValidAgentPartName(name string) bool {
	if name == "" || len(name) > maxAgentPartName || !utf8.ValidString(name) || strings.TrimSpace(name) != name {
		return false
	}
	return !strings.ContainsFunc(name, func(r rune) bool { return !unicode.IsPrint(r) })
}

// Valid tells whether a part is one MoltenTerm can name to an agent.
func (p AgentPart) Valid() bool {
	if p.Kind != AgentPartSkill && p.Kind != AgentPartServer {
		return false
	}
	return ValidAgentPartName(p.Name) && (p.Plugin == "" || ValidAgentPartName(p.Plugin))
}
