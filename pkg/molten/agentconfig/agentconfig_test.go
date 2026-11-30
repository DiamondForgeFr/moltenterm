// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentconfig

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func TestCatalog(t *testing.T) {
	t.Parallel()
	want := map[string]struct{ variable, dir, profile string }{
		molten.AgentIdClaude: {"CLAUDE_CONFIG_DIR", ".claude", "claude-code"},
		molten.AgentIdCodex:  {"CODEX_HOME", ".codex", "codex"},
		molten.AgentIdKimi:   {"KIMI_CODE_HOME", ".kimi-code", "kimi"},
	}
	if len(Agents()) != len(want) {
		t.Fatalf("agents %v", Agents())
	}
	for _, a := range Agents() {
		w, ok := want[a.Id]
		if !ok || a.Var != w.variable || a.DefaultDir != w.dir || a.ProfileId != w.profile || a.Name == "" {
			t.Errorf("%+v, want %+v", a, w)
		}
		if got, found := Find(a.Id); !found || got != a {
			t.Errorf("Find(%s) = %+v", a.Id, got)
		}
		if got := a.DefaultFolder("/home/dev"); got != filepath.Join("/home/dev", w.dir) {
			t.Errorf("default folder %s", got)
		}
		// The profile is a guides' profile: the guide of the agent lives where its folder variable says.
		if _, err := molten.FindAgent(a.ProfileId); err != nil {
			t.Errorf("%s: %v", a.Id, err)
		}
	}
	if _, found := Find("gemini"); found {
		t.Error("an agent with no folder variable has no accounts")
	}
	if len(Agents()) > 0 {
		list := Agents()
		list[0].Var = "CHANGED"
		if Agents()[0].Var == "CHANGED" {
			t.Error("the catalog can be changed from outside")
		}
	}
}

// Only the launched agents report the folder they run on, and the guides sit in the folder for the agents that read them there.
func TestLauncherAndGuideFlags(t *testing.T) {
	t.Parallel()
	for id, want := range map[string]struct{ launcher, guides bool }{
		molten.AgentIdClaude: {true, true}, molten.AgentIdCodex: {true, false}, molten.AgentIdKimi: {false, true},
	} {
		a, _ := Find(id)
		if a.Launcher != want.launcher || a.GuidesInFolder != want.guides {
			t.Errorf("%s: launcher %v guides %v", id, a.Launcher, a.GuidesInFolder)
		}
	}
}

func TestConfigDirOf(t *testing.T) {
	t.Parallel()
	env := map[string]string{"CLAUDE_CONFIG_DIR": "/home/dev/.claude-pro", "CODEX_HOME": ""}
	get := func(name string) string { return env[name] }
	if got := ConfigDirOf("claude", get); got != "/home/dev/.claude-pro" {
		t.Errorf("claude: %q", got)
	}
	if got := ConfigDirOf("codex", get); got != "" {
		t.Errorf("codex: %q, want the default folder as an empty string", got)
	}
	if got := ConfigDirOf("gemini", get); got != "" || ConfigDirOf("claude", nil) != "" {
		t.Error("an agent with no variable, or no environment, has no folder")
	}
}

func TestPinNamesMatchTheShellScripts(t *testing.T) {
	t.Parallel()
	for name, value := range map[string]string{PinPrefix: "MOLTENTERM_PIN_", PinnedVar: "MOLTENTERM_PINNED", PinUnset: "-", PinMissing: "?"} {
		if name != value {
			t.Errorf("%q, want %q", name, value)
		}
	}
	for _, script := range []string{"zsh_zshrc.sh", "bash_bashrc.sh", "fish_wavefish.sh", "pwsh_wavepwsh.sh"} {
		data, err := readIntegration(script)
		if err != nil {
			t.Fatal(err)
		}
		for _, word := range []string{"MOLTENTERM_PINNED", "MOLTENTERM_PIN_"} {
			if !strings.Contains(data, word) {
				t.Errorf("%s does not read %s", script, word)
			}
		}
	}
}
