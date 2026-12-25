// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

// AgentHookNeedsTrust tells whether an agent runs MoltenTerm's permission hook only once the developer trusted it (Codex, in
// its /hooks), not as soon as the hook is in its settings (Claude Code). For such an agent the report that the hook was added
// says nothing of whether it runs: only a request of this run that reached wavesrv does (FR-SHELL-064-AC3, #3071).
func AgentHookNeedsTrust(agent string) bool {
	return agent == AgentIdCodex
}
