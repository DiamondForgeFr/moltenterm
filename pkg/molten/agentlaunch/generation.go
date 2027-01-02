// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"github.com/wavetermdev/waveterm/pkg/molten"
)

// generations numbers, per agent, what the launcher gives a run at its start: its hooks, its settings, its tools, its
// environment (#3240). An agent keeps what it started with for as long as it runs, across MoltenTerm's updates, so raise the
// number of an agent with each change that a run already started misses: its terminal then offers the restart
// (termupdate.Assess). TestTheLauncherGivesWhatItsGenerationSays (cmd/wsh/cmd) fails on a change under the same number.
//
//  1. Claude Code: its prompt's editor (#3197). Codex: what it got when the numbers began.
var generations = map[string]int{
	ClaudeAgentId: 1,
	CodexAgentId:  1,
}

// Generation is the number of what the launcher gives this agent now, 0 for an agent without a launcher.
func Generation(agent string) int {
	return generations[agent]
}

// generationOf is the number of what a run got. Reports have one since #3240, which gave the agents nothing new: one without
// it is judged by what it shows, so that an agent that misses nothing is not asked to restart for the number alone. What
// Claude Code got last before the numbers is its prompt's editor; Codex had got nothing new since the last release.
func generationOf(report molten.AgentIntegrationReport) int {
	if report.Generation > 0 {
		return report.Generation
	}
	if report.Agent == ClaudeAgentId && !report.ReadsPrompt {
		return 0
	}
	return 1
}

// StartedByEarlier tells whether the run got less at its start than the launcher gives now. A run that got nothing (an
// integration turned off, a launch that stepped aside) is never one: a restart would give it nothing more.
func StartedByEarlier(report molten.AgentIntegrationReport) bool {
	gave := report.StepAside == "" && (len(report.Added) > 0 || report.ReadsPrompt)
	return gave && generationOf(report) < Generation(report.Agent)
}
