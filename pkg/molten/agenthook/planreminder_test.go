// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"strings"
	"testing"
)

// SessionStart inputs shaped after each agent's documented hook input (Claude Code's hooks reference, Codex's hooks
// page, Kimi Code's hooks page): invented ids and paths, never a real session.
func sessionStartPayload(agent string, source string) string {
	switch agent {
	case "codex":
		return `{"session_id":"019a","transcript_path":"/h/.codex/sessions/2026/12/03/rollout-x.jsonl","cwd":"/w","hook_event_name":"SessionStart","model":"gpt-5.4","permission_mode":"default","source":"` + source + `"}`
	case "kimi":
		return `{"session_id":"session_abc","hook_event_name":"SessionStart","source":"` + source + `","model":"kimi-k3","profile":"default"}`
	}
	return `{"session_id":"8f1c","transcript_path":"/h/.claude/projects/-w/8f1c.jsonl","cwd":"/w","hook_event_name":"SessionStart","source":"` + source + `","model":"claude-opus-5-5"}`
}

type sessionStartAnswer struct {
	HookSpecificOutput struct {
		HookEventName     string `json:"hookEventName"`
		AdditionalContext string `json:"additionalContext"`
	} `json:"hookSpecificOutput"`
}

// #2790, #3044: every start of a session tells an integrated agent who it is in MoltenTerm, and a compaction or a resume
// also gets the plan reminder, with the agent's own task tool and the exact plan commands. A source the agent did not
// name, an agent MoltenTerm does not integrate and an event that is not a SessionStart get nothing.
func TestSessionStartPlanReminder(t *testing.T) {
	tools := map[string]string{"claude": "TodoWrite, or TaskCreate / TaskUpdate", "codex": "update_plan", "kimi": "TodoList"}
	for _, agent := range []string{"claude", "codex", "kimi", "gemini", ""} {
		for _, source := range []string{"startup", "resume", "clear", "compact", ""} {
			out, ok := SessionStartOutput(ReadHookInput(strings.NewReader(sessionStartPayload(agent, source))), agent)
			want := tools[agent] != "" && source != ""
			if ok != want {
				t.Errorf("%s %q: printed %v, want %v", agent, source, ok, want)
				continue
			}
			if !ok {
				if out != nil {
					t.Errorf("%s %q: printed %q", agent, source, out)
				}
				continue
			}
			var answer sessionStartAnswer
			if err := json.Unmarshal(out, &answer); err != nil {
				t.Fatalf("%s %q: %v in %q", agent, source, err, out)
			}
			text := answer.HookSpecificOutput.AdditionalContext
			if answer.HookSpecificOutput.HookEventName != "SessionStart" {
				t.Errorf("%s %q: %+v", agent, source, answer)
			}
			wantPlan := source == "compact" || source == "resume"
			if strings.Contains(text, PlanReminder(agent)) != wantPlan {
				t.Errorf("%s %q: the plan reminder is there: %v, want %v: %q", agent, source, !wantPlan, wantPlan, text)
			}
			if !strings.Contains(text, IdentityReminder) {
				t.Errorf("%s %q: no word on who the agent is: %q", agent, source, text)
			}
			if !wantPlan {
				continue
			}
			for _, part := range []string{tools[agent], `molten agent plan set "<step>" "<step>" ...`, "molten agent plan start <n>", "molten agent plan done <n>"} {
				if !strings.Contains(text, part) {
					t.Errorf("%s %q: the reminder lacks %q: %q", agent, source, part, text)
				}
			}
		}
	}
	for _, other := range []string{`{"hook_event_name":"UserPromptSubmit","source":"compact"}`, `{"hook_event_name":"PostCompact","trigger":"auto"}`, ``} {
		if out, ok := SessionStartOutput(ReadHookInput(strings.NewReader(other)), "claude"); ok {
			t.Errorf("%s: printed %q", other, out)
		}
	}
}

// The handler prints the reminder and still links the session after a compaction; a wavesrv that fails does not cost the
// agent its reminder (the hook's `|| true` keeps the agent going).
func TestRunFastHookPrintsPlanReminder(t *testing.T) {
	s := startFakeServer(t, "")
	token := testToken(s.sock, "block-1")
	s.token = token
	env, stdout, stderr := envFrom(map[string]string{jwtVarName: token}, sessionStartPayload("claude", "compact"))
	handled, code := RunFast([]string{"agent", "hook", "--agent", "claude"}, env)
	if !handled || code != 0 || stderr.Len() != 0 {
		t.Fatalf("handled %v code %d err %q", handled, code, stderr)
	}
	var answer sessionStartAnswer
	if err := json.Unmarshal(stdout.Bytes(), &answer); err != nil || answer.HookSpecificOutput.AdditionalContext != SessionStartText("compact", "claude") {
		t.Fatalf("stdout %q (%v)", stdout, err)
	}
	reqs := s.requests()
	if len(reqs) != 2 || reqs[1].Command != CompanionSessionCommand {
		t.Fatalf("a compaction links the session only: %+v", reqs)
	}

	s.answer = func(msg rpcMessage) rpcMessage { return rpcMessage{Error: "block x is not a terminal"} }
	env, stdout, stderr = envFrom(map[string]string{jwtVarName: token}, sessionStartPayload("codex", "resume"))
	if handled, code = RunFast([]string{"agent", "hook", "--agent=codex"}, env); !handled || code != 1 || !strings.Contains(stderr.String(), "not a terminal") {
		t.Fatalf("error: handled %v code %d err %q", handled, code, stderr)
	}
	if err := json.Unmarshal(stdout.Bytes(), &answer); err != nil || answer.HookSpecificOutput.AdditionalContext != SessionStartText("resume", "codex") {
		t.Fatalf("stdout after an error %q (%v)", stdout, err)
	}

	// A startup says who the agent is and nothing about a plan: a new session starts with an empty one.
	s.answer = nil
	env, stdout, _ = envFrom(map[string]string{jwtVarName: token}, sessionStartPayload("kimi", "startup"))
	if handled, code = RunFast([]string{"agent", "hook", "--agent", "kimi"}, env); !handled || code != 0 {
		t.Fatalf("startup: handled %v code %d out %q", handled, code, stdout)
	}
	if err := json.Unmarshal(stdout.Bytes(), &answer); err != nil || answer.HookSpecificOutput.AdditionalContext != IdentityReminder {
		t.Fatalf("startup stdout %q (%v)", stdout, err)
	}
}

// What the reminder gives an agent that never opens a page: where its first name is read, and the two commands that
// sign its work. They are the commands the browser server's instructions and the mt-browser skill give too.
func TestIdentityReminderNamesTheCommandsThatSign(t *testing.T) {
	for _, part := range []string{"molten agent whoami", "molten agent whoami --trailer", "molten agent sign-pr <number>", "molten agent list --active", "molten agent send <first-name>"} {
		if !strings.Contains(IdentityReminder, part) {
			t.Errorf("the reminder lacks %q: %q", part, IdentityReminder)
		}
	}
}
