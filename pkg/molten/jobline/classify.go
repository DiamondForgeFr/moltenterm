// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"path"
	"strings"
)

// What a command is, in plain words (#2502, FR-SHELL-018; shared with the heavy-work slots, #2767, FR-SHELL-161): a
// background command of a sub-agent, and the command `molten slot run` wraps, are named by the program they start, after
// `cd`, environment variables and the wrappers that only run another program (time, nohup, caffeinate, bash -c...). One that
// is none of the known ones is KindCommand. The line itself is never kept: only the kind and, for an npm script, the
// script's name.
//
// The kinds are what a window words under activity.job.<kind>; they must match
// frontend/moltenterm-shell/activity/activity-model.ts, and pkg/molten's Job* constants are these.
const (
	KindVitest        = "vitest"
	KindGoTest        = "gotest"
	KindTests         = "tests"
	KindE2e           = "e2e"
	KindAffected      = "affected"
	KindBuildFrontend = "buildfrontend"
	KindBuildBackend  = "buildbackend"
	KindBuild         = "build"
	KindPerf          = "perf"
	KindCheck         = "check"
	KindNpmRun        = "npmrun"
	KindMoltenCi      = "moltenci"
	KindCommand       = "command"
)

// MaxArgLength cuts the one word a kind may carry (an npm script's name).
const MaxArgLength = 40

// Classify names what a command line starts: its kind and, for an npm script, the script's name.
func Classify(command string) (string, string) {
	for _, segment := range Segments(command) {
		if kind, arg, ok := classifySegment(segment); ok {
			return kind, arg
		}
	}
	return KindCommand, ""
}

func classifySegment(segment Segment) (string, string, bool) {
	words := segment.Words
	if strings.Contains(segment.Text, "moltenterm-affected") {
		return KindAffected, "", true
	}
	program := path.Base(words[0])
	switch {
	case program == "vitest":
		return KindVitest, "", true
	case program == "playwright":
		if playwrightTest(words) {
			return KindE2e, "", true
		}
	case IsRunner(program):
		rest := SkipFlags(words[1:])
		if len(rest) > 0 && path.Base(rest[0]) == "vitest" {
			return KindVitest, "", true
		}
		if playwrightTest(rest) {
			return KindE2e, "", true
		}
		return "", "", false
	case program == "go":
		rest := SkipFlags(words[1:])
		if len(rest) > 0 && rest[0] == "test" {
			return KindGoTest, "", true
		}
	case program == "task":
		return classifyTask(SkipFlags(words[1:]))
	case program == "npm" || program == "pnpm" || program == "yarn" || program == "bun":
		return classifyNpm(program, SkipFlags(words[1:]))
	case program == "molten":
		rest := SkipFlags(words[1:])
		if len(rest) > 0 && rest[0] == "ci" {
			return KindMoltenCi, "", true
		}
	}
	return "", "", false
}

// classifyTask names a Taskfile task by its name: task build:frontend, task build:server, task perf:bundle...
func classifyTask(words []string) (string, string, bool) {
	if len(words) == 0 {
		return "", "", false
	}
	name := words[0]
	switch {
	case strings.HasPrefix(name, "build:frontend"):
		return KindBuildFrontend, "", true
	case strings.HasPrefix(name, "build:backend"), strings.HasPrefix(name, "build:server"), strings.HasPrefix(name, "build:wsh"), strings.HasPrefix(name, "build:molten"):
		return KindBuildBackend, "", true
	case name == "build" || strings.HasPrefix(name, "build:") || name == "package" || strings.HasPrefix(name, "package:"):
		return KindBuild, "", true
	case name == "perf" || strings.HasPrefix(name, "perf:"):
		return KindPerf, "", true
	case strings.HasPrefix(name, "check:"):
		return KindCheck, "", true
	case name == "test" || strings.HasPrefix(name, "test:"):
		return KindTests, "", true
	}
	return "", "", false
}

// classifyNpm names a package manager's script: its test scripts are tests, the others an npm script of that name.
func classifyNpm(program string, words []string) (string, string, bool) {
	if len(words) == 0 {
		return "", "", false
	}
	switch words[0] {
	case "test", "t":
		return KindTests, "", true
	case "run", "run-script":
		words = SkipFlags(words[1:])
	case "exec", "x":
		rest := SkipFlags(words[1:])
		if len(rest) > 0 && path.Base(rest[0]) == "vitest" {
			return KindVitest, "", true
		}
		if playwrightTest(rest) {
			return KindE2e, "", true
		}
		return "", "", false
	default:
		if program == "npm" {
			return "", "", false
		}
	}
	if len(words) == 0 || !isScriptName(words[0]) {
		return "", "", false
	}
	script := words[0]
	if script == "vitest" {
		return KindVitest, "", true
	}
	if isE2eScript(script) {
		return KindE2e, "", true
	}
	if script == "test" || strings.HasPrefix(script, "test:") {
		return KindTests, "", true
	}
	if len(script) > MaxArgLength {
		script = script[:MaxArgLength]
	}
	return KindNpmRun, script, true
}

// playwrightTest: words start with Playwright's program and its test command (npx playwright test, playwright test
// --project=chromium): the browser tests, not the install of its browsers.
func playwrightTest(words []string) bool {
	if len(words) == 0 || path.Base(words[0]) != "playwright" {
		return false
	}
	rest := SkipFlags(words[1:])
	return len(rest) > 0 && rest[0] == "test"
}

// isE2eScript: a script one of whose colon-separated parts is e2e (e2e, test:e2e, e2e:ci).
func isE2eScript(name string) bool {
	for _, part := range strings.Split(name, ":") {
		if part == "e2e" {
			return true
		}
	}
	return false
}

// isScriptName: one word that starts with a letter or a digit and goes on with letters, digits and : _ . - (a regular
// expression would be compiled at every hook run, which links this package).
func isScriptName(word string) bool {
	if word == "" {
		return false
	}
	for i := 0; i < len(word); i++ {
		c := word[i]
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9':
		case i > 0 && (c == ':' || c == '_' || c == '.' || c == '-'):
		default:
			return false
		}
	}
	return true
}
