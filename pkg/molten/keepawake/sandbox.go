// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"strings"
	"unicode"
)

// A command that asks to leave the agent's sandbox (#3205) is the developer's to allow, each time: no coffee and no
// autonomous mode approves one, whoever asks (the session or its sub-agents). It is not on the deny list: a window may
// answer it, since its card says what it would do.
//
// Claude Code says so in the tool's input (sandboxOption). Codex's PermissionRequest hook has no such option that MoltenTerm
// knows of: its requests cannot be told apart.

// sandboxOption is Claude Code's dangerouslyDisableSandbox, as sandboxOptionName reads a name.
const sandboxOption = "dangerouslydisablesandbox"

// reasonSandbox: why a coffee left the request to the developer. Its code is in DenyReasonText.
const reasonSandbox = "asks to run outside the agent's sandbox"

// LeavesSandbox tells whether a tool's input asks to leave the agent's sandbox. Only an option that is not there, null or
// false says it does not: the agent may read "true", 1 or a name written another way as a yes, so any of them asks. Every
// tool is read, since more than one runs commands.
//
// must match sandboxAsked in frontend/moltenterm-shell/companion/companion-permit-model.ts
func LeavesSandbox(input map[string]any) bool {
	for name, value := range input {
		if sandboxOptionName(name) != sandboxOption || value == nil || value == false {
			continue
		}
		return true
	}
	return false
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
