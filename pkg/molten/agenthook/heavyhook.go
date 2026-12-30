// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"encoding/json"
	"os/exec"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
)

// Heavy commands through a slot (#2772, FR-SHELL-161). A full test suite, a build or a browser test takes every core it is
// given; `molten slot run -- <command>` (pkg/molten/resources) waits for a heavy-work slot, narrows the command and lowers
// its priority. The guides ask an agent to run those commands through it, and some will not: the PreToolUse hook of Claude
// Code and of Codex, which MoltenTerm already runs on their Bash calls, puts it before each heavy command it recognises
// (jobline.HeavyCalls), and names the sub-agent that runs it, which nothing else can tell apart (a Claude Code
// sub-agent's shell is its lead's).
//
// Only text is put into the line, before the command's program and after its environment assignments: `cd x && go test
// ./... 2>&1 | tail` becomes `cd x && molten slot run --kind tests -- go test ./... 2>&1 | tail`. Every other byte of the
// agent's line stays, quoting included, so a pipe, a redirection, a `cd` that the agent's shell keeps for its next call and
// whichever shell it is (bash, zsh, fish) behave as they did. A command the hook does not read with certainty is left
// alone: it runs as the agent wrote it, outside the queue, where the heavy-work list still shows it.
//
// Windows, later: Claude Code and Codex run commands there through Git Bash or PowerShell. Git Bash reads the line as this
// code does; PowerShell has its own operators, quotes and `--` handling, so its line needs a reader of its own (jobline's
// is POSIX) before the hook may rewrite it. No ticket yet: until then the same hook is installed and does what it does here.

const (
	// must match molten.AgentIdCodex: the agent whose PreToolUse answer has Codex's shape.
	codexAgentId = "codex"
	// must match resources.SlotEnvVar: a command that runs inside a slot already is never wrapped again.
	slotEnvVar = "MOLTEN_SLOT"

	// SlotHookEnvVar tells the hook what to do with a heavy command: unset, wrap it; "context", ask the agent to run it
	// through `molten slot run` and change nothing (for a Codex that does not take a changed command, or for a developer who
	// wants to see the line the agent wrote); "off", leave it as it is.
	SlotHookEnvVar  = "MOLTEN_SLOT_HOOK"
	SlotHookContext = "context"
	SlotHookOff     = "off"

	moltenProgram = "molten"
	slotRunWords  = "molten slot run"
	slotKindFlag  = "--kind"
	slotAgentFlag = "--subagent"
	slotQueueFlag = "--queue"
)

type slotAction int

const (
	slotNothing slotAction = iota
	slotWrap
	slotAsk
)

// slotsAction says what to do with the heavy commands of a call: nothing inside a slot, when the developer asked for
// nothing, or when molten is not where the agent's shell finds it (the line would fail there: the hook fails open).
func slotsAction(env Env) slotAction {
	if env.Getenv != nil && env.Getenv(slotEnvVar) != "" {
		return slotNothing
	}
	mode := ""
	if env.Getenv != nil {
		mode = env.Getenv(SlotHookEnvVar)
	}
	if mode == SlotHookOff {
		return slotNothing
	}
	lookPath := env.LookPath
	if lookPath == nil {
		lookPath = exec.LookPath
	}
	if _, err := lookPath(moltenProgram); err != nil {
		return slotNothing
	}
	if mode == SlotHookContext {
		return slotAsk
	}
	return slotWrap
}

// HeavyHookIfs are the `if` rules of Claude Code's hooks that wrap heavy commands: one handler for each, since a rule is a
// single pattern (Claude Code's `if` takes no list). The other Bash calls of an agent start no process.
func HeavyHookIfs() []string {
	return jobline.HeavyRules()
}

// SlotPrefix is what goes before a heavy command: `molten slot run --kind tests -- `, and the id of the sub-agent that runs
// it (Claude Code's agent_id, Codex's) when there is one. Whether the run is small, and so waits for no heavy-work slot, is
// decided once, by `molten slot run` on the words and the folder the command gets (jobline.SmallTest, #3178): this hook knows
// neither for sure. What only the line shows, a word the shell expands, it says with `--queue`.
func SlotPrefix(call jobline.HeavyCall, agentId string) string {
	var b strings.Builder
	b.WriteString(slotRunWords + " " + slotKindFlag + " " + call.Kind)
	if call.Expands {
		b.WriteString(" " + slotQueueFlag)
	}
	if ValidSubagentId(agentId) {
		b.WriteString(" " + slotAgentFlag + " " + agentId)
	}
	b.WriteString(" -- ")
	return b.String()
}

// HeavyCommand puts SlotPrefix before each heavy command of a line; kind is the first one's, "" when there is none.
func HeavyCommand(command string, agentId string) (changed string, kind string, ok bool) {
	calls := jobline.HeavyCalls(command)
	if len(calls) == 0 {
		return command, "", false
	}
	var b strings.Builder
	last := 0
	for _, call := range calls {
		b.WriteString(command[last:call.Offset])
		b.WriteString(SlotPrefix(call, agentId))
		last = call.Offset
	}
	b.WriteString(command[last:])
	return b.String(), calls[0].Kind, true
}

// HeavyAskLine is what the hook says to an agent instead of changing its call.
func HeavyAskLine(kind string) string {
	return "This command runs tests, a build or a browser test. Run it through `molten slot run --kind " + kind +
		" -- <command>` instead: it runs narrower and at a lower priority, so that this computer stays usable. A run that " +
		"names one or two test files exactly waits for no heavy-work slot; any other waits for one. If it waits, it waits for " +
		"the computer, not for you."
}

// bashCall reads a PreToolUse input for the Bash tool: its tool input as the agent sent it, and its command.
func bashCall(input HookInput) (map[string]json.RawMessage, string, bool) {
	if input.HookEventName != HookEventPreToolUse || input.ToolName != ClaudeBashTool || len(input.ToolInput) == 0 {
		return nil, "", false
	}
	var toolInput map[string]json.RawMessage
	if json.Unmarshal([]byte(input.ToolInput), &toolInput) != nil {
		return nil, "", false
	}
	var command string
	if json.Unmarshal(toolInput["command"], &command) != nil {
		return nil, "", false
	}
	return toolInput, command, true
}

// withCommand is the tool input with its command changed and every other field as it came: updatedInput replaces the
// whole input.
func withCommand(toolInput map[string]json.RawMessage, command string) (map[string]json.RawMessage, bool) {
	raw, err := json.Marshal(command)
	if err != nil {
		return nil, false
	}
	rtn := make(map[string]json.RawMessage, len(toolInput))
	for k, v := range toolInput {
		rtn[k] = v
	}
	rtn["command"] = raw
	return rtn, true
}

// ClaudePreToolUseOutput is what the hook prints for a PreToolUse of Claude Code: the Bash call with the changes of
// MoltenTerm, as hookSpecificOutput.updatedInput. A sub-agent's `molten agent plan` is named after it (#2585), and each
// heavy command is run through a slot (#2772). No permissionDecision: the changed call goes through the user's permission
// rules as any other. ok is false, and the hook prints nothing, for a call with nothing to change.
func ClaudePreToolUseOutput(input HookInput, env Env) ([]byte, bool) {
	toolInput, command, ok := bashCall(input)
	if !ok {
		return nil, false
	}
	changed := command
	if input.AgentId != "" {
		changed, _ = SubagentPlanCommand(changed, input.AgentId)
	}
	output := map[string]any{"hookEventName": HookEventPreToolUse}
	if wrapped, kind, heavy := HeavyCommand(changed, input.AgentId); heavy {
		switch slotsAction(env) {
		case slotWrap:
			changed = wrapped
		case slotAsk:
			output["additionalContext"] = HeavyAskLine(kind)
		}
	}
	if changed != command {
		updated, ok := withCommand(toolInput, changed)
		if !ok {
			return nil, false
		}
		output["updatedInput"] = updated
	}
	if len(output) == 1 {
		return nil, false
	}
	out, err := json.Marshal(map[string]any{"hookSpecificOutput": output})
	if err != nil {
		return nil, false
	}
	return out, true
}

// CodexPreToolUseOutput is what the hook prints for a PreToolUse of Codex (codex-cli 0.163.0, hooks schema
// pre-tool-use.command.output; developers.openai.com/codex/hooks): a Bash call with its heavy commands run through a
// slot is handed back as updatedInput, which Codex takes only with permissionDecision "allow" (the call then goes through
// Codex's own approval and sandbox as any other: the decision only says that the hook does not block it). Where the hook is
// asked to leave the call alone (SlotHookContext), it adds a line to what the model reads, additionalContext. Nothing is
// ever denied. Only the heavy commands are handled: a Codex sub-agent's plan is not rewritten.
func CodexPreToolUseOutput(input HookInput, env Env) ([]byte, bool) {
	toolInput, command, ok := bashCall(input)
	if !ok {
		return nil, false
	}
	wrapped, kind, heavy := HeavyCommand(command, input.AgentId)
	if !heavy {
		return nil, false
	}
	output := map[string]any{"hookEventName": HookEventPreToolUse}
	switch slotsAction(env) {
	case slotWrap:
		updated, ok := withCommand(toolInput, wrapped)
		if !ok {
			return nil, false
		}
		output["permissionDecision"] = "allow"
		output["updatedInput"] = updated
	case slotAsk:
		output["additionalContext"] = HeavyAskLine(kind)
	default:
		return nil, false
	}
	out, err := json.Marshal(map[string]any{"hookSpecificOutput": output})
	if err != nil {
		return nil, false
	}
	return out, true
}
