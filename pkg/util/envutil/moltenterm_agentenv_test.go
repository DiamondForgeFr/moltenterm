// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package envutil

import (
	"slices"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agenteditor"
)

func TestStripAgentSessionMarkers(t *testing.T) {
	env := []string{
		"HOME=/Users/me",
		"CLAUDECODE=1",
		"CLAUDE_CODE_CHILD_SESSION=1",
		"CLAUDE_CODE_ENTRYPOINT=cli",
		"CLAUDE_CODE_SSE_PORT=12345",
		"CLAUDE_CODE_SESSION_ID=abc",
		"CLAUDE_CODE_USE_BEDROCK=1",
		"CLAUDE_CODE_MAX_OUTPUT_TOKENS=8000",
		"CODEX_SANDBOX=seatbelt",
		"GEMINI_CLI=1",
		"MOLTENTERM_AGENT_LAUNCHED=claude",
		"MOLTENTERM_AGENTBINDIR=/gold/bin/agents",
		"MOLTENTERM_SF_AGENT=claude-code",
		"PATH=/usr/bin:/bin",
		"WEIRD=a=b",
	}
	got := StripAgentSessionMarkers(env)
	want := []string{
		"HOME=/Users/me",
		"CLAUDE_CODE_USE_BEDROCK=1",
		"CLAUDE_CODE_MAX_OUTPUT_TOKENS=8000",
		"PATH=/usr/bin:/bin",
		"WEIRD=a=b",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("StripAgentSessionMarkers() = %v, want %v", got, want)
	}
}

// #3197: a MoltenTerm started from an agent that has the prompt helper gives its terminals the developer's own editor.
func TestStripAgentSessionMarkersRestoresTheEditor(t *testing.T) {
	launched := agenteditor.LaunchEnv([]string{"HOME=/h", "VISUAL=code --wait"}, "/data/bin/molten-editor", 42)
	if got, want := StripAgentSessionMarkers(launched), []string{"HOME=/h", "VISUAL=code --wait"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
	got := StripAgentSessionMarkersMap(map[string]string{"HOME": "/h", "VISUAL": "/data/bin/molten-editor", "MOLTENTERM_EDITOR_AGENTPID": "42"})
	if len(got) != 1 || got["HOME"] != "/h" {
		t.Errorf("without a VISUAL of the developer's: %v", got)
	}
}

func TestStripAgentSessionMarkersMap(t *testing.T) {
	envMap := map[string]string{
		"CLAUDECODE":                "1",
		"CLAUDE_CODE_CHILD_SESSION": "1",
		"CLAUDE_CODE_USE_BEDROCK":   "1",
		"SHELL":                     "/bin/zsh",
	}
	got := StripAgentSessionMarkersMap(envMap)
	if len(got) != 2 || got["CLAUDE_CODE_USE_BEDROCK"] != "1" || got["SHELL"] != "/bin/zsh" {
		t.Fatalf("StripAgentSessionMarkersMap() = %v", got)
	}
	if _, ok := envMap["CLAUDECODE"]; !ok {
		t.Fatalf("StripAgentSessionMarkersMap() changed its input")
	}
}
