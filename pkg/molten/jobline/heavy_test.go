// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"slices"
	"strings"
	"testing"
)

// #2772: the heavy commands of a shell line, where the wrapper goes and what kind they are.

func TestHeavyCallsNamesEachFormOnce(t *testing.T) {
	t.Parallel()
	cases := []struct {
		line string
		kind string
	}{
		{"go test ./...", HeavyKindTests},
		{"go test", HeavyKindTests},
		{"vitest run", HeavyKindTests},
		{"npx vitest run frontend/a.test.ts", HeavyKindTests},
		{"playwright test --project=chromium", HeavyKindE2e},
		{"npx playwright test", HeavyKindE2e},
		{"npm test", HeavyKindTests},
		{"npm test -- --run", HeavyKindTests},
		{"pnpm test:unit", HeavyKindTests},
		{"yarn test", HeavyKindTests},
		{"bun test", HeavyKindTests},
		{"npm run test:pre-push", HeavyKindTests},
		{"pnpm run test", HeavyKindTests},
		{"pnpm test:e2e", HeavyKindE2e},
		{"npm run test:e2e -- --headed", HeavyKindE2e},
		{"task test", HeavyKindTests},
		{"task test:go", HeavyKindTests},
		{"task build:server", HeavyKindBuild},
		{"task build", HeavyKindBuild},
		{"task package", HeavyKindBuild},
		{"task perf:bundle", HeavyKindBuild},
	}
	for _, c := range cases {
		calls := HeavyCalls(c.line)
		if len(calls) != 1 || calls[0].Kind != c.kind || calls[0].Offset != 0 {
			t.Errorf("%q: %+v, want one %s call at 0", c.line, calls, c.kind)
		}
	}
}

func TestHeavyCallsLeavesTheRestOfTheLineAlone(t *testing.T) {
	t.Parallel()
	// starts: what the line holds from each call's offset on, as far as the case says.
	cases := []struct {
		line   string
		starts []string
	}{
		{"cd frontend && npx vitest run", []string{"npx vitest run"}},
		{"CI=1 FORCE_COLOR=0 go test ./... 2>&1 | tail -20", []string{"go test ./... 2>&1 | tail -20"}},
		{"go test ./... && npx vitest run", []string{"go test ./... && npx", "npx vitest run"}},
		{"git status; go test -run 'A|B' ./pkg/x\nnpm test", []string{"go test -run 'A|B' ./pkg/x\nnpm", "npm test"}},
		{"echo start\n\tgo test ./...", []string{"go test ./..."}},
		{"go test ./... > out.txt 2>&1 &", []string{"go test ./... > out.txt 2>&1 &"}},
		{"x=$(go list ./...) go test $x", []string{"go test $x"}},
		{"go test \"$(go list ./... | head -1)\" -count=1", []string{"go test \"$(go list"}},
		{"FOO='a b' go test ./...", []string{"go test ./..."}},
		{"go test ./... # go test again", []string{"go test ./... # go test again"}},
		{"go test ./... \\\n  -count=1", []string{"go test ./... \\\n  -count=1"}},
	}
	for _, c := range cases {
		calls := HeavyCalls(c.line)
		if len(calls) != len(c.starts) {
			t.Errorf("%q: %d calls, want %d: %+v", c.line, len(calls), len(c.starts), calls)
			continue
		}
		for i, call := range calls {
			if !strings.HasPrefix(c.line[call.Offset:], c.starts[i]) {
				t.Errorf("%q: call %d is at %q, want %q", c.line, i, c.line[call.Offset:], c.starts[i])
			}
		}
	}
}

func TestHeavyCallsIgnoresWhatIsNotACommandOfTheLine(t *testing.T) {
	t.Parallel()
	lines := []string{
		"",
		"ls -la",
		"git commit -m \"go test ./... is slow\"",
		"echo 'npx vitest run'",
		"grep -r vitest frontend",
		"# go test ./...",
		"cat <<EOF\ngo test ./...\nEOF",
		"cat <<'EOF' > run.sh\nnpm test\nEOF",
		"(cd x && go test ./...)",
		"if go test ./...; then echo ok; fi",
		"for p in a b; do go test ./$p; done",
		"echo $(go test ./...)",
		"echo `go test ./...`",
		"echo \"$(go test ./...)\"",
		"./vitest run",
		"node_modules/.bin/vitest run",
		"/usr/local/go/bin/go test ./...",
		"time go test ./...",
		"nice go test ./...",
		"env CI=1 go test ./...",
		"sudo go test ./...",
		"bash -c 'go test ./...'",
		"npm run build",
		"npm run lint",
		"npm install",
		"go build ./...",
		"go vet ./...",
		"go tool cover -html=c.out",
		"task dev",
		"task check:ts",
		"task init",
		"npx playwright install chromium",
		"npx vite build",
		"yarn install",
		"molten ci run",
		"molten ci run --lane tests",
		"molten slot run -- go test ./...",
		"molten slot run --kind tests -- go test ./... && npx vitest run",
		"/opt/molten/bin/molten slot acquire && go test ./...",
		"vitest --watch",
		"vitest watch",
		"npx vitest --watch=true",
		"npm run test:watch",
		"pnpm test:watch",
		"go test 'unbalanced",
		"go test \"unbalanced",
		"go test $(unbalanced",
		"go test ${unbalanced",
		"go test `unbalanced",
		"go test $'a\\'b'",
		"go test <(echo x)",
		"go test <<< x",
	}
	for _, line := range lines {
		if calls := HeavyCalls(line); len(calls) != 0 {
			t.Errorf("%q: %+v", line, calls)
		}
	}
}

func TestHeavyCallsReadsQuotesAndSubstitutionsInsideAWord(t *testing.T) {
	t.Parallel()
	// The commands of each line, as the text from each call on begins.
	lines := map[string][]string{
		"go test -run 'TestA|TestB && x' ./pkg/a && go test ./pkg/b":             {"go test -run", "go test ./pkg/b"},
		"go test -run \"A;B\" ./a; go test ./b":                                  {"go test -run", "go test ./b"},
		"go test ./... -args --name=\"a b\" | tee out.log && task test":          {"go test ./...", "task test"},
		"go test $(echo a; echo b) && go test \"${X:-a b}\" && go test `echo c`": {"go test $(", "go test \"${", "go test `"},
	}
	for line, starts := range lines {
		calls := HeavyCalls(line)
		if len(calls) != len(starts) {
			t.Errorf("%q: %d calls, want %d: %+v", line, len(calls), len(starts), calls)
			continue
		}
		for i, call := range calls {
			if !strings.HasPrefix(line[call.Offset:], starts[i]) {
				t.Errorf("%q: call %d is at %q, want %q", line, i, line[call.Offset:], starts[i])
			}
		}
	}
}

// A redirection's & is no separator, and an & that is one ends the command before it.
func TestHeavyCallsKeepsRedirectionsInTheCommand(t *testing.T) {
	t.Parallel()
	line := "go test ./... 2>&1 >&2 &>/dev/null; go test ./b"
	calls := HeavyCalls(line)
	if len(calls) != 2 || calls[0].Offset != 0 || line[calls[1].Offset:] != "go test ./b" {
		t.Errorf("%+v", calls)
	}
}

// The `if` rule of each form is Claude Code's permission rule syntax: a trailing ` *` also matches the bare command, and
// an open form has its wildcard on the word.
func TestHeavyFormRules(t *testing.T) {
	t.Parallel()
	want := []string{
		"Bash(go test *)", "Bash(vitest *)", "Bash(npx vitest *)", "Bash(playwright test *)", "Bash(npx playwright test *)",
		"Bash(npm test*)", "Bash(pnpm test*)", "Bash(yarn test*)", "Bash(bun test*)",
		"Bash(npm run test*)", "Bash(pnpm run test*)", "Bash(yarn run test*)", "Bash(bun run test*)",
		"Bash(task test*)", "Bash(task build*)", "Bash(task package*)", "Bash(task perf*)",
	}
	if got := HeavyRules(); !slices.Equal(got, want) {
		t.Errorf("rules\n got %q\nwant %q", got, want)
	}
}

// #2772: a command wrapped in a slot is named by what it runs, and a wrapped service is still a service.
func TestClassifySeesThroughASlotRun(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"molten slot run --kind tests -- go test ./...":                        KindGoTest,
		"molten slot run -- npx vitest run":                                    KindVitest,
		"molten slot run --kind=build --subagent a4e9 -- task build:server":    KindBuildBackend,
		"molten slot run --no-wait --wide go test ./...":                       KindGoTest,
		"CI=1 molten slot run --kind e2e -- npx playwright test":               KindE2e,
		"cd x && molten slot run --ticket 12 -- go test ./... 2>&1 | tail -3":  KindGoTest,
		"molten slot run --kind tests":                                         KindCommand,
		"molten slot run":                                                      KindCommand,
		"molten slot status":                                                   KindCommand,
		"molten ci run":                                                        KindMoltenCi,
		"molten slot run --kind tests -- molten slot run -- go test ./pkg/...": KindGoTest,
	}
	for line, want := range cases {
		if kind, _ := Classify(line); kind != want {
			t.Errorf("%q: %s, want %s", line, kind, want)
		}
	}
	if !IsService("molten slot run -- npm run dev") || !IsService("molten slot run --kind build -- task dev") {
		t.Error("a service stays a service inside a slot")
	}
	if IsService("molten slot run --kind tests -- go test ./...") {
		t.Error("a test run is no service")
	}
}
