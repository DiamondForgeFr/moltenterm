// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"slices"
	"strings"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// A request to leave the agent's sandbox (#3205) is the developer's to allow, each time: no coffee and no autonomous mode
// approves one, whoever asks (the session or its sub-agents). It is not on the deny list: a window may answer it, since its
// card says what it would do.
//
// Each agent says it in its own way, so the rule is the one of the agent MoltenTerm recorded for the terminal
// (PermissionRequest.Provider), never one guessed from the input; with no agent recorded, nothing is known and it asks.
//
// Claude Code: the option dangerouslyDisableSandbox of the tool's input. Its description comes with every command and says
// nothing.
//
// Codex (codex-rs/core/src/tools/approvals.rs, permission_request_payload, read from 0.151.0 to 0.180.0):
//   - a command carries sandbox_permissions "require_escalated" from 0.179.0, its retry outside the sandbox included;
//   - its description is the justification Codex asks its model for when a command escalates, and "network-access <target>"
//     for a network approval, in every version: a command that has one asks;
//   - write_stdin, the input of a terminal that runs already, carries sandbox_permissions from 0.152.0, and before it was
//     asked only for a terminal out of the sandbox;
//   - request_permissions asks for more than the sandbox gives.
//
// What Codex does not say, this cannot tell: a command without a description that escalates before 0.179.0 or that asks for
// additional permissions, a program a running command starts, and apply_patch's retry outside the sandbox.

// What a request says of the agent's sandbox (GateRequest.Sandbox, SandboxOf).
// must match SandboxOutside and SandboxMaybe in frontend/moltenterm-shell/companion/companion-permit-model.ts
const (
	// SandboxOutside: it says it runs outside.
	SandboxOutside = "outside"
	// SandboxMaybe: it may leave it, or ask for more than it gives; no more than that is known.
	SandboxMaybe = "maybe"
)

// The names of the options, as sandboxOptionName reads a name.
const (
	claudeSandboxOption   = "dangerouslydisablesandbox"
	codexSandboxOption    = "sandboxpermissions"
	codexAdditionalOption = "additionalpermissions"
	codexReasonOption     = "description"
)

const (
	codexEscalated       = "require_escalated"
	codexInside          = "use_default"
	codexStdinTool       = "write_stdin"
	codexPermissionsTool = "request_permissions"
)

// Why a coffee left the request to the developer. Their codes are in DenyReasonText.
const (
	reasonSandbox      = "asks to run outside the agent's sandbox"
	reasonSandboxMaybe = "may ask for more than the agent's sandbox allows"
)

// LeavesSandbox tells whether a request is the developer's alone because of the agent's sandbox: SandboxOf says anything.
func LeavesSandbox(provider string, tool string, input map[string]any) bool {
	return SandboxOf(provider, tool, input) != ""
}

// SandboxOf says what a request tells of the agent's sandbox, "" when it stays inside. provider is the agent MoltenTerm
// recorded for the terminal (PermissionRequest.Provider). Only an option that is not there, null or the value for "inside"
// says it stays: the agent may read "true", 1 or a name written another way as a yes, so any of them asks. Every tool is read,
// since more than one runs commands.
func SandboxOf(provider string, tool string, input map[string]any) string {
	for _, value := range sandboxOptions(input, claudeSandboxOption) {
		if value != false {
			return SandboxOutside
		}
	}
	switch provider {
	case molten.AgentIdClaude:
		return ""
	case molten.AgentIdCodex:
		return codexSandboxOf(tool, input)
	}
	return SandboxMaybe
}

func codexSandboxOf(tool string, input map[string]any) string {
	asked := sandboxOptions(input, codexSandboxOption)
	if slices.Contains(asked, any(codexEscalated)) {
		return SandboxOutside
	}
	strange := slices.ContainsFunc(asked, func(value any) bool { return value != codexInside })
	more := len(sandboxOptions(input, codexAdditionalOption)) > 0 || tool == codexPermissionsTool
	unsaid := tool == codexStdinTool && len(asked) == 0
	if strange || more || unsaid || codexGivesReason(tool, input) {
		return SandboxMaybe
	}
	return ""
}

// The names Codex's shell tool had in its hooks, and has. An MCP tool's description is an argument like another.
var codexCommandTools = map[string]bool{"Bash": true, "shell": true, "local_shell": true, "exec_command": true}

func codexGivesReason(tool string, input map[string]any) bool {
	return codexCommandTools[tool] && slices.ContainsFunc(sandboxOptions(input, codexReasonOption), func(value any) bool {
		text, isText := value.(string)
		return !isText || strings.TrimSpace(text) != ""
	})
}

// sandboxOptions are the values of an option, null ones left out, whatever way its name is written: two names may read the
// same, and neither hides behind the other.
func sandboxOptions(input map[string]any, want string) []any {
	var values []any
	for name, value := range input {
		if value != nil && sandboxOptionName(name) == want {
			values = append(values, value)
		}
	}
	return values
}

// sandboxOptionName is an option's name in small letters, without what is not a letter (an underscore, a hidden character).
func sandboxOptionName(name string) string {
	return strings.Map(func(r rune) rune {
		if !unicode.IsLetter(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, name)
}

// sandboxReason is why no mode approves what SandboxOf says, "" for a request that stays inside.
func sandboxReason(said string) string {
	switch said {
	case "":
		return ""
	case SandboxOutside:
		return reasonSandbox
	}
	return reasonSandboxMaybe
}
