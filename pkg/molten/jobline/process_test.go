// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"strings"
	"testing"
)

// #2771: a heavy command is found from the arguments of a process, in the classifier's own words. A service, a check and a
// program that only starts other commands are never heavy.

func TestHeavyProcess(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		argv []string
		kind string
	}{
		{"go test", []string{"go", "test", "./..."}, KindGoTest},
		{"go test by its path, with flags", []string{"/usr/local/go/bin/go", "test", "-count=1", "-run", "^TestX$", "./pkg/molten/..."}, KindGoTest},
		{"vitest as a program", []string{"/repo/node_modules/.bin/vitest", "run"}, KindVitest},
		{"vitest started by node", []string{"node", "/repo/node_modules/vitest/vitest.mjs", "run", "frontend"}, KindVitest},
		{"vitest started by node with options", []string{"node", "--max-old-space-size=4096", "-r", "x", "/repo/node_modules/vitest/vitest.mjs", "--run"}, KindVitest},
		{"npx vitest", []string{"node", "/usr/local/lib/node_modules/npm/bin/npx-cli.js", "vitest", "run"}, KindVitest},
		{"jest", []string{"node", "/repo/node_modules/.bin/jest", "--ci"}, KindTests},
		{"npm test", []string{"node", "/opt/homebrew/bin/npm", "test"}, KindTests},
		{"npm run test:pre-push", []string{"node", "/usr/local/lib/node_modules/npm/bin/npm-cli.js", "run", "test:pre-push"}, KindTests},
		{"pnpm test", []string{"node", "/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs", "test"}, KindTests},
		{"npm run build", []string{"node", "/opt/homebrew/bin/npm", "run", "build"}, KindNpmRun},
		{"npm run package:mac", []string{"node", "/opt/homebrew/bin/npm", "run", "package:mac"}, KindNpmRun},
		{"playwright by its bin", []string{"node", "/repo/node_modules/.bin/playwright", "test", "--project=chromium"}, KindE2e},
		{"playwright's cli", []string{"node", "/repo/node_modules/playwright/cli.js", "test"}, KindE2e},
		{"playwright test's cli", []string{"node", "/repo/node_modules/@playwright/test/cli.js", "test"}, KindE2e},
		{"a headless browser", []string{"/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell", "--headless"}, KindE2e},
		{"a headless browser on linux", []string{"/ms-playwright/chromium_headless_shell-1248/headless_shell", "--headless"}, KindE2e},
		{"task build", []string{"task", "build:frontend"}, KindBuildFrontend},
		{"task build of the backend", []string{"/usr/local/bin/task", "build:server"}, KindBuildBackend},
		{"task package", []string{"task", "package"}, KindBuild},
		{"task perf", []string{"task", "perf:bundle"}, KindPerf},
		{"task test", []string{"task", "test"}, KindTests},
		{"bun test", []string{"bun", "test"}, KindTests},
	}
	for _, tc := range cases {
		kind, ok := HeavyProcess(tc.argv)
		if !ok || kind != tc.kind {
			t.Errorf("%s: %q %v, want %q", tc.name, kind, ok, tc.kind)
		}
	}
}

func TestWhatIsNotHeavy(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		argv []string
	}{
		{"nothing", nil},
		{"a service: task dev", []string{"task", "dev"}},
		{"a service: electron:dev", []string{"task", "electron:dev"}},
		{"a service: npm run dev", []string{"node", "/opt/homebrew/bin/npm", "run", "dev"}},
		{"a service: a build that watches", []string{"node", "/opt/homebrew/bin/npm", "run", "build:watch"}},
		{"a service: vite", []string{"node", "/repo/node_modules/.bin/vite"}},
		{"a service: next dev", []string{"node", "/repo/node_modules/.bin/next", "dev"}},
		{"a service: the browser daemon", []string{"node", "/skills/molten-browser/molten-browser.mjs", "daemon"}},
		{"a check", []string{"task", "check:ts"}},
		{"a lint", []string{"node", "/opt/homebrew/bin/npm", "run", "lint"}},
		{"a build of the go code alone", []string{"go", "build", "./..."}},
		{"go vet", []string{"go", "vet", "./..."}},
		{"npm install", []string{"node", "/opt/homebrew/bin/npm", "install"}},
		{"playwright's browsers being installed", []string{"node", "/repo/node_modules/.bin/playwright", "install", "chromium"}},
		{"a worker of a runner", []string{"node", "/repo/node_modules/vitest/dist/workers/forks.js"}},
		{"a script of the project", []string{"node", "scripts/release.mjs"}},
		{"the affected-tests script, whose own runs are the heavy ones", []string{"node", "scripts/moltenterm-affected.mjs", "--run"}},
		{"the local CI, whose lanes take slots of their own", []string{"molten", "ci", "run"}},
		{"node with no script", []string{"node"}},
		{"node eval", []string{"node", "-e", "1"}},
		{"another playwright's cli", []string{"node", "/repo/node_modules/@playwright/mcp/cli.js"}},
		{"a shell holds no work of its own", []string{"bash", "-c", "go test ./..."}},
		{"a browser that is not headless", []string{"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}},
	}
	for _, tc := range cases {
		if kind, ok := HeavyProcess(tc.argv); ok {
			t.Errorf("%s: %q is heavy", tc.name, kind)
		}
	}
}

func TestProcessCandidates(t *testing.T) {
	t.Parallel()
	for _, name := range []string{"go", "node", "task", "npm", "npx", "pnpm", "yarn", "bun", "vitest", "jest", "playwright", "headless_shell",
		"chrome-headless-", "chrome-headless", "chrome-headless-shell", "/usr/local/go/bin/go"} {
		if !ProcessCandidate(name) {
			t.Errorf("%q may be a heavy command", name)
		}
	}
	for _, name := range []string{"", "zsh", "claude", "git", "molten", "wavesrv", "Safari", "Google Chrome", "vite", "sleep", "python3"} {
		if ProcessCandidate(name) {
			t.Errorf("%q is no candidate: its arguments are never read", name)
		}
	}
}

// What the classifier keeps of a process is its kind: the arguments are read for it and not returned.
func TestHeavyProcessKeepsNoArgument(t *testing.T) {
	t.Parallel()
	kind, ok := HeavyProcess([]string{"go", "test", "-run", "TestWith--token=hunter2", "./..."})
	if !ok || strings.Contains(kind, "hunter2") {
		t.Errorf("the kind is a word of the classifier: %q %v", kind, ok)
	}
}

func TestNodeOptionsAreSkippedWithTheirValues(t *testing.T) {
	t.Parallel()
	words := processWords([]string{"node", "--conditions", "development", "-r", "ts-node/register", "--no-warnings", "/x/vitest.mjs", "run"})
	if strings.Join(words, " ") != "vitest run" {
		t.Errorf("a node option's value is not the script: %q", words)
	}
	if words := processWords([]string{"node", "--require"}); words != nil {
		t.Errorf("an option with no value and no script: %q", words)
	}
	if got := scriptProgram("/x/node_modules/vitest/vitest.mjs"); got != "vitest" {
		t.Errorf("a script's program: %q", got)
	}
}
