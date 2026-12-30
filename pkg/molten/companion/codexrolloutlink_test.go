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

// #3104: the hidden turn that finds a title may end before the loop linked the pane's rollout. Its thread has no transcript:
// the report is refused, the pane's own rollout is linked at once so the states can tell the turn from the pane's, and the
// title's thread never becomes the pane's session.
func TestAThreadWithNoTranscriptLinksThePanesOwnRollout(t *testing.T) {
	root := t.TempDir()
	cwd := t.TempDir()
	now := time.Now()
	start := now.Add(-time.Minute).UnixMilli()
	mine := codexRolloutPath(root, now, codexLinkThread)
	writeCodexLines(t, mine, codexMeta(codexLinkThread, cwd, now, ""), codexUserMessage(now, "Audit"))
	for _, tc := range []struct {
		name  string
		edit  func(run *molten.AgentRunInfo)
		given int
	}{
		{"a running Codex", func(*molten.AgentRunInfo) {}, 1},
		{"an ended run", func(run *molten.AgentRunInfo) { run.Running = false }, 0},
		{"another agent's run", func(run *molten.AgentRunInfo) { run.Agent = molten.AgentIdKimi }, 0},
	} {
		m, env := makeCodexLinkManager(t, root)
		var got []string
		m.setRollout = func(blockId string, agent string, pid int32, pidStart int64, path string) {
			got = append(got, path)
		}
		run := molten.AgentRunInfo{BlockId: "a", Agent: molten.AgentIdCodex, Started: start, Running: true, Pid: 101, PidStartMs: start}
		tc.edit(&run)
		env.lock.Lock()
		env.runs["a"] = run
		env.cwds["a"] = cwd
		env.files[101] = []string{mine}
		env.lock.Unlock()
		err := m.ReportSession(molten.AgentSessionRequest{BlockId: "a", Agent: molten.AgentIdCodex, SessionId: codexLinkOther})
		if err == nil || err.Error() != molten.SessionNotFoundError {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if len(got) != tc.given || (tc.given == 1 && got[0] != canonicalPath(mine)) {
			t.Errorf("%s: the states got %q", tc.name, got)
		}
		m.lock.Lock()
		if r, ok := m.reports["a"]; ok && (tc.given == 0 || r.path != canonicalPath(mine)) {
			t.Errorf("%s: the title's thread made a report: %+v", tc.name, r)
		}
		m.lock.Unlock()
	}
}
