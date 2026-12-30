// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package jobline

import (
	"path"
	"slices"
	"strings"
)

// The heavy commands a coding agent's hook runs through a heavy-work slot (#2772, FR-SHELL-161): a full test suite, a
// build, a browser test. The hook hands the agent's Bash call back with `molten slot run --kind <kind> -- ` put before each
// of them, and nothing else of the line changed: the quoting, the pipes, the redirections, the `cd` before them (a
// shell that keeps its folder between calls keeps it) stay the agent's own bytes.
//
// What counts is a list of forms, written once here: Claude Code's `if` rules of the hook are made from the same list
// (HeavyForm.Rule), so the hook starts no process for any other call, and the table test of the two proves they agree.
// A command is recognised by its first words, after the environment assignments, and only as the shell reads it: a word in
// quotes, a command in a comment, in a here-document or in a command substitution is not a command of the line.

// The kinds of a heavy run, as `molten slot run --kind` takes them.
const (
	HeavyKindTests = KindTests
	HeavyKindBuild = KindBuild
	HeavyKindE2e   = KindE2e
)

// HeavyForm is one command the hook wraps.
type HeavyForm struct {
	// Words are the words the command starts with, the program first. A path to the program is not the program: `./vitest`
	// is left as it is.
	Words []string
	// Open: the last of Words is only the start of the word (`task test` is also `task test:go`), and the Rule has no
	// space before its wildcard.
	Open bool
	// Kind is the run's kind (HeavyKind*).
	Kind string
	// Scripts: the last word names a package script, which is a browser test when one of its parts is e2e
	// (`pnpm test:e2e`).
	Scripts bool
}

// HeavyForms is every form the hook runs through a slot. A service (`npm run test:watch`), a watch mode and a command
// that is already brokered (`molten ci run`, `molten slot run`) are left out whatever the list says.
var HeavyForms = []HeavyForm{
	{Words: []string{"go", "test"}, Kind: HeavyKindTests},
	{Words: []string{"vitest"}, Kind: HeavyKindTests},
	{Words: []string{"npx", "vitest"}, Kind: HeavyKindTests},
	{Words: []string{"playwright", "test"}, Kind: HeavyKindE2e},
	{Words: []string{"npx", "playwright", "test"}, Kind: HeavyKindE2e},
	{Words: []string{"npm", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"pnpm", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"yarn", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"bun", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"npm", "run", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"pnpm", "run", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"yarn", "run", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"bun", "run", "test"}, Open: true, Scripts: true, Kind: HeavyKindTests},
	{Words: []string{"task", "test"}, Open: true, Kind: HeavyKindTests},
	{Words: []string{"task", "build"}, Open: true, Kind: HeavyKindBuild},
	{Words: []string{"task", "package"}, Open: true, Kind: HeavyKindBuild},
	{Words: []string{"task", "perf"}, Open: true, Kind: HeavyKindBuild},
}

// Rule is the form as Claude Code's `if` field of a hook takes it (permission rule syntax: one rule, matched against each
// command of a Bash call, leading assignments stripped; a trailing ` *` also matches the bare command).
func (f HeavyForm) Rule() string {
	if f.Open {
		return "Bash(" + strings.Join(f.Words, " ") + "*)"
	}
	return "Bash(" + strings.Join(f.Words, " ") + " *)"
}

// HeavyRules are the Rule of every form.
func HeavyRules() []string {
	rules := make([]string, len(HeavyForms))
	for i, f := range HeavyForms {
		rules[i] = f.Rule()
	}
	return rules
}

// HeavyCall is a heavy command of a line: the byte where its program starts (where `molten slot run ... -- ` goes) and its
// kind.
type HeavyCall struct {
	Offset int
	Kind   string
	// Expands: a test command with a word that the shell expands (a variable, a glob, a substitution). Only the line shows
	// it: what the command gets reads like names somebody wrote. Such a run is never small (SmallTest, #3178).
	Expands bool
}

// HeavyCalls finds the heavy commands of a shell line, in order; none when the line cannot be read with certainty (an
// unbalanced quote, a here-document, a subshell, a group), when it handles slots itself (`molten slot ...`), or when
// there is none. A command that is a service or a watch is not heavy: it runs until somebody stops it, and a slot is
// for work that ends.
func HeavyCalls(line string) []HeavyCall {
	commands, ok := readShell(line)
	if !ok {
		return nil
	}
	var calls []HeavyCall
	for _, words := range commands {
		start := skipAssignments(words)
		if start >= len(words) {
			continue
		}
		if handlesSlots(words[start:]) {
			return nil
		}
		form, ok := matchHeavyForm(words[start:])
		if !ok || runsUntilStopped(words[start:], len(form.Words)) {
			continue
		}
		kind := form.Kind
		if form.Scripts && isE2eScript(words[start+len(form.Words)-1].Text) {
			kind = HeavyKindE2e
		}
		calls = append(calls, HeavyCall{
			Offset: words[start].Start, Kind: kind,
			Expands: kind == HeavyKindTests && !form.Open && slices.ContainsFunc(words[start:], func(w shellWord) bool { return expands(w.Text) }),
		})
	}
	return calls
}

// expands tells whether the shell puts something else in the place of a word: a variable, a substitution, a glob, a brace
// list or a home folder. A `$` that names nothing (`-run ^TestX$`) stays as it is.
func expands(word string) bool {
	if strings.HasPrefix(word, "~") {
		return true
	}
	quote := byte(0)
	for i := 0; i < len(word); i++ {
		c := word[i]
		switch {
		case quote == '\'':
			if c == '\'' {
				quote = 0
			}
		case c == '\\':
			i++
		case c == '`':
			return true
		case c == '$':
			if i+1 < len(word) && word[i+1] != '"' && word[i+1] != '|' && word[i+1] != ')' && word[i+1] != '/' {
				return true
			}
		case quote == '"':
			if c == '"' {
				quote = 0
			}
		case c == '\'' || c == '"':
			quote = c
		case c == '*' || c == '?' || c == '[' || c == '{':
			return true
		}
	}
	return false
}

// skipAssignments returns the index of the first word that is not an environment assignment.
func skipAssignments(words []shellWord) int {
	i := 0
	for i < len(words) && isEnvAssignment(words[i].Text) {
		i++
	}
	return i
}

// handlesSlots: the command is `molten slot ...` (the agent takes and gives slots itself), through a path too.
func handlesSlots(words []shellWord) bool {
	if path.Base(words[0].Text) != "molten" {
		return false
	}
	return len(words) > 1 && words[1].Text == "slot"
}

func matchHeavyForm(words []shellWord) (HeavyForm, bool) {
	for _, f := range HeavyForms {
		if len(words) < len(f.Words) {
			continue
		}
		matched := true
		for i, want := range f.Words {
			got := words[i].Text
			last := i == len(f.Words)-1
			if got != want && !(last && f.Open && strings.HasPrefix(got, want)) {
				matched = false
				break
			}
		}
		if matched {
			return f, true
		}
	}
	return HeavyForm{}, false
}

// runsUntilStopped: a service (npm run test:watch), or a watch mode asked for in words (vitest --watch, vitest watch).
// The service reader looks at the words of the form only: a test's name or a pattern after them is text, and a text that
// reads like `start server` is no service.
func runsUntilStopped(words []shellWord, formWords int) bool {
	texts := make([]string, 0, formWords)
	for i, w := range words {
		if i < formWords {
			texts = append(texts, w.Text)
		}
		if i > 0 && (w.Text == "--watch" || w.Text == "watch" || strings.HasPrefix(w.Text, "--watch=")) {
			return true
		}
	}
	return IsService(strings.Join(texts, " "))
}

// shellWord is a word of a command as written (quotes and escapes included) and where it starts in the line.
type shellWord struct {
	Text  string
	Start int
}

// readShell splits a line into its commands, the words of each as written. ok is false for a line it cannot read with
// certainty: an unbalanced quote or substitution, a here-document (`<<`: what follows is no command), a subshell or a
// function (`(`, `)`). A comment is dropped; a backslash before a newline joins the lines.
func readShell(line string) ([][]shellWord, bool) {
	var commands [][]shellWord
	var current []shellWord
	end := func() {
		if len(current) > 0 {
			commands = append(commands, current)
			current = nil
		}
	}
	i := 0
	for i < len(line) {
		c := line[i]
		switch {
		case c == ' ' || c == '\t' || c == '\r':
			i++
		case c == '\n' || c == ';' || c == '|' || c == '&':
			end()
			i++
		case c == '\\' && i+1 < len(line) && line[i+1] == '\n':
			i += 2
		case c == '#':
			for i < len(line) && line[i] != '\n' {
				i++
			}
		default:
			stop, ok := readWord(line, i)
			if !ok {
				return nil, false
			}
			current = append(current, shellWord{Text: line[i:stop], Start: i})
			i = stop
		}
	}
	end()
	return commands, true
}

// readWord returns where the word that starts at i ends: at a blank, a newline or an operator outside quotes. A `&`
// right after `<` or `>` belongs to the redirection (`2>&1`).
func readWord(line string, i int) (int, bool) {
	start := i
	for i < len(line) {
		switch c := line[i]; c {
		case ' ', '\t', '\r', '\n', ';', '|':
			return i, true
		case '&':
			if i > start && (line[i-1] == '>' || line[i-1] == '<') {
				i++
				continue
			}
			return i, true
		case '(', ')':
			return 0, false
		case '<':
			if i+1 < len(line) && line[i+1] == '<' {
				return 0, false
			}
			i++
		case '\\':
			if i+1 >= len(line) {
				return 0, false
			}
			i += 2
		case '\'':
			stop := strings.IndexByte(line[i+1:], '\'')
			if stop < 0 {
				return 0, false
			}
			i += stop + 2
		case '"':
			next, ok := skipDoubleQuoted(line, i)
			if !ok {
				return 0, false
			}
			i = next
		case '`':
			next, ok := skipBackticks(line, i)
			if !ok {
				return 0, false
			}
			i = next
		case '$':
			next, ok := skipDollar(line, i)
			if !ok {
				return 0, false
			}
			i = next
		default:
			i++
		}
	}
	return i, true
}

// skipDollar returns what follows the expansion that starts with the `$` at i: `$(...)`, `${...}`, `$name`. The ANSI-C
// quote `$'...'` escapes its own quote, which this reader does not follow: the line is not read.
func skipDollar(line string, i int) (int, bool) {
	if i+1 >= len(line) {
		return i + 1, true
	}
	switch line[i+1] {
	case '(':
		return skipNested(line, i+1, '(', ')')
	case '{':
		return skipNested(line, i+1, '{', '}')
	case '\'':
		return 0, false
	}
	return i + 1, true
}

// skipNested returns what follows the group that opens at i (open is line[i]), quotes and nested groups inside it
// included.
func skipNested(line string, i int, open byte, closing byte) (int, bool) {
	depth := 0
	for i < len(line) {
		switch c := line[i]; c {
		case open:
			depth++
			i++
		case closing:
			depth--
			i++
			if depth == 0 {
				return i, true
			}
		case '\\':
			i += 2
		case '\'':
			stop := strings.IndexByte(line[i+1:], '\'')
			if stop < 0 {
				return 0, false
			}
			i += stop + 2
		case '"':
			next, ok := skipDoubleQuoted(line, i)
			if !ok {
				return 0, false
			}
			i = next
		case '`':
			next, ok := skipBackticks(line, i)
			if !ok {
				return 0, false
			}
			i = next
		default:
			i++
		}
	}
	return 0, false
}

// skipDoubleQuoted returns what follows the double-quoted string that opens at i; a substitution in it may hold quotes of
// its own.
func skipDoubleQuoted(line string, i int) (int, bool) {
	i++
	for i < len(line) {
		switch line[i] {
		case '\\':
			i += 2
		case '"':
			return i + 1, true
		case '`':
			next, ok := skipBackticks(line, i)
			if !ok {
				return 0, false
			}
			i = next
		case '$':
			next, ok := skipDollar(line, i)
			if !ok {
				return 0, false
			}
			i = next
		default:
			i++
		}
	}
	return 0, false
}

// skipBackticks returns what follows the backquoted command that opens at i.
func skipBackticks(line string, i int) (int, bool) {
	i++
	for i < len(line) {
		switch line[i] {
		case '\\':
			i += 2
		case '`':
			return i + 1, true
		default:
			i++
		}
	}
	return 0, false
}
