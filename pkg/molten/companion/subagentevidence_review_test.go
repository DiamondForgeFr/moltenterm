// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// #2783, the review of PR #2785: a Monitor, folders the agent never ran in, no window of silence, long turns, no
// process tree, symbolic links, longer command timeouts, a resume and a stale "waiting". Invented sessions in Claude
// Code's shapes and an invented process table, as subagentevidence_test.go.

// evMonitor is a Monitor call and its launch result, as Claude Code writes them, timeoutMs after at unless persistent.
func evMonitor(agentId string, taskId string, timeoutMs string, persistent bool, at time.Time) []string {
	p := "false"
	if persistent {
		p = "true"
	}
	return []string{
		`{"isSidechain":true,"agentId":"` + agentId + `","type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"tool_use","id":"toolu_mon_` + taskId + `","name":"Monitor","input":{"command":"gh pr checks 2785 --watch","description":"CI of the PR","timeout_ms":` + timeoutMs + `,"persistent":` + p + `}}]},"timestamp":"` + evStamp(at) + `","cwd":"` + evLeadCwd + `"}`,
		`{"isSidechain":true,"agentId":"` + agentId + `","type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_mon_` + taskId + `","type":"tool_result","content":"Monitor started (task ` + taskId + `)."}]},"timestamp":"` + evStamp(at) + `","toolUseResult":{"taskId":"` + taskId + `","timeoutMs":` + timeoutMs + `,"persistent":` + p + `},"cwd":"` + evLeadCwd + `"}`,
	}
}

// evEndTurn is an answer that ends the turn, with its stop reason.
func evEndTurn(agentId string, text string, at time.Time) string {
	return `{"isSidechain":true,"agentId":"` + agentId + `","type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"` + text + `"}]},"timestamp":"` + evStamp(at) + `","cwd":"` + evWorktree(agentId) + `"}`
}

// writeMeta writes a sub-agent's meta file with the worktree given ("" for none), at metaAt.
func (f settleFixture) writeMeta(agentId string, description string, worktree string, finished bool, metaAt time.Time) {
	f.t.Helper()
	meta := `{"agentType":"sf-fix","description":"` + description + `","toolUseId":"toolu_` + agentId + `"`
	if worktree != "" {
		meta += `,"worktreePath":"` + worktree + `"`
	}
	if finished {
		meta += `,"finished":true`
	}
	path := filepath.Join(f.subs, "agent-"+agentId+".meta.json")
	if err := os.WriteFile(path, []byte(meta+"}"), 0o600); err != nil {
		f.t.Fatal(err)
	}
	if err := os.Chtimes(path, metaAt, metaAt); err != nil {
		f.t.Fatal(err)
	}
}

func paneIds(t *testing.T, f settleFixture, now time.Time, procs []evProc, agentId string) map[string]SubagentIdentity {
	t.Helper()
	m, _ := evManager(t, f, now, procs)
	return identitiesById(m.PaneSubagents("lead-2783", evHook(f, agentId, now)))
}

func skipWithoutEvidence(t *testing.T) {
	t.Helper()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
}

// Finding 1: an agent with no worktree of its own ends its turn on "waiting on its own background work" while a
// Monitor watches its CI. A Monitor's shell holds no output file: it is alive until its timeout.
func TestEvidenceKeepsAnAgentWaitingOnItsMonitor(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	const agentId = "a2783000000000m1"
	for _, tc := range []struct {
		name       string
		ago        time.Duration
		timeout    string
		persistent bool
		want       string
	}{
		{"armed 5 min ago for 15 min", 5 * time.Minute, "900000", false, SubagentRunning},
		{"armed an hour ago for 15 min: it timed out", time.Hour, "900000", false, SubagentDone},
		{"persistent, armed 3 h ago", 3 * time.Hour, "3600000", true, SubagentRunning},
	} {
		f := makeSettleFixture(t)
		armed := now.Add(-tc.ago)
		lines := append([]string{evPrompt(agentId, "#2785 watch the CI", armed.Add(-time.Minute))}, evMonitor(agentId, "mon1", tc.timeout, tc.persistent, armed)...)
		lines = append(lines, evEndTurn(agentId, "The monitor is armed. I'll wait for its report.", armed))
		f.writeMeta(agentId, "#2785 watch the CI", "", true, armed.Add(2*time.Second))
		writeSubagentTranscript(t, f, agentId, armed, lines...)
		id := paneIds(t, f, now, nil, agentId)[agentId]
		if id.State != tc.want {
			t.Errorf("%s: %s, want %s: %+v", tc.name, id.State, tc.want, id)
		}
		if tc.want == SubagentRunning && (!id.Waiting || len(id.Jobs) != 1) {
			t.Errorf("%s: it waits on its monitor: %+v", tc.name, id)
		}
	}
}

// Finding 2: a folder the agent only named (git -C), or that another listed agent works in, proves nothing of it.
func TestEvidenceTakesOnlyAFolderTheAgentRanInAndNoOtherShares(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	ticketTree := evWorktree("a2783000000000t1")
	tests := []evProc{{pid: 4500, cwd: ticketTree, files: []string{evTasksPath + "bt1.output"}}}

	// The reviewer works in the lead's folder and named the ticket's worktree with git -C; it was stopped 2 h ago.
	f := makeSettleFixture(t)
	f.write(evCase{agentId: "a2783000000000t1", desc: "#2783 ticket", wrote: now.Add(-time.Minute), lines: []string{
		evPrompt("a2783000000000t1", "#2783 build", now.Add(-time.Hour)),
		evBash("a2783000000000t1", "toolu_t", "npx vitest run", true, now.Add(-2*time.Minute)),
		evLaunched("a2783000000000t1", "toolu_t", "bt1", now.Add(-time.Minute)),
	}})
	named := `{"isSidechain":true,"type":"assistant","message":{"model":"claude-opus-5-5","content":[{"type":"tool_use","id":"toolu_g","name":"Bash","input":{"command":"git -C ` + ticketTree + ` diff origin/develop"}}]},"timestamp":"` + evStamp(now.Add(-2*time.Hour)) + `","cwd":"` + evLeadCwd + `"}`
	f.writeMeta("a2783000000000v1", "#2783 review", "", false, now.Add(-3*time.Hour))
	writeSubagentTranscript(t, f, "a2783000000000v1", now.Add(-2*time.Hour),
		strings.Replace(evPrompt("a2783000000000v1", "#2783 review the PR", now.Add(-3*time.Hour)), evWorktree("a2783000000000v1"), evLeadCwd, 1),
		named,
		`{"isSidechain":true,"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_g","type":"tool_result","content":"diff"}]},"timestamp":"`+evStamp(now.Add(-2*time.Hour))+`","cwd":"`+evLeadCwd+`"}`)
	ids := paneIds(t, f, now, tests, "a2783000000000t1")
	if id := ids["a2783000000000v1"]; id.State != SubagentQuiet {
		t.Errorf("a reviewer that only named the ticket's worktree is not at work there: %+v", id)
	}
	if id := ids["a2783000000000t1"]; id.State != SubagentRunning {
		t.Errorf("the ticket agent runs its tests: %+v", id)
	}

	// Two agents in one worktree: the one stopped 2 h ago is not credited with the other's process.
	f = makeSettleFixture(t)
	f.writeMeta("a2783000000000s1", "#2783 ticket", ticketTree, false, now.Add(-time.Hour))
	writeSubagentTranscript(t, f, "a2783000000000s1", now.Add(-time.Minute),
		evPrompt("a2783000000000s1", "#2783 build", now.Add(-time.Hour)),
		evBash("a2783000000000s1", "toolu_s", "go test ./...", false, now.Add(-time.Minute)))
	f.writeMeta("a2783000000000s2", "#2783 review", ticketTree, false, now.Add(-3*time.Hour))
	writeSubagentTranscript(t, f, "a2783000000000s2", now.Add(-2*time.Hour),
		evPrompt("a2783000000000s2", "#2783 review", now.Add(-3*time.Hour)),
		evEndTurn("a2783000000000s2", "Reviewed.", now.Add(-2*time.Hour)))
	ids = paneIds(t, f, now, []evProc{{pid: 4600, cwd: ticketTree, start: now.Add(-time.Minute)}}, "a2783000000000s1")
	if id := ids["a2783000000000s2"]; id.State != SubagentQuiet {
		t.Errorf("a shared worktree proves nothing of the agent that ended: %+v", id)
	}
	if id := ids["a2783000000000s1"]; id.State != SubagentRunning {
		t.Errorf("the agent whose command was just called still runs: %+v", id)
	}
}

// Finding 3: no window of silence. A turn that ended (its answer's stop reason) is over at once; one the lead stopped
// (TaskStop) is finished, with no finished meta; an open model request is at work until Claude Code's API timeout.
func TestEvidenceHasNoWindowOfSilence(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	const agentId = "a2783000000000k1"
	write := func(f settleFixture, last string, at time.Time) {
		f.writeMeta(agentId, "#2783 killed", evWorktree(agentId), false, now.Add(-time.Hour))
		writeSubagentTranscript(t, f, agentId, at, evPrompt(agentId, "#2783 work", now.Add(-time.Hour)), last)
	}

	f := makeSettleFixture(t)
	write(f, evEndTurn(agentId, "Done.", now.Add(-2*time.Minute)), now.Add(-2*time.Minute))
	if id := paneIds(t, f, now, nil, agentId)[agentId]; id.State != SubagentQuiet {
		t.Errorf("its answer ended the turn 2 min ago: not at work, no 10 min window: %+v", id)
	}

	f = makeSettleFixture(t)
	write(f, evAnswered(agentId, "toolu_x", now.Add(-2*time.Minute)), now.Add(-2*time.Minute))
	if id := paneIds(t, f, now, nil, agentId)[agentId]; id.State != SubagentRunning {
		t.Errorf("a tool's result 2 min ago: the model request is open: %+v", id)
	}
	stop := `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_stop","content":"stopped"}]},"toolUseResult":{"message":"Successfully stopped task: ` + agentId + ` (#2783 killed)","task_id":"` + agentId + `","task_type":"local_agent"},"timestamp":"` + evStamp(now.Add(-time.Minute)) + `"}`
	writeLines(t, f.session, `{}`, stop)
	id := paneIds(t, f, now, nil, agentId)[agentId]
	if id.State != SubagentDone || id.Ended != now.Add(-time.Minute).Truncate(time.Millisecond).UnixMilli() {
		t.Errorf("the lead's TaskStop ends it at once, its meta unfinished: %+v", id)
	}

	f = makeSettleFixture(t)
	write(f, evAnswered(agentId, "toolu_x", now.Add(-11*time.Minute)), now.Add(-11*time.Minute))
	if id := paneIds(t, f, now, nil, agentId)[agentId]; id.State != SubagentQuiet {
		t.Errorf("a model request open past Claude Code's API timeout has failed: %+v", id)
	}
}

// Finding 4: a turn whose beginning lies past the identity's 64 KiB counts from its beginning; one past the 512 KiB
// read counts from the first record read, never from the agent's first start.
func TestEvidenceTurnStartOfALongTurn(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	const agentId = "a2783000000000l1"
	read := `{"isSidechain":true,"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_r","type":"tool_result","content":"` + strings.Repeat("x", 100*1024) + `"}]},"timestamp":"` + evStamp(now.Add(-20*time.Minute)) + `"}`
	f := makeSettleFixture(t)
	f.writeMeta(agentId, "#2783 long", evWorktree(agentId), false, now.Add(-5*time.Hour))
	writeSubagentTranscript(t, f, agentId, now.Add(-time.Minute),
		evPrompt(agentId, "#2783 first task", now.Add(-5*time.Hour)),
		evEndTurn(agentId, "Done.", now.Add(-290*time.Minute)),
		evPrompt(agentId, "#2783 resume", now.Add(-30*time.Minute)),
		read, evAnswered(agentId, "toolu_y", now.Add(-time.Minute)))
	if got, want := paneIds(t, f, now, nil, agentId)[agentId].TurnStart, now.Add(-30*time.Minute).Truncate(time.Millisecond).UnixMilli(); got != want {
		t.Errorf("past 64 KiB, its turn still counts from its resume: %d, want %d", got, want)
	}

	var lines []string
	lines = append(lines, evPrompt(agentId, "#2783 first task", now.Add(-5*time.Hour)))
	for i := 0; i < 7; i++ {
		lines = append(lines, strings.Replace(read, evStamp(now.Add(-20*time.Minute)), evStamp(now.Add(-time.Duration(60-i)*time.Minute)), 1))
	}
	f = makeSettleFixture(t)
	f.writeMeta(agentId, "#2783 long", evWorktree(agentId), false, now.Add(-5*time.Hour))
	writeSubagentTranscript(t, f, agentId, now.Add(-time.Minute), lines...)
	got := paneIds(t, f, now, nil, agentId)[agentId].TurnStart
	if got == now.Add(-5*time.Hour).Truncate(time.Millisecond).UnixMilli() || got < now.Add(-60*time.Minute).UnixMilli() {
		t.Errorf("past the 512 KiB read it counts from the first record read, never from its first start: %d", got)
	}
}

// Finding 5: without the lead's process tree the files' rules hold: a finished meta with nothing pending ends, a
// Monitor past its timeout is no pending work, a command whose end never came keeps the agent waiting (nothing proves
// it gone).
func TestFilesRulesWithoutProcessTree(t *testing.T) {
	t.Parallel()
	now := time.Now()
	const agentId = "a2783000000000n1"
	a := func(f settleFixture) *ClaudeAdapter {
		return MakeClaudeAdapter([]string{filepath.Dir(filepath.Dir(f.session))})
	}

	f := makeSettleFixture(t)
	armed := now.Add(-time.Hour)
	f.writeMeta(agentId, "#2783 watch", "", true, armed.Add(2*time.Second))
	writeSubagentTranscript(t, f, agentId, armed, append(evMonitor(agentId, "mon2", "900000", false, armed), evEndTurn(agentId, "Armed.", armed))...)
	if id := identitiesById(ApplyHookSubagents(a(f).ListSubagents(f.session), nil, now))[agentId]; id.State != SubagentDone {
		t.Errorf("a Monitor past its timeout keeps nobody waiting: %+v", id)
	}

	f = makeSettleFixture(t)
	f.write(evCases(now)["waiting"])
	id := identitiesById(ApplyHookSubagents(a(f).ListSubagents(f.session), nil, now))["a2783000000000w1"]
	if id.State != SubagentRunning || !id.Waiting {
		t.Errorf("a background command with no end and no process tree to read: still waiting: %+v", id)
	}
}

// Finding 6: a worktree named through a symbolic link (/tmp on macOS) is the folder its processes report.
func TestEvidenceResolvesSymbolicLinks(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	real := t.TempDir()
	link := filepath.Join(t.TempDir(), "tree")
	if err := os.Symlink(real, link); err != nil {
		t.Skip("no symbolic link here: ", err)
	}
	resolved, err := filepath.EvalSymlinks(real)
	if err != nil {
		t.Fatal(err)
	}
	const agentId = "a2783000000000y1"
	f := makeSettleFixture(t)
	f.writeMeta(agentId, "#2783 linked", link, false, now.Add(-time.Hour))
	writeSubagentTranscript(t, f, agentId, now.Add(-time.Hour), evPrompt(agentId, "#2783 go", now.Add(-2*time.Hour)), evBash(agentId, "toolu_l", "task check:ts", false, now.Add(-time.Hour)))
	if id := paneIds(t, f, now, []evProc{{pid: 4700, cwd: resolved}}, agentId)[agentId]; id.State != SubagentRunning {
		t.Errorf("its command runs in its worktree, named through a link: %+v", id)
	}
}

// Finding 7: a longer timeout set for Claude Code keeps a long foreground command at work while its process runs.
func TestEvidenceHonoursALongerCommandTimeout(t *testing.T) {
	now := time.Now()
	called := now.Add(-15 * time.Minute)
	call := `{"isSidechain":true,"type":"assistant","message":{"model":"claude-opus-5-5","content":[{"type":"tool_use","id":"toolu_x","name":"Bash","input":{"command":"task package"}}]},"timestamp":"` + evStamp(called) + `"}`
	turn := claudeTurnFacts(splitLines(tailOf(evPrompt("a1", "go", now.Add(-time.Hour)), call)))
	state := func() string {
		id := SubagentIdentity{AgentId: "a1", evidenceFolder: evLeadCwd}
		evidenceState(&id, turn, nil, fakeEvidence(now, evProc{pid: 4800, cwd: evLeadCwd, start: called.Add(time.Second)}))
		return id.EvidenceState
	}
	if got := state(); got != SubagentQuiet {
		t.Fatalf("past the built-in 2 min, the call is over: %s", got)
	}
	t.Setenv("BASH_DEFAULT_TIMEOUT_MS", "1800000")
	t.Setenv("BASH_MAX_TIMEOUT_MS", "3600000")
	if got := state(); got != SubagentRunning {
		t.Errorf("with a 30 min default it still runs: %s", got)
	}
}

// Finding 8: a message given after its finished meta was written is a resume, at once, not a minute later.
func TestEvidenceTakesAResumeAtOnce(t *testing.T) {
	t.Parallel()
	now := time.Now()
	const agentId = "a2783000000000z1"
	f := makeSettleFixture(t)
	metaAt := now.Add(-40 * time.Second)
	f.writeMeta(agentId, "#2783 resumed", evWorktree(agentId), true, metaAt)
	writeSubagentTranscript(t, f, agentId, now.Add(-15*time.Second),
		evPrompt(agentId, "#2783 go", now.Add(-time.Hour)), evEndTurn(agentId, "Done.", metaAt.Add(-time.Second)),
		evPrompt(agentId, "One more thing.", now.Add(-20*time.Second)))
	a := MakeClaudeAdapter([]string{filepath.Dir(filepath.Dir(f.session))})
	if id := identitiesById(ApplyHookSubagents(a.ListSubagents(f.session), nil, now))[agentId]; id.Finished || id.State != SubagentRunning {
		t.Errorf("resumed 20 s ago, its meta 40 s old: at work, never finished for a minute: %+v", id)
	}
}

// Finding 9: once its work is gone, the lead's earlier "waiting" no longer stays on an agent that is at work again.
func TestSessionClearsAStaleWaiting(t *testing.T) {
	t.Parallel()
	f := makeSettleFixture(t)
	a := MakeClaudeAdapter([]string{filepath.Dir(filepath.Dir(f.session))})
	s := MakeSession()
	ended := bgWaitStart(t, f, a, s)
	// Its sweep reported and it works again, its meta still the finished one of the waiting turn.
	resumed := ended.Add(10 * time.Minute)
	writeSubagentTranscript(t, f, bgWaitAgent, resumed.Add(time.Minute),
		evPrompt(bgWaitAgent, "#9201 test sweep", at(time.Second)),
		evBash(bgWaitAgent, "toolu_sweep", "go test ./...", true, at(19*time.Minute)),
		evLaunched(bgWaitAgent, "toolu_sweep", "bsweep1", at(19*time.Minute)),
		strings.Replace(bgEndLine("bsweep1"), `"content":`, `"timestamp":"`+evStamp(resumed)+`","content":`, 1),
		evAnswered(bgWaitAgent, "toolu_z", resumed.Add(time.Minute)))
	now := resumed.Add(2 * time.Minute)
	settleWith(a, s, f.session, now, fakeEvidence(now))
	sa := settledSubagent(t, s, "#9201 test sweep")
	if sa.State != SubagentRunning || sa.Waiting {
		t.Errorf("at work in its resumed turn, waiting for nothing: %+v", sa)
	}
	if work := s.Subagents(); len(work) != 1 || work[0].Waiting {
		t.Errorf("no surface says it waits: %+v", work)
	}
}
