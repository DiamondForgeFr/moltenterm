// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"strings"
	"testing"
)

// An aborted call may have ended the turn: a working state would stay on the pane.
func TestAnAbortedCallReportsNothing(t *testing.T) {
	t.Parallel()
	input := ReadHookInput(strings.NewReader(`{"hook_event_name":"PostToolUseFailure","tool_name":"Bash","tool_input":{"command":"ls"},"is_interrupt":true}`))
	err := RunHookEvent(input, "claude", "b1", func(command string, route string, data any) error {
		t.Errorf("sent %+v", data)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func toolCallSent(t *testing.T, agent string, payload string) AgentStateRequest {
	t.Helper()
	var sent []AgentStateRequest
	err := RunHookEvent(ReadHookInput(strings.NewReader(payload)), agent, "b1", func(command string, route string, data any) error {
		if req, ok := data.(AgentStateRequest); ok {
			sent = append(sent, req)
		}
		return nil
	})
	if err != nil || len(sent) != 1 {
		t.Fatalf("sent %+v, %v", sent, err)
	}
	return sent[0]
}

// #3203: the hook that reports the end of a call, or its failure, names the same call as the permission hook that asked for
// it, whatever the order of the input's keys.
func TestTheEndOfACallNamesTheCallThatWasAskedFor(t *testing.T) {
	t.Parallel()
	const asked = `{"command":"go test ./...","timeout":120000,"env":{"b":1.5,"a":["é","<x>"]}}`
	const ended = `{"env": {"a": ["\u00e9","<x>"], "b": 1.5}, "timeout": 120000, "command": "go test ./..."}`
	var input map[string]any
	if err := json.Unmarshal([]byte(asked), &input); err != nil {
		t.Fatal(err)
	}
	want := ToolCallKey("Bash", input)
	if want == "" || want == ToolCallKey("Write", input) || want == ToolCallKey("Bash", map[string]any{"command": "go test ./..."}) {
		t.Fatalf("key %q", want)
	}
	for _, event := range []string{HookEventPostToolUse, HookEventPostToolUseFailed} {
		payload := `{"hook_event_name":"` + event + `","tool_name":"Bash","tool_input":` + ended + `}`
		if got := toolCallSent(t, "claude", payload); got.ToolCall != want || got.State != AgentStateWorking {
			t.Errorf("%s sent %+v, want the call %q", event, got, want)
		}
		of := strings.Replace(payload, "{", `{"agent_id":"a-1",`, 1)
		if got := toolCallSent(t, "claude", of); got.ToolCall != want || got.Subagent != "a-1" {
			t.Errorf("%s of a sub-agent sent %+v", event, got)
		}
		if got := toolCallSent(t, "codex", payload); got.ToolCall != "" {
			t.Errorf("Codex's %s names a call: %+v", event, got)
		}
	}
}
