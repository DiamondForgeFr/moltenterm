// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"strings"
	"testing"
	"time"
)

// #3169: a sub-agent its lead or the developer stopped read "quiet", as one that gives no more sign. Stopped is said on
// evidence only: the lead's transcript tells the stop, wherever it lies in it, or the Codex turn was aborted.

const stoppedAgent = "a3169000000000s1"

func leadTaskStop(agentId string, at time.Time) string {
	return `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_stop","content":"stopped"}]},"toolUseResult":{"message":"Successfully stopped task: ` + agentId + ` (#41 build)","task_id":"` + agentId + `","task_type":"local_agent"},"timestamp":"` + evStamp(at) + `"}`
}

// leadFiller is more of a lead's own records than the last part that used to be read (512 KiB).
func leadFiller() []string {
	var lines []string
	for i := 0; i < 10; i++ {
		lines = append(lines, `{"type":"assistant","message":{"content":[{"type":"text","text":"`+strings.Repeat("y", 64*1024)+`"}]}}`)
	}
	return lines
}

// writeSilentAgent is a sub-agent whose own files say nothing after a tool's answer, long ago.
func writeSilentAgent(t *testing.T, f settleFixture, now time.Time) {
	t.Helper()
	f.writeMeta(stoppedAgent, "#41 build", evWorktree(stoppedAgent), false, now.Add(-3*time.Hour))
	writeSubagentTranscript(t, f, stoppedAgent, now.Add(-2*time.Hour),
		evPrompt(stoppedAgent, "#41 build it", now.Add(-3*time.Hour)), evAnswered(stoppedAgent, "toolu_x", now.Add(-2*time.Hour)))
}

func TestSubagentStoppedByItsLeadReadsStopped(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	stopAt := now.Add(-90 * time.Minute)
	stopMs := stopAt.Truncate(time.Millisecond).UnixMilli()
	for _, tc := range []struct {
		name    string
		lead    []string
		state   string
		stopped bool
		ended   int64
	}{
		{"nothing said of its end", nil, SubagentQuiet, false, 0},
		{"TaskStop", []string{leadTaskStop(stoppedAgent, stopAt)}, SubagentDone, true, stopMs},
		{"killed", []string{leadNotice(stoppedAgent, "killed", "Agent was stopped", stopAt)}, SubagentDone, true, stopMs},
		{"stopped", []string{leadNotice(stoppedAgent, "stopped", "Agent was stopped", stopAt)}, SubagentDone, true, stopMs},
		{"completed", []string{leadNotice(stoppedAgent, "completed", "Agent completed", stopAt)}, SubagentDone, false, stopMs},
		{"failed", []string{leadNotice(stoppedAgent, "failed", "Agent failed", stopAt)}, SubagentDone, false, stopMs},
		{"TaskStop, then a busy lead, read for the first time", append([]string{leadTaskStop(stoppedAgent, stopAt)}, leadFiller()...), SubagentDone, true, stopMs},
		{"another agent stopped", []string{leadTaskStop("a3169000000000s2", stopAt)}, SubagentQuiet, false, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f := makeSettleFixture(t)
			writeSilentAgent(t, f, now)
			writeLead(t, f, now.Add(-time.Minute), tc.lead...)
			id := paneIds(t, f, now, nil, stoppedAgent)[stoppedAgent]
			if id.State != tc.state || id.Stopped != tc.stopped || id.Ended != tc.ended {
				t.Errorf("state %s stopped %v ended %d, want %s %v %d", id.State, id.Stopped, id.Ended, tc.state, tc.stopped, tc.ended)
			}
		})
	}
}

// leadCallResult is the lead's answer to the call that started an agent.
func leadCallResult(agentId string, failed bool, at time.Time) string {
	end := `"content":"Async agent launched"}]},"toolUseResult":{"status":"async_launched"}`
	if failed {
		end = `"content":"[Request interrupted by user for tool use]","is_error":true}]},"toolUseResult":"Error: interrupted"`
	}
	return `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_` + agentId + `",` + end + `,"timestamp":"` + evStamp(at) + `"}`
}

// #3203: a permission request of a sub-agent is over once something written says the sub-agent is, and never because it went
// quiet: it is quiet while its dialog waits.
func TestTheGateLearnsThatASubagentIsOver(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	stopAt := now.Add(-90 * time.Minute)
	stopMs := stopAt.Truncate(time.Millisecond).UnixMilli()
	for _, tc := range []struct {
		name string
		lead []string
		over int64
	}{
		{"nothing said of its end", nil, 0},
		{"launched in the background", []string{leadCallResult(stoppedAgent, false, stopAt)}, 0},
		{"another agent stopped", []string{leadTaskStop("a3169000000000s2", stopAt)}, 0},
		{"TaskStop", []string{leadTaskStop(stoppedAgent, stopAt)}, stopMs},
		{"killed", []string{leadNotice(stoppedAgent, "killed", "Agent was stopped", stopAt)}, stopMs},
		// Told to a busy lead long after that turn ended: the agent may have been given a new one and be asking since.
		{"completed, told late", []string{leadNotice(stoppedAgent, "completed", "Agent completed", stopAt)}, 0},
		{"interrupted with its lead's turn", []string{leadCallResult(stoppedAgent, true, stopAt)}, stopMs},
		{"interrupted before its current turn", []string{leadCallResult(stoppedAgent, true, now.Add(-4*time.Hour))}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			f := makeSettleFixture(t)
			writeSilentAgent(t, f, now)
			writeLead(t, f, now.Add(-time.Minute), tc.lead...)
			m, reg := evManager(t, f, now, nil)
			m.PaneSubagents("lead-2783", evHook(f, stoppedAgent, now))
			if got := reg.OverAt("lead-2783", stoppedAgent); got != tc.over {
				t.Errorf("over at %d, want %d", got, tc.over)
			}
		})
	}
}

// The failed call is read as the transcript grows, and is kept once the part that held it was read.
func TestLeadFailedCallsAreKeptAsTheTranscriptGrows(t *testing.T) {
	t.Parallel()
	now := time.Now()
	f := makeSettleFixture(t)
	first := leadCallResult("a-1", true, now.Add(-time.Hour))
	writeLines(t, f.session, first)
	if failed := readLeadEnds(f.session).failed; failed["toolu_a-1"] == 0 {
		t.Fatalf("the first: %v", failed)
	}
	writeLines(t, f.session, first, leadCallResult("a-2", true, now))
	if failed := readLeadEnds(f.session).failed; len(failed) != 2 || failed["toolu_a-1"] == 0 || failed["toolu_a-2"] == 0 {
		t.Fatalf("both: %v", failed)
	}
}

// An agent its lead resumed after it stopped it works again: the old stop says nothing of the new turn.
func TestSubagentResumedAfterItsStopIsNotStopped(t *testing.T) {
	t.Parallel()
	skipWithoutEvidence(t)
	now := time.Now()
	f := makeSettleFixture(t)
	f.writeMeta(stoppedAgent, "#41 build", evWorktree(stoppedAgent), false, now.Add(-3*time.Hour))
	writeSubagentTranscript(t, f, stoppedAgent, now.Add(-time.Minute),
		evPrompt(stoppedAgent, "#41 build it", now.Add(-3*time.Hour)),
		evAnswered(stoppedAgent, "toolu_x", now.Add(-2*time.Hour)),
		evPrompt(stoppedAgent, "#41 go on", now.Add(-10*time.Minute)),
		evAnswered(stoppedAgent, "toolu_y", now.Add(-time.Minute)))
	writeLead(t, f, now.Add(-time.Minute), leadTaskStop(stoppedAgent, now.Add(-90*time.Minute)))
	if id := paneIds(t, f, now, nil, stoppedAgent)[stoppedAgent]; id.State != SubagentRunning || id.Stopped {
		t.Errorf("resumed since: %+v", id)
	}
}

// The part appended since the last read is read from the last whole line, so an end written in two goes is not lost.
func TestLeadEndsAreReadAsTheTranscriptGrows(t *testing.T) {
	t.Parallel()
	now := time.Now()
	f := makeSettleFixture(t)
	first := leadTaskStop("a3169000000000s2", now.Add(-time.Hour))
	second := leadTaskStop(stoppedAgent, now.Add(-time.Minute))
	if err := os.WriteFile(f.session, []byte(first+"\n"+second[:60]), 0o600); err != nil {
		t.Fatal(err)
	}
	if ends := claudeLeadStops(f.session); !ends["a3169000000000s2"].stopped || ends[stoppedAgent].at != 0 {
		t.Fatalf("the whole line only: %+v", ends)
	}
	writeLines(t, f.session, first, second)
	if ends := claudeLeadStops(f.session); !ends["a3169000000000s2"].stopped || !ends[stoppedAgent].stopped {
		t.Fatalf("both stops: %+v", ends)
	}
}

func TestCodexSubagentAbortedReadsStopped(t *testing.T) {
	t.Parallel()
	for event, stopped := range map[string]bool{"turn_aborted": true, "task_complete": false} {
		f := makeForkedFixture(t)
		appendCodexLines(t, f.sub, codexTurnEvent(f.start.Add(3*time.Minute), event))
		id := onlySubagent(t, MakeCodexAdapter([]string{f.root}), f.parent)
		if id.State != SubagentDone || id.Stopped != stopped {
			t.Errorf("%s: state %s stopped %v, want done %v", event, id.State, id.Stopped, stopped)
		}
	}
}
