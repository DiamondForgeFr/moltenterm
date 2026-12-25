// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Text MoltenTerm types into an agent's prompt is never run as a shell command (#3094). Claude Code and Codex open a
// shell mode when "!" is the first character of the line, and what is then submitted runs in a shell. The input watch
// follows that mode (agentinputwatch.go), but it can miss it: a "!" typed before wavesrv started, a line recalled
// from the history. So safety does not rest on the watch having seen the "!":
//   - leaveShellMode: on a line believed empty, Claude Code gets a Backspace first, unless the watch followed the mode
//     and saw it off. Backspace on the emptied line leaves the mode; on an empty prompt in the normal mode it changes
//     nothing (both measured on Claude Code 2.1.358), and it is never sent where the line may hold someone's text;
//   - promptText: a text that itself starts with "!" never opens the mode;
//   - Codex: no key MoltenTerm may send is documented to leave its mode, so a shell mode the watch saw open refuses.
//     Its Ctrl+C, MoltenTerm's own clear key for it, leaves the mode (Codex rust-v0.180.0, chat_composer.rs:
//     clear_for_ctrl_c resets the composer and its is_bash_mode);
//   - other agents: no key is added; a text starting with "!" is refused, since what their "!" does is not known.
//
// promptEntry and clearLineKeys are the one way into a prompt: a new path that types text calls them rather than
// rebuilding the steps.

const (
	keyBackspace = "\x7f"

	// InputReasonShellMode: the prompt is in its shell mode, and MoltenTerm knows no key that leaves it for this agent:
	// nothing was typed.
	InputReasonShellMode = "shellmode"
	// InputReasonShellText: the text starts with "!", which this agent would run as a shell command: nothing was typed.
	InputReasonShellText = "shelltext"
)

// leaveShellMode returns the keys that take a prompt believed empty out of its shell mode, to send before the text,
// each as a step of its own; ok false: the prompt is in that mode and no key is known to leave it.
func leaveShellMode(agent string, in AgentInputState) ([]string, bool) {
	switch agent {
	case molten.AgentIdClaude:
		if in.ShellKnown && !in.Shell {
			return nil, true
		}
		return []string{keyBackspace}, true
	case molten.AgentIdCodex:
		return nil, !in.Shell
	}
	return nil, true
}

// promptText returns text as it is pasted so that the agent reads it as a message; ok false: the agent would run it
// as a shell command. Claude Code reads a paste that starts with a space then "!" as a message (measured); Codex trims
// what is submitted, then runs a text starting with "!" as a command (chatwidget/input_submission.rs), so no prefix
// of blanks helps.
func promptText(agent string, text string) (string, bool) {
	if !strings.HasPrefix(text, "!") {
		return text, true
	}
	if agent == molten.AgentIdClaude {
		return " " + text, true
	}
	return "", false
}

// promptEntry is how text goes into the agent's prompt: the keys that leave the shell mode first (only when empty, the
// prompt believed empty), then the paste. A refusal (Result set) types nothing.
type promptEntry struct {
	leave []string
	paste string
}

func makePromptEntry(agent string, name string, text string, empty bool, in AgentInputState) (promptEntry, AgentInputResult) {
	typed, ok := promptText(agent, text)
	if !ok {
		return promptEntry{}, refusedShellText(name)
	}
	leave, ok := leaveShellMode(agent, in)
	if !ok {
		return promptEntry{}, refusedShellMode(name)
	}
	if !empty {
		leave = nil
	}
	return promptEntry{leave: leave, paste: pasteStart + typed + pasteEnd}, AgentInputResult{}
}

// clearLineKeys returns the keys that empty the line before a command MoltenTerm types with Enter: Ctrl+U, then what
// leaves the shell mode, which Ctrl+U keeps; ok false: see leaveShellMode.
func clearLineKeys(agent string, in AgentInputState) ([]string, bool) {
	leave, ok := leaveShellMode(agent, in)
	if !ok {
		return nil, false
	}
	return append([]string{keyClearLine}, leave...), true
}

func refusedShellMode(name string) AgentInputResult {
	return refused(InputReasonShellMode, uimsg.Make("termupdate.line.shellmode", "agent", name),
		fmt.Sprintf("%s's prompt is in its shell mode (!), where the text would run as a command: nothing was typed. Leave it with Backspace in %s's terminal.", name, name))
}

func refusedShellText(name string) AgentInputResult {
	return refused(InputReasonShellText, uimsg.Make("termupdate.line.shelltext", "agent", name),
		fmt.Sprintf("The text starts with \"!\", which %s would run as a shell command: nothing was typed.", name))
}
