// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/proctree"
	"github.com/wavetermdev/waveterm/pkg/molten/subagentwork"
)

// #2783: a Claude Code sub-agent is at work only on evidence, a turn in progress or background work of its own that is
// alive, and its durations count from its current turn. Invented sessions in the shapes Claude Code writes (a
// sub-agent's meta file and transcript, the lead's task notifications) and an invented process table: the lead's
// process, its MCP server in the lead's folder, and the commands its sub-agents left.

const (
	evLeadPid   = 4100
	evLeadCwd   = "/work/demo"
	evTasksPath = "/private/tmp/claude-501/-work-demo/" + settleSessionId + "/tasks/"
)

// evProc is a process of the invented table: a child of the lead unless ppid says otherwise, started long ago unless
// start says when.
type evProc struct {
	pid   int32
	ppid  int32
	cwd   string
	files []string
	start time.Time
	// name: the kernel's short name, zsh unless given.
	name string
}

// evTable is the lead's process tree with the given processes under it, plus its MCP server, which always runs in the
// lead's folder and started with it.
type evTable struct {
	table *proctree.Table
	cwd   func(pid int32) string
	files func(pid int32) []string
}

func makeEvTable(procs ...evProc) evTable {
	all := append([]evProc{{pid: evLeadPid + 1, cwd: evLeadCwd}}, procs...)
	list := []proctree.Proc{{Pid: evLeadPid, Ppid: 1, Pgid: evLeadPid, Name: "claude", StartMs: 1_000}}
	cwds := map[int32]string{evLeadPid: evLeadCwd}
	files := map[int32][]string{}
	for _, p := range all {
		ppid := p.ppid
		if ppid == 0 {
			ppid = evLeadPid
		}
		start := int64(2_000)
		if !p.start.IsZero() {
			start = p.start.UnixMilli()
		}
		name := p.name
		if name == "" {
			name = "zsh"
		}
		list = append(list, proctree.Proc{Pid: p.pid, Ppid: ppid, Pgid: p.pid, Name: name, StartMs: start})
		cwds[p.pid], files[p.pid] = p.cwd, p.files
	}
	return evTable{
		table: proctree.MakeTable(list),
		cwd:   func(pid int32) string { return cwds[pid] },
		files: func(pid int32) []string { return files[pid] },
	}
}

// fakeEvidence is the evidence of that tree at now, on every platform (the tests do not read a real table).
func fakeEvidence(now time.Time, procs ...evProc) *workEvidence {
	t := makeEvTable(procs...)
	return &workEvidence{
		now: now.UnixMilli(), table: t.table, lead: evLeadPid, cwd: t.cwd, openFiles: t.files,
		cwds: map[int32]string{}, files: map[int32][]string{}, resolved: map[string]string{}, shared: map[string]bool{},
	}
}

func evWorktree(agentId string) string {
	return "/work/demo/.claude/worktrees/agent-" + agentId
}

func evStamp(at time.Time) string {
	return at.UTC().Format("2006-01-02T15:04:05.000Z")
}

// Records of a sub-agent's transcript as Claude Code writes them.
func evPrompt(agentId string, text string, at time.Time) string {
	quoted, _ := json.Marshal(text)
	return `{"parentUuid":null,"isSidechain":true,"agentId":"` + agentId + `","type":"user","message":{"role":"user","content":` + string(quoted) + `},"uuid":"u1","timestamp":"` + evStamp(at) + `","cwd":"` + evWorktree(agentId) + `"}`
}

func evText(agentId string, text string, at time.Time) string {
	quoted, _ := json.Marshal(text)
	return `{"isSidechain":true,"agentId":"` + agentId + `","type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"text","text":` + string(quoted) + `}]},"uuid":"a1","timestamp":"` + evStamp(at) + `","cwd":"` + evWorktree(agentId) + `"}`
}

func evBash(agentId string, toolId string, command string, background bool, at time.Time) string {
	quoted, _ := json.Marshal(command)
	bg := ""
	if background {
		bg = `,"run_in_background":true`
	}
	return `{"isSidechain":true,"agentId":"` + agentId + `","type":"assistant","message":{"model":"claude-opus-5-5","role":"assistant","content":[{"type":"tool_use","id":"` + toolId + `","name":"Bash","input":{"command":` + string(quoted) + `,"description":"run"` + bg + `}}]},"uuid":"a2","timestamp":"` + evStamp(at) + `","cwd":"` + evWorktree(agentId) + `"}`
}

func evLaunched(agentId string, toolId string, taskId string, at time.Time) string {
	return `{"isSidechain":true,"agentId":"` + agentId + `","type":"user","message":{"role":"user","content":[{"tool_use_id":"` + toolId + `","type":"tool_result","content":"Command running in background with ID: ` + taskId + `. Output is being written to: ` + evTasksPath + taskId + `.output","is_error":false}]},"uuid":"u2","timestamp":"` + evStamp(at) + `","toolUseResult":{"stdout":"","stderr":"","interrupted":false,"backgroundTaskId":"` + taskId + `"},"cwd":"` + evWorktree(agentId) + `"}`
}

func evAnswered(agentId string, toolId string, at time.Time) string {
	return `{"isSidechain":true,"agentId":"` + agentId + `","type":"user","message":{"role":"user","content":[{"tool_use_id":"` + toolId + `","type":"tool_result","content":"ok","is_error":false}]},"uuid":"u3","timestamp":"` + evStamp(at) + `","toolUseResult":{"stdout":"ok","stderr":"","interrupted":false},"cwd":"` + evWorktree(agentId) + `"}`
}

// evCase is one sub-agent of the invented session: its meta and its transcript, last written at wrote.
type evCase struct {
	agentId  string
	desc     string
	finished bool
	wrote    time.Time
	lines    []string
}

func (f settleFixture) write(c evCase) {
	f.t.Helper()
	f.agent(c.agentId, "toolu_"+c.agentId, c.desc, c.finished, c.wrote.Add(2*time.Second), time.Time{})
	writeSubagentTranscript(f.t, f, c.agentId, c.wrote, c.lines...)
}

// The five cases of the ticket, at now.
func evCases(now time.Time) map[string]evCase {
	h := func(d time.Duration) time.Time { return now.Add(-d) }
	return map[string]evCase{
		// B: ended normally, its work reported.
		"ended": {agentId: "a2783000000000e1", desc: "#2767 resources B", finished: true, wrote: h(2 * time.Hour), lines: []string{
			evPrompt("a2783000000000e1", "#2767 build resources B", h(3*time.Hour)),
			evBash("a2783000000000e1", "toolu_e1", "go test ./pkg/...", false, h(150*time.Minute)),
			evAnswered("a2783000000000e1", "toolu_e1", h(140*time.Minute)),
			evText("a2783000000000e1", "PR #2776 is open, Local CI green.", h(2*time.Hour)),
		}},
		// Its last turn ended on "waiting on its own background work": a launch and no end after it.
		"waiting": {agentId: "a2783000000000w1", desc: "#2769 resources D", finished: true, wrote: h(2 * time.Hour), lines: []string{
			evPrompt("a2783000000000w1", "#2769 build resources D", h(3*time.Hour)),
			evBash("a2783000000000w1", "toolu_w1", "npx vitest run", true, h(125*time.Minute)),
			evLaunched("a2783000000000w1", "toolu_w1", "b7k2w1", h(125*time.Minute)),
			evText("a2783000000000w1", "The tests run in the background. I'll wait for their notification.", h(2*time.Hour)),
		}},
		// D and H: its last tool call is a command that never got a result.
		"unanswered": {agentId: "a2783000000000u1", desc: "#2773 resources H", finished: false, wrote: h(124 * time.Minute), lines: []string{
			evPrompt("a2783000000000u1", "#2773 build resources H", h(3*time.Hour)),
			evBash("a2783000000000u1", "toolu_u1", "task check:ts", false, h(124*time.Minute)),
		}},
		// #2771: idle for hours between two turns, resumed by SendMessage a few minutes ago.
		"resumed": {agentId: "a2783000000000r1", desc: "#2771 resources F", finished: false, wrote: h(time.Minute), lines: []string{
			evPrompt("a2783000000000r1", "#2771 build resources F", h(5*time.Hour)),
			evText("a2783000000000r1", "Done, PR #2780 is a draft.", h(290*time.Minute)),
			evPrompt("a2783000000000r1", "Rebase on develop and run the affected tests again.", h(3*time.Minute)),
			evBash("a2783000000000r1", "toolu_r1", "git fetch origin develop", false, h(2*time.Minute)),
			evAnswered("a2783000000000r1", "toolu_r1", h(time.Minute)),
		}},
	}
}

// evManager reads the invented session for block "lead-2783", its lead's process tree being procs.
func evManager(t *testing.T, f settleFixture, now time.Time, procs []evProc) (*Manager, *subagentwork.Registry) {
	t.Helper()
	m, reg := leadManager(t, filepath.Dir(filepath.Dir(f.session)))
	m.now = func() time.Time { return now }
	m.runOf = func(blockId string) (molten.AgentRunInfo, bool) {
		return molten.AgentRunInfo{BlockId: blockId, Agent: molten.AgentIdClaude, Running: true, Started: now.Add(-6 * time.Hour).UnixMilli(), Pid: evLeadPid}, true
	}
	tree := makeEvTable(procs...)
	m.procTable = func() (*proctree.Table, error) { return tree.table, nil }
	m.procCwd, m.openFiles = tree.cwd, tree.files
	return m, reg
}

func evHook(f settleFixture, agentId string, now time.Time) []SubagentHookEvent {
	return []SubagentHookEvent{{AgentSubagentRequest: molten.AgentSubagentRequest{
		BlockId: "lead-2783", Agent: molten.AgentIdClaude, Event: molten.SubagentEventStart, AgentId: agentId,
		TranscriptPath: filepath.Join(f.subs, "agent-"+agentId+".jsonl"),
	}, At: now.Add(-3 * time.Hour).UnixMilli()}}
}

func TestEvidenceSettlesEverySubagentOfTheLead(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	now := time.Now()
	cases := evCases(now)
	run := func(t *testing.T, procs []evProc) (map[string]SubagentIdentity, *subagentwork.Registry) {
		f := makeSettleFixture(t)
		for _, c := range cases {
			f.write(c)
		}
		m, reg := evManager(t, f, now, procs)
		return identitiesById(m.PaneSubagents("lead-2783", evHook(f, cases["ended"].agentId, now))), reg
	}

	ids, reg := run(t, nil)
	for name, want := range map[string]string{"ended": SubagentDone, "waiting": SubagentDone, "unanswered": SubagentQuiet, "resumed": SubagentRunning} {
		id := ids[cases[name].agentId]
		if id.State != want || !id.Evidence {
			t.Errorf("%s, no process left: %s, want %s: %+v", name, id.State, want, id)
		}
		if want != SubagentRunning && (id.Waiting || len(id.Jobs) != 0) {
			t.Errorf("%s waits for nothing: %+v", name, id)
		}
	}
	work := workById(reg.Get("lead-2783"))
	if len(work) != 1 || work[cases["resumed"].agentId].Id == "" {
		t.Fatalf("only the resumed agent is at work, for every surface that reads the registry: %+v", work)
	}
	if got, want := work[cases["resumed"].agentId].Started, now.Add(-3*time.Minute).Truncate(time.Millisecond).UnixMilli(); got != want {
		t.Errorf("its duration counts from its resume, not from its first start 5 h ago: %d, want %d", got, want)
	}
	for _, name := range []string{"ended", "waiting", "unanswered"} {
		if !reg.Ended("lead-2783", cases[name].agentId) {
			t.Errorf("%s is read as not at work, so a hook's start without its stop does not count it", name)
		}
	}

	// The same session while the background tests still run: the command writing the task's output is alive.
	ids, reg = run(t, []evProc{{pid: 4200, cwd: evLeadCwd, files: []string{"/dev/null", evTasksPath + "b7k2w1.output"}}})
	waiting := ids[cases["waiting"].agentId]
	if waiting.State != SubagentRunning || !waiting.Waiting || len(waiting.Jobs) != 1 || waiting.Jobs[0].Kind != molten.JobVitest {
		t.Fatalf("with its tests alive it waits for them: %+v", waiting)
	}
	if w := workById(reg.Get("lead-2783"))[cases["waiting"].agentId]; !w.Waiting || len(w.Jobs) != 1 {
		t.Errorf("and every surface says so: %+v", w)
	}
}

func TestEvidenceOfAProcessInTheSubagentsOwnWorktree(t *testing.T) {
	t.Parallel()
	if !evidenceSupported {
		t.Skip("the process table's open files are not read on this platform")
	}
	now := time.Now()
	f := makeSettleFixture(t)
	c := evCases(now)["unanswered"]
	f.write(c)
	// A process of its own worktree: the command it runs in the foreground, its output not a task's.
	m, _ := evManager(t, f, now, []evProc{{pid: 4300, ppid: evLeadPid + 1, cwd: evWorktree(c.agentId) + "/frontend"}})
	if id := identitiesById(m.PaneSubagents("lead-2783", evHook(f, c.agentId, now)))[c.agentId]; id.State != SubagentRunning {
		t.Errorf("a command running in its own worktree is a turn in progress: %+v", id)
	}
	// The lead's MCP server runs in the lead's folder, which holds the worktree: it proves nothing of the sub-agent.
	m, _ = evManager(t, f, now, nil)
	if id := identitiesById(m.PaneSubagents("lead-2783", evHook(f, c.agentId, now)))[c.agentId]; id.State != SubagentQuiet {
		t.Errorf("the lead's own processes are no sub-agent's work: %+v", id)
	}
}

// An open foreground command of a sub-agent with no folder of its own (it works in the lead's folder): a process of the
// lead started since the call, in that folder, within the command's timeout.
func TestEvidenceOfAForegroundCommandWithinItsTimeout(t *testing.T) {
	t.Parallel()
	now := time.Now()
	cases := []struct {
		name  string
		ago   time.Duration
		input string
		proc  bool
		want  string
	}{
		{"just called, its process not yet seen", 30 * time.Second, "", false, SubagentRunning},
		{"its process runs, within the default timeout", 90 * time.Second, "", true, SubagentRunning},
		{"its process runs, within a 10 min timeout", 9 * time.Minute, `,"timeout":600000`, true, SubagentRunning},
		{"no process started since the call", 5 * time.Minute, `,"timeout":600000`, false, SubagentQuiet},
		{"past its timeout, whatever runs there", 2 * time.Hour, `,"timeout":600000`, true, SubagentQuiet},
	}
	for _, tc := range cases {
		called := now.Add(-tc.ago)
		call := `{"isSidechain":true,"type":"assistant","message":{"model":"claude-opus-5-5","content":[{"type":"tool_use","id":"toolu_x","name":"Bash","input":{"command":"go test ./..."` + tc.input + `}}]},"timestamp":"` + evStamp(called) + `"}`
		turn := claudeTurnFacts(splitLines(tailOf(evPrompt("a1", "go", now.Add(-3*time.Hour)), call)))
		var procs []evProc
		if tc.proc {
			procs = append(procs, evProc{pid: 4400, cwd: evLeadCwd, start: called.Add(time.Second)})
		}
		id := SubagentIdentity{AgentId: "a1", evidenceFolder: evLeadCwd}
		evidenceState(&id, turn, nil, fakeEvidence(now, procs...))
		if id.EvidenceState != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, id.EvidenceState, tc.want)
		}
	}
}

func TestTurnStartIsTheLatestMessageTheAgentWasGiven(t *testing.T) {
	t.Parallel()
	now := time.Now()
	c := evCases(now)["resumed"]
	turn := claudeTurnFacts(splitLines(tailOf(c.lines...)))
	if want := now.Add(-3 * time.Minute).Truncate(time.Millisecond).UnixMilli(); turn.start != want {
		t.Errorf("the SendMessage that resumed it: %d, want %d", turn.start, want)
	}
	woke := now.Add(-10 * time.Minute)
	notification := `{"isSidechain":true,"type":"user","message":{"role":"user","content":"<task-notification>\n<task-id>b9</task-id>\n<status>completed</status>\n<summary>Background command finished</summary>\n</task-notification>"},"timestamp":"` + evStamp(woke) + `"}`
	if got := claudeTurnFacts(splitLines(tailOf(c.lines[0], notification))).start; got != woke.Truncate(time.Millisecond).UnixMilli() {
		t.Errorf("the notification that its own background work ended wakes it: %d", got)
	}
	results := tailOf(c.lines[0], evAnswered("a", "toolu_r1", now))
	if got := claudeTurnFacts(splitLines(results)).start; got != now.Add(-5*time.Hour).Truncate(time.Millisecond).UnixMilli() {
		t.Errorf("a tool's result starts no turn: %d", got)
	}
}

// The companion's own reading of the lead (the milestone block): a sub-agent the lead was told "is waiting on its own
// background work", and that never notified again (B).
func TestSessionEndsAWaitingSubagentOnceItsWorkIsGone(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name  string
		procs []evProc
		want  string
	}{
		{"no process left", nil, SubagentDone},
		{"its sweep still runs", []evProc{{pid: 4200, cwd: evLeadCwd, files: []string{evTasksPath + "bsweep1.output"}}}, SubagentRunning},
	} {
		f := makeSettleFixture(t)
		a := MakeClaudeAdapter([]string{filepath.Dir(filepath.Dir(f.session))})
		s := MakeSession()
		bgWaitStart(t, f, a, s)
		now := at(7 * time.Hour)
		settleWith(a, s, f.session, now, fakeEvidence(now, tc.procs...))
		sa := settledSubagent(t, s, "#9201 test sweep")
		if sa.State != tc.want {
			t.Errorf("%s: %s, want %s: %+v", tc.name, sa.State, tc.want, sa)
		}
		if running := len(s.runningSubagents()); (running == 1) != (tc.want == SubagentRunning) {
			t.Errorf("%s: the milestone's tickets count it at work only with its work alive: %d", tc.name, running)
		}
	}
}

// Without the lead's process tree (another computer, a platform whose table is not read), the files still settle B:
// its meta is finished and its transcript shows the work it waited on ended, so the lead's "waiting" no longer holds it.
func TestSessionEndsAWaitingSubagentWhoseWorkReportedWithoutEvidence(t *testing.T) {
	t.Parallel()
	f := makeSettleFixture(t)
	a := MakeClaudeAdapter([]string{filepath.Dir(filepath.Dir(f.session))})
	s := MakeSession()
	ended := bgWaitStart(t, f, a, s)
	writeSubagentTranscript(t, f, bgWaitAgent, ended.Add(40*time.Minute),
		evPrompt(bgWaitAgent, "#9201 test sweep", at(time.Second)),
		evBash(bgWaitAgent, "toolu_sweep", "go test ./...", true, at(19*time.Minute)),
		evLaunched(bgWaitAgent, "toolu_sweep", "bsweep1", at(19*time.Minute)),
		bgEndLine("bsweep1"),
		evText(bgWaitAgent, "The sweep is green. Done.", ended.Add(40*time.Minute)))
	f.agent(bgWaitAgent, "toolu_bgwait", "#9201 test sweep", true, ended.Add(40*time.Minute+time.Second), time.Time{})
	settle(a, s, f.session, ended.Add(45*time.Minute))
	if sa := settledSubagent(t, s, "#9201 test sweep"); sa.State != SubagentDone {
		t.Fatalf("its work reported and its turn ended: done, though no notification came: %+v", sa)
	}
}

// A sub-agent idle for hours between two turns counts from its resume (#2771, #2772), Claude Code's SendMessage and
// Codex's follow-up alike: both wake it in the lead's records.
func TestSessionDurationCountsFromTheCurrentTurn(t *testing.T) {
	t.Parallel()
	s := MakeSession()
	start := at(0)
	s.StartSubagent("toolu_f", "#2771 resources F", "sf-build", "", "", true, start.UnixMilli())
	s.SetSubagentId("toolu_f", "a2783000000000r1")
	s.EndSubagent("a2783000000000r1", "completed")
	if got := s.Subagents()[0]; got.State != SubagentDone || got.Since != 0 {
		t.Fatalf("a finished agent has no current turn: %+v", got)
	}
	resumed := at(4*time.Hour + 45*time.Minute)
	s.WakeSubagent("a2783000000000r1", resumed.UnixMilli())
	got := s.Subagents()[0]
	if got.State != SubagentRunning || got.Since != resumed.UnixMilli() || got.Started != start.UnixMilli() {
		t.Errorf("resumed, it counts from its resume; its first start stays its start: %+v", got)
	}

	// Its own transcript names a later turn than the lead's records (a message queued while it ran).
	f := makeSettleFixture(t)
	a := MakeClaudeAdapter([]string{filepath.Dir(filepath.Dir(f.session))})
	s = MakeSession()
	parseLines(t, a, s, startLines("toolu_r1", "a2783000000000r1", "#2771 resources F", 0)...)
	turn := at(5*time.Hour - 3*time.Minute)
	f.write(evCase{agentId: "a2783000000000r1", desc: "#2771 resources F", wrote: at(5*time.Hour - time.Minute), lines: []string{
		evPrompt("a2783000000000r1", "#2771 build resources F", at(time.Second)),
		evText("a2783000000000r1", "Done, PR #2780 is a draft.", at(10*time.Minute)),
		evPrompt("a2783000000000r1", "Rebase on develop.", turn),
		evText("a2783000000000r1", "Rebasing.", at(5*time.Hour-time.Minute)),
	}})
	settleWith(a, s, f.session, at(5*time.Hour), fakeEvidence(at(5*time.Hour)))
	if got := settledSubagent(t, s, "#2771 resources F"); got.State != SubagentRunning || got.Since != turn.UnixMilli() {
		t.Errorf("its turn began with the message that resumed it: %+v", got)
	}
}
