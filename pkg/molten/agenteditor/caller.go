// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenteditor

import (
	"path/filepath"
	"slices"
	"strings"
)

// Who started the helper. Claude Code runs some editors with an argument of its own (agentForm), and without it they return at
// once and the developer's text is lost. Any other program of its shell runs them as they are written. The process the
// launcher started is not enough to tell: an agent restarts itself, hides behind a script, or starts another one that
// inherits its environment.

var (
	editorShells  = []string{"sh", "bash", "zsh", "dash", "fish", "ksh"}
	agentRuntimes = []string{"node", "bun", "deno"}
	// must match the ProcessHints of Claude Code in pkg/molten's AgentKinds (caller_test.go)
	claudeHints = []string{"/claude/versions/", "@anthropic-ai/claude-code", "/bin/claude"}
)

// program is a running process: its parent, and its arguments, the program's own name or path first.
type program struct {
	parent int
	args   []string
}

// calledByClaude tells whether the process pid, or the one behind the shell it is, is Claude Code.
func calledByClaude(pid int, read func(pid int) (program, bool)) bool {
	p, ok := read(pid)
	if ok && len(p.args) > 0 && slices.Contains(editorShells, strings.TrimPrefix(filepath.Base(p.args[0]), "-")) && !isClaude(p) {
		p, ok = read(p.parent)
	}
	return ok && isClaude(p)
}

func isClaude(p program) bool {
	if len(p.args) == 0 {
		return false
	}
	name, text := filepath.Base(p.args[0]), p.args[0]
	if name == "claude" {
		return true
	}
	if slices.Contains(agentRuntimes, name) {
		text = strings.Join(p.args, " ")
	}
	return slices.ContainsFunc(claudeHints, func(hint string) bool { return strings.Contains(text, hint) })
}
