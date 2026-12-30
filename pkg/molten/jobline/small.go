// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Small test runs (#3178, FR-SHELL-161). The heavy-work queue keeps the computer from crashing under full suites; a run of a
// few seconds on one or two files is not what it is for, and an agent that waits 17th in line for it cannot fix its own
// mistakes as it goes. SmallTest is the one place that says what such a run is: `molten slot run` asks it for the command it
// is about to start, whether the agent's hook or a hand wrote the line, and the list of heavy work asks it for what it finds
// in the process table.
//
// A run is small only when it is read with certainty: every word is one this file knows, every file is there. A flag nobody
// listed, a folder, a name that is no test file, a second package keep the queue. The words are the ones the program gets,
// after the shell: what only the shell line shows (a variable, a glob) is HeavyCall.Expands.

const (
	// MaxSmallFiles is how many test files a small run names, and matches, at most.
	MaxSmallFiles = 2
	// maxSmallWalk bounds the look for the other files a name matches: a folder with more entries is not read with certainty.
	maxSmallWalk = 60000
)

// SmallWorld is where a command runs: its folder, and its environment (nil: nothing is set).
type SmallWorld struct {
	Dir    string
	Getenv func(name string) string
}

func (w SmallWorld) env(name string) string {
	if w.Getenv == nil {
		return ""
	}
	return w.Getenv(name)
}

func (w SmallWorld) resolve(name string) string {
	if filepath.IsAbs(name) {
		return filepath.Clean(name)
	}
	return filepath.Join(w.Dir, name)
}

// SmallTest tells whether a command, its program first, tests one or two files exactly: `vitest run` (through npx or not)
// on test files that are there and match no other, or `go test` on one package with a -run that names tests.
func SmallTest(argv []string, world SmallWorld) bool {
	if len(argv) == 0 || !filepath.IsAbs(world.Dir) {
		return false
	}
	if argv[0] == "npx" {
		argv = argv[1:]
		if len(argv) == 0 || argv[0] != "vitest" {
			return false
		}
	}
	switch path.Base(argv[0]) {
	case "vitest":
		return smallVitest(argv[1:], world)
	case "go":
		return len(argv) > 1 && argv[1] == "test" && smallGoTest(argv[2:], world)
	}
	return false
}

// SmallProcess is SmallTest for the arguments of a process (`node .../vitest.mjs run a.test.ts`).
func SmallProcess(argv []string, world SmallWorld) bool {
	return SmallTest(processWords(argv), world)
}

// How a flag takes its value.
const (
	flagUnknown = iota
	// flagAlone takes none.
	flagAlone
	// flagValue takes the next word, or what follows its `=`.
	flagValue
	// flagMaybe takes the next word when that is no flag: `vitest run --silent a.test.ts` reads the file as the value of
	// --silent and runs the whole suite.
	flagMaybe
)

// vitestFlags are the flags that neither widen a run nor repeat it (vitest 4.1).
var vitestFlags = map[string]int{
	"--run": flagAlone, "--no-coverage": flagAlone, "--no-watch": flagAlone, "--no-color": flagAlone, "--color": flagAlone,
	"--hideSkippedTests": flagAlone, "--passWithNoTests": flagAlone, "--no-file-parallelism": flagAlone, "--no-fileParallelism": flagAlone,
	"--expandSnapshotDiff": flagAlone, "--disableConsoleIntercept": flagAlone, "--logHeapUsage": flagAlone,
	"-t": flagValue, "--testNamePattern": flagValue, "--reporter": flagValue, "--reporters": flagValue,
	"--bail": flagValue, "--testTimeout": flagValue, "--hookTimeout": flagValue,
	"--silent": flagMaybe, "--update": flagMaybe, "-u": flagMaybe,
}

// goTestFlags are the ones of `go test` that neither widen a run, repeat it nor instrument it.
var goTestFlags = map[string]int{
	"-v": flagAlone, "-short": flagAlone, "-failfast": flagAlone, "-json": flagAlone,
	"-run": flagValue, "-skip": flagValue, "-timeout": flagValue, "-count": flagValue, "-tags": flagValue, "-vet": flagValue, "-mod": flagValue,
}

// goSafeFlags may stand in GOFLAGS, which `go test` reads as if they were typed.
var goSafeFlags = []string{"-mod", "-modcacherw", "-trimpath", "-buildvcs", "-tags", "-v"}

type readFlag struct {
	name  string
	value string
}

// readArgs splits arguments into flags and the other words; ok is false at the first flag that is not in known.
func readArgs(args []string, known map[string]int, normal func(string) string) (flags []readFlag, words []string, ok bool) {
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !strings.HasPrefix(arg, "-") {
			words = append(words, arg)
			continue
		}
		name, value, joined := strings.Cut(normal(arg), "=")
		switch known[name] {
		case flagAlone:
			if joined {
				return nil, nil, false
			}
		case flagValue:
			if !joined {
				i++
				if i >= len(args) || strings.HasPrefix(args[i], "-") {
					return nil, nil, false
				}
				value = args[i]
			}
		case flagMaybe:
			if !joined && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				return nil, nil, false
			}
		default:
			return nil, nil, false
		}
		flags = append(flags, readFlag{name: name, value: value})
	}
	return flags, words, true
}

func smallVitest(args []string, world SmallWorld) bool {
	flags, words, ok := readArgs(args, vitestFlags, func(arg string) string { return arg })
	if !ok {
		return false
	}
	run := false
	for _, f := range flags {
		run = run || f.name == "--run"
	}
	// Without `run`, vitest watches when it has a terminal.
	if len(args) > 0 && args[0] == "run" {
		run, words = true, words[1:]
	}
	if !run || len(words) == 0 || len(words) > MaxSmallFiles {
		return false
	}
	names := make([]string, 0, len(words))
	for _, word := range words {
		file := world.resolve(word)
		rel, err := filepath.Rel(world.Dir, file)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || !isVitestFile(rel) || !isRegular(file) {
			return false
		}
		names = append(names, strings.ToLower(filepath.ToSlash(rel)))
	}
	config, ok := plainVitestConfig(world.Dir)
	return ok && matchesFew(world.Dir, names, config)
}

// vitestConfigWords in a configuration say that two files may be more than their tests: browsers, several projects, repeats,
// a coverage or a type check that is on, another root. The file is read as text, so what it imports is not seen.
var vitestConfigWords = []string{"browser:", "projects:", "workspace:", "repeats:", "enabled:", "root:", "dir:"}

// plainVitestConfig is the text of the configuration vitest takes for a run in dir (the nearest one, up to the root), ""
// when there is none; ok is false when it may widen the run.
func plainVitestConfig(dir string) (config string, ok bool) {
	for {
		for _, base := range []string{"vitest.workspace", "vitest.projects", "vitest.config", "vite.config"} {
			for _, ext := range []string{".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"} {
				data, err := os.ReadFile(filepath.Join(dir, base+ext))
				if os.IsNotExist(err) {
					continue
				}
				if err != nil || !strings.HasSuffix(base, ".config") {
					return "", false
				}
				for _, word := range vitestConfigWords {
					if strings.Contains(string(data), word) {
						return "", false
					}
				}
				return string(data), true
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", true
		}
		dir = parent
	}
}

func isVitestFile(name string) bool {
	base := path.Base(filepath.ToSlash(name))
	ext := path.Ext(base)
	switch ext {
	case ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs":
	default:
		return false
	}
	stem := strings.TrimSuffix(base, ext)
	return strings.HasSuffix(stem, ".test") || strings.HasSuffix(stem, ".spec")
}

func isRegular(file string) bool {
	info, err := os.Stat(file)
	return err == nil && info.Mode().IsRegular()
}

// matchesFew: vitest reads a file name as a part of a path, whatever its case (`model.test.ts` also runs
// `other-model.test.ts`), so the test files under dir that names match are counted. The packages are left out, as vitest does,
// and another checkout under dir (an agent's worktree, a copy of the same files) when the configuration names its folder
// (`.claude/worktrees/**`), as one that validates its own checkout only does.
func matchesFew(dir string, names []string, config string) bool {
	seen, matched := 0, 0
	err := filepath.WalkDir(dir, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			if entry != nil && entry.IsDir() && file != dir {
				return fs.SkipDir
			}
			return err
		}
		if seen++; seen > maxSmallWalk {
			return fs.ErrInvalid
		}
		rel, err := filepath.Rel(dir, file)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if entry.IsDir() {
			if entry.Name() == "node_modules" || entry.Name() == ".git" {
				return fs.SkipDir
			}
			if parent := path.Dir(rel); parent != "." && strings.Contains(config, parent+"/**") {
				if _, err := os.Lstat(filepath.Join(file, ".git")); err == nil {
					return fs.SkipDir
				}
			}
			return nil
		}
		if entry.Type()&fs.ModeSymlink != 0 {
			// vitest follows a link to a folder, and this walk does not.
			if info, err := os.Stat(file); err == nil && info.IsDir() {
				return fs.ErrInvalid
			}
		}
		if !isVitestFile(entry.Name()) {
			return nil
		}
		rel = strings.ToLower(rel)
		for _, name := range names {
			if strings.Contains(rel, name) {
				matched++
				break
			}
		}
		if matched > MaxSmallFiles {
			return fs.ErrInvalid
		}
		return nil
	})
	return err == nil && matched > 0
}

func smallGoTest(args []string, world SmallWorld) bool {
	flags, words, ok := readArgs(args, goTestFlags, func(arg string) string {
		if strings.HasPrefix(arg, "--") {
			return arg[1:]
		}
		return arg
	})
	if !ok || len(words) > 1 || !goFlagsAreSafe(world) {
		return false
	}
	named := false
	for _, f := range flags {
		switch f.name {
		case "-run":
			if named || !namesTests(f.value) {
				return false
			}
			named = true
		case "-count":
			if f.value != "1" {
				return false
			}
		}
	}
	if !named {
		return false
	}
	pkg := "."
	if len(words) == 1 {
		pkg = words[0]
	}
	// An import path, `all` or `std` is not looked up here: only a folder is seen to be one package.
	if !strings.HasPrefix(pkg, ".") && !filepath.IsAbs(pkg) || strings.Contains(pkg, "...") {
		return false
	}
	entries, err := os.ReadDir(world.resolve(pkg))
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), "_test.go") {
			return true
		}
	}
	return false
}

// goFlagsAreSafe: `go` adds the flags of GOFLAGS, from the environment or from the file `go env -w` writes, to the command.
func goFlagsAreSafe(world SmallWorld) bool {
	value := world.env("GOFLAGS")
	if value == "" {
		file := world.env("GOENV")
		if file == "" {
			dir, err := os.UserConfigDir()
			if err != nil {
				return true
			}
			file = filepath.Join(dir, "go", "env")
		}
		if file == "off" {
			return true
		}
		data, err := os.ReadFile(file)
		if err != nil {
			return os.IsNotExist(err)
		}
		for _, line := range strings.Split(string(data), "\n") {
			if set, ok := strings.CutPrefix(strings.TrimSpace(line), "GOFLAGS="); ok {
				value = set
			}
		}
	}
	for _, word := range strings.Fields(value) {
		name, _, _ := strings.Cut(strings.Replace(word, "--", "-", 1), "=")
		safe := false
		for _, known := range goSafeFlags {
			safe = safe || name == known
		}
		if !safe {
			return false
		}
	}
	return true
}

const (
	// testPrefix starts every test's name: a pattern made of a part of it names them all.
	testPrefix = "Test"
	// minTestName: a letter or two is in most names (`-run a`), and starts many (`-run TestR`).
	minTestName = 3
	// maxTestNames bounds the alternatives: a long list of names is a large part of a package.
	maxTestNames = 8
)

// namesTests: a -run pattern that says something of a test's name in each of its alternatives. `.`, `Test`, `^Test.*` and
// `Foo|` run the whole package, and a pattern with classes, escapes or an optional group is not read here.
func namesTests(pattern string) bool {
	depth := 0
	for i, c := range pattern {
		switch c {
		case '(':
			depth++
		case ')':
			depth--
			if next := pattern[i+1:]; strings.HasPrefix(next, "?") || strings.HasPrefix(next, "*") {
				return false
			}
		case '/':
			// Inside a group a slash is a part of the name, not the start of a subtest's.
			if depth != 0 {
				return false
			}
		}
	}
	// `go test` cuts at the bars first: each alternative names its own test, then its subtest (`TestX/a|TestY`).
	alternatives := strings.Split(pattern, "|")
	if len(alternatives) > maxTestNames {
		return false
	}
	for _, alternative := range alternatives {
		top, _, _ := strings.Cut(alternative, "/")
		if strings.ContainsAny(top, `[]\{}`) || strings.Contains(top, "(?") || !namesOne(top) {
			return false
		}
	}
	return true
}

// saysAName: enough of a test's own name. What follows "Test" counts alone: `TestR` runs every test whose name starts with R,
// and so does `stR`, which is why an end of "Test" before a capital is taken off too.
func saysAName(literal string) bool {
	for i := range testPrefix {
		name, cut := strings.CutPrefix(literal, testPrefix[i:])
		if !cut || i > 0 && name != "" && name[0] >= 'a' && name[0] <= 'z' {
			continue
		}
		letters := 0
		for _, c := range name {
			if c != '_' && (c < '0' || c > '9') {
				letters++
			}
		}
		return letters >= minTestName
	}
	return len(literal) >= minTestName && !strings.Contains(testPrefix, literal)
}

func namesOne(alternative string) bool {
	literal := ""
	named := false
	end := func() {
		named = named || saysAName(literal)
		literal = ""
	}
	for i := 0; i < len(alternative); i++ {
		c := alternative[i]
		switch {
		case c == '_' || c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z':
			literal += string(c)
		case (c == '*' || c == '?') && literal != "":
			literal = literal[:len(literal)-1]
			end()
		default:
			end()
		}
	}
	end()
	return named
}
