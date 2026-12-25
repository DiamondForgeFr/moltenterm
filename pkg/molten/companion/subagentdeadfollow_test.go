// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
	"time"
)

// #3095: a finished sub-agent waited on its tests with `tail -n +1 -f run.output | grep -m 1 done`; the run ended, the log
// never grew again, and the follow never exits. On evidence (only the lead's process tree and the files' metadata), a
// command that only follows files nobody writes any more is no work: the sub-agent ends, for every surface and the agents'
// budget alike. One whose file has a writer, however quiet, keeps counting.

// deadFollowFixture is the invented session's "waiting" sub-agent (its tests launched as task b7k2w1, its turn ended)
// and real files for its task's output and the log it follows, both last changed at changed.
type deadFollowFixture struct {
	f      settleFixture
	c      evCase
	now    time.Time
	output string
	log    string
}

func makeDeadFollowFixture(t *testing.T, changed time.Duration) deadFollowFixture {
	t.Helper()
	now := time.Now()
	f := makeSettleFixture(t)
	c := evCases(now)["waiting"]
	f.write(c)
	dir := t.TempDir()
	fx := deadFollowFixture{f: f, c: c, now: now, output: filepath.Join(dir, "b7k2w1.output"), log: filepath.Join(dir, "run.output")}
	for _, path := range []string{fx.output, fx.log} {
		if err := os.WriteFile(path, []byte("synthetic\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		at := now.Add(-changed)
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	return fx
}

// follow is the command the sub-agent left: its shell, the tail and the grep, all in its own worktree.
func (fx deadFollowFixture) follow(extra ...evProc) []evProc {
	tree := evWorktree(fx.c.agentId)
	procs := []evProc{
		{pid: 4200, cwd: tree, files: []string{fx.output}},
		{pid: 4201, ppid: 4200, cwd: tree, name: "tail", files: []string{"/dev/null", fx.output, fx.log}},
		{pid: 4202, ppid: 4200, cwd: tree, name: "grep", files: []string{fx.output}},
	}
	return append(procs, extra...)
}

func (fx deadFollowFixture) read(t *testing.T, procs []evProc) (SubagentIdentity, bool) {
	t.Helper()
	m, reg := evManager(t, fx.f, fx.now, procs)
	id := identitiesById(m.PaneSubagents("lead-2783", evHook(fx.f, fx.c.agentId, fx.now)))[fx.c.agentId]
	_, counted := workById(reg.Get("lead-2783"))[fx.c.agentId]
	return id, counted
}

func TestAFollowOfAFileNobodyWritesIsNoWork(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	fx := makeDeadFollowFixture(t, 2*time.Hour)
	id, counted := fx.read(t, fx.follow())
	if id.State != SubagentDone || id.Waiting || len(id.Jobs) != 0 {
		t.Fatalf("its follow waits on a file nobody writes: it ended: %+v", id)
	}
	if counted {
		t.Errorf("it no longer counts among the agents at work, the budget's count included")
	}
}

func TestAFollowWithALiveWriterKeepsCounting(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	none := func(string) []evProc { return nil }
	for _, tc := range []struct {
		name    string
		changed time.Duration
		extra   func(log string) []evProc
		missing bool
	}{
		// A CI run of an hour, quiet in its log: its writer, another command of the lead, still holds the file.
		{name: "a quiet writer of the lead holds the log", changed: time.Hour, extra: func(log string) []evProc {
			return []evProc{{pid: 4300, cwd: evLeadCwd, name: "molten", files: []string{log}}}
		}},
		{name: "the log changed lately", changed: 5 * time.Minute, extra: none},
		// The command runs work of its own beside the follow: `go test ./... | tail -f`.
		{name: "the command holds more than a follow", changed: 2 * time.Hour, extra: func(string) []evProc {
			return []evProc{{pid: 4203, ppid: 4200, cwd: evLeadCwd, name: "go"}}
		}},
		{name: "the log's change cannot be read", changed: 2 * time.Hour, extra: none, missing: true},
	} {
		fx := makeDeadFollowFixture(t, tc.changed)
		if tc.missing {
			if err := os.Remove(fx.log); err != nil {
				t.Fatal(err)
			}
		}
		id, counted := fx.read(t, fx.follow(tc.extra(fx.log)...))
		if id.State != SubagentRunning || !id.Waiting || len(id.Jobs) != 1 || !counted {
			t.Errorf("%s: it still waits on its command: %+v (counted %v)", tc.name, id, counted)
		}
	}
}

// Nothing stops the leftover command: the evidence only reads the process table and the files' metadata.
func TestTheEvidenceNeverStopsAProcess(t *testing.T) {
	t.Parallel()
	src, err := os.ReadFile("subagentevidence.go")
	if err != nil {
		t.Fatal(err)
	}
	if m := regexp.MustCompile(`\.Kill\(|\.Signal\(|syscall\.Kill|unix\.Kill|os\.FindProcess`).Find(src); m != nil {
		t.Fatalf("the evidence must never stop a process: %s", m)
	}
}

// A sub-agent waiting on a sub-agent of its own is marked as such, so that the panel tells it from a wait on its own
// commands (#3095): that wait is work.
func TestAwaitedParentIsMarkedAwaiting(t *testing.T) {
	t.Parallel()
	ids := []SubagentIdentity{
		{AgentId: "p1", State: SubagentDone, Finished: true},
		{AgentId: "c1", ParentId: "p1", State: SubagentRunning},
		{AgentId: "p2", State: SubagentRunning, Waiting: true},
		{AgentId: "c2", ParentId: "p2", State: SubagentRunning},
		{AgentId: "w1", State: SubagentRunning, Waiting: true},
	}
	holdAwaitedParents(ids)
	got := identitiesById(ids)
	if p := got["p1"]; p.State != SubagentRunning || !p.Waiting || !p.Awaiting {
		t.Errorf("a finished parent of a running sub-agent waits on it: %+v", p)
	}
	if p := got["p2"]; !p.Awaiting {
		t.Errorf("a running parent of a running sub-agent waits on it too: %+v", p)
	}
	for _, id := range []string{"c1", "c2", "w1"} {
		if got[id].Awaiting {
			t.Errorf("%s waits on no sub-agent of its own: %+v", id, got[id])
		}
	}
}
