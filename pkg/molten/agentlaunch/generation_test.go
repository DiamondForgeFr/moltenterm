// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func TestStartedByEarlier(t *testing.T) {
	hooks := []molten.IntegrationItem{{Kind: molten.IntegrationStateHooks}}
	for name, c := range map[string]struct {
		report molten.AgentIntegrationReport
		want   bool
	}{
		"claude, this launcher":                        {molten.AgentIntegrationReport{Agent: ClaudeAgentId, Added: hooks, Generation: Generation(ClaudeAgentId)}, false},
		"claude, this launcher, no helper installed":   {molten.AgentIntegrationReport{Agent: ClaudeAgentId, Added: hooks, Generation: 1, ReadsPrompt: false}, false},
		"claude, no number, no helper":                 {molten.AgentIntegrationReport{Agent: ClaudeAgentId, Added: hooks}, true},
		"claude, no number, a longer approval alone":   {molten.AgentIntegrationReport{Agent: ClaudeAgentId, Added: hooks, ApprovalBudget: 43200}, true},
		"claude, no number, the helper":                {molten.AgentIntegrationReport{Agent: ClaudeAgentId, Added: hooks, ReadsPrompt: true}, false},
		"codex, no number":                             {molten.AgentIntegrationReport{Agent: CodexAgentId, Added: hooks}, false},
		"codex, this launcher":                         {molten.AgentIntegrationReport{Agent: CodexAgentId, Added: hooks, Generation: Generation(CodexAgentId)}, false},
		"an agent without a launcher":                  {molten.AgentIntegrationReport{Agent: "kimi", Added: hooks}, false},
		"claude, the launcher stepped aside":           {molten.AgentIntegrationReport{Agent: ClaudeAgentId, StepAside: "off"}, false},
		"claude, nothing was added":                    {molten.AgentIntegrationReport{Agent: ClaudeAgentId}, false},
		"claude, a number of a later launcher than us": {molten.AgentIntegrationReport{Agent: ClaudeAgentId, Added: hooks, Generation: 1000}, false},
	} {
		if got := StartedByEarlier(c.report); got != c.want {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}

// Raising an agent's number is all it takes for the runs of the number before to be offered a restart, and only for that agent.
func TestARaisedGenerationMakesTheRunsBeforeItOlder(t *testing.T) {
	hooks := []molten.IntegrationItem{{Kind: molten.IntegrationStateHooks}}
	claude := molten.AgentIntegrationReport{Agent: ClaudeAgentId, Added: hooks, ReadsPrompt: true, Generation: Generation(ClaudeAgentId)}
	codex := molten.AgentIntegrationReport{Agent: CodexAgentId, Added: hooks}
	was := generations[CodexAgentId]
	t.Cleanup(func() { generations[CodexAgentId] = was })
	generations[CodexAgentId] = was + 1
	if !StartedByEarlier(codex) || StartedByEarlier(claude) {
		t.Errorf("codex %v, claude %v", StartedByEarlier(codex), StartedByEarlier(claude))
	}
}
