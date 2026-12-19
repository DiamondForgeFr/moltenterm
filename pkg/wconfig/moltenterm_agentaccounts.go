// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wconfig

// AgentAccountConfig is one entry of the setting agent:accounts (FR-ACCT-001, #2687): one configuration folder of one
// coding agent, with a short name. The rules that make an entry usable (names, folders, duplicates) are
// pkg/molten/agentaccounts', which reads the list; the file can be edited by hand, so nothing here is trusted.
//
// An empty Folder is the agent's default folder: the account only gives it a name, and the agent's folder variable is
// removed for it, never set to the default path (Claude Code keeps another keychain item for CLAUDE_CONFIG_DIR set to
// ~/.claude, FR-ACCT-006). A folder is stored absolute and clean, and exported exactly as stored.
//
// Color, Label and Icon are the account's identity (FR-ACCT-015, #2906): a key of the account palette ("1" to "8"), a
// label of 1 to 3 characters and, optionally, an icon of a short list that replaces the label. They are drawn as the
// account tag and stay in this file, on this computer, like the name. A value that is not of the palette or of the list is
// not used: the account has its default identity then (pkg/molten/agentaccounts).
type AgentAccountConfig struct {
	Id        string `json:"id"`
	Agent     string `json:"agent"`
	Name      string `json:"name"`
	Folder    string `json:"folder"`
	CreatedAt int64  `json:"createdat,omitempty"`
	Color     string `json:"color,omitempty"`
	Label     string `json:"label,omitempty"`
	Icon      string `json:"icon,omitempty"`
}
