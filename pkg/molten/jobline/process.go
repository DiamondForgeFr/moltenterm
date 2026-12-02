// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"path"
	"strings"
)

// Heavy commands in the process table (#2771, FR-SHELL-161). A heavy command that took no heavy-work slot is found from
// the process table: the program's name says whether it may be one, its arguments say which, and the same words as a
// background command's name it (Classify). The arguments are read once and dropped; only the kind is kept.

// processPrograms are the programs whose process may be, or start, a heavy command, as the kernel names a process: the
// executable's base name, cut at 15 or 16 characters. A script run by node is named node.
var processPrograms = map[string]bool{
	"go": true, "task": true, "node": true, "nodejs": true, "bun": true,
	"npm": true, "npx": true, "pnpm": true, "yarn": true,
	"vitest": true, "jest": true, "playwright": true, "headless_shell": true,
}

// ProcessCandidate tells whether a process, by the name the kernel gives it, may be a heavy command: only those have their
// arguments read.
func ProcessCandidate(name string) bool {
	program := path.Base(name)
	return processPrograms[program] || isBrowserProgram(program)
}

// isBrowserProgram: Playwright's headless browsers. macOS cuts a process's name at 16 characters, Linux at 15, so
// chrome-headless-shell is told by its start.
func isBrowserProgram(program string) bool {
	return program == "headless_shell" || strings.HasPrefix(program, "chrome-headless")
}

// HeavyProcess names what a process runs, from its arguments (argv[0] first), when it is a heavy command: a test suite, a
// browser test, a build or the perf harness. The one kind is told in the classifier's words (KindVitest, KindGoTest...).
// A service (`task dev`, `npm run dev`), a check, a lint or any other program is not heavy; neither is what only starts
// other commands and holds none of the work (`molten ci run`, which runs its lanes through slots of their own, and the
// affected-tests script, whose own runs are the ones found).
func HeavyProcess(argv []string) (string, bool) {
	words := processWords(argv)
	if len(words) == 0 {
		return "", false
	}
	if IsService(strings.Join(words, " ")) {
		return "", false
	}
	program := path.Base(words[0])
	switch {
	case isBrowserProgram(program):
		return KindE2e, true
	case program == "jest":
		return KindTests, true
	}
	kind, arg, ok := classifySegment(Segment{Text: strings.Join(argv, " "), Words: words})
	if !ok || !isHeavy(kind, arg) {
		return "", false
	}
	return kind, true
}

// isHeavy: the kinds that take the computer. An npm script is heavy when it builds.
func isHeavy(kind string, arg string) bool {
	switch kind {
	case KindVitest, KindGoTest, KindTests, KindE2e, KindBuildFrontend, KindBuildBackend, KindBuild, KindPerf:
		return true
	case KindNpmRun:
		for _, part := range strings.Split(arg, ":") {
			if part == "build" || part == "package" {
				return true
			}
		}
	}
	return false
}

// nodeValueFlags are the node options whose value is the next argument.
var nodeValueFlags = map[string]bool{
	"-r": true, "--require": true, "--import": true, "--loader": true, "--experimental-loader": true,
	"--conditions": true, "-C": true, "--env-file": true, "--max-old-space-size": true,
}

// processWords are the words a process runs as the classifier reads them: its own arguments, or, for a script node runs,
// the script's program followed by the script's arguments (`node /x/node_modules/vitest/vitest.mjs run` reads as
// `vitest run`). No shell is read: a `bash -c` holds no work of its own, its children do.
func processWords(argv []string) []string {
	if len(argv) == 0 {
		return nil
	}
	program := path.Base(argv[0])
	if program != "node" && program != "nodejs" {
		return argv
	}
	rest := argv[1:]
	for len(rest) > 0 && strings.HasPrefix(rest[0], "-") {
		skip := 1
		if nodeValueFlags[rest[0]] {
			skip = 2
		}
		if skip > len(rest) {
			return nil
		}
		rest = rest[skip:]
	}
	if len(rest) == 0 {
		return nil
	}
	name := scriptProgram(rest[0])
	if name == "" {
		return nil
	}
	return append([]string{name}, rest[1:]...)
}

// scriptProgram names the program a node script is: the script's name without its extension, for the package managers and
// test runners whose command is a script (`npm-cli.js` is npm, Playwright's `cli.js` is playwright).
func scriptProgram(script string) string {
	base := path.Base(script)
	for _, ext := range []string{".mjs", ".cjs", ".js", ".ts"} {
		base = strings.TrimSuffix(base, ext)
	}
	switch base {
	case "npm-cli":
		return "npm"
	case "npx-cli":
		return "npx"
	case "cli":
		dir := path.Dir(script)
		if path.Base(dir) == "playwright" || (path.Base(dir) == "test" && path.Base(path.Dir(dir)) == "@playwright") {
			return "playwright"
		}
		return ""
	}
	return base
}
