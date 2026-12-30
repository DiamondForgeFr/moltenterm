// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

//go:build darwin || linux

package agenthook

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
)

// #2772, macOS and Linux: the hook run on a fake hook input, then the line it hands back run by each shell that is here,
// with a fake molten that stands for the broker: it takes the slot (the run's own words), sets what `molten slot run` sets
// and runs the command. What the command sees, where the shell ends up and the exit code are the agent's own.

const fakeMolten = `#!/bin/sh
[ "$1" = slot ] && [ "$2" = run ] || { echo "unexpected: $*" >&2; exit 99; }
shift 2
kind=
sub=
while [ $# -gt 0 ]; do
	case "$1" in
	--kind) kind=$2; shift 2;;
	--subagent) sub=$2; shift 2;;
	--queue) shift;;
	--) shift; break;;
	*) echo "unexpected flag $1" >&2; exit 98;;
	esac
done
echo "slot kind=$kind sub=$sub"
GOMAXPROCS=3
VITEST_MAX_WORKERS=3
MOLTEN_SLOT=s1
export GOMAXPROCS VITEST_MAX_WORKERS MOLTEN_SLOT
exec "$@"
`

// The fake programs say what they were given, one word a line, and what the slot put into their environment.
const fakeProgram = `#!/bin/sh
echo "run $(basename "$0") GOMAXPROCS=$GOMAXPROCS VITEST_MAX_WORKERS=$VITEST_MAX_WORKERS SLOT=$MOLTEN_SLOT FOO=$FOO"
for a in "$@"; do echo "arg:$a"; done
exit ${EXIT:-0}
`

type shellRun struct {
	out  string
	code int
}

func writeExecutable(t *testing.T, dir string, name string, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o755); err != nil {
		t.Fatal(err)
	}
}

// rewrittenByTheHook runs the hook the way the molten program does, on a PreToolUse input for Bash, and returns the command
// it hands back ("" when it hands back nothing).
func rewrittenByTheHook(t *testing.T, agent string, agentId string, command string) string {
	t.Helper()
	var stdout, stderr bytes.Buffer
	env := slotTestEnv(map[string]string{"WAVETERM_JWT": "not-a-jwt", "WAVETERM_BLOCKID": "block-1"})
	input := preToolUseInput(agentId, command)
	if agent == "codex" {
		input = codexPreToolUse(agentId, command)
	}
	env.Stdin, env.Stdout, env.Stderr = strings.NewReader(input), &stdout, &stderr
	handled, code := RunFast([]string{"agent", "hook", "--agent", agent}, env)
	if !handled || code != 0 || stderr.Len() != 0 {
		t.Fatalf("handled %v, code %d, stderr %q", handled, code, stderr.String())
	}
	if stdout.Len() == 0 {
		return ""
	}
	return answerOf(t, stdout.Bytes()).HookSpecificOutput.UpdatedInput["command"].(string)
}

func runInShell(t *testing.T, shell string, line string, bin string, dir string) shellRun {
	t.Helper()
	cmd := exec.Command(shell, "-c", line)
	cmd.Dir = dir
	cmd.Env = []string{"PATH=" + bin + ":/usr/bin:/bin", "HOME=" + dir, "ZDOTDIR=" + dir, "FOO="}
	out, err := cmd.CombinedOutput()
	run := shellRun{out: string(out)}
	var exit *exec.ExitError
	switch {
	case errors.As(err, &exit):
		run.code = exit.ExitCode()
	case err != nil:
		t.Fatalf("%s -c %q: %v", shell, line, err)
	}
	return run
}

func TestWrappedLinesRunUnderEveryShellHere(t *testing.T) {
	t.Parallel()
	for _, name := range []string{"sh", "bash", "zsh", "fish"} {
		shell, err := exec.LookPath(name)
		if err != nil {
			t.Run(name, func(t *testing.T) { t.Skipf("%s is not on this computer", name) })
			continue
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bin, dir := t.TempDir(), t.TempDir()
			if err := os.Mkdir(filepath.Join(dir, "sub"), 0o755); err != nil {
				t.Fatal(err)
			}
			writeExecutable(t, bin, "molten", fakeMolten)
			for _, program := range []string{"go", "npx", "task"} {
				writeExecutable(t, bin, program, fakeProgram)
			}
			status := "$?"
			if name == "fish" {
				status = "$status"
			}

			t.Run("the command sees what the slot sets, and its words as they were", func(t *testing.T) {
				line := rewrittenByTheHook(t, "claude", "", `go test ./... -count=1 "x y"`)
				run := runInShell(t, shell, line, bin, dir)
				for _, want := range []string{"slot kind=tests sub=\n", "run go GOMAXPROCS=3 VITEST_MAX_WORKERS=3 SLOT=s1 FOO=\n", "arg:test\n", "arg:./...\n", "arg:-count=1\n", "arg:x y\n"} {
					if !strings.Contains(run.out, want) {
						t.Errorf("%q is missing from %q (line %q)", want, run.out, line)
					}
				}
				if run.code != 0 {
					t.Errorf("exit %d", run.code)
				}
			})

			t.Run("a sub-agent is named", func(t *testing.T) {
				line := rewrittenByTheHook(t, "claude", "a4e9", "npx vitest run")
				if run := runInShell(t, shell, line, bin, dir); !strings.Contains(run.out, "slot kind=tests sub=a4e9\n") || !strings.Contains(run.out, "run npx ") {
					t.Errorf("%q (line %q)", run.out, line)
				}
			})

			t.Run("the folder the line moved to is the shell's own", func(t *testing.T) {
				line := rewrittenByTheHook(t, "claude", "", "cd sub && task build:server && pwd")
				run := runInShell(t, shell, line, bin, dir)
				lines := strings.Split(strings.TrimSpace(run.out), "\n")
				if last := lines[len(lines)-1]; !strings.HasSuffix(last, "/sub") || !strings.Contains(run.out, "slot kind=build") {
					t.Errorf("%q (line %q)", run.out, line)
				}
			})

			t.Run("a pipe, a redirection and an assignment keep working", func(t *testing.T) {
				line := rewrittenByTheHook(t, "claude", "", `FOO='a b' go test "x y" 2>&1 | tail -n 5`)
				run := runInShell(t, shell, line, bin, dir)
				for _, want := range []string{"FOO=a b\n", "arg:x y\n", "slot kind=tests"} {
					if !strings.Contains(run.out, want) {
						t.Errorf("%q is missing from %q (line %q)", want, run.out, line)
					}
				}
			})

			t.Run("the exit code is the command's", func(t *testing.T) {
				line := rewrittenByTheHook(t, "claude", "", "EXIT=3 go test ./...")
				if run := runInShell(t, shell, line, bin, dir); run.code != 3 {
					t.Errorf("exit %d, output %q (line %q)", run.code, run.out, line)
				}
				line = rewrittenByTheHook(t, "claude", "", "EXIT=4 go test ./...; echo code="+status)
				if run := runInShell(t, shell, line, bin, dir); !strings.Contains(run.out, "code=4\n") || run.code != 0 {
					t.Errorf("exit %d, output %q (line %q)", run.code, run.out, line)
				}
			})

			t.Run("a word in quotes is not a command", func(t *testing.T) {
				line := rewrittenByTheHook(t, "claude", "", `echo "go test ./..." && go test`)
				run := runInShell(t, shell, line, bin, dir)
				if strings.Count(run.out, "slot kind=") != 1 || !strings.Contains(run.out, "go test ./...\n") {
					t.Errorf("%q (line %q)", run.out, line)
				}
			})

			t.Run("Codex's rewrite is the same line", func(t *testing.T) {
				if codex, claude := rewrittenByTheHook(t, "codex", "", "cd sub && go test ./..."), rewrittenByTheHook(t, "claude", "", "cd sub && go test ./..."); codex != claude || codex == "" {
					t.Errorf("codex %q, claude %q", codex, claude)
				}
			})
		})
	}
}

// The fake molten stands for the real one only if the real one reads what the hook writes: that the real `molten slot run`
// takes these flags is checked where it is, in cmd/wsh/cmd (TestSlotRunReadsWhatTheHookWrites).
func TestFakeMoltenReadsWhatTheHookWrites(t *testing.T) {
	t.Parallel()
	bin := t.TempDir()
	writeExecutable(t, bin, "molten", fakeMolten)
	writeExecutable(t, bin, "go", fakeProgram)
	run := runInShell(t, "/bin/sh", SlotPrefix(jobline.HeavyCall{Kind: "tests", Expands: true}, "a4e9")+"go test", bin, t.TempDir())
	if run.code != 0 || !strings.Contains(run.out, "slot kind=tests sub=a4e9\n") {
		t.Fatalf("%q", run.out)
	}
}

// A molten that writes what the real one decides on: whether the hook sent the run to the queue, its folder and the words the
// shell gave it.
const recordingMolten = `#!/bin/sh
shift 2
queue=no
while [ "$1" != -- ]; do
	[ "$1" = --queue ] && queue=yes
	shift
done
shift
{ echo "$queue"; pwd -P; echo "$FOO"; for a in "$@"; do echo "$a"; done; echo END; } >>"$HOME/calls"
`

// #3178: each line an agent types goes through the hook and a real shell, then the one function that says what is small reads
// what the command gets. One small and one full run for each form of line the hook reads.
func TestWhatTheShellGivesIsSmallOrNot(t *testing.T) {
	t.Parallel()
	const small, full = "small", "full"
	lines := []struct {
		line string
		want []string
	}{
		{"npx vitest run src/a.test.ts", []string{small}},
		{"npx vitest run", []string{full}},
		{"vitest run src/a.test.ts src/b.test.ts", []string{small}},
		{"vitest run src/a.test.ts src/b.test.ts src/c.test.ts", []string{full}},
		{"go test ./pkg/x -run '^TestRun$'", []string{small}},
		{"go test ./... -run '^TestRun$'", []string{full}},
		{"go test -count=50 -run TestRun ./pkg/x", []string{full}},
		{"cd src && npx vitest run a.test.ts", []string{small}},
		{"cd src && npx vitest run", []string{full}},
		{"npx vitest run src/a.test.ts 2>&1 | tail -20", []string{small}},
		{"npx vitest run src 2>&1 | tail -20", []string{full}},
		{"npx vitest run src/a.test.ts > out.txt; go test ./...", []string{small, full}},
		{"go test ./... && go test -run TestRun ./pkg/x", []string{full, small}},
		{"FOO=1 npx vitest run \"src/a.test.ts\"", []string{small}},
		{"FOO=1 npx vitest run \"src\"", []string{full}},
		{"GOFLAGS=-race go test -run TestRun ./pkg/x", []string{full}},
		{"npx vitest run \\\n  src/a.test.ts", []string{small}},
		{"npx vitest run src/a.test.ts\nnpx vitest run src/", []string{small, full}},
		{"npx vitest run src/[a].test.ts", []string{full}},
		{"npx vitest run src/{a,b}.test.ts", []string{full}},
		{"npx vitest run src/a*.test.ts", []string{full}},
		{"npx vitest run $HOME/src/a.test.ts", []string{full}},
		{"npx vitest run ~/src/a.test.ts", []string{full}},
		{"npx vitest run \"$(echo src/a.test.ts)\"", []string{full}},
		{"npm test src/a.test.ts", []string{full}},
		{"npx playwright test src/a.test.ts", []string{full}},
		{"task build:server", []string{full}},
	}
	for _, name := range []string{"sh", "bash", "zsh"} {
		shell, err := exec.LookPath(name)
		if err != nil {
			continue
		}
		for _, agent := range []string{"claude", "codex"} {
			t.Run(name+" "+agent, func(t *testing.T) {
				t.Parallel()
				bin, dir := t.TempDir(), t.TempDir()
				writeExecutable(t, bin, "molten", recordingMolten)
				for _, folder := range []string{"src", "pkg/x"} {
					if err := os.MkdirAll(filepath.Join(dir, folder), 0o755); err != nil {
						t.Fatal(err)
					}
				}
				for _, file := range []string{"src/a.test.ts", "src/b.test.ts", "src/c.test.ts", "pkg/x/x_test.go"} {
					if err := os.WriteFile(filepath.Join(dir, file), nil, 0o644); err != nil {
						t.Fatal(err)
					}
				}
				for _, c := range lines {
					calls := filepath.Join(dir, "calls")
					if err := os.RemoveAll(calls); err != nil {
						t.Fatal(err)
					}
					line := rewrittenByTheHook(t, agent, "", c.line)
					run := runInShell(t, shell, line, bin, dir)
					record, err := os.ReadFile(calls)
					if err != nil {
						t.Fatalf("%q ran no molten: %v, %q", line, err, run.out)
					}
					var got []string
					for _, call := range strings.Split(strings.TrimSuffix(string(record), "END\n"), "END\n") {
						words := strings.Split(strings.TrimSuffix(call, "\n"), "\n")
						flags := ""
						if strings.HasPrefix(c.line, "GOFLAGS=") {
							flags = "-race"
						}
						world := jobline.SmallWorld{Dir: words[1], Getenv: func(name string) string {
							return map[string]string{"GOFLAGS": flags, "GOENV": "off"}[name]
						}}
						size := full
						if words[0] == "no" && jobline.SmallTest(words[3:], world) {
							size = small
						}
						got = append(got, size)
					}
					if !slices.Equal(got, c.want) {
						t.Errorf("%q: %v, want %v (line %q)", c.line, got, c.want, line)
					}
				}
			})
		}
	}
}
