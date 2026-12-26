// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package onboarding

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
)

// FR-BOSS-018, AC-2 and AC-3: Brokk's agent runs in a shell terminal that sources the developer's startup files, which often
// export what the status depends on. The status is also asked the way that terminal runs it, and only both can refuse a start.
// The shell here is a fake of the test's own folder (the real ones read the developer's own startup files): it reads a
// startup file of a temporary home, prints a banner, then runs what it was given, as `zsh -l -i -c` does. Values are synthetic.

// shellRig is a fake shell, a temporary home with its startup file, and the fake status commands.
type shellRig struct {
	home  string
	fakes string
	bin   string
}

func makeShellRig(t *testing.T, shellName string, startup string) shellRig {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("fake shells are sh")
	}
	rig := shellRig{home: t.TempDir(), fakes: t.TempDir(), bin: t.TempDir()}
	t.Setenv("HOME", rig.home)
	t.Setenv(TestSignInDirEnv, rig.fakes)
	t.Setenv("CLAUDE_CODE_OAUTH_TOKEN", "")
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	os.Unsetenv("CLAUDE_CODE_OAUTH_TOKEN")
	os.Unsetenv("CLAUDE_CONFIG_DIR")
	if err := os.WriteFile(filepath.Join(rig.home, ".fakerc"), []byte(startup), 0600); err != nil {
		t.Fatal(err)
	}
	shell := filepath.Join(rig.bin, shellName)
	writeScript(t, shell, strings.Join([]string{
		`test "$1" = -l && test "$2" = -i && test "$3" = -c || exit 90`,
		`test -f "$HOME/.fakerc" && . "$HOME/.fakerc"`,
		`echo "welcome back: you are not logged in to the office VPN"`,
		`eval "$4"`,
	}, "\n")+"\n")
	prev := statusShell
	statusShell = func() string { return shell }
	t.Cleanup(func() { statusShell = prev })
	return rig
}

func (r shellRig) status(t *testing.T, profile string, body string) {
	t.Helper()
	writeScript(t, filepath.Join(r.fakes, profile+"-status.sh"), body)
}

const claudeSignedByToken = "test -n \"$CLAUDE_CODE_OAUTH_TOKEN\" && { echo '{\"loggedIn\":true,\"authMethod\":\"oauth_token\"}'; exit 0; }\n" +
	"echo '{\"loggedIn\":false,\"authMethod\":\"none\"}'\nexit 1\n"

// The review's proof: an agent signed in through a token the developer's startup file exports is signed out for wavesrv's own
// environment and signed in for his terminal. The terminal's word is the one that counts.
func TestStatusVerdictInShellSeesWhatBrokksTerminalSees(t *testing.T) {
	rig := makeShellRig(t, "zsh", "export CLAUDE_CODE_OAUTH_TOKEN=synthetic-not-a-token\n")
	rig.status(t, "claude-code", claudeSignedByToken)
	ctx := context.Background()
	if got := StatusVerdict(ctx, "claude-code", "", agentaccounts.EnvChange{}); got != SignInVerdictSignedOut {
		t.Fatalf("wavesrv's own environment holds no token: verdict %q, want signed out", got)
	}
	if got := StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{}); got != SignInVerdictSignedIn {
		t.Errorf("verdict %q: the agent of Brokk's terminal is signed in through the startup file, so every start of Brokk would be refused", got)
	}

	// Without that startup file the terminal agrees with wavesrv: signed out by both.
	if err := os.WriteFile(filepath.Join(rig.home, ".fakerc"), []byte("# nothing\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{}); got != SignInVerdictSignedOut {
		t.Errorf("verdict %q, want signed out by the terminal too", got)
	}
}

// The same proof with the developer's real shell, as the review made it: zsh, login and interactive, reading the startup
// file of a temporary home. Skipped where there is no zsh.
func TestStatusVerdictInShellInARealZsh(t *testing.T) {
	zsh, err := exec.LookPath("zsh")
	if err != nil || runtime.GOOS == "windows" {
		t.Skip("no zsh on this computer")
	}
	home := t.TempDir()
	fakes := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("ZDOTDIR", home)
	t.Setenv(TestSignInDirEnv, fakes)
	t.Setenv("CLAUDE_CODE_OAUTH_TOKEN", "")
	os.Unsetenv("CLAUDE_CODE_OAUTH_TOKEN")
	if err := os.WriteFile(filepath.Join(home, ".zshrc"), []byte("export CLAUDE_CODE_OAUTH_TOKEN=synthetic-not-a-token\necho 'logged out, says a banner'\n"), 0600); err != nil {
		t.Fatal(err)
	}
	writeScript(t, filepath.Join(fakes, "claude-code-status.sh"), claudeSignedByToken)
	prev := statusShell
	statusShell = func() string { return zsh }
	t.Cleanup(func() { statusShell = prev })

	ctx := context.Background()
	if got := StatusVerdict(ctx, "claude-code", "", agentaccounts.EnvChange{}); got != SignInVerdictSignedOut {
		t.Fatalf("wavesrv's own environment holds no token: verdict %q, want signed out", got)
	}
	if got := StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{}); got != SignInVerdictSignedIn {
		t.Errorf("verdict %q: in zsh the startup file signs the agent in", got)
	}
}

// The account's folder variable is put back after the startup files, as the shell integration does, so a CLAUDE_CONFIG_DIR of
// the developer's own startup file never answers for the account his terminal runs on. The variables of the shell's start
// come first, and the variable of his launch is set.
func TestStatusVerdictInShellPutsTheAccountBackAfterTheStartupFiles(t *testing.T) {
	rig := makeShellRig(t, "bash", "export CLAUDE_CONFIG_DIR=/the/dotfile/folder\n")
	ctx := context.Background()
	rig.status(t, "claude-code", "test \"$CLAUDE_CONFIG_DIR\" = /the/pro/folder\n")
	if got := StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{Set: map[string]string{"CLAUDE_CONFIG_DIR": "/the/pro/folder"}}); got != SignInVerdictSignedIn {
		t.Errorf("on the named folder: verdict %q", got)
	}
	if got := StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{}); got != SignInVerdictSignedOut {
		t.Errorf("with nothing put back the startup file's folder stays, and it is not the account's: verdict %q", got)
	}
	rig.status(t, "claude-code", "test -z \"$CLAUDE_CONFIG_DIR\"\n")
	if got := StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{}, agentaccounts.EnvChange{Unset: []string{"CLAUDE_CONFIG_DIR"}}); got != SignInVerdictSignedIn {
		t.Errorf("on the usual folder: verdict %q", got)
	}
	rig.status(t, "claude-code", "test \"$MARK\" = from-start && test \"$MOLTENTERM_OWN_SESSION\" = 1\n")
	if got := StatusVerdictInShell(ctx, "claude-code", agentaccounts.EnvChange{Set: map[string]string{"MARK": "from-start"}}, agentaccounts.EnvChange{}); got != SignInVerdictSignedIn {
		t.Errorf("the environment the shell starts from and his launch's variable: verdict %q", got)
	}
}

// What the startup files print comes before the marker and is never read as the command's words; claude's exit code 0 is
// signed in; the words of Codex are read after the marker only.
func TestStatusVerdictInShellReadsTheCommandAndNothingBeforeIt(t *testing.T) {
	rig := makeShellRig(t, "zsh", "echo 'logged out of everything'\n")
	ctx := context.Background()
	none := agentaccounts.EnvChange{}
	rig.status(t, "codex", "echo 'Logged in using ChatGPT' >&2\n")
	if got := StatusVerdictInShell(ctx, "codex", none, none); got != SignInVerdictSignedIn {
		t.Errorf("a banner that says the user is out came before the command: verdict %q", got)
	}
	rig.status(t, "codex", "echo 'Not logged in' >&2\nexit 1\n")
	if got := StatusVerdictInShell(ctx, "codex", none, none); got != SignInVerdictSignedOut {
		t.Errorf("the command's own words: verdict %q", got)
	}
	rig.status(t, "codex", "echo 'Error checking login status: disk' >&2\nexit 1\n")
	if got := StatusVerdictInShell(ctx, "codex", none, none); got != "" {
		t.Errorf("a command that could not tell says nothing: verdict %q", got)
	}
	rig.status(t, "claude-code", "echo 'not logged in, said a banner'\n")
	if got := StatusVerdictInShell(ctx, "claude-code", none, none); got != SignInVerdictSignedIn {
		t.Errorf("claude's exit code 0 is signed in: verdict %q", got)
	}
}

// Any doubt is no verdict: a shell that is not known, a script that never reached the command, no answer in time.
func TestStatusVerdictInShellSaysNothingInDoubt(t *testing.T) {
	rig := makeShellRig(t, "zsh", "# nothing\n")
	ctx := context.Background()
	none := agentaccounts.EnvChange{}
	rig.status(t, "claude-code", "echo '{\"loggedIn\":false}'\nexit 1\n")
	if got := StatusVerdictInShell(ctx, "claude-code", none, none); got != SignInVerdictSignedOut {
		t.Fatalf("the rig itself: verdict %q", got)
	}

	// A startup file that replaces the shell: the script never runs.
	if err := os.WriteFile(filepath.Join(rig.home, ".fakerc"), []byte("exit 0\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := StatusVerdictInShell(ctx, "claude-code", none, none); got != "" {
		t.Errorf("a script that never reached the command: verdict %q", got)
	}
	if err := os.WriteFile(filepath.Join(rig.home, ".fakerc"), []byte("# nothing\n"), 0600); err != nil {
		t.Fatal(err)
	}

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if got := StatusVerdictInShell(cancelled, "claude-code", none, none); got != "" {
		t.Errorf("a cancelled context: verdict %q", got)
	}
	if got := StatusVerdictInShell(ctx, "no-such-agent", none, none); got != "" {
		t.Errorf("an unknown agent: verdict %q", got)
	}
	if got := StatusVerdictInShell(ctx, "kimi", none, none); got != "" {
		t.Errorf("an agent with no status command: verdict %q", got)
	}

	// A shell whose words are not known is not run.
	nu := filepath.Join(rig.bin, "nu")
	writeScript(t, nu, "exit 0\n")
	statusShell = func() string { return nu }
	if got := StatusVerdictInShell(ctx, "claude-code", none, none); got != "" {
		t.Errorf("a shell that is not known: verdict %q", got)
	}
	// A variable that is no variable's name is not written into a script.
	zsh := filepath.Join(rig.bin, "zsh")
	statusShell = func() string { return zsh }
	if got := StatusVerdictInShell(ctx, "claude-code", none, agentaccounts.EnvChange{Set: map[string]string{"A B; touch x": "1"}}); got != "" {
		t.Errorf("a name that is no variable: verdict %q", got)
	}
}

// The script writes the account's variable in the words of the shell, and quotes what it quotes.
func TestStatusScriptSpeaksTheShellsWords(t *testing.T) {
	t.Parallel()
	after := agentaccounts.EnvChange{Set: map[string]string{"CLAUDE_CONFIG_DIR": "/a folder/with $dollar"}, Unset: []string{"CODEX_HOME"}}
	posix, ok := syntaxOfShell("zsh")
	if !ok {
		t.Fatal("zsh is a shell it knows")
	}
	script, ok := posix.script(after, "claude auth status")
	marker := "printf '\\n" + signInShellMarker + "\\n'"
	want := "export CLAUDE_CONFIG_DIR=\"/a folder/with \\$dollar\" && unset CODEX_HOME && " + marker + " && claude auth status"
	if !ok || script != want {
		t.Errorf("zsh script %q, want %q: the variables first, the marker after them, each only when the one before succeeded", script, want)
	}
	fish, ok := syntaxOfShell("fish")
	if !ok {
		t.Fatal("fish is a shell it knows")
	}
	script, ok = fish.script(after, "claude auth status")
	if !ok || !strings.HasPrefix(script, "set -gx CLAUDE_CONFIG_DIR ") || !strings.Contains(script, " && begin; set -e CODEX_HOME; true; end && "+marker+" && ") {
		t.Errorf("fish script %q", script)
	}
	for _, name := range []string{"nu", "pwsh", "powershell", "xonsh", ""} {
		if _, ok := syntaxOfShell(name); ok {
			t.Errorf("%q is not a shell whose words it knows", name)
		}
	}
}
