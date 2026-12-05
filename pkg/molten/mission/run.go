// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/spawns"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

const maxCommandOutput = 16 << 20

// Runner runs a program in a folder and returns its standard output. Tests inject their own.
type Runner func(ctx context.Context, dir string, name string, args ...string) ([]byte, error)

// Tests replace them.
var readLoginPath = molten.LoginPath
var loginPathKnown = molten.LoginPathKnown
var recheckLoginPath = molten.RecheckLoginPath
var appBinDir = func() string {
	dataDir := wavebase.GetWaveDataDir()
	if dataDir == "" {
		return ""
	}
	return filepath.Join(dataDir, "bin")
}

// commandPath is the login shell's PATH, after the app's own bin folder: a step that runs `molten release …` gets the
// molten of the app running it, the one that knows the project's pipeline format.
func commandPath() string {
	path := readLoginPath()
	bin := appBinDir()
	if bin == "" {
		return path
	}
	if info, err := os.Stat(bin); err != nil || !info.IsDir() {
		return path
	}
	return bin + string(os.PathListSeparator) + path
}

type runEnvKey struct{}

// WithRunEnv adds variables to the environment of the commands ExecRunner runs with this context.
func WithRunEnv(ctx context.Context, vars ...string) context.Context {
	return context.WithValue(ctx, runEnvKey{}, append(append([]string{}, runEnvOf(ctx)...), vars...))
}

func runEnvOf(ctx context.Context) []string {
	vars, _ := ctx.Value(runEnvKey{}).([]string)
	return vars
}

type runInputKey struct{}

// WithRunInput gives the command ExecRunner runs with this context the bytes as its standard input: a Runner has no
// parameter for it, and `git cat-file --batch` reads its questions from there (#2844).
func WithRunInput(ctx context.Context, input []byte) context.Context {
	return context.WithValue(ctx, runInputKey{}, input)
}

func runInputOf(ctx context.Context) []byte {
	input, _ := ctx.Value(runInputKey{}).([]byte)
	return input
}

func commandEnv() []string {
	env := []string{}
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "PATH=") {
			continue
		}
		env = append(env, kv)
	}
	// Nothing may wait for a password or a prompt: the collector has no terminal.
	return append(env, "PATH="+commandPath(), "GIT_TERMINAL_PROMPT=0", "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1", "NO_COLOR=1")
}

// stepEnv is commandEnv for a command that runs a project's own tools (ci.prepare, a CI job, a build, a run, a launch
// step): while the login PATH is not read yet, it is read once more first, so `npm install` does not fail with exit
// 127 on the bare PATH of an app opened from the Finder (#2757). Such a command runs for minutes, the read is cheap.
func stepEnv() []string {
	if !loginPathKnown() {
		recheckLoginPath()
	}
	return commandEnv()
}

type limitedBuffer struct {
	bytes.Buffer
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.Len()+len(p) > maxCommandOutput {
		return 0, fmt.Errorf("output larger than %d bytes", maxCommandOutput)
	}
	return b.Buffer.Write(p)
}

// ExecRunner runs programs with the login shell's PATH; the error carries the program's last error line.
func ExecRunner(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
	return ExecRunnerInput(ctx, dir, runInputOf(ctx), name, args...)
}

// commandError is a program's failure with the text callers have always read; the cause stays reachable, so that a
// caller can tell an exit status from a program that could not start.
type commandError struct {
	text  string
	cause error
}

func (e *commandError) Error() string { return e.text }

func (e *commandError) Unwrap() error { return e.cause }

// exitStatus is the exit status of a program that ran and failed, -1 for any other error.
func exitStatus(err error) int {
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode()
	}
	return -1
}

// ExecRunnerInput is ExecRunner with input on the program's standard input (none when input is nil).
func ExecRunnerInput(ctx context.Context, dir string, input []byte, name string, args ...string) ([]byte, error) {
	program, err := findProgram(name)
	if err != nil {
		return nil, err
	}
	// Every gh call goes through the one GithubClient (#2850), which runs the program through this function again.
	if name == "gh" && input == nil && !runsDirect(ctx) {
		return sharedGithubClient().Run(ctx, dir, name, args...)
	}
	// The program is resolved before the command is built: exec.Command looks the bare name up in the process's own
	// PATH and keeps that failure in cmd.Err, which setting cmd.Path afterwards does not clear.
	cmd := spawns.Command(ctx, program, args...)
	cmd.Dir = dir
	cmd.Env = append(commandEnv(), runEnvOf(ctx)...)
	if input != nil {
		cmd.Stdin = bytes.NewReader(input)
	}
	var stdout, stderr limitedBuffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := lastErrorLine(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return stdout.Bytes(), &commandError{text: fmt.Sprintf("%s %s: %s", name, strings.Join(args, " "), msg), cause: err}
	}
	return stdout.Bytes(), nil
}

// lastErrorLine is the last line of stderr that is not git's advice ("hint: …"), which says nothing about the failure
// (#1146: "Disable this message with …" was all a refused git add showed).
func lastErrorLine(stderr string) string {
	lines := strings.Split(strings.TrimSpace(stderr), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line != "" && !strings.HasPrefix(line, "hint:") {
			return line
		}
	}
	return ""
}

// findProgram looks a program up on the login PATH, then the process's own. Before saying it is missing it reads the
// login PATH once more (a tool installed meanwhile, a PATH not read yet), and it says missing only from a PATH that
// really came from the login shell (#2757).
func findProgram(name string) (string, error) {
	if program := lookPathIn(name, readLoginPath()); program != "" {
		return program, nil
	}
	if program, err := exec.LookPath(name); err == nil {
		return program, nil
	}
	if program := lookPathIn(name, recheckLoginPath()); program != "" {
		return program, nil
	}
	if !loginPathKnown() {
		return "", &LoginPathPendingError{Name: name}
	}
	return "", &MissingProgramError{Name: name}
}

type MissingProgramError struct {
	Name string
}

func (e *MissingProgramError) Error() string {
	return fmt.Sprintf("%s is not installed (or not on the login shell's PATH)", e.Name)
}

// LoginPathPendingError is a program not found while the login shell's PATH is not read yet: it may well be installed,
// and the read is being tried again, so it is no MissingProgramError (#2757).
type LoginPathPendingError struct {
	Name string
}

func (e *LoginPathPendingError) Error() string {
	return fmt.Sprintf("%s was not found yet: the login shell's PATH is still being read, trying again", e.Name)
}

func lookPathIn(name string, path string) string {
	for _, dir := range strings.Split(path, string(os.PathListSeparator)) {
		if dir == "" {
			continue
		}
		candidate := dir + string(os.PathSeparator) + name
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() && info.Mode()&0111 != 0 {
			return candidate
		}
	}
	return ""
}
