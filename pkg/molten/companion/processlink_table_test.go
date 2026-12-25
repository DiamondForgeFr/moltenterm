// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"errors"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
)

// #2845: the process links loop looks for a run's processes in the shared process table, which may be a second old; the
// table as it is now is the lead's evidence of a sub-agent's work (#2783). The npm wrapper of Codex holds nothing: the
// native binary it started holds the rollout, and the walk under the wrapper finds it.
func TestProcessLinkLooksInTheLinkTable(t *testing.T) {
	root := t.TempDir()
	cwd := t.TempDir()
	now := time.Now()
	mine := codexRolloutPath(root, now, codexLinkThread)
	writeCodexLines(t, mine, codexMeta(codexLinkThread, cwd, now, ""), codexTurnContext("gpt-6-astra", "high"), codexUserMessage(now, "Audit"))

	m, env := makeCodexLinkManager(t, root)
	env.lock.Lock()
	env.files[111] = []string{"/dev/null", mine}
	env.lock.Unlock()
	asked := 0
	m.linkTable = func() (*proctree.Table, error) {
		asked++
		return proctree.MakeTable([]proctree.Proc{
			{Pid: 101, Ppid: 1, StartMs: 5_000, Name: "node"},
			{Pid: 111, Ppid: 101, StartMs: 5_100, Name: "codex"},
		}), nil
	}
	m.procTable = func() (*proctree.Table, error) {
		t.Error("the links loop takes the shared table, not a read of its own")
		return nil, errors.New("not here")
	}

	run := molten.AgentRunInfo{BlockId: "a", Agent: molten.AgentIdCodex, Running: true, Pid: 101, PidStartMs: 5_000}
	path, ok := m.processSession(run, m.adapterFor(molten.AgentIdCodex))
	if !ok || path != canonicalPath(mine) || asked != 1 {
		t.Fatalf("the rollout the wrapper's binary holds: %q %v after %d looks at the table", path, ok, asked)
	}

	// A pid that is another process by now (another start time) is none of the run's. Another block has no holder kept.
	other := molten.AgentRunInfo{BlockId: "b", Agent: molten.AgentIdCodex, Running: true, Pid: 101, PidStartMs: 9_000}
	if path, ok := m.processSession(other, m.adapterFor(molten.AgentIdCodex)); ok {
		t.Fatalf("another process by that pid links nothing: %q", path)
	}
}

// #3104: the process found holding the rollout last time is looked at first only while it is still that process, one of
// the run's: the states take the rollout as the proof of the pane's turns, so a pid another process took by now never
// hands them that process's file.
func TestProcessLinkHolderIsStillTheRuns(t *testing.T) {
	root := t.TempDir()
	cwd := t.TempDir()
	now := time.Now()
	mine := codexRolloutPath(root, now, codexLinkThread)
	theirs := codexRolloutPath(root, now.Add(time.Second), codexLinkOther)
	writeCodexLines(t, mine, codexMeta(codexLinkThread, cwd, now, ""), codexUserMessage(now, "Audit"))
	writeCodexLines(t, theirs, codexMeta(codexLinkOther, cwd, now, ""), codexUserMessage(now, "Other"))

	m, env := makeCodexLinkManager(t, root)
	env.lock.Lock()
	env.files[111] = []string{mine}
	env.lock.Unlock()
	procs := []proctree.Proc{
		{Pid: 101, Ppid: 1, StartMs: 5_000, Name: "node"},
		{Pid: 111, Ppid: 101, StartMs: 5_100, Name: "codex"},
	}
	m.linkTable = func() (*proctree.Table, error) { return proctree.MakeTable(procs), nil }
	run := molten.AgentRunInfo{BlockId: "a", Agent: molten.AgentIdCodex, Running: true, Pid: 101, PidStartMs: 5_000}
	if path, ok := m.processSession(run, m.adapterFor(molten.AgentIdCodex)); !ok || path != canonicalPath(mine) {
		t.Fatalf("the binary's rollout: %q %v", path, ok)
	}
	if path, ok := m.processSession(run, m.adapterFor(molten.AgentIdCodex)); !ok || path != canonicalPath(mine) {
		t.Fatalf("the holder kept, while it is still the run's: %q %v", path, ok)
	}

	// The binary ended, and another Codex outside the run took its pid.
	procs = []proctree.Proc{
		{Pid: 101, Ppid: 1, StartMs: 5_000, Name: "node"},
		{Pid: 111, Ppid: 1, StartMs: 7_000, Name: "codex"},
	}
	env.lock.Lock()
	env.files[111] = []string{theirs}
	env.lock.Unlock()
	if path, ok := m.processSession(run, m.adapterFor(molten.AgentIdCodex)); ok {
		t.Fatalf("a pid another process took links nothing: %q", path)
	}
}

// Without a table to look in, the loop finds only what the run's own process holds.
func TestProcessLinkWithoutATableFindsNothingBeyondTheRun(t *testing.T) {
	root := t.TempDir()
	cwd := t.TempDir()
	now := time.Now()
	mine := codexRolloutPath(root, now, codexLinkThread)
	writeCodexLines(t, mine, codexMeta(codexLinkThread, cwd, now, ""), codexTurnContext("gpt-6-astra", "high"), codexUserMessage(now, "Audit"))

	m, env := makeCodexLinkManager(t, root)
	env.lock.Lock()
	env.files[111] = []string{mine}
	env.lock.Unlock()
	run := molten.AgentRunInfo{BlockId: "a", Agent: molten.AgentIdCodex, Running: true, Pid: 101}
	if path, ok := m.processSession(run, m.adapterFor(molten.AgentIdCodex)); ok {
		t.Fatalf("a table-less loop walks no tree: %q", path)
	}
}
