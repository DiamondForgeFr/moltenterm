// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"testing"
)

// FR-BOSS-018, AC-2: only an agent's own, documented error record says its sign-in was refused; the hook carries that
// one fact, never the error's words.
func TestStopFailureSaysSignedOutOnlyForTheDocumentedType(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		agent   string
		payload string
		state   string
		want    bool
	}{
		{"claude authentication failed", "claude", `{"session_id":"abc","hook_event_name":"StopFailure","error":"authentication_failed","error_details":"401 Unauthorized","last_assistant_message":"API Error: 401"}`, AgentStateError, true},
		{"claude rate limit", "claude", `{"session_id":"abc","hook_event_name":"StopFailure","error":"rate_limit","error_details":"429 Too Many Requests"}`, AgentStateError, false},
		{"claude organisation not allowed", "claude", `{"session_id":"abc","hook_event_name":"StopFailure","error":"oauth_org_not_allowed"}`, AgentStateError, false},
		{"claude billing", "claude", `{"session_id":"abc","hook_event_name":"StopFailure","error":"billing_error"}`, AgentStateError, false},
		{"claude without a type", "claude", `{"session_id":"abc","hook_event_name":"StopFailure"}`, AgentStateError, false},
		{"words in an answer are no evidence", "claude", `{"session_id":"abc","hook_event_name":"StopFailure","error":"unknown","last_assistant_message":"authentication_failed, please log in again"}`, AgentStateError, false},
		{"the error of another event is no stop failure", "claude", `{"session_id":"abc","hook_event_name":"PostToolUseFailure","tool_name":"Bash","error":"authentication_failed"}`, AgentStateWorking, false},
		{"an error that is not text", "claude", `{"session_id":"abc","hook_event_name":"StopFailure","error":{"type":"authentication_failed"}}`, AgentStateError, false},
		{"codex is not read", "codex", `{"session_id":"019a","hook_event_name":"StopFailure","error":"authentication_failed"}`, AgentStateError, false},
		{"kimi is not read", "kimi", `{"session_id":"session_abc","hook_event_name":"StopFailure","error":"authentication_failed","message":"provider failed"}`, AgentStateError, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			s := startFakeServer(t, "")
			token := testToken(s.sock, "block-1")
			s.token = token
			env, _, stderr := envFrom(map[string]string{jwtVarName: token}, tc.payload)
			handled, code := RunFast([]string{"agent", "hook", "--agent", tc.agent}, env)
			if !handled || code != 0 || stderr.Len() != 0 {
				t.Fatalf("handled %v code %d err %q", handled, code, stderr)
			}
			var states []AgentStateRequest
			for _, req := range s.requests() {
				if req.Command != AgentStateSetCommand {
					continue
				}
				var sent AgentStateRequest
				if err := json.Unmarshal(req.Data, &sent); err != nil {
					t.Fatal(err)
				}
				states = append(states, sent)
			}
			if len(states) != 1 {
				t.Fatalf("one report expected, got %+v", states)
			}
			got := states[0]
			if got.State != tc.state || got.SignedOut != tc.want {
				t.Fatalf("report %+v, want state %s and signed out %v", got, tc.state, tc.want)
			}
			if got.Message != "" && got.Message != "provider failed" {
				t.Fatalf("the error's words travelled: %+v", got)
			}
		})
	}
}

func TestSignInRefusedNamesNoOtherAgentOrType(t *testing.T) {
	t.Parallel()
	for agent, kinds := range map[string]map[string]bool{
		"claude": {"authentication_failed": true, "rate_limit": false, "": false, "Authentication_Failed": false, "oauth_org_not_allowed": false},
		"codex":  {"authentication_failed": false, "unauthorized": false},
		"kimi":   {"authentication_failed": false},
		"":       {"authentication_failed": false},
	} {
		for kind, want := range kinds {
			if got := SignInRefused(agent, kind); got != want {
				t.Errorf("SignInRefused(%q, %q) = %v, want %v", agent, kind, got, want)
			}
		}
	}
}
