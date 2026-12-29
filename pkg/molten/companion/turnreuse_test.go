// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// #3108 (fourth read): a turn that holds nothing (it ended on tool calls only, or an interruption opened it) is written into
// by the next prompt, whichever agent wrote the transcript: every adapter starts a turn through Session.StartTurn, and the
// reader says what StartTurn will do (LatestTurnState), by the same rule.

type reuseAgent struct {
	name    string
	adapter Adapter
	// prompt, tools (a call with its result, no text), end and text are the records of one turn of that agent; prompt takes
	// the number of the turn, to tell two prompts apart.
	prompt func(n string) []string
	tools  []string
	end    []string
	text   []string
}

func reuseAgents() []reuseAgent {
	return []reuseAgent{
		{
			name:    "claude",
			adapter: MakeClaudeAdapter([]string{"/nowhere"}),
			prompt: func(n string) []string {
				return []string{`{"type":"user","message":{"role":"user","content":"prompt ` + n + `"},"sessionId":"s1","timestamp":"2026-10-04T10:00:00.000Z"}`}
			},
			tools: []string{
				`{"type":"assistant","message":{"id":"m1","role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]},"sessionId":"s1","timestamp":"2026-10-04T10:00:01.000Z"}`,
				`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"ok"}]},"sessionId":"s1","timestamp":"2026-10-04T10:00:02.000Z"}`,
			},
			end:  []string{`{"type":"system","subtype":"turn_duration","durationMs":1000,"sessionId":"s1","timestamp":"2026-10-04T10:00:03.000Z"}`},
			text: []string{`{"type":"assistant","message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"An answer."}]},"sessionId":"s1","timestamp":"2026-10-04T10:00:04.000Z"}`},
		},
		{
			name:    "codex",
			adapter: MakeCodexAdapter([]string{"/nowhere"}),
			prompt: func(n string) []string {
				return []string{
					`{"timestamp":"2026-10-04T09:00:00.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"t` + n + `"}}`,
					`{"timestamp":"2026-10-04T09:00:00.100Z","type":"event_msg","payload":{"type":"user_message","message":"prompt ` + n + `"}}`,
				}
			},
			tools: []string{
				`{"timestamp":"2026-10-04T09:00:01.000Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"command\":[\"ls\"]}","call_id":"call_1"}}`,
				`{"timestamp":"2026-10-04T09:00:02.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_1","output":"ok"}}`,
			},
			end:  []string{`{"timestamp":"2026-10-04T09:00:03.000Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"t1"}}`},
			text: []string{`{"timestamp":"2026-10-04T09:00:04.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"An answer."}]}}`},
		},
		{
			name:    "kimi",
			adapter: MakeKimiAdapter([]string{"/nowhere"}),
			prompt: func(n string) []string {
				return []string{`{"type":"context.append_message","time":1795041015665,"agentId":"main","message":{"role":"user","origin":{"kind":"user"},"content":[{"type":"text","text":"prompt ` + n + `"}],"toolCalls":[]}}`}
			},
			tools: []string{
				`{"type":"context.append_loop_event","time":1795041015667,"agentId":"main","event":{"type":"tool.call","turnId":"t1","step":1,"toolCallId":"bash-1","name":"Bash","args":{"command":"ls","description":"List"}}}`,
				`{"type":"context.append_loop_event","time":1795041015668,"agentId":"main","event":{"type":"tool.result","turnId":"t1","step":1,"toolCallId":"bash-1","result":{"output":"ok","isError":false}}}`,
			},
			end:  []string{`{"type":"context.append_loop_event","time":1795041015669,"agentId":"main","event":{"type":"step.end","turnId":"t1","step":1,"finishReason":"end_turn"}}`},
			text: []string{`{"type":"context.append_loop_event","time":1795041015670,"agentId":"main","event":{"type":"content.part","turnId":"t1","step":2,"part":{"type":"text","text":"An answer."}}}`},
		},
	}
}

func feedRecords(t *testing.T, a Adapter, s *Session, lines ...[]string) {
	t.Helper()
	for _, group := range lines {
		for _, line := range group {
			var rec map[string]any
			if err := json.Unmarshal([]byte(line), &rec); err != nil {
				t.Fatalf("record %q: %v", line, err)
			}
			s.countLine(true, a.Parse(rec, s))
		}
	}
}

func TestEveryAgentsEmptyTurnIsWrittenIntoByTheNextPrompt(t *testing.T) {
	t.Parallel()
	for _, agent := range reuseAgents() {
		t.Run(agent.name, func(t *testing.T) {
			t.Parallel()
			s := MakeSession()
			feedRecords(t, agent.adapter, s, agent.prompt("1"), agent.tools, agent.end)
			if s.nextTurn != 1 || s.reusableTurn() == nil {
				t.Fatalf("a turn that ended on tool calls only: turn %d, reusable %v, want turn 1 that the next prompt reuses", s.nextTurn, s.reusableTurn() != nil)
			}
			feedRecords(t, agent.adapter, s, agent.prompt("2"))
			if s.nextTurn != 1 {
				t.Fatalf("the next prompt opened turn %d, want it written into turn 1", s.nextTurn)
			}
			feedRecords(t, agent.adapter, s, agent.text, agent.end)
			answer, ok := s.Answer(0)
			if !ok || answer.Index != 1 || answer.Markdown != "An answer." {
				t.Fatalf("answer %+v %v, want it under turn 1, where the prompt was written", answer, ok)
			}
			if s.reusableTurn() != nil {
				t.Errorf("a turn with its answer is reused by the next prompt")
			}
			feedRecords(t, agent.adapter, s, agent.prompt("3"))
			if s.nextTurn != 2 {
				t.Errorf("the prompt after an answered turn is turn %d, want 2", s.nextTurn)
			}
		})
	}
}

func TestTheReaderTellsWhatTheNextPromptDoesWithTheNewestTurn(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	path := filepath.Join(root, "-work-demo", "11111111-2222-3333-4444-555555555555.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	agent := reuseAgents()[0]
	write := func(groups ...[]string) {
		f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		for _, group := range groups {
			for _, line := range group {
				if _, err := f.WriteString(line + "\n"); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	write(agent.prompt("1"), agent.tools, agent.end)
	r, err := OpenAdapterSessionReader(MakeClaudeAdapter([]string{root}), path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if _, err := r.Poll(); err != nil {
		t.Fatal(err)
	}
	if latest, reused := r.LatestTurnState(); latest != 1 || !reused {
		t.Errorf("a turn of tool calls only: turn %d, reused %v, want turn 1, reused", latest, reused)
	}
	write(agent.prompt("2"), agent.text, agent.end)
	if _, err := r.Poll(); err != nil {
		t.Fatal(err)
	}
	if latest, reused := r.LatestTurnState(); latest != 1 || reused {
		t.Errorf("a turn with its answer: turn %d, reused %v, want turn 1, not reused", latest, reused)
	}
	write(agent.prompt("3"))
	if _, err := r.Poll(); err != nil {
		t.Fatal(err)
	}
	if latest, reused := r.LatestTurnState(); latest != 2 || !reused {
		t.Errorf("a prompt just written: turn %d, reused %v, want turn 2, reused (nothing in it yet)", latest, reused)
	}
}
