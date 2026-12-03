// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
)

// The plan reminder after a compaction or a resume (#2790, FR-SHELL-018): the companion's Plan block shows the agent's
// task list or the plan it publishes with `molten agent plan`. A compaction can drop the task tool from a Claude Code
// session's tool list, and the rule to set the plan again lived only in instructions read once at the start, so the
// Plan block went empty for hours. The SessionStart hook MoltenTerm already gives every agent (no matcher: it runs on
// startup, resume, clear and compact) now answers a compaction and a resume with a short reminder, which the agent
// adds to the model's context (hookSpecificOutput.additionalContext). Kimi Code fires SessionStart on startup and resume
// only: after its compaction (PostCompact, observation-only) nothing reaches the model.

const (
	sessionSourceResume = "resume"
	kimiAgentId         = "kimi"
)

// planTaskTools names each agent's own task tool, as the companion reads it (pkg/molten/companion).
var planTaskTools = map[string]string{
	claudeAgentId: "TodoWrite, or TaskCreate / TaskUpdate; load it first if it is deferred",
	codexAgentId:  "update_plan",
	kimiAgentId:   "TodoList",
}

// PlanReminder is the text the agent reads after a compaction or a resume; "" for an agent MoltenTerm does not
// integrate. English, as everything `molten` prints for agents.
func PlanReminder(agent string) string {
	tool, ok := planTaskTools[agent]
	if !ok {
		return ""
	}
	return "MoltenTerm: your context was compacted or your session resumed. Re-create your plan now, before anything " +
		"else, so the developer still sees it in the companion: with your task tool if you have one (" + tool + "), " +
		"else with `molten agent plan set \"<step>\" \"<step>\" ...`, then `molten agent plan start <n>` and " +
		"`molten agent plan done <n>` as you go (n counts from 1)."
}

// SessionStartOutput is what the hook prints for a SessionStart: the plan reminder for a compaction or a resume, as
// Claude Code, Codex and Kimi Code read a SessionStart hook's hookSpecificOutput. ok is false, and the hook prints
// nothing, for a startup, a /clear (a new session starts with an empty plan) and an agent MoltenTerm does not integrate.
func SessionStartOutput(input HookInput, agent string) ([]byte, bool) {
	if input.HookEventName != HookEventSessionStart {
		return nil, false
	}
	if input.Source != sessionSourceCompact && input.Source != sessionSourceResume {
		return nil, false
	}
	reminder := PlanReminder(agent)
	if reminder == "" {
		return nil, false
	}
	out, err := json.Marshal(map[string]any{"hookSpecificOutput": map[string]any{
		"hookEventName":     HookEventSessionStart,
		"additionalContext": reminder,
	}})
	if err != nil {
		return nil, false
	}
	return out, true
}
