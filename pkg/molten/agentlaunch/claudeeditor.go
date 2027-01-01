// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Claude Code's editor (#3197, pkg/molten/agenteditor). VISUAL wins over EDITOR there, and the `env` block of any settings
// level wins over the process's own environment, in the middle of a session too. A level that sets VISUAL therefore keeps the
// helper out of the run: MoltenTerm's key would open the developer's editor.

const claudeEditorVar = "VISUAL"

// claudeTakesEditor tells whether the run has a prompt to read, and starts the editor its environment names.
func claudeTakesEditor(ctx LaunchContext, managed settingsSource, sources []settingsSource) bool {
	return ctx.Interactive && !claudeAsksNobody(ctx.Args) && !anySetsEditor(managed, sources)
}

func anySetsEditor(managed settingsSource, sources []settingsSource) bool {
	return managed.setsEditor() || slices.ContainsFunc(sources, settingsSource.setsEditor)
}

// setsEditor: a doubt counts as yes.
func (s settingsSource) setsEditor() bool {
	if s.unreadable {
		return s.raw == "" || strings.Contains(s.raw, claudeEditorVar)
	}
	raw, ok := s.keys["env"]
	if !ok {
		return false
	}
	var env map[string]json.RawMessage
	if json.Unmarshal(raw, &env) != nil {
		return strings.Contains(string(raw), claudeEditorVar)
	}
	_, ok = env[claudeEditorVar]
	return ok
}

// ClaudeSettingsSetEditor reads again the settings files of a running Claude Code, in cwd: they may have changed since its
// launch. env.Getenv gives the CLAUDE_CONFIG_DIR of the run.
func ClaudeSettingsSetEditor(env molten.AgentEnv, cwd string) bool {
	return anySetsEditor(claudeSources(LaunchContext{Env: env, Cwd: cwd}, claudeArgs{}, nil))
}
