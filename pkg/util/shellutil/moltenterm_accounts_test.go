// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package shellutil

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// The agent accounts in the shell integration (FR-ACCT-004, #2687): the swap token sets the folder variable of the account
// a terminal starts on before the developer's startup files, which may export their own; the pin puts it back after
// them. These tests run the real integration scripts in a real shell, on a temporary home, with a fake wsh that hands out
// the token's exports: they touch neither the developer's startup files nor any agent.

const pinNotice = "MoltenTerm: CLAUDE_CONFIG_DIR from your startup files was replaced by this terminal's account."

type accountShell struct {
	t       *testing.T
	integ   string
	binDir  string
	userDir string
}

// newAccountShell writes the integration scripts and a fake wsh whose `token` prints exports, for a shell type.
func newAccountShell(t *testing.T, shellType string, token map[string]string) *accountShell {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("no zsh, bash or fish on Windows")
	}
	root := t.TempDir()
	home := filepath.Join(root, "data")
	binDir := filepath.Join(root, "bin")
	userDir := filepath.Join(root, "user")
	for _, dir := range []string{home, binDir, userDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	makeIntegrationDirs(t, home)
	if err := InitRcFiles(home, binDir); err != nil {
		t.Fatal(err)
	}
	exports, err := EncodeEnvVarsForShell(shellType, token)
	if err != nil {
		t.Fatal(err)
	}
	tokenFile := filepath.Join(root, "token.txt")
	if err := os.WriteFile(tokenFile, []byte(exports), 0o600); err != nil {
		t.Fatal(err)
	}
	fake := "#!/bin/sh\ncase \"$1\" in token) cat " + HardQuote(tokenFile) + " ;; esac\n"
	if err := os.WriteFile(filepath.Join(binDir, "wsh"), []byte(fake), 0o755); err != nil {
		t.Fatal(err)
	}
	return &accountShell{t: t, integ: home, binDir: binDir, userDir: userDir}
}

func (s *accountShell) writeUser(name string, content string) {
	s.t.Helper()
	if err := os.WriteFile(filepath.Join(s.userDir, name), []byte(content), 0o644); err != nil {
		s.t.Fatal(err)
	}
}

func (s *accountShell) env(extra ...string) []string {
	return append([]string{"HOME=" + s.userDir, "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "TERM=xterm-256color", "WAVETERM_SWAPTOKEN=fake", "LANG=C"}, extra...)
}

// run starts the shell like the app does and prints what the variable holds after the startup files, or "UNSET".
func (s *accountShell) run(args []string, env []string, script string) (stdout string, stderr string) {
	s.t.Helper()
	shellPath, err := exec.LookPath(args[0])
	if err != nil {
		s.t.Skipf("%s is not installed", args[0])
	}
	cmd := exec.Command(shellPath, args[1:]...)
	cmd.Dir = s.userDir
	cmd.Env = env
	cmd.Args = append(cmd.Args, script)
	var out, errOut bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errOut
	if err := cmd.Run(); err != nil {
		s.t.Fatalf("%v: %v\nstdout: %s\nstderr: %s", args, err, out.String(), errOut.String())
	}
	return out.String(), errOut.String()
}

const printVariables = `echo "CLAUDE=${CLAUDE_CONFIG_DIR-UNSET}"; echo "CODEX=${CODEX_HOME-UNSET}"; env | grep '^MOLTENTERM_PIN' | sort`

func (s *accountShell) zsh(login bool, script string) (string, string) {
	args := []string{"zsh", "-i"}
	if login {
		args = []string{"zsh", "-l", "-i"}
	}
	args = append(args, "-c")
	return s.run(args, s.env("ZDOTDIR="+filepath.Join(s.integ, ZshIntegrationDir)), script)
}

func (s *accountShell) bash(script string) (string, string) {
	return s.run([]string{"bash", "--rcfile", filepath.Join(s.integ, BashIntegrationDir, ".bashrc"), "-i", "-c"}, s.env(), script)
}

func variableOf(stdout string, name string) string {
	for _, line := range strings.Split(stdout, "\n") {
		if v, ok := strings.CutPrefix(line, name+"="); ok {
			return v
		}
	}
	return "<not printed>"
}

type shellCase struct {
	name       string
	token      map[string]string
	userExport string
	wantClaude string
	wantCodex  string
	wantNotice string
}

func accountShellCases() []shellCase {
	pro := "/accounts/.claude-pro"
	return []shellCase{
		{
			name:       "the startup file's value is replaced by the account's, and said once",
			token:      map[string]string{"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			userExport: "export CLAUDE_CONFIG_DIR=/other\n",
			wantClaude: pro, wantCodex: "UNSET", wantNotice: pinNotice,
		},
		{
			name:       "an account with nothing in the startup files is silent",
			token:      map[string]string{"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			wantClaude: pro, wantCodex: "UNSET",
		},
		{
			name:       "the same value as the pin is silent",
			token:      map[string]string{"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			userExport: "export CLAUDE_CONFIG_DIR=" + pro + "\n",
			wantClaude: pro, wantCodex: "UNSET",
		},
		{
			name:       "the default account removes what the startup files exported",
			token:      map[string]string{"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": "-", "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			userExport: "export CLAUDE_CONFIG_DIR=/other\n",
			wantClaude: "UNSET", wantCodex: "UNSET",
			wantNotice: "MoltenTerm: CLAUDE_CONFIG_DIR from your startup files was removed: this terminal uses the default folder.",
		},
		{
			name:       "the default account with nothing exported is silent",
			token:      map[string]string{"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": "-", "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			wantClaude: "UNSET", wantCodex: "UNSET",
		},
		{
			name:       "without pins the developer's own value stays",
			token:      map[string]string{"WAVETERM_BLOCKID": "b"},
			userExport: "export CLAUDE_CONFIG_DIR=/other\n",
			wantClaude: "/other", wantCodex: "UNSET",
		},
		{
			name:       "an account that is not set up here exports nothing and says so",
			token:      map[string]string{"MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": "?Claude Code", "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			userExport: "export CLAUDE_CONFIG_DIR=/other\n",
			wantClaude: "/other", wantCodex: "UNSET",
			wantNotice: "MoltenTerm: this terminal's Claude Code account is not set up on this computer.",
		},
		{
			name: "two agents, each with its own pin",
			token: map[string]string{
				"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro,
				"MOLTENTERM_PIN_CODEX_HOME": "-", "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR CODEX_HOME",
			},
			userExport: "export CLAUDE_CONFIG_DIR=/other\nexport CODEX_HOME=/other-codex\n",
			wantClaude: pro, wantCodex: "UNSET", wantNotice: pinNotice,
		},
		{
			// Spaces, quotes and a dollar sign: the folder is exported and put back byte for byte, in every shell.
			name:       "a folder with spaces, quotes and a dollar sign",
			token:      map[string]string{"CLAUDE_CONFIG_DIR": oddFolder, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": oddFolder, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			userExport: "export CLAUDE_CONFIG_DIR=/other\n",
			wantClaude: oddFolder, wantCodex: "UNSET", wantNotice: pinNotice,
		},
		{
			name:       "a folder with spaces, quotes and a dollar sign, the startup files exporting the same",
			token:      map[string]string{"CLAUDE_CONFIG_DIR": oddFolder, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": oddFolder, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"},
			userExport: "export CLAUDE_CONFIG_DIR='" + strings.ReplaceAll(oddFolder, "'", `'\''`) + "'\n",
			wantClaude: oddFolder, wantCodex: "UNSET",
		},
		{
			// What the list holds is only ever a variable name: nothing else is expanded indirectly or run.
			name:       "names that are not variable names are ignored",
			token:      map[string]string{"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PINNED": "1 a-b ;touch-it $(x) CLAUDE_CONFIG_DIR *"},
			userExport: "export CLAUDE_CONFIG_DIR=/other\n",
			wantClaude: pro, wantCodex: "UNSET", wantNotice: pinNotice,
		},
	}
}

// oddFolder has everything a shell quoting could trip on.
const oddFolder = `/accounts/it's a "dir" $HOME with spaces/.claude-pro`

func checkAccountShell(t *testing.T, tt shellCase, stdout string, stderr string) {
	t.Helper()
	if got := variableOf(stdout, "CLAUDE"); got != tt.wantClaude {
		t.Errorf("CLAUDE_CONFIG_DIR is %q, want %q\nstdout: %s\nstderr: %s", got, tt.wantClaude, stdout, stderr)
	}
	if got := variableOf(stdout, "CODEX"); got != tt.wantCodex {
		t.Errorf("CODEX_HOME is %q, want %q", got, tt.wantCodex)
	}
	if tt.wantNotice == "" {
		if strings.Contains(stderr, "MoltenTerm:") {
			t.Errorf("a notice nobody asked for: %s", stderr)
		}
		return
	}
	if n := strings.Count(stderr, tt.wantNotice); n != 1 {
		t.Errorf("the notice %q was printed %d times, want once\nstderr: %s", tt.wantNotice, n, stderr)
	}
}

func TestZshPutsTheTerminalsAccountBackAfterTheStartupFiles(t *testing.T) {
	for _, tt := range accountShellCases() {
		t.Run(tt.name, func(t *testing.T) {
			s := newAccountShell(t, ShellType_zsh, tt.token)
			s.writeUser(".zshrc", tt.userExport)
			stdout, stderr := s.zsh(false, printVariables)
			checkAccountShell(t, tt, stdout, stderr)
		})
	}
}

func TestBashPutsTheTerminalsAccountBackAfterTheStartupFiles(t *testing.T) {
	for _, tt := range accountShellCases() {
		t.Run(tt.name, func(t *testing.T) {
			s := newAccountShell(t, ShellType_bash, tt.token)
			s.writeUser(".bash_profile", tt.userExport)
			stdout, stderr := s.bash(printVariables)
			checkAccountShell(t, tt, stdout, stderr)
		})
	}
}

// A developer's startup file may set nounset (set -u): the accounts' block reads only variables that may be unset through
// a default, so it neither fails nor hides the terminal's account, whatever the pins are, or whether there are any.
func nounsetFailures(stderr string) []string {
	var found []string
	for _, line := range strings.Split(stderr, "\n") {
		lower := strings.ToLower(line)
		ours := strings.Contains(lower, "moltenterm_") || strings.Contains(lower, "_moltenterm") || strings.Contains(line, "CLAUDE_CONFIG_DIR:") || strings.Contains(line, "CODEX_HOME:")
		if ours && (strings.Contains(lower, "parameter not set") || strings.Contains(lower, "unbound variable") || strings.Contains(lower, "bad substitution")) {
			found = append(found, line)
		}
	}
	return found
}

func TestZshWithNounsetPutsTheAccountBack(t *testing.T) {
	for _, tt := range accountShellCases() {
		t.Run(tt.name, func(t *testing.T) {
			s := newAccountShell(t, ShellType_zsh, tt.token)
			s.writeUser(".zshrc", "setopt nounset\n"+tt.userExport)
			stdout, stderr := s.zsh(false, printVariables)
			checkAccountShell(t, tt, stdout, stderr)
			if bad := nounsetFailures(stderr); len(bad) > 0 {
				t.Errorf("failures under nounset: %v", bad)
			}
		})
	}
	// No pin at all, nounset on: the block returns before it reads anything.
	s := newAccountShell(t, ShellType_zsh, map[string]string{"WAVETERM_BLOCKID": "b"})
	s.writeUser(".zshrc", "setopt nounset\n")
	if _, stderr := s.zsh(false, printVariables); len(nounsetFailures(stderr)) > 0 {
		t.Errorf("failures under nounset with no pin: %s", stderr)
	}
}

func TestBashWithNounsetPutsTheAccountBack(t *testing.T) {
	for _, tt := range accountShellCases() {
		t.Run(tt.name, func(t *testing.T) {
			s := newAccountShell(t, ShellType_bash, tt.token)
			s.writeUser(".bash_profile", "set -u\n"+tt.userExport)
			stdout, stderr := s.bash(printVariables)
			checkAccountShell(t, tt, stdout, stderr)
			if bad := nounsetFailures(stderr); len(bad) > 0 {
				t.Errorf("failures under set -u: %v", bad)
			}
		})
	}
	s := newAccountShell(t, ShellType_bash, map[string]string{"WAVETERM_BLOCKID": "b"})
	s.writeUser(".bash_profile", "set -u\n")
	if _, stderr := s.bash(printVariables); len(nounsetFailures(stderr)) > 0 {
		t.Errorf("failures under set -u with no pin: %s", stderr)
	}
}

// zsh reads ~/.zlogin after ~/.zshrc in a login shell: it may export the variable too.
func TestZshPutsTheAccountBackAfterZlogin(t *testing.T) {
	pro := "/accounts/.claude-pro"
	s := newAccountShell(t, ShellType_zsh, map[string]string{"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"})
	s.writeUser(".zlogin", "export CLAUDE_CONFIG_DIR=/from-zlogin\n")
	stdout, stderr := s.zsh(true, printVariables)
	if got := variableOf(stdout, "CLAUDE"); got != pro {
		t.Errorf("after ~/.zlogin: %q, want %q\nstderr: %s", got, pro, stderr)
	}
	if n := strings.Count(stderr, pinNotice); n != 1 {
		t.Errorf("the notice was printed %d times, want once: %s", n, stderr)
	}
}

// #2702: the accounts' helpers do their work at startup and leave nothing in the developer's shell, login or not, as
// bash does.
func TestTheAccountHelpersAreNotLeftInTheShell(t *testing.T) {
	pro := "/accounts/.claude-pro"
	token := map[string]string{"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"}
	const zshLeft = `echo "CLAUDE=${CLAUDE_CONFIG_DIR-UNSET}"; print -l ${(k)functions} | grep '^_moltenterm_account' | sed 's/^/LEFT=/'`
	const bashLeft = `echo "CLAUDE=${CLAUDE_CONFIG_DIR-UNSET}"; declare -F | grep ' _moltenterm_account' | sed 's/^/LEFT=/'`
	for name, run := range map[string]func(*accountShell) (string, string){
		"zsh":       func(s *accountShell) (string, string) { return s.zsh(false, zshLeft) },
		"zsh login": func(s *accountShell) (string, string) { return s.zsh(true, zshLeft) },
		"bash":      func(s *accountShell) (string, string) { return s.bash(bashLeft) },
	} {
		t.Run(name, func(t *testing.T) {
			shellType := ShellType_zsh
			if name == "bash" {
				shellType = ShellType_bash
			}
			s := newAccountShell(t, shellType, token)
			s.writeUser(".zlogin", "export CLAUDE_CONFIG_DIR=/from-zlogin\n")
			stdout, stderr := run(s)
			if got := variableOf(stdout, "CLAUDE"); got != pro {
				t.Errorf("the account was not put back: %q\nstderr: %s", got, stderr)
			}
			if strings.Contains(stdout, "LEFT=") {
				t.Errorf("helpers left in the shell:\n%s", stdout)
			}
		})
	}
}

// The pins are exported, so a program the terminal starts sees what the terminal's account is; the tests above also show
// the shell integration scripts keep working with no pin at all.
func TestThePinsAreExportedToChildren(t *testing.T) {
	pro := "/accounts/.claude-pro"
	token := map[string]string{"CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR": pro, "MOLTENTERM_PINNED": "CLAUDE_CONFIG_DIR"}
	for name, run := range map[string]func(*accountShell) (string, string){
		"zsh":  func(s *accountShell) (string, string) { return s.zsh(false, printVariables) },
		"bash": func(s *accountShell) (string, string) { return s.bash(printVariables) },
	} {
		t.Run(name, func(t *testing.T) {
			s := newAccountShell(t, map[string]string{"zsh": ShellType_zsh, "bash": ShellType_bash}[name], token)
			stdout, _ := run(s)
			if !strings.Contains(stdout, "MOLTENTERM_PIN_CLAUDE_CONFIG_DIR="+pro) {
				t.Errorf("the pin is not exported: %s", stdout)
			}
		})
	}
}

// accountsBlock is the part of an integration script that puts the accounts back, between its markers.
func accountsBlock(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	start := strings.Index(text, "# MOLTENTERM-PATCH (#2687): the agent accounts.")
	end := strings.Index(text, "# MOLTENTERM-PATCH-END (#2687)")
	if start < 0 || end < start {
		t.Fatalf("%s has no accounts block", filepath.Base(path))
	}
	return text[start:end]
}

func TestFishPutsTheAccountsBack(t *testing.T) {
	fish, err := exec.LookPath("fish")
	if err != nil || runtime.GOOS == "windows" {
		t.Skip("fish is not installed")
	}
	home := t.TempDir()
	makeIntegrationDirs(t, home)
	if err := InitRcFiles(home, filepath.Join(home, "bin")); err != nil {
		t.Fatal(err)
	}
	block := accountsBlock(t, filepath.Join(home, FishIntegrationDir, "wave.fish"))
	script := "set -gx CLAUDE_CONFIG_DIR /other; set -gx CODEX_HOME /other-codex; set -gx MOLTENTERM_PINNED 'CLAUDE_CONFIG_DIR CODEX_HOME'; " +
		"set -gx MOLTENTERM_PIN_CLAUDE_CONFIG_DIR /accounts/pro; set -gx MOLTENTERM_PIN_CODEX_HOME -\n" + block +
		"\nset -q CODEX_HOME; and echo CODEX=set; or echo CODEX=unset; echo CLAUDE=$CLAUDE_CONFIG_DIR\n"
	cmd := exec.Command(fish, "--no-config", "-c", script)
	cmd.Env = []string{"HOME=" + home, "PATH=/usr/bin:/bin"}
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "CLAUDE=/accounts/pro") || !strings.Contains(string(out), "CODEX=unset") {
		t.Errorf("got %q (%v)", out, err)
	}
	missing := exec.Command(fish, "--no-config", "-c", "set -gx MOLTENTERM_PINNED CLAUDE_CONFIG_DIR; set -gx MOLTENTERM_PIN_CLAUDE_CONFIG_DIR '?Claude Code'\n"+block)
	missing.Env = cmd.Env
	out, _ = missing.CombinedOutput()
	if !strings.Contains(string(out), "this terminal's Claude Code account is not set up on this computer.") {
		t.Errorf("the missing account: %q", out)
	}
	odd := exec.Command(fish, "--no-config", "-c", "set -gx CLAUDE_CONFIG_DIR /other; set -gx MOLTENTERM_PINNED CLAUDE_CONFIG_DIR; set -gx MOLTENTERM_PIN_CLAUDE_CONFIG_DIR "+HardQuoteFish(oddFolder)+"\n"+block+"\necho CLAUDE=$CLAUDE_CONFIG_DIR\n")
	odd.Env = cmd.Env
	out, err = odd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "CLAUDE="+oddFolder+"\n") {
		t.Errorf("a folder with spaces, quotes and a dollar sign: %q (%v)", out, err)
	}
}

func TestPwshPutsTheAccountsBack(t *testing.T) {
	pwsh, err := exec.LookPath("pwsh")
	if err != nil || runtime.GOOS == "windows" {
		t.Skip("pwsh is not installed")
	}
	home := t.TempDir()
	makeIntegrationDirs(t, home)
	if err := InitRcFiles(home, filepath.Join(home, "bin")); err != nil {
		t.Fatal(err)
	}
	block := accountsBlock(t, filepath.Join(home, PwshIntegrationDir, "wavepwsh.ps1"))
	script := "$env:CLAUDE_CONFIG_DIR = '/other'; $env:CODEX_HOME = '/other-codex'; $env:MOLTENTERM_PINNED = 'CLAUDE_CONFIG_DIR CODEX_HOME'; " +
		"$env:MOLTENTERM_PIN_CLAUDE_CONFIG_DIR = '/accounts/pro'; $env:MOLTENTERM_PIN_CODEX_HOME = '-'\n" + block +
		"\nWrite-Output \"CLAUDE=$env:CLAUDE_CONFIG_DIR\"; Write-Output \"CODEX=[$env:CODEX_HOME]\"\n"
	cmd := exec.Command(pwsh, "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.Env = []string{"HOME=" + home, "PATH=" + os.Getenv("PATH")}
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "CLAUDE=/accounts/pro") || !strings.Contains(string(out), "CODEX=[]") {
		t.Errorf("got %q (%v)", out, err)
	}
	odd := "$env:CLAUDE_CONFIG_DIR = '/other'; $env:MOLTENTERM_PINNED = 'CLAUDE_CONFIG_DIR'; $env:MOLTENTERM_PIN_CLAUDE_CONFIG_DIR = " + HardQuotePowerShell(oddFolder) + "\n" + block +
		"\nWrite-Output \"CLAUDE=$env:CLAUDE_CONFIG_DIR\"\n"
	oddCmd := exec.Command(pwsh, "-NoProfile", "-NonInteractive", "-Command", odd)
	oddCmd.Env = cmd.Env
	out, err = oddCmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "CLAUDE="+oddFolder) {
		t.Errorf("a folder with spaces, quotes and a dollar sign: %q (%v)", out, err)
	}
}
