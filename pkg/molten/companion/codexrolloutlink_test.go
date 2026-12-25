// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3104: the agent states read a Codex pane's turns from its rollout only when the run's own process holds it open. Two
// Codex in one folder each get their own; a run whose process holds none gets nothing, a guess included.
func TestTheStatesGetOnlyTheRolloutTheProcessHolds(t *testing.T) {
	root := t.TempDir()
	cwd := t.TempDir()
	now := time.Now()
	start := now.Add(-time.Minute).UnixMilli()
	mine := codexRolloutPath(root, now, codexLinkThread)
	other := codexRolloutPath(root, now.Add(time.Second), codexLinkOther)
	writeCodexLines(t, mine, codexMeta(codexLinkThread, cwd, now, ""), codexUserMessage(now, "Audit"))
	writeCodexLines(t, other, codexMeta(codexLinkOther, cwd, now, ""), codexUserMessage(now, "Other"))

	m, env := makeCodexLinkManager(t, root)
	type given struct {
		path     string
		pid      int32
		pidStart int64
	}
	var lock sync.Mutex
	got := map[string]given{}
	m.setRollout = func(blockId string, agent string, pid int32, pidStart int64, path string) {
		lock.Lock()
		defer lock.Unlock()
		if agent == molten.AgentIdCodex {
			got[blockId] = given{path: path, pid: pid, pidStart: pidStart}
		}
	}
	env.lock.Lock()
	env.runs["a"] = molten.AgentRunInfo{BlockId: "a", Agent: molten.AgentIdCodex, Started: start, Running: true, Pid: 101, PidStartMs: start}
	env.runs["b"] = molten.AgentRunInfo{BlockId: "b", Agent: molten.AgentIdCodex, Started: start, Running: true, Pid: 202, PidStartMs: start + 1}
	env.runs["c"] = molten.AgentRunInfo{BlockId: "c", Agent: molten.AgentIdCodex, Started: start, Running: true, Pid: 303}
	env.cwds["a"], env.cwds["b"], env.cwds["c"] = cwd, cwd, cwd
	env.files[101] = []string{"/dev/null", mine}
	env.files[202] = []string{other}
	env.lock.Unlock()

	m.followRuns()
	lock.Lock()
	defer lock.Unlock()
	if g := got["a"]; g.path != canonicalPath(mine) || g.pid != 101 || g.pidStart != start {
		t.Errorf("a: %+v", g)
	}
	if g := got["b"]; g.path != canonicalPath(other) || g.pid != 202 || g.pidStart != start+1 {
		t.Errorf("b: %+v", g)
	}
	if g, ok := got["c"]; ok {
		t.Errorf("a run whose process holds no rollout gets none: %+v", g)
	}
}
