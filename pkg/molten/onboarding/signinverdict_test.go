// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package onboarding

import (
	"context"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
)

// FR-BOSS-018, AC-2 and AC-7: the verdict says "signed out" only for what the vendor documents; every other failure of the
// status command is no verdict, and the message keeps its ordinary failure. The status commands are fakes of the test's
// own folder: no real agent starts.
func TestStatusVerdict(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake status scripts are sh")
	}
	cases := []struct {
		name    string
		profile string
		script  string
		want    string
	}{
		{"claude signed in", "claude-code", "echo '{\"loggedIn\":true}'\n", SignInVerdictSignedIn},
		{"claude signed out by its documented code", "claude-code", "echo '{\"loggedIn\":false}'\nexit 1\n", SignInVerdictSignedOut},
		{"claude failing otherwise says nothing", "claude-code", "echo boom\nexit 2\n", ""},
		// Claude documents exit code 0 as signed in: no text overrides it (a banner, an account that is called "logged out").
		{"claude exit 0 is signed in whatever the text says", "claude-code", "echo 'not logged in, said a banner'\n", SignInVerdictSignedIn},
		{"codex signed in", "codex", "echo 'Logged in using ChatGPT' >&2\n", SignInVerdictSignedIn},
		{"codex not logged in", "codex", "echo 'Not logged in' >&2\nexit 1\n", SignInVerdictSignedOut},
		{"codex that could not check says nothing", "codex", "echo 'Error checking login status: disk' >&2\nexit 1\n", ""},
		{"codex with an API key is signed in", "codex", "echo 'API key configured - sk-***' >&2\n", SignInVerdictSignedIn},
		{"an exit 0 that says the user is out", "codex", "echo 'not logged in'\n", SignInVerdictSignedOut},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fakes := t.TempDir()
			t.Setenv(TestSignInDirEnv, fakes)
			writeScript(t, filepath.Join(fakes, tc.profile+"-status.sh"), tc.script)
			if got := StatusVerdict(context.Background(), tc.profile, "", agentaccounts.EnvChange{}); got != tc.want {
				t.Fatalf("verdict %q, want %q", got, tc.want)
			}
		})
	}
}

// No status command to run, or an agent that has none, is no verdict: never "signed out".
func TestStatusVerdictWithNothingToRun(t *testing.T) {
	fakes := t.TempDir()
	t.Setenv(TestSignInDirEnv, fakes)
	ctx := context.Background()
	if got := StatusVerdict(ctx, "claude-code", "", agentaccounts.EnvChange{}); got != "" {
		t.Errorf("no fake script: verdict %q", got)
	}
	if got := StatusVerdict(ctx, "kimi", "", agentaccounts.EnvChange{}); got != "" {
		t.Errorf("an agent with no status command: verdict %q", got)
	}
	if got := StatusVerdict(ctx, "no-such-agent", "", agentaccounts.EnvChange{}); got != "" {
		t.Errorf("an unknown agent: verdict %q", got)
	}
}

// The status command runs with the account's folder variable and no other: the account Brokk's agent uses.
func TestStatusVerdictAsksTheAccountsFolder(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake status scripts are sh")
	}
	fakes := t.TempDir()
	t.Setenv(TestSignInDirEnv, fakes)
	t.Setenv("CLAUDE_CONFIG_DIR", "/the/folder/of/another/account")
	ctx := context.Background()
	writeScript(t, filepath.Join(fakes, "claude-code-status.sh"), "test \"$CLAUDE_CONFIG_DIR\" = /the/pro/folder\n")
	if got := StatusVerdict(ctx, "claude-code", "", agentaccounts.EnvChange{Set: map[string]string{"CLAUDE_CONFIG_DIR": "/the/pro/folder"}}); got != SignInVerdictSignedIn {
		t.Errorf("on the named folder: verdict %q", got)
	}
	writeScript(t, filepath.Join(fakes, "claude-code-status.sh"), "test -z \"$CLAUDE_CONFIG_DIR\"\n")
	if got := StatusVerdict(ctx, "claude-code", "", agentaccounts.EnvChange{Unset: []string{"CLAUDE_CONFIG_DIR"}}); got != SignInVerdictSignedIn {
		t.Errorf("on the usual folder: verdict %q", got)
	}
}

// The caller's context ends the run: a cancelled one gives no verdict, whatever the command would say.
func TestStatusVerdictEndsWithTheCallersContext(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake status scripts are sh")
	}
	fakes := t.TempDir()
	t.Setenv(TestSignInDirEnv, fakes)
	writeScript(t, filepath.Join(fakes, "claude-code-status.sh"), "echo '{\"loggedIn\":false}'\nexit 1\n")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := StatusVerdict(ctx, "claude-code", "", agentaccounts.EnvChange{}); got != "" {
		t.Errorf("a cancelled context: verdict %q", got)
	}
	if got := StatusVerdict(context.Background(), "claude-code", "", agentaccounts.EnvChange{}); got != SignInVerdictSignedOut {
		t.Errorf("the same command, a live context: verdict %q", got)
	}
}
