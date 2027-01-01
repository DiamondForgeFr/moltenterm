// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentlaunch

import (
	"path/filepath"
	"testing"
)

// #3197: a run gets the prompt helper when a person types in it and no settings level gives it another VISUAL.
func TestClaudePlanOfThePromptEditor(t *testing.T) {
	local := filepath.Join(".claude", "settings.local.json")
	for _, tc := range []struct {
		name  string
		files map[string]string
		args  []string
		piped bool
		want  bool
	}{
		{name: "nothing set", want: true},
		{name: "an env block without VISUAL", files: map[string]string{"user": `{"env":{"EDITOR":"vim"}}`}, want: true},
		{name: "the user's settings", files: map[string]string{"user": `{"env":{"VISUAL":"vim"}}`}},
		{name: "the project's local settings", files: map[string]string{"local": `{"env":{"VISUAL":"vim"}}`}},
		{name: "the managed settings", files: map[string]string{"managed": `{"env":{"VISUAL":"vim"}}`}},
		{name: "--settings", args: []string{"--settings", `{"env":{"VISUAL":"vim"}}`}},
		{name: "a broken file that names it", files: map[string]string{"user": `{"env":{"VISUAL":`}},
		{name: "a broken file that does not", files: map[string]string{"user": `{"env":`}, want: true},
		{name: "-p", args: []string{"-p", "hi"}},
		{name: "no terminal", piped: true},
	} {
		tree := makeFakeTree(t)
		paths := map[string]string{"user": tree.userSettings(), "local": filepath.Join(tree.project, local), "managed": tree.managed}
		for level, content := range tc.files {
			tree.write(t, paths[level], content)
		}
		ctx := tree.ctx(tc.args...)
		ctx.Interactive = !tc.piped
		if plan, _, _ := planOf(t, ctx); plan.PromptEditor != tc.want {
			t.Errorf("%s: %v, want %v", tc.name, plan.PromptEditor, tc.want)
		}
		if tc.files["user"] != "" || tc.files["local"] != "" {
			if got := ClaudeSettingsSetEditor(ctx.Env, ctx.Cwd); got == tc.want {
				t.Errorf("%s: read again, the settings set an editor: %v", tc.name, got)
			}
		}
	}
}
