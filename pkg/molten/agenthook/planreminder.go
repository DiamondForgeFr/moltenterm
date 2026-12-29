// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
)

// What the SessionStart hook tells the model (hookSpecificOutput.additionalContext). It is the one channel that reaches
// every agent MoltenTerm gives hooks (Claude Code's per-run --settings, Codex's -c hooks.*, Kimi Code's managed block)
// whether or not the agent ever opens a page or loads a skill, which an MCP server's instructions and a skill's text do
// not:
//   - the plan reminder after a compaction or a resume (#2790, FR-SHELL-018): the companion's Plan block shows the
//     agent's task list or the plan it publishes with `molten agent plan`. A compaction can drop the task tool from a
//     Claude Code session's tool list, and the rule to set the plan again lived only in instructions read once at the
//     start, so the Plan block went empty for hours. Kimi Code fires SessionStart on startup and resume only: after
//     its compaction (PostCompact, observation-only) nothing reaches the model;
//   - who the agent is (#3044): it has a first name in MoltenTerm and signs its commits and pull requests. The name does
//     not exist when the launcher writes the run's settings (wavesrv gives it once it sees the agent start), so the
//     text says where to read it, `molten agent whoami`; the browser server's instructions, when it runs, carry the
//     name itself. It is said again after every start, a /clear and a compaction included, since the model's context
//     does not keep it through them.

const (
	sessionSourceStartup = "startup"
	sessionSourceResume  = "resume"
	sessionSourceClear   = "clear"
	kimiAgentId          = "kimi"
)

// IdentityReminder is what every integrated agent reads when a session starts: English, as everything `molten` prints
// for agents.
const IdentityReminder = "MoltenTerm: in this terminal you have a first name, which the developer and the other agents call " +
	"you by: `molten agent whoami` prints it, with your signature. Sign your work: add the trailer `molten agent whoami " +
	"--trailer` prints to each commit you make (git commit --trailer \"$(molten agent whoami --trailer)\"), and run " +
	"`molten agent sign-pr <number>` after opening a pull request or pushing to one. To hand work to another agent, " +
	"`molten agent list --active` lists them and `molten agent send <first-name>` sends. Details: `molten docs`."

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

// SessionStartText is what the agent reads for a SessionStart of this source: who it is on every start, and the plan
// reminder after a compaction or a resume as well. "" for a source the agent did not name and for an agent MoltenTerm
// does not integrate.
func SessionStartText(source string, agent string) string {
	reminder := PlanReminder(agent)
	if reminder == "" {
		return ""
	}
	switch source {
	case sessionSourceCompact, sessionSourceResume:
		return reminder + "\n\n" + IdentityReminder
	case sessionSourceStartup, sessionSourceClear:
		return IdentityReminder
	}
	return ""
}

// SessionStartOutput is what the hook prints for a SessionStart, as Claude Code, Codex and Kimi Code read a SessionStart
// hook's hookSpecificOutput. ok is false, and the hook prints nothing, for an event that is not a SessionStart, a
// source the agent did not name and an agent MoltenTerm does not integrate.
func SessionStartOutput(input HookInput, agent string) ([]byte, bool) {
	if input.HookEventName != HookEventSessionStart {
		return nil, false
	}
	text := SessionStartText(input.Source, agent)
	if text == "" {
		return nil, false
	}
	out, err := json.Marshal(map[string]any{"hookSpecificOutput": map[string]any{
		"hookEventName":     HookEventSessionStart,
		"additionalContext": text,
	}})
	if err != nil {
		return nil, false
	}
	return out, true
}
