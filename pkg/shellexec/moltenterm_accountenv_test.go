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

const oddFolder = `/accounts/it's a "dir" $HOME with spaces/.claude-pro`

// A shell with no integration (sh, ksh, nu) never runs the swap token, yet the pane records the account it started on:
// the folder is in the environment the shell starts from, whatever characters it holds (M1, #2687).
func TestAShellWithNoIntegrationStartsOnTheAccount(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix shells")
	}
	t.Parallel()
	token := &shellutil.TokenSwapEntry{
		Env: map[string]string{
			"CLAUDE_CONFIG_DIR": oddFolder, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": oddFolder,
			"MOLTENTERM_PIN_CODEX_HOME": "-", "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR CODEX_HOME",
		},
		UnsetEnv: []string{"CODEX_HOME"},
	}
	for _, shell := range []string{"/bin/sh", "ksh", "dash"} {
		path, err := exec.LookPath(shell)
		if err != nil {
			continue
		}
		if moltenIntegratedShell(shellutil.GetShellTypeFromShellPath(path)) {
			t.Fatalf("%s has an integration: this test is for the shells that have none", path)
		}
		cmd := exec.Command(path, "-c", `printf '[%s][%s]' "$CLAUDE_CONFIG_DIR" "${CODEX_HOME-UNSET}"`)
		cmd.Env = localShellEnv(token)
		out, err := cmd.CombinedOutput()
		if err != nil || string(out) != "["+oddFolder+"][UNSET]" {
			t.Errorf("%s: got %q (%v)", path, out, err)
		}
	}
}

// Both starts of a local shell build their environment through localShellEnv: the interactive one as the one of a command,
// and the job's carries the folders for a shell as well as for a command.
func TestEveryLocalStartTakesTheAccountEnvironment(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("shellexec.go")
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	start := strings.Index(text, "func StartLocalShellProc(")
	end := strings.Index(text[start:], "\n}\n")
	body := text[start : start+end]
	if n := strings.Count(body, "ecmd.Env = localShellEnv(cmdOpts.SwapToken)"); n != 2 || strings.Contains(body, "localShellBaseEnv()") {
		t.Errorf("StartLocalShellProc builds its environment through localShellEnv %d times, want 2 (the shell and the command), never through the base alone", n)
	}
	jobData, err := os.ReadFile("moltenterm_localjob.go")
	if err != nil {
		t.Fatal(err)
	}
	job := string(jobData)
	at := strings.Index(job, "maps.Copy(env, accountEnvOf(cmdOpts.SwapToken))")
	if at < 0 {
		t.Fatal("the job's environment takes no account folder")
	}
	if near := job[max(0, at-160):at]; strings.Contains(near, "if cmdStr") {
		t.Errorf("the job takes the account folders for a command only: %q", near)
	}
}

// The pins a MoltenTerm that started this one left in the environment are not this terminal's.
func TestInheritedPinsAreNotPassedOn(t *testing.T) {
	t.Setenv("MOLTENTERM_PINNED", "CLAUDE_CONFIG_DIR")
	t.Setenv("MOLTENTERM_PIN_CLAUDE_CONFIG_DIR", "/x")
	t.Setenv("MOLTENTERM_PIN_CODEX_HOME", "-")
	t.Setenv("MOLTENTERM_PINBALL", "kept")
	t.Setenv("MOLTEN_TEST_KEEP", "kept")
	env := localShellBaseEnv()
	for _, kv := range env {
		if strings.HasPrefix(kv, "MOLTENTERM_PIN_") || strings.HasPrefix(kv, "MOLTENTERM_PINNED=") {
			t.Errorf("the environment still holds %q", kv)
		}
	}
	if got, _ := envValue(env, "MOLTEN_TEST_KEEP"); got != "kept" {
		t.Error("another variable was lost")
	}
	if got, _ := envValue(env, "MOLTENTERM_PINBALL"); got != "kept" {
		t.Error("a variable that only starts like a pin was lost")
	}
	token := &shellutil.TokenSwapEntry{Env: map[string]string{"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": "/mine", "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR", "CLAUDE_CONFIG_DIR": "/mine"}}
	cmd := exec.Command("/bin/true")
	cmd.Env = localShellEnv(token)
	shellutil.UpdateCmdEnv(cmd, commandBlockEnv(token.Env))
	if got, _ := envValue(cmd.Env, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR"); got != "/mine" {
		t.Errorf("the token's own pin: %q", got)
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
	if strings.Contains(body, "touch") || strings.Contains(body, "A B") || !strings.HasSuffix(strings.SplitN(body, "; exec", 2)[0], " GOOD_ONE") {
		t.Errorf("body %q", body)
	}
}

// A MoltenTerm started from a terminal of another MoltenTerm inherits its pins; the job manager passes them on. The
// launcher removes them, so a terminal bound to no account never puts back another terminal's account.
func TestLocalJobLauncherRemovesTheInheritedPins(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix only")
	}
	t.Parallel()
	cmd, args := LocalJobLaunch("/bin/sh", []string{"-c", `echo "[$MOLTENTERM_PINNED][$MOLTENTERM_PIN_CLAUDE_CONFIG_DIR][$MOLTENTERM_PIN_CODEX_HOME][$MOLTENTERM_PIN_KIMI_CODE_HOME][$KEPT]"`})
	c := exec.Command(cmd, args...)
	c.Env = []string{"PATH=" + os.Getenv("PATH"), localJobCwdVarName + "=" + t.TempDir(), "MOLTENTERM_PINNED=CLAUDE_CONFIG_DIR", "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR=/x", "MOLTENTERM_PIN_CODEX_HOME=-", "MOLTENTERM_PIN_KIMI_CODE_HOME=/y", "KEPT=yes"}
	out, err := c.CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "[][][][][yes]" {
		t.Errorf("got %q (%v)", out, err)
	}
}
