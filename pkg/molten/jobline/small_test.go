// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// #3178: which test runs wait for no heavy-work slot. A full suite that counts as small is what must never happen.

func writeTree(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		file := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func smallTree(t *testing.T) SmallWorld {
	t.Helper()
	dir := writeTree(t, map[string]string{
		"vitest.config.ts":                     "export default { test: { setupFiles: ['x'], exclude: ['worktrees/**'] } };",
		"frontend/a.test.ts":                   "",
		"frontend/b.spec.tsx":                  "",
		"frontend/c.test.ts":                   "",
		"frontend/plain.ts":                    "",
		"frontend/model.test.ts":               "",
		"frontend/one-model.test.ts":           "",
		"frontend/two-Model.test.ts":           "",
		"frontend/folder.test.ts/x.ts":         "",
		"node_modules/dep/frontend/a.test.ts":  "",
		"worktrees/other/.git":                 "gitdir: x",
		"worktrees/other/frontend/a.test.ts":   "",
		"worktrees/other/frontend/b.spec.tsx":  "",
		"worktrees/other/frontend/b2.spec.tsx": "",
		"pkg/x/x.go":                           "",
		"pkg/x/x_test.go":                      "",
		"pkg/y/y_test.go":                      "",
		"pkg/none/none.go":                     "",
		"goenv":                                "",
	})
	env := map[string]string{"GOENV": filepath.Join(dir, "goenv")}
	return SmallWorld{Dir: dir, Getenv: func(name string) string { return env[name] }}
}

func TestSmallRunsNameOneOrTwoTestFiles(t *testing.T) {
	t.Parallel()
	world := smallTree(t)
	for _, line := range []string{
		"vitest run frontend/a.test.ts",
		"npx vitest run frontend/a.test.ts",
		"npx vitest run ./frontend/a.test.ts frontend/b.spec.tsx",
		"npx vitest --run frontend/a.test.ts",
		"npx vitest run --silent=true frontend/a.test.ts",
		"npx vitest run frontend/a.test.ts --silent",
		"npx vitest run frontend/a.test.ts -t name --bail 1 --no-color",
		"npx vitest run " + filepath.Join(world.Dir, "frontend/a.test.ts"),
		"go test ./pkg/x -run TestRun",
		"go test -run ^TestRun$ ./pkg/x/",
		"go test -count=1 -v -run=TestRun|TestTwo/sub ./pkg/x",
		"go test -count 1 -timeout 60s --run TestRun ./pkg/x",
		"go test -run ^(TestRun|TestTwo)$ ./pkg/x",
		"go test -run TestRun/[a-z]+ ./pkg/x",
		"go test -run Test(Run|Stop) ./pkg/x", "go test -run Queue ./pkg/x", "go test -run stop ./pkg/x",
		"go test -run TestAaa|TestBbb|TestCcc|TestDdd|TestEee|TestFff|TestGgg|TestHhh ./pkg/x",
	} {
		if !SmallTest(strings.Fields(line), world) {
			t.Errorf("%q is not small", line)
		}
	}
	inPackage := SmallWorld{Dir: filepath.Join(world.Dir, "pkg/x"), Getenv: world.Getenv}
	for _, line := range []string{"go test -run TestRun", "go test -run TestRun .", "go test -run TestRun ../y"} {
		if !SmallTest(strings.Fields(line), inPackage) {
			t.Errorf("%q in a package is not small", line)
		}
	}
}

// fullRuns are the lines that keep the queue: every one of them may take the whole computer, or is not read with certainty.
var fullRuns = []string{
	"", "npx", "npx vitest", "vitest", "vitest run", "npx vitest run", "vitest run --silent", "vitest watch frontend/a.test.ts",
	"npx vitest frontend/a.test.ts",
	"npx vitest run frontend", "npx vitest run frontend/", "npx vitest run .", "npx vitest run a", "npx vitest run frontend/a",
	"npx vitest run frontend/missing.test.ts", "npx vitest run frontend/plain.ts", "npx vitest run frontend/folder.test.ts",
	"npx vitest run frontend/*.test.ts", "npx vitest run $FILE", "npx vitest run ../a.test.ts",
	"npx vitest run frontend/a.test.ts:12",
	"npx vitest run frontend/a.test.ts frontend/b.spec.tsx frontend/c.test.ts",
	"npx vitest run --silent frontend/a.test.ts", "npx vitest run -u frontend/a.test.ts", "npx vitest run --update frontend/a.test.ts",
	"npx vitest run -t frontend/a.test.ts", "npx vitest run --reporter frontend/a.test.ts",
	"npx vitest run --changed frontend/a.test.ts", "npx vitest run --coverage frontend/a.test.ts",
	"npx vitest run --config other.ts frontend/a.test.ts", "npx vitest run --root frontend a.test.ts",
	"npx vitest run --dir frontend frontend/a.test.ts", "npx vitest run --project=x frontend/a.test.ts",
	"npx vitest run --browser frontend/a.test.ts", "npx vitest run --repeat=50 frontend/a.test.ts", "npx vitest run --repeats 50 frontend/a.test.ts",
	"npx vitest run --maxWorkers=10 frontend/a.test.ts", "npx vitest run --watch frontend/a.test.ts", "npx vitest run --ui frontend/a.test.ts",
	"npx vitest run --unknown frontend/a.test.ts", "npx vitest run -- frontend/a.test.ts", "npx vitest run --run=false frontend/a.test.ts",
	"npx --yes vitest run frontend/a.test.ts", "npx -p x vitest run frontend/a.test.ts", "npx jest frontend/a.test.ts",
	"npx playwright test a.spec.ts", "playwright test frontend/b.spec.tsx",
	"npm test", "npm test frontend/a.test.ts", "npm run test:unit", "pnpm test", "task test", "task build:server", "make test",
	"node x.js", "sh -c true", "env go test -run TestRun ./pkg/x",
	"go test", "go test ./...", "go test -run TestRun ./...", "go test -run TestRun ./pkg/...", "go test ./pkg/x", "go test .",
	"go test -run TestRun ./pkg/x ./pkg/y", "go test -run TestRun ./pkg/none", "go test -run TestRun ./pkg/missing", "go test -run TestRun",
	"go test -run TestRun all", "go test -run TestRun std", "go test -run TestRun example.com/pkg/x", "go test -run TestRun pkg/x",
	"go test -run . ./pkg/x", "go test -run .* ./pkg/x", "go test -run= ./pkg/x", "go test -run ^ ./pkg/x", "go test -run Test ./pkg/x",
	"go test -run ^Test ./pkg/x", "go test -run ^Test.*$ ./pkg/x", "go test -run TestRun| ./pkg/x", "go test -run TestRun|Test ./pkg/x",
	"go test -run T ./pkg/x", "go test -run a ./pkg/x", "go test -run [A-Z] ./pkg/x", "go test -run (TestRun)? ./pkg/x", "go test -run /sub ./pkg/x",
	"go test -run TestRun/a|Test ./pkg/x", "go test -run (TestRun/a)? ./pkg/x", "go test -run (TestRun|TestTwo)* ./pkg/x", "npx vitest run a.test.ts",
	"go test -run TestR ./pkg/x", "go test -run TestS ./pkg/x", "go test -run ^TestRu ./pkg/x", "go test -run Test_1234 ./pkg/x",
	"go test -run stR ./pkg/x", "go test -run estRu ./pkg/x", "go test -run Test(R|S) ./pkg/x", "go test -run TestRun|TestS ./pkg/x",
	"go test -run TestA|TestB|TestC|TestD|TestE|TestF|TestG|TestH|TestI|TestJ|TestK|TestL|TestM|TestN|TestO|TestP|TestQ|TestR|TestS|TestT|TestU|TestV|TestW|TestX|TestY|TestZ ./pkg/x",
	"go test -run TestAaa|TestBbb|TestCcc|TestDdd|TestEee|TestFff|TestGgg|TestHhh|TestIii ./pkg/x",
	"go test -run (?i)test ./pkg/x", "go test -run \\w+ ./pkg/x", "go test -run TestRun{0} ./pkg/x", "go test -run TestRun -run Test ./pkg/x",
	"go test -count=50 -run TestRun ./pkg/x", "go test -count 2 -run TestRun ./pkg/x", "go test -count= -run TestRun ./pkg/x",
	"go test -race -run TestRun ./pkg/x", "go test -cover -run TestRun ./pkg/x", "go test -coverprofile=c -run TestRun ./pkg/x",
	"go test -bench . -run TestRun ./pkg/x", "go test -fuzz FuzzX -run TestRun ./pkg/x", "go test -cpu 1,2 -run TestRun ./pkg/x",
	"go test -exec x -run TestRun ./pkg/x", "go test -C pkg -run TestRun ./x", "go test -p 8 -run TestRun ./pkg/x",
	"go test -parallel 64 -run TestRun ./pkg/x", "go test -run TestRun ./pkg/x -args all", "go test -c -run TestRun ./pkg/x",
	"go test -v=true -run TestRun ./pkg/x", "go vet ./pkg/x", "go build ./...", "go run ./pkg/x", "gotestsum -run TestRun ./pkg/x",
}

func TestAFullRunNeverCountsAsSmall(t *testing.T) {
	t.Parallel()
	world := smallTree(t)
	for _, line := range fullRuns {
		if SmallTest(strings.Fields(line), world) {
			t.Errorf("%q counts as small", line)
		}
	}
	if SmallTest(nil, world) || SmallTest(strings.Fields("npx vitest run frontend/a.test.ts"), SmallWorld{}) {
		t.Error("a run with no words, or in no known folder, counts as small")
	}
}

// vitest reads a file name as a part of a path, whatever its case.
func TestANameThatMatchesOtherFilesIsNotSmall(t *testing.T) {
	t.Parallel()
	world := smallTree(t)
	world.Dir = filepath.Join(world.Dir, "frontend")
	if SmallTest(strings.Fields("npx vitest run model.test.ts"), world) {
		t.Error("model.test.ts also runs one-model.test.ts and two-Model.test.ts")
	}
	if !SmallTest(strings.Fields("npx vitest run one-model.test.ts"), world) {
		t.Error("one-model.test.ts runs itself only")
	}
}

// A checkout that does not leave the worktrees under it out runs their copies of the file too.
func TestCopiesInOtherCheckoutsCount(t *testing.T) {
	t.Parallel()
	dir := writeTree(t, map[string]string{
		"src/a.test.ts": "", "trees/one/.git": "", "trees/one/src/a.test.ts": "", "trees/two/.git": "", "trees/two/src/a.test.ts": "",
	})
	argv := strings.Fields("npx vitest run src/a.test.ts")
	if SmallTest(argv, SmallWorld{Dir: dir}) {
		t.Error("three copies of the file run")
	}
	if err := os.WriteFile(filepath.Join(dir, "vitest.config.ts"), []byte("exclude: ['trees/**']"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !SmallTest(argv, SmallWorld{Dir: dir}) {
		t.Error("the configuration leaves the copies out")
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(dir, "linked")); err != nil {
		t.Skip("no links here")
	}
	if SmallTest(argv, SmallWorld{Dir: dir}) {
		t.Error("what a linked folder holds is not read")
	}
}

func TestAConfigurationThatWidensTheRunIsNotSmall(t *testing.T) {
	t.Parallel()
	for name, content := range map[string]string{
		"vitest.config.ts":    "test: { browser: { provider: 'x' } }",
		"vitest.config.mts":   "test: { projects: ['a', 'b'] }",
		"vite.config.js":      "test: { coverage: { enabled: true } }",
		"vitest.workspace.ts": "",
	} {
		dir := writeTree(t, map[string]string{name: content, "sub/a.test.ts": ""})
		for _, world := range []SmallWorld{{Dir: dir}, {Dir: filepath.Join(dir, "sub")}} {
			file := "a.test.ts"
			if world.Dir == dir {
				file = "sub/a.test.ts"
			}
			if SmallTest([]string{"vitest", "run", file}, world) {
				t.Errorf("%s with %q: %s counts as small", name, content, file)
			}
		}
	}
}

func TestGoFlagsOfTheEnvironmentAreRead(t *testing.T) {
	t.Parallel()
	world := smallTree(t)
	file := world.env("GOENV")
	line := strings.Fields("go test -run TestRun ./pkg/x")
	for flags, want := range map[string]bool{"": true, "-mod=mod -trimpath": true, "-race": false, "-count=50": false, "-mod=mod --race": false, "-p=8": false} {
		typed := SmallWorld{Dir: world.Dir, Getenv: func(name string) string {
			return map[string]string{"GOFLAGS": flags, "GOENV": "off"}[name]
		}}
		if got := SmallTest(line, typed); got != want {
			t.Errorf("GOFLAGS=%q: small %v", flags, got)
		}
		if err := os.WriteFile(file, []byte("GOPROXY=direct\nGOFLAGS="+flags+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if got := SmallTest(line, world); got != want {
			t.Errorf("GOFLAGS=%q written by go env: small %v", flags, got)
		}
	}
}

func TestAProcessIsReadAsTheCommandItRuns(t *testing.T) {
	t.Parallel()
	world := smallTree(t)
	script := []string{"/usr/bin/node", "/x/node_modules/vitest/vitest.mjs", "run"}
	if !SmallProcess(append(script, "frontend/a.test.ts"), world) {
		t.Error("a run on one file, seen as a process, is not small")
	}
	if SmallProcess(script, world) {
		t.Error("a full suite, seen as a process, is small")
	}
}

// What the shell puts in the place of a word shows only in the line.
func TestHeavyCallsMarkTheWordsTheShellExpands(t *testing.T) {
	t.Parallel()
	for line, want := range map[string]bool{
		"npx vitest run a.test.ts":                     false,
		"npx vitest run 'a b.test.ts' \"c.test.ts\"":   false,
		"npx vitest run a.test.ts 2>&1 | tail -5":      false,
		"npx vitest run $FILE":                         true,
		"npx vitest run \"$FILE\"":                     true,
		"npx vitest run ${FILE}":                       true,
		"npx vitest run $(ls)":                         true,
		"npx vitest run `ls`":                          true,
		"npx vitest run *.test.ts":                     true,
		"npx vitest run a?.test.ts":                    true,
		"npx vitest run {a,b}.test.ts":                 true,
		"npx vitest run [ab].test.ts":                  true,
		"npx vitest run ~/a.test.ts":                   true,
		"npx vitest run '*.test.ts' \\*.test.ts":       false,
		"go test -run ^TestRun$ ./pkg/x":               false,
		"go test -run '^TestRun$' ./pkg/x":             false,
		"go test -run \"^TestRun$|^TestTwo$\" ./pkg/x": false,
		"go test -run Test* ./pkg/x":                   true,
		"task test $X":                                 false,
		"npx playwright test $X":                       false,
	} {
		calls := HeavyCalls(line)
		if len(calls) != 1 || calls[0].Expands != want {
			t.Errorf("%q: %+v, want expands %v", line, calls, want)
		}
	}
}
