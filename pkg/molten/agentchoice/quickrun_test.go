// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentchoice

import (
	"encoding/json"
	"reflect"
	"slices"
	"testing"
)

// #2392: the companion's ticket sentences come from the text they are given alone. Claude Code runs with no built-in
// tool (--tools "") on top of every guard of the quick form and a deny list of every reading tool; Codex, whose shell
// no documented switch takes away, and the agents without a quick form have no text-only form.
func TestTextOnlyPrintArgv(t *testing.T) {
	quick := QuickPrintArgv("claude", "/p")
	got := TextOnlyPrintArgv("claude", "/p")
	want := append([]string{"claude", "-p", "--tools", "", "--settings", ClaudeNoHooksSettings}, quick[2:]...)
	want = append(want, ClaudeNoReadTools...)
	if !reflect.DeepEqual(got, want) {
		t.Errorf("claude: %q", got)
	}
	deny := slices.Index(got, "--disallowed-tools")
	if deny < 0 || slices.Index(got, "--tools") > deny {
		t.Errorf("--tools must come before --disallowed-tools, which takes every argument after it: %q", got)
	}
	for _, tool := range []string{"Bash", "Read", "Glob", "Grep", "WebFetch", "Skill", "ToolSearch", "Agent"} {
		if !slices.Contains(got[deny+1:], tool) {
			t.Errorf("%s is not denied: %q", tool, got)
		}
	}
	for _, id := range []string{"codex", "kimi", "gemini"} {
		if TextOnlyPrintArgv(id, "/p") != nil {
			t.Errorf("%s has no text-only form", id)
		}
	}
}

// #3129: the user's settings still load in the text-only form (their sign-in and model live there), so their hooks would
// run on the text of a pull request. disableAllHooks, given as an extra settings value, turns them off for this form
// alone. The arguments are tested here; the form was not tried with a real Claude Code (no agent is run in a test), so
// that `--settings` with a JSON string and `disableAllHooks` do what the documentation says is the one thing left to see.
func TestTextOnlyPrintArgvTurnsTheUsersHooksOff(t *testing.T) {
	got := TextOnlyPrintArgv("claude", "/p")
	at := slices.Index(got, "--settings")
	if at < 0 || at+1 >= len(got) {
		t.Fatalf("no extra settings: %q", got)
	}
	if n := slices.Index(got[at+1:], "--settings"); n >= 0 {
		t.Errorf("--settings twice: %q", got)
	}
	var settings map[string]any
	if err := json.Unmarshal([]byte(got[at+1]), &settings); err != nil {
		t.Fatalf("the settings are not JSON: %q: %v", got[at+1], err)
	}
	if !reflect.DeepEqual(settings, map[string]any{"disableAllHooks": true}) {
		t.Errorf("the settings turn off the hooks and nothing else: %v", settings)
	}
	if deny := slices.Index(got, "--disallowed-tools"); at > deny {
		t.Errorf("--settings must come before --disallowed-tools, which takes every argument after it: %q", got)
	}
	// The sign-in stays: the user's settings still load, and --bare (which skips them and the keychain) is not used.
	if i := slices.Index(got, "--setting-sources"); i < 0 || got[i+1] != "user" {
		t.Errorf("the user's settings no longer load: %q", got)
	}
	for _, flag := range []string{"--bare", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions"} {
		if slices.Contains(got, flag) {
			t.Errorf("%s in a text-only form: %q", flag, got)
		}
	}
	// The other forms keep their own hooks: only the run on a stranger's text turns them off.
	for _, argv := range [][]string{PrintArgv("claude", "/p"), QuickPrintArgv("claude", "/p")} {
		if slices.Contains(argv, "--settings") {
			t.Errorf("a form that is not text-only turns the hooks off: %q", argv)
		}
	}
}

func TestTextOnlyEnvKeepsOnlyWhatTheRunNeeds(t *testing.T) {
	environ := []string{
		"HOME=/home/me", "USER=me", "LANG=fr_FR.UTF-8", "PATH=/usr/bin",
		"ANTHROPIC_API_KEY=sk-test", "OPENAI_API_KEY=sk-other", "WAVETERM_JWT=secret", "GITHUB_TOKEN=gh-secret",
		"MOLTENTERM_DATA_HOME=/data", "SSH_AUTH_SOCK=/tmp/agent.sock", "broken",
	}
	got := TextOnlyEnv("claude", environ, "/login/bin:/usr/bin")
	want := []string{"PATH=/login/bin:/usr/bin", "HOME=/home/me", "USER=me", "LANG=fr_FR.UTF-8", "ANTHROPIC_API_KEY=sk-test"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("env: %q, want %q", got, want)
	}
}
