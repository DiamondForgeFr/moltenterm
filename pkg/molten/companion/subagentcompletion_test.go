// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #2886: a background sub-agent finished, the lead was notified that it completed, and every surface still showed it
// "waiting for its command": its last command never reported its end in its own files (a PreToolUse with no
// PostToolUse, a background launch with no notification). The lead's notification is evidence of its end, as much as a
// SubagentStop; without any, the row turns to "last seen" once no request of its turn can still be open, on the clock
// of the test.

const doneAgent = "a2886000000000d1"

// leadNotice is the task notification Claude Code writes into the lead's transcript for a sub-agent.
func leadNotice(agentId string, status string, summary string, at time.Time) string {
	return `{"type":"user","message":{"role":"user","content":"<task-notification>\n<task-id>` + agentId + `</task-id>\n<tool-use-id>toolu_` + agentId + `</tool-use-id>\n<status>` + status + `</status>\n<summary>` + summary + `</summary>\n</task-notification>"},"sessionId":"s","timestamp":"` + evStamp(at) + `"}`
}

// writeLead writes the lead's transcript, last written at when.
func writeLead(t *testing.T, f settleFixture, when time.Time, lines ...string) {
	t.Helper()
	writeLines(t, f.session, append([]string{`{}`}, lines...)...)
	if err := os.Chtimes(f.session, when, when); err != nil {
		t.Fatal(err)
	}
}

// writeDoneAgent is the sub-agent of the ticket: its meta finished, its last turn a background command whose end never
// came back to its transcript, then a foreground command that got its PreToolUse and nothing after.
func writeDoneAgent(f settleFixture, now time.Time) {
	f.t.Helper()
	h := func(d time.Duration) time.Time { return now.Add(-d) }
	f.writeMeta(doneAgent, "#2886 build", evWorktree(doneAgent), true, h(108*time.Minute))
	writeSubagentTranscript(f.t, f, doneAgent, h(108*time.Minute),
		evPrompt(doneAgent, "#2886 build the fix", h(3*time.Hour)),
		evBash(doneAgent, "toolu_bg", "gh pr checks 2890 --watch", true, h(110*time.Minute)),
		evLaunched(doneAgent, "toolu_bg", "bpr2890", h(110*time.Minute)),
		evBash(doneAgent, "toolu_fg", "git status", false, h(108*time.Minute)))
}

func TestLeadCompletionEndsASubagentWhoseLastCommandNeverReported(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	// A process left in its worktree (a language server, a watcher) is all that held it "waiting for its command".
	left := []evProc{{pid: 4700, cwd: evWorktree(doneAgent), start: now.Add(-2 * time.Hour)}}

	f := makeSettleFixture(t)
	writeDoneAgent(f, now)
	writeLead(t, f, now.Add(-107*time.Minute), leadNotice(doneAgent, "completed", `Agent \"#2886 build\" is waiting on its own background work`, now.Add(-108*time.Minute)))
	m, reg := evManager(t, f, now, left)
	id := identitiesById(m.PaneSubagents("lead-2783", evHook(f, doneAgent, now)))[doneAgent]
	if id.State != SubagentRunning || !id.Waiting || len(id.Jobs) != 1 || id.Jobs[0].Kind != molten.JobCommand {
		t.Fatalf("before the lead's completion it waits for its command, as the ticket showed: %+v", id)
	}

	writeLead(t, f, now.Add(-100*time.Minute),
		leadNotice(doneAgent, "completed", `Agent \"#2886 build\" is waiting on its own background work`, now.Add(-108*time.Minute)),
		leadNotice(doneAgent, "completed", `Agent \"#2886 build\" completed`, now.Add(-100*time.Minute)))
	id = identitiesById(m.PaneSubagents("lead-2783", evHook(f, doneAgent, now)))[doneAgent]
	if id.State != SubagentDone || id.Waiting || len(id.Jobs) != 0 {
		t.Fatalf("the lead's completion ends it, its pending command with it: %+v", id)
	}
	if id.Ended != now.Add(-100*time.Minute).Truncate(time.Millisecond).UnixMilli() {
		t.Errorf("it ended when the lead was told: %d", id.Ended)
	}
	// Every surface reads the registry: Agents at work, the lead's "working in the background", the milestone's holds.
	if work := reg.Get("lead-2783"); len(work) != 0 {
		t.Errorf("no surface shows it at work: %+v", work)
	}
	if !reg.Ended("lead-2783", doneAgent) {
		t.Errorf("a hook's start without its stop no longer counts it")
	}
}

// Without the lead's process tree the files' rules hold, and the lead's completion still ends it.
func TestLeadCompletionEndsItWithoutProcessTree(t *testing.T) {
	t.Parallel()
	now := time.Now()
	f := makeSettleFixture(t)
	writeDoneAgent(f, now)
	writeLead(t, f, now.Add(-100*time.Minute), leadNotice(doneAgent, "completed", `Agent \"#2886 build\" completed`, now.Add(-100*time.Minute)))
	m, reg := evManager(t, f, now, nil)
	m.procTable = nil
	id := identitiesById(m.PaneSubagents("lead-2783", evHook(f, doneAgent, now)))[doneAgent]
	if id.Evidence || id.State != SubagentDone || id.Waiting || len(id.Jobs) != 0 {
		t.Fatalf("the lead's completion is evidence of its end with no process tree to read: %+v", id)
	}
	if len(reg.Get("lead-2783")) != 0 || !reg.Ended("lead-2783", doneAgent) {
		t.Errorf("and every surface says so: %+v", reg.Get("lead-2783"))
	}
}

// A message given after the lead's completion (SendMessage) is a new turn: the earlier end does not hold it.
func TestLeadCompletionBeforeAResumeEndsNothing(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	f := makeSettleFixture(t)
	f.writeMeta(doneAgent, "#2886 build", evWorktree(doneAgent), false, now.Add(-time.Minute))
	writeSubagentTranscript(t, f, doneAgent, now.Add(-time.Minute),
		evPrompt(doneAgent, "#2886 build the fix", now.Add(-3*time.Hour)),
		evEndTurn(doneAgent, "Done.", now.Add(-2*time.Hour)),
		evPrompt(doneAgent, "Rebase on develop.", now.Add(-2*time.Minute)),
		evAnswered(doneAgent, "toolu_r", now.Add(-time.Minute)))
	writeLead(t, f, now.Add(-time.Minute), leadNotice(doneAgent, "completed", `Agent \"#2886 build\" completed`, now.Add(-2*time.Hour)))
	if id := paneIds(t, f, now, nil, doneAgent)[doneAgent]; id.State != SubagentRunning {
		t.Errorf("resumed after the completion, it works: %+v", id)
	}
}

// With no completion and no process left, an open request of its turn holds it only within its bound, on the test's
// clock: a background launch that got its PreToolUse and no result within Claude Code's API timeout, a foreground
// command in its own worktree only while a process runs there.
func TestUnreportedCallTurnsToLastSeenAfterItsBound(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	start := time.Now()
	for _, tc := range []struct {
		name       string
		background bool
		after      time.Duration
		want       string
	}{
		{"background launch, within the API timeout", true, 5 * time.Minute, SubagentRunning},
		{"background launch, past the API timeout", true, apiRequestTimeout + time.Minute, SubagentQuiet},
		{"foreground command, just called", false, 30 * time.Second, SubagentRunning},
		{"foreground command, no process in its worktree", false, 2 * time.Minute, SubagentQuiet},
		{"foreground command, hours later", false, 2 * time.Hour, SubagentQuiet},
	} {
		f := makeSettleFixture(t)
		called := start
		f.writeMeta(doneAgent, "#2886 build", evWorktree(doneAgent), false, called)
		writeSubagentTranscript(t, f, doneAgent, called,
			evPrompt(doneAgent, "#2886 build the fix", called.Add(-time.Hour)),
			evBash(doneAgent, "toolu_x", "npx vitest run", tc.background, called))
		now := called.Add(tc.after)
		m, reg := evManager(t, f, now, nil)
		id := identitiesById(m.PaneSubagents("lead-2783", evHook(f, doneAgent, now)))[doneAgent]
		if id.State != tc.want {
			t.Errorf("%s: %s, want %s: %+v", tc.name, id.State, tc.want, id)
		}
		if atWork := len(reg.Get("lead-2783")) == 1; atWork != (tc.want == SubagentRunning) {
			t.Errorf("%s: the surfaces count it at work only with a request open: %+v", tc.name, reg.Get("lead-2783"))
		}
		if tc.want == SubagentQuiet && !reg.Ended("lead-2783", doneAgent) {
			t.Errorf("%s: a hook's PreToolUse with no PostToolUse no longer counts it", tc.name)
		}
	}
}

func TestLeadStopsOfReadsEveryEnd(t *testing.T) {
	t.Parallel()
	base := time.Now()
	at := func(m int) time.Time { return base.Add(time.Duration(m) * time.Minute) }
	ms := func(m int) int64 { return at(m).Truncate(time.Millisecond).UnixMilli() }
	tail := strings.Join([]string{
		leadNotice("a1", "completed", "Agent finished", at(1)),
		leadNotice("a2", "completed", "Agent is waiting on its own background work", at(2)),
		leadNotice("a3", "completed", "Agent finished", at(3)),
		leadNotice("a3", "completed", "Agent is waiting on its own background work", at(4)),
		leadNotice("a4", "failed", "Agent failed", at(5)),
		leadNotice("a5", "running", "Agent runs", at(6)),
		`{"type":"user","message":{"role":"user","content":"<task-notification>\n<task-id>a6</task-id>\n<task-id>a7</task-id>\n<status>stopped</status>\n<summary>2 background agents did not finish before the previous session ended</summary>\n</task-notification>"},"timestamp":"` + evStamp(at(7)) + `"}`,
	}, "\n")
	ends, reopened := leadStopsOf([]byte(tail))
	for id, want := range map[string]leadEnd{"a1": {at: ms(1)}, "a4": {at: ms(5)}, "a6": {at: ms(7), stopped: true}, "a7": {at: ms(7), stopped: true}} {
		if ends[id] != want {
			t.Errorf("%s ended with %+v, want %+v", id, ends[id], want)
		}
	}
	for _, id := range []string{"a2", "a3", "a5"} {
		if _, ok := ends[id]; ok {
			t.Errorf("%s waits on its own work or runs: no end", id)
		}
	}
	if reopened["a3"] != ms(4) {
		t.Errorf("a3's latest notification reopens it: %+v", reopened)
	}

	// A later part of the transcript keeps the ends read before, unless it reopens them.
	merged := mergeLeadEnds(ends, map[string]leadEnd{"a8": {at: ms(9)}}, map[string]int64{"a1": ms(8)})
	if _, ok := merged["a1"]; ok || merged["a4"].at != ms(5) || merged["a8"].at != ms(9) {
		t.Errorf("merged ends: %+v", merged)
	}
}

// A busy lead writes past the part read: an end read before stays known while the transcript grows.
func TestLeadCompletionOutlivesTheTailRead(t *testing.T) {
	t.Parallel()
	now := time.Now()
	f := makeSettleFixture(t)
	notice := leadNotice(doneAgent, "completed", "Agent completed", now.Add(-time.Hour))
	writeLead(t, f, now.Add(-time.Hour), notice)
	if claudeLeadStops(f.session)[doneAgent].at == 0 {
		t.Fatalf("the completion is read")
	}
	filler := `{"type":"assistant","message":{"content":[{"type":"text","text":"` + strings.Repeat("y", 64*1024) + `"}]}}`
	lines := []string{notice}
	for i := 0; i < 10; i++ {
		lines = append(lines, filler)
	}
	writeLead(t, f, now, lines...)
	if claudeLeadStops(f.session)[doneAgent].at == 0 {
		t.Errorf("past 512 KiB of later records, the completion is still known")
	}
}
