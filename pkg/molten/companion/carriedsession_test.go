// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3108 (trial round 3): a restart forgets the transcript the hook of an agent reported, and discovery cannot tell the
// sessions of terminals that share one folder; the transcript wavesrv carried across the restart is used for a terminal
// only when it still holds: a session of the agent that runs there, in its own session folder, that no other terminal
// follows or reports. Any doubt is no transcript.
func TestACarriedSessionIsUsedOnlyWhenItStillHolds(t *testing.T) {
	root := t.TempDir()
	cwd := t.TempDir()
	path := filepath.Join(root, ClaudeSlug(cwd), "11111111-2222-3333-4444-555555555555.jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	elsewhere := filepath.Join(t.TempDir(), "11111111-2222-3333-4444-555555555555.jsonl")
	copyFixture(t, "claude-session.jsonl", elsewhere)
	notASession := filepath.Join(root, ClaudeSlug(cwd), "notes.txt")
	if err := os.WriteFile(notASession, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	started := time.Now().Add(-time.Minute).UnixMilli()
	agentOf := map[string]string{"b1": molten.AgentIdClaude, "b2": molten.AgentIdClaude, "b3": molten.AgentIdCodex}
	m := MakeManager()
	m.adapterFor = func(agent string) Adapter {
		if agent != molten.AgentIdClaude {
			return nil
		}
		return MakeClaudeAdapter([]string{root})
	}
	m.runOf = func(blockId string) (molten.AgentRunInfo, bool) {
		agent, ok := agentOf[blockId]
		return molten.AgentRunInfo{BlockId: blockId, Agent: agent, Started: started, Running: true}, ok
	}
	m.allRuns = func() []molten.AgentRunInfo { return nil }
	m.blockInfo = func(string) (blockInfo, error) { return blockInfo{cwd: cwd, term: true}, nil }

	if got, ok := m.CarriedSession("b1", molten.AgentIdClaude, path); !ok || got != resolved {
		t.Fatalf("a session of the agent that runs there: %q %v, want %q", got, ok, resolved)
	}
	for name, tc := range map[string]struct{ block, agent, path string }{
		"no path":                          {"b1", molten.AgentIdClaude, ""},
		"no agent":                         {"b1", "", path},
		"a terminal with no run":           {"b9", molten.AgentIdClaude, path},
		"another agent than the one there": {"b1", molten.AgentIdCodex, path},
		"an agent with no reader":          {"b3", molten.AgentIdCodex, path},
		"a file outside the session roots": {"b1", molten.AgentIdClaude, elsewhere},
		"a file of no session's layout":    {"b1", molten.AgentIdClaude, notASession},
		"a file that is gone":              {"b1", molten.AgentIdClaude, filepath.Join(root, ClaudeSlug(cwd), "gone.jsonl")},
	} {
		if got, ok := m.CarriedSession(tc.block, tc.agent, tc.path); ok {
			t.Errorf("%s: used %q", name, got)
		}
	}

	if err := m.ReportSession(molten.AgentSessionRequest{BlockId: "b2", Agent: molten.AgentIdClaude, Path: path}); err != nil {
		t.Fatal(err)
	}
	if got, ok := m.CarriedSession("b1", molten.AgentIdClaude, path); ok {
		t.Errorf("a session another terminal's agent reports was used for this one: %q", got)
	}
	if got, ok := m.CarriedSession("b2", molten.AgentIdClaude, path); !ok || got != resolved {
		t.Errorf("the terminal that reports it uses it: %q %v", got, ok)
	}
	if m.claimOwner(resolved) != "" {
		t.Errorf("a carried session claims nothing")
	}
}
