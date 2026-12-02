// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"strings"
	"testing"
)

// #2502: what a background command is called; #2767: the same words name the command a heavy-work slot wraps.

func TestClassify(t *testing.T) {
	t.Parallel()
	cases := []struct {
		command string
		kind    string
		arg     string
	}{
		{"npx vitest run frontend/a.test.ts", KindVitest, ""},
		{"cd frontend && npx --no-install vitest run src/a.test.ts 2>&1 | tail -20", KindVitest, ""},
		{"./node_modules/.bin/vitest --run", KindVitest, ""},
		{"pnpm exec vitest", KindVitest, ""},
		{"yarn vitest run", KindVitest, ""},
		{"FORCE_COLOR=0 CI=1 go test ./pkg/molten/... -count=1", KindGoTest, ""},
		{"cd /work/app && go test -count=50 -run '^TestX$' ./pkg/molten/companion/", KindGoTest, ""},
		{"time go test ./...", KindGoTest, ""},
		{"task build:frontend:dev", KindBuildFrontend, ""},
		{"task build:server", KindBuildBackend, ""},
		{"task build:backend:quickdev", KindBuildBackend, ""},
		{"task build:wsh", KindBuildBackend, ""},
		{"task build:preview", KindBuild, ""},
		{"task package", KindBuild, ""},
		{"task perf:bundle", KindPerf, ""},
		{"task -v perf:quick", KindPerf, ""},
		{"task check:ts", KindCheck, ""},
		{"npm run build", KindNpmRun, "build"},
		{"npm run lint:fix -- --quiet", KindNpmRun, "lint:fix"},
		{"npm run test:pre-push", KindTests, ""},
		{"npm test", KindTests, ""},
		{"npx playwright test", KindE2e, ""},
		{"npx --no-install playwright test --project=chromium e2e/", KindE2e, ""},
		{"./node_modules/.bin/playwright test", KindE2e, ""},
		{"pnpm exec playwright test", KindE2e, ""},
		{"npm run e2e", KindE2e, ""},
		{"npm run test:e2e -- --headed", KindE2e, ""},
		{"yarn e2e:ci", KindE2e, ""},
		{"playwright install chromium", KindCommand, ""},
		{"npm run end-to-end", KindNpmRun, "end-to-end"},
		{"pnpm run build", KindNpmRun, "build"},
		{"yarn build", KindNpmRun, "build"},
		{"node scripts/moltenterm-affected.mjs --run", KindAffected, ""},
		{"molten ci run", KindMoltenCi, ""},
		{"/opt/app/bin/molten ci status --job frontend", KindMoltenCi, ""},
		{"caffeinate -i npx vitest run", KindVitest, ""},
		{"nohup timeout 600 go test ./... &", KindGoTest, ""},
		{`bash -c "cd app && npx vitest run"`, KindVitest, ""},
		{"echo start; npx vitest run; echo done", KindVitest, ""},
		{"bash /private/tmp/scratch/runs-2496.sh", KindCommand, ""},
		{"sleep 600", KindCommand, ""},
		{"git push origin HEAD", KindCommand, ""},
		{"go build ./...", KindCommand, ""},
		{"npm install", KindCommand, ""},
		{"task unknown-thing", KindCommand, ""},
		{"", KindCommand, ""},
	}
	for _, tc := range cases {
		kind, arg := Classify(tc.command)
		if kind != tc.kind || arg != tc.arg {
			t.Errorf("%q: %s %q, want %s %q", tc.command, kind, arg, tc.kind, tc.arg)
		}
	}
}

func TestClassifyCutsALongScriptName(t *testing.T) {
	t.Parallel()
	_, arg := Classify("npm run " + strings.Repeat("a", 200))
	if len(arg) != MaxArgLength {
		t.Errorf("a script's name is cut to %d: %d", MaxArgLength, len(arg))
	}
}

func TestScriptNames(t *testing.T) {
	t.Parallel()
	for word, want := range map[string]bool{
		"build": true, "lint:fix": true, "test_all": true, "a.b-c": true, "9lives": true,
		"": false, ":lint": false, "-x": false, "a b": false, "a/b": false, "a;b": false,
	} {
		if got := isScriptName(word); got != want {
			t.Errorf("%q: %v, want %v", word, got, want)
		}
	}
}
