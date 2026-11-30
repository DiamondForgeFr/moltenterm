// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package shellexec

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
)

func envValue(env []string, name string) (string, bool) {
	value, found := "", false
	for _, kv := range env {
		if k, v, _ := strings.Cut(kv, "="); k == name {
			value, found = v, true
		}
	}
	return value, found
}

// The default account of an agent is its folder variable removed, even from a wavesrv that inherited one (FR-ACCT-006):
// the token's own environment can only set variables, so the removal travels beside it.
func TestLocalShellEnvRemovesTheVariablesOfTheDefaultAccount(t *testing.T) {
	t.Setenv("CLAUDE_CONFIG_DIR", "/wavesrv/own")
	t.Setenv("CODEX_HOME", "/wavesrv/codex")
	if got, found := envValue(localShellEnv(nil), "CLAUDE_CONFIG_DIR"); !found || got != "/wavesrv/own" {
		t.Errorf("no token: %q %v, want wavesrv's own kept", got, found)
	}
	if got, found := envValue(localShellEnv(&shellutil.TokenSwapEntry{}), "CLAUDE_CONFIG_DIR"); !found || got != "/wavesrv/own" {
		t.Errorf("a token that removes nothing: %q %v", got, found)
	}
	token := &shellutil.TokenSwapEntry{UnsetEnv: []string{"CLAUDE_CONFIG_DIR"}}
	env := localShellEnv(token)
	if _, found := envValue(env, "CLAUDE_CONFIG_DIR"); found {
		t.Error("the default account kept the inherited folder")
	}
	if got, _ := envValue(env, "CODEX_HOME"); got != "/wavesrv/codex" {
		t.Errorf("an agent the token does not name lost its variable: %q", got)
	}
}

// A command block of a workspace on the default account never inherits an account's folder from wavesrv, and one on an
// account gets exactly its folder.
func TestCommandBlocksGetTheAccountFromTheToken(t *testing.T) {
	t.Setenv("CLAUDE_CONFIG_DIR", "/wavesrv/own")
	build := func(token *shellutil.TokenSwapEntry) []string {
		cmd := exec.Command("/bin/true")
		cmd.Env = localShellEnv(token)
		shellutil.UpdateCmdEnv(cmd, commandBlockEnv(token.Env))
		return cmd.Env
	}
	def := build(&shellutil.TokenSwapEntry{Env: map[string]string{"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": "-", "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"}, UnsetEnv: []string{"CLAUDE_CONFIG_DIR"}})
	if _, found := envValue(def, "CLAUDE_CONFIG_DIR"); found {
		t.Error("a command of the default account inherited wavesrv's folder")
	}
	pro := build(&shellutil.TokenSwapEntry{Env: map[string]string{"CLAUDE_CONFIG_DIR": "/home/dev/.claude-pro"}})
	if got, _ := envValue(pro, "CLAUDE_CONFIG_DIR"); got != "/home/dev/.claude-pro" {
		t.Errorf("a command of an account: %q", got)
	}
	// The block's own cmd:env (it is in the token's environment after the account) wins over the removal.
	own := build(&shellutil.TokenSwapEntry{Env: map[string]string{"CLAUDE_CONFIG_DIR": "/its/own"}, UnsetEnv: []string{"CLAUDE_CONFIG_DIR"}})
	if got, _ := envValue(own, "CLAUDE_CONFIG_DIR"); got != "/its/own" {
		t.Errorf("a block's own value: %q", got)
	}
}

func TestAccountEnvOfTakesThePinnedVariablesOnly(t *testing.T) {
	t.Parallel()
	token := &shellutil.TokenSwapEntry{Env: map[string]string{
		"MOLTENTERM_PINNED":                "CLAUDE_CONFIG_DIR CODEX_HOME",
		"CLAUDE_CONFIG_DIR":                "/home/dev/.claude-pro",
		"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": "/home/dev/.claude-pro",
		"MOLTENTERM_PIN_CODEX_HOME":        "-",
		"WAVETERM_BLOCKID":                 "b",
		"PATH":                             "/x",
	}}
	got := accountEnvOf(token)
	if len(got) != 1 || got["CLAUDE_CONFIG_DIR"] != "/home/dev/.claude-pro" {
		t.Errorf("got %v", got)
	}
	if got := accountEnvOf(nil); len(got) != 0 {
		t.Errorf("no token: %v", got)
	}
}

func runLauncherOutput(t *testing.T, env []string, unset ...string) string {
	t.Helper()
	cmd, args := LocalJobLaunch("/bin/sh", []string{"-c", `echo "[$CLAUDE_CONFIG_DIR][$CODEX_HOME]"`}, unset...)
	c := exec.Command(cmd, args...)
	c.Env = append([]string{"PATH=" + os.Getenv("PATH"), localJobCwdVarName + "=" + t.TempDir()}, env...)
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("launch: %v\n%s", err, out)
	}
	return strings.TrimSpace(string(out))
}

// A durable terminal's job environment cannot unset a variable, so the launcher that becomes its shell does.
func TestLocalJobLauncherRemovesTheVariablesOfTheDefaultAccount(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix only")
	}
	t.Parallel()
	env := []string{"CLAUDE_CONFIG_DIR=/wavesrv/own", "CODEX_HOME=/wavesrv/codex"}
	if got := runLauncherOutput(t, env); got != "[/wavesrv/own][/wavesrv/codex]" {
		t.Errorf("without a removal: %q", got)
	}
	if got := runLauncherOutput(t, env, "CLAUDE_CONFIG_DIR"); got != "[][/wavesrv/codex]" {
		t.Errorf("the default account of claude: %q", got)
	}
	if got := runLauncherOutput(t, env, "CLAUDE_CONFIG_DIR", "CODEX_HOME"); got != "[][]" {
		t.Errorf("both: %q", got)
	}
}

// What the launcher unsets comes from the catalog; a name that is not a variable name is never put in a shell script.
func TestLocalJobLauncherIgnoresAnythingButAVariableName(t *testing.T) {
	t.Parallel()
	marker := filepath.Join(t.TempDir(), "pwned")
	body := localJobBody([]string{"X; touch " + marker, "$(touch " + marker + ")", "A B", "", "1BAD", "GOOD_ONE"})
	if strings.Contains(body, "touch") || strings.Contains(body, "A B") || !strings.Contains(body, "unset "+localJobCwdVarName+" GOOD_ONE;") {
		t.Errorf("body %q", body)
	}
	if body := localJobBody(nil); body != localJobLauncherBody {
		t.Errorf("no removal changes the launcher: %q", body)
	}
}
