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
//   - Claude Code: on a line believed empty, a Backspace goes first, unless the watch followed the mode and saw it off.
//     Backspace on the emptied line leaves the mode; on an empty prompt in the normal mode it changes nothing (both
//     measured on Claude Code 2.1.358), and it is never sent where the line may hold someone's text;
//   - Codex: no key MoltenTerm may send before a paste is documented to leave its mode. A mode the watch saw open
//     refuses; a mode it did not follow (the process ran before the watch) gets the text without Enter. Its Ctrl+C
//     resets the composer and its mode (rust-v0.180.0, chat_composer.rs: clear_for_ctrl_c), but only a composer that
//     holds something: on an empty one it quits Codex (codexClearKeys, #3152);
//   - Kimi Code opens the same mode with "!" (its documentation) and is treated as Claude Code: the watch follows the
//     mode and a Backspace goes first. That key is not measured on Kimi Code (#2899, review of the file panel's give);
//   - a text that itself starts with "!" never opens the mode (promptText);
//   - an agent whose mode the watch does not follow: no key is added and the text is typed without Enter; a text
//     starting with "!" is refused, since what its "!" does is not known.
//
// makePromptEntry and clearLineKeys are the one way into a prompt: a new path that types text calls them rather than
// rebuilding the steps.

const (
	keyBackspace = "\x7f"

	// InputReasonShellMode: the prompt is in its shell mode, and MoltenTerm knows no key that leaves it before a paste:
	// nothing was typed. Emptying the prompt (Ctrl+C, the developer's choice) leaves it.
	InputReasonShellMode = "shellmode"
	// InputReasonShellText: the text starts with "!", which this agent would run as a shell command: nothing was typed.
	InputReasonShellText = "shelltext"
	// InputReasonClearUnsafe: nothing proves whether the prompt is empty, and the key that would empty it closes this
	// agent when it is (Codex, #3152): nothing was typed.
	InputReasonClearUnsafe = "clearunsafe"
)

// shellExit is how a prompt believed empty leaves its shell mode before text goes in.
type shellExit struct {
	// keys: sent first, each as a step of its own.
	keys []string
	// enter: the text may be submitted after; false: the mode is not known, so the text waits without Enter.
	enter bool
	// blocked: the prompt is in that mode and no key is known to leave it: nothing may be typed.
	blocked bool
}

func leaveShellMode(agent string, in AgentInputState) shellExit {
	ruledOut := in.ShellKnown && !in.Shell
	switch agent {
	case molten.AgentIdClaude, molten.AgentIdKimi:
		if ruledOut {
			return shellExit{enter: true}
		}
		return shellExit{keys: []string{keyBackspace}, enter: true}
	case molten.AgentIdCodex:
		if in.Shell {
			return shellExit{blocked: true}
		}
		return shellExit{enter: ruledOut}
	}
	// An agent whose mode the watch does not follow: the text waits, and the developer presses Enter.
	return shellExit{}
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

// promptEntry is how text goes into the agent's prompt: the keys that leave the shell mode first (only on a prompt
// believed empty), then the paste; enter: Enter may follow it.
type promptEntry struct {
	leave []string
	paste string
	enter bool
}

// makePromptEntry builds the entry; empty: the prompt is believed empty. A refusal (Result set) types nothing.
func makePromptEntry(agent string, name string, text string, empty bool, in AgentInputState) (promptEntry, AgentInputResult) {
	typed, ok := promptText(agent, text)
	if !ok {
		return promptEntry{}, refusedShellText(name)
	}
	exit := leaveShellMode(agent, in)
	if exit.blocked {
		return promptEntry{}, refusedShellMode(name)
	}
	entry := promptEntry{paste: pasteStart + typed + pasteEnd, enter: exit.enter}
	if empty {
		entry.leave = exit.keys
	}
	return entry, AgentInputResult{}
}

// clearLineKeys returns the keys that empty the prompt before a command MoltenTerm types with Enter, the shell mode
// included; ok false: no key is safe, and nothing may be typed. Ctrl+U empties one line and keeps the mode, so Claude
// Code gets Ctrl+C, which empties the whole input, wherever the prompt may hold more than one line (a draft, a prompt
// not seen emptied, a message the agent may have put back when it was stopped, #3097), then what leaves the mode, which
// its Ctrl+C keeps. restored: the prompt may hold that message now (restoredText, never the raw in.Restored, which a
// transcript may have ruled out: Ctrl+C on an empty prompt arms the agent's exit); its shell mode is then not known.
// atRest: the agent is known to be at its prompt, so Ctrl+C cannot interrupt a turn; without it Ctrl+U goes instead.
func clearLineKeys(agent string, in AgentInputState, restored bool, atRest bool) ([]string, bool) {
	if restored {
		in.ShellKnown = false
	}
	switch agent {
	case molten.AgentIdClaude:
		clear := keyClearLine
		if atRest && (in.Own || in.Foreign || !in.Known || restored) {
			clear = keyClearInput
		}
		return append([]string{clear}, leaveShellMode(agent, in).keys...), true
	case molten.AgentIdCodex:
		return codexClearKeys(in, atRest)
	}
	return []string{keyClearLine}, true
}

// codexClearKeys is clearLineKeys for Codex, whose Ctrl+C quits it when its composer is empty (rust-v0.180.0,
// chatwidget/interaction.rs: on_ctrl_c; #3152). It empties the composer, text, attachments and mode, only when that
// holds something, so Ctrl+C goes only where the watch saw text go in and stay. Read in its source, not played on a
// real Codex:
//   - a composer seen emptied gets Ctrl+U, after a Backspace when its shell mode may be open: on an empty composer
//     Backspace leaves that mode, or changes nothing;
//   - a composer that holds text gets a pasted space, then Ctrl+C. The space is for a text the watch counted and Codex
//     put elsewhere (a digit a menu took, the "?" of its shortcuts): Ctrl+C never finds the composer empty;
//   - any other one is refused.
func codexClearKeys(in AgentInputState, atRest bool) ([]string, bool) {
	ruledOut := in.ShellKnown && !in.Shell
	empty := in.Known && !in.Own && !in.Foreign
	switch {
	case ruledOut && (empty || !atRest):
		return []string{keyClearLine}, true
	case !atRest:
		return nil, false
	case empty:
		return []string{keyBackspace, keyClearLine}, true
	case in.Holds:
		return []string{pasteStart + " " + pasteEnd, keyClearInput}, true
	}
	return nil, false
}

// refusedClear is the refusal of clearLineKeys: in and atRest tell which of its reasons it was.
func refusedClear(name string, in AgentInputState, atRest bool) AgentInputResult {
	if in.MayAsk {
		return refused(InputReasonClearUnsafe, uimsg.Make("termupdate.line.mayask", "agent", name),
			fmt.Sprintf("%s has not started a turn that MoltenTerm knows of: it may still be asking whether to trust the folder or to update, and Enter would say yes. Nothing was typed. Answer it in its terminal and send it a first message, or type the command there.", name))
	}
	if !atRest {
		return refusedShellMode(name)
	}
	return refused(InputReasonClearUnsafe, uimsg.Make("termupdate.line.clearunsafe", "agent", name),
		fmt.Sprintf("MoltenTerm cannot tell whether %s's prompt is empty: nothing was typed. In %s's terminal, if the prompt is empty, press Enter; if it holds text, send it, or delete it and press Enter. Then try again. Do not press Ctrl+C there: on an empty prompt it closes %s.", name, name, name))
}

func refusedShellMode(name string) AgentInputResult {
	return refused(InputReasonShellMode, uimsg.Make("termupdate.line.shellmode", "agent", name),
		fmt.Sprintf("%s's prompt is in its shell mode (!), where the text would run as a command: nothing was typed. Press Ctrl+C in %s's terminal to leave it, or empty the prompt from MoltenTerm.", name, name))
}

func refusedShellText(name string) AgentInputResult {
	return refused(InputReasonShellText, uimsg.Make("termupdate.line.shelltext", "agent", name),
		fmt.Sprintf("The text starts with \"!\", which %s would run as a shell command: nothing was typed.", name))
}

// typedShellUnknown: the text was typed without Enter because the prompt's shell mode is not known.
func typedShellUnknown(name string) AgentInputResult {
	return sentResult(uimsg.Make("termupdate.line.typedshell", "agent", name),
		fmt.Sprintf("Typed in %s's prompt without Enter: MoltenTerm cannot tell whether it is in its shell mode (!). Check it, then press Enter.", name))
}
