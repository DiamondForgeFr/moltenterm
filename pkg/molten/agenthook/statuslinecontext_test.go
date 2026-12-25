// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// #3070, AC-10: the relay hands over the session's id and the share of its context window the agent says is used, and
// nothing else of the window.
func TestParseStatusLineContext(t *testing.T) {
	req, err := ParseStatusLineInput([]byte(`{"session_id":"s-1","context_window":{"used_percentage":42.4,"context_window_size":200000,"total_input_tokens":84800}}`))
	if err != nil || req.SessionId != "s-1" || req.ContextPercent == nil || *req.ContextPercent != 42 {
		t.Fatalf("got %+v %v", req, err)
	}
	if req, _ := ParseStatusLineInput([]byte(`{"session_id":"s-1","context_window":{"used_percentage":42.5}}`)); req.ContextPercent == nil || *req.ContextPercent != 43 {
		t.Errorf("rounded to the nearest whole percent: %+v", req)
	}
	if req, _ := ParseStatusLineInput([]byte(`{"session_id":"s-1","context_window":{"used_percentage":0}}`)); req.ContextPercent == nil || *req.ContextPercent != 0 {
		t.Errorf("an empty window is 0, not unknown: %+v", req)
	}
}

// What the agent does not say is unknown, never a number made up: no gauge is drawn for it.
func TestStatusLineContextTheAgentDoesNotGiveIsUnknown(t *testing.T) {
	for name, input := range map[string]string{
		"no context window":     `{"session_id":"s-1"}`,
		"a null percentage":     `{"session_id":"s-1","context_window":{"used_percentage":null}}`,
		"no percentage":         `{"session_id":"s-1","context_window":{"context_window_size":200000}}`,
		"a string percentage":   `{"session_id":"s-1","context_window":{"used_percentage":"40"}}`,
		"a negative percentage": `{"session_id":"s-1","context_window":{"used_percentage":-3}}`,
		"over a hundred":        `{"session_id":"s-1","context_window":{"used_percentage":180}}`,
		"window not an object":  `{"session_id":"s-1","context_window":12}`,
		"percentage as a list":  `{"session_id":"s-1","context_window":{"used_percentage":[40]}}`,
		"no session":            `{"context_window":{"used_percentage":40}}`,
		"session not a string":  `{"session_id":7,"context_window":{"used_percentage":40}}`,
		"session with control":  `{"session_id":"s\u001b1","context_window":{"used_percentage":40}}`,
		"session too long":      `{"session_id":"` + strings.Repeat("x", 100) + `","context_window":{"used_percentage":40}}`,
	} {
		req, err := ParseStatusLineInput([]byte(input))
		if err != nil || req.ContextPercent != nil || req.SessionId != "" {
			t.Errorf("%s: %+v %v", name, req, err)
		}
	}
}

// Only the id and the share cross the wire, never the rest of the context window (its counts of tokens) nor a path.
func TestStatusLineContextSendsTheIdAndTheShareOnly(t *testing.T) {
	req, err := ParseStatusLineInput([]byte(`{"session_id":"s-1","transcript_path":"/work/s-1.jsonl","cwd":"/work","context_window":{"used_percentage":42,"context_window_size":200000,"total_input_tokens":84800,"current_usage":{"input_tokens":1234}}}`))
	if err != nil {
		t.Fatal(err)
	}
	out, _ := json.Marshal(req)
	for _, kept := range []string{"transcript", "/work", "200000", "84800", "1234", "tokens"} {
		if strings.Contains(string(out), kept) {
			t.Errorf("found %q in %s", kept, out)
		}
	}
	if !strings.Contains(string(out), `"sessionid":"s-1"`) || !strings.Contains(string(out), `"contextpercent":42`) {
		t.Errorf("the id and the share are sent: %s", out)
	}
}

// A changed share is handed over at once, even when the windows did not change.
func TestStatusLineSendDueOnAContextChange(t *testing.T) {
	dir := t.TempDir()
	now := time.Unix(2_000_000, 0)
	pct := 10
	req := AgentStatusLineRequest{BlockId: "b1", SessionId: "s-1", ContextPercent: &pct}
	RecordStatusLineSent(dir, req, true, now)
	if StatusLineSendDue(dir, req, now.Add(time.Second)) {
		t.Fatal("the same report waits")
	}
	next := 11
	req.ContextPercent = &next
	if !StatusLineSendDue(dir, req, now.Add(time.Second)) {
		t.Fatal("a new share goes at once")
	}
}
