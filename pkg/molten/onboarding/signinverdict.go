// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package onboarding

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentaccounts"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
	"github.com/wavetermdev/waveterm/pkg/util/shellutil"
)

// What an agent's own status command says of its sign-in, for Brokk to say that his agent must be signed in again
// (FR-BOSS-018, AC-2). The sign-in's own check (signincheck.go) takes any failure of the command for "not signed in",
// which is right after a sign-in the developer just made and wrong as a claim in front of him: here only what the vendor
// documents says it, and anything else (no command, not found, no answer in time, a failure that is not the documented
// one) is no verdict, so the message keeps its ordinary failure.
//
// A refusal needs certainty, so there are two runs. StatusVerdict runs the command in wavesrv's environment; Brokk's agent
// runs in a terminal whose shell sources the developer's startup files, which often export what the status depends on (a
// token, an API key, a cloud provider, the configuration folder), so StatusVerdictInShell runs it the way that terminal
// does. Only when both say "signed out" is it said.
//
// The command's output is read for the words that say the user is out and dropped: it may hold an account's address or a
// masked key, which no log, notification or agent gets (AC-8).

const (
	// SignInVerdictSignedIn: the status command ran and says the agent is signed in.
	SignInVerdictSignedIn = "signedin"
	// SignInVerdictSignedOut: the status command ran and says the agent is not.
	SignInVerdictSignedOut = "signedout"
)

// signInShellMarker is printed by the shell's script just before the status command: whatever the developer's startup files
// print comes before it and is never read as the command's words.
const signInShellMarker = "__MOLTEN_STATUS__"

// notSignedInExit is the exit code a vendor documents for "not signed in", by the agent's id in the catalogs. Claude Code:
// "Exits with code 0 if logged in, 1 if not" (https://code.claude.com/docs/en/cli-reference, `claude auth status`, read
// 2026-12-26). Codex prints "Not logged in" and exits 1 (codex-rs cli/src/login.rs, run_login_status), but also exits 1
// with "Error checking login status" when it could not tell: its code alone says nothing, its words do.
var notSignedInExit = map[string]int{
	"claude-code": 1,
}

// exitZeroIsSignedIn: the agent documents its exit code 0 as signed in, so no text of the output says otherwise (a banner of
// the developer's startup files, an account's name that holds "logged out").
var exitZeroIsSignedIn = map[string]bool{
	"claude-code": true,
}

// statusShell is the shell Brokk's terminal runs: the developer's own; tests give a fake.
var statusShell = shellutil.DetectLocalShellPath

// StatusVerdict runs the agent's documented status command in wavesrv's environment, with the account's folder variable as
// change says (the account Brokk's sessions run on), and gives its verdict: SignInVerdictSignedIn, SignInVerdictSignedOut,
// or "" when nothing can be said. profileId is the id of the guides' and sign-in catalogs ("claude-code"). It never starts
// anything but the status command, and it ends with ctx.
func StatusVerdict(ctx context.Context, profileId string, pathList string, change agentaccounts.EnvChange) string {
	profile, err := molten.FindAgent(profileId)
	if err != nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, signInStatusTimeout)
	defer cancel()
	cmd, err := signInStatusCmd(ctx, profile, pathList, change)
	if err != nil || cmd == nil {
		return ""
	}
	out := &limitedBuffer{max: signInStatusOutputMax}
	cmd.Stdout = out
	cmd.Stderr = out
	runErr := runBounded(cmd)
	if ctx.Err() != nil {
		return ""
	}
	return verdictOf(profileId, runErr, out.String())
}

// StatusVerdictInShell runs the same command the way Brokk's terminal runs his agent: in the developer's shell, login and
// interactive, so that its startup files are read; with the environment the terminal's shell starts from (start, what
// TokenEnv says) and the variables of his launch; then, after the startup files, the account's folder variable put back as
// the shell integration does (after, what PinnedEnv says); with its input closed. It is no verdict where there is any doubt:
// no command, a shell that is not known to speak the same words, a script that did not reach the command, no answer in
// time, an output that holds no verdict. Windows has no such shell here. It ends with ctx.
func StatusVerdictInShell(ctx context.Context, profileId string, start agentaccounts.EnvChange, after agentaccounts.EnvChange) string {
	if runtime.GOOS == "windows" {
		return ""
	}
	profile, err := molten.FindAgent(profileId)
	if err != nil {
		return ""
	}
	shell := statusShell()
	syntax, ok := syntaxOfShell(filepath.Base(shell))
	if !ok {
		return ""
	}
	command, ok := statusCommandLine(profile, syntax)
	if !ok {
		return ""
	}
	script, ok := syntax.script(after, command)
	if !ok {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, signInStatusTimeout)
	defer cancel()
	cmd := spawns.Command(ctx, shell, "-l", "-i", "-c", script)
	cmd.Env = append(applyEnvChange(os.Environ(), start), molten.OwnSessionEnvVar+"=1")
	cmd.Stdin = nil
	out := &limitedBuffer{max: signInStatusOutputMax}
	cmd.Stdout = out
	cmd.Stderr = out
	runErr := runBounded(cmd)
	if ctx.Err() != nil {
		return ""
	}
	output := out.String()
	at := strings.LastIndex(output, signInShellMarker)
	if at < 0 {
		return ""
	}
	return verdictOf(profileId, runErr, output[at+len(signInShellMarker):])
}

func verdictOf(profileId string, runErr error, output string) string {
	says := signInStatusOutRe.MatchString(output)
	if runErr == nil {
		if says && !exitZeroIsSignedIn[profileId] {
			return SignInVerdictSignedOut
		}
		return SignInVerdictSignedIn
	}
	var exit *exec.ExitError
	if !errors.As(runErr, &exit) {
		return ""
	}
	if says {
		return SignInVerdictSignedOut
	}
	if code, ok := notSignedInExit[profileId]; ok && exit.ExitCode() == code {
		return SignInVerdictSignedOut
	}
	return ""
}

// limitedBuffer keeps the first max bytes written and drops the rest: a shell whose startup files are chatty cannot fill the
// memory.
type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := b.max - b.buf.Len(); room > 0 {
		b.buf.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	return b.buf.String()
}

// shellSyntax is how a shell exports and removes a variable, and quotes a word.
type shellSyntax struct {
	export func(name string, value string) string
	remove func(name string) string
	quote  func(string) string
}

// syntaxOfShell knows the shells whose words it can write: the Bourne family and fish. Any other (nushell, PowerShell...)
// is no shell to run the status in, so it says nothing.
func syntaxOfShell(name string) (shellSyntax, bool) {
	switch strings.TrimSuffix(name, ".exe") {
	case "zsh", "bash", "sh", "dash", "ksh":
		return shellSyntax{
			export: func(name string, value string) string { return "export " + name + "=" + shellutil.HardQuote(value) },
			remove: func(name string) string { return "unset " + name },
			quote:  shellutil.HardQuote,
		}, true
	case "fish":
		return shellSyntax{
			export: func(name string, value string) string {
				return "set -gx " + name + " " + shellutil.HardQuoteFish(value)
			},
			// fish's set -e fails for a variable that is not set, which is no failure here: the variable is gone.
			remove: func(name string) string { return "begin; set -e " + name + "; true; end" },
			quote:  shellutil.HardQuoteFish,
		}, true
	}
	return shellSyntax{}, false
}

// script is what the shell runs once its startup files are read: the account's variable put back, the marker, the command,
// each one only when the one before it succeeded. A variable that cannot be put back (the startup file made it read-only)
// ends the run before the marker, so the command never answers for another account than the one asked about, and no
// verdict is read. ok is false for a name that is no variable's or a word that cannot be quoted.
func (s shellSyntax) script(after agentaccounts.EnvChange, command string) (string, bool) {
	var lines []string
	names := make([]string, 0, len(after.Set))
	for name := range after.Set {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		value := after.Set[name]
		if !shellutil.IsValidEnvVarName(name) || shellutil.HardQuote(value) == "" {
			return "", false
		}
		lines = append(lines, s.export(name, value))
	}
	for _, name := range after.Unset {
		if !shellutil.IsValidEnvVarName(name) {
			return "", false
		}
		lines = append(lines, s.remove(name))
	}
	lines = append(lines, "printf '\\n"+signInShellMarker+"\\n'", command)
	return strings.Join(lines, " && "), true
}

// statusCommandLine is the agent's status command as the shell writes it, found on the shell's own PATH, or its fake <id>-
// status.sh when TestSignInDirEnv is set (a test never starts a real agent). ok is false where there is none to run.
func statusCommandLine(profile molten.AgentProfile, syntax shellSyntax) (string, bool) {
	args := agentInstallCatalog[profile.Id].SignIn.StatusArgs
	if len(args) == 0 {
		return "", false
	}
	if dir := os.Getenv(TestSignInDirEnv); dir != "" {
		script := filepath.Join(dir, profile.Id+"-status.sh")
		if _, err := os.Stat(script); err != nil {
			return "", false
		}
		return "sh " + syntax.quote(script), true
	}
	words := make([]string, 0, len(args)+1)
	for _, word := range append([]string{profile.Executable}, args...) {
		quoted := syntax.quote(word)
		if quoted == "" {
			return "", false
		}
		words = append(words, quoted)
	}
	return strings.Join(words, " "), true
}
