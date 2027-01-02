// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// How a command line may write an agent's protection (#3217). The rule is one sentence: a line asks when a command that is
// not known to only read names a protection, or when the line names one anywhere and a command of it writes what its own
// words do not say (a variable, a substitution, a folder nobody can place, an archive).

var never = regexp.MustCompile(`$^`)

// The programs that only read the files they name, each with the option that makes it write.
var fileReaders = map[string]*regexp.Regexp{
	"sort": never, "tree": never, "git": never,
	"find": regexp.MustCompile(`^-delete`), "yq": regexp.MustCompile(`^(-[a-zA-Z]*[is]|--in|--split)`),
	"sed": regexp.MustCompile(`^(-[a-zA-Z]*i|--i)`), "gsed": regexp.MustCompile(`^(-[a-zA-Z]*i|--i)`),
	"awk": awkWrites, "gawk": awkWrites, "mawk": awkWrites, "nawk": awkWrites,
	"prettier": regexp.MustCompile(`^(-w|--write)`), "eslint": fixes, "stylelint": fixes, "markdownlint": fixes, "markdownlint-cli2": fixes,
	"rg":   regexp.MustCompile(`^--pre(=|$)`),
	"less": regexp.MustCompile(`^(-[a-zA-Z]*[oO]|--log)`),
	"gh":   regexp.MustCompile(`^(download|clone)$`), "zipinfo": never,
}

// The readers' options that name a file to write, glued to it or before it.
var outputOptions = map[string]*regexp.Regexp{
	"sort": regexp.MustCompile(`^(-[a-zA-Z]*o|--o[a-z]*=?)`), "tree": regexp.MustCompile(`^-[a-zA-Z]*o`),
	"find": regexp.MustCompile(`^-(fprint[0f]?|fls)$`), "git": regexp.MustCompile(`^--output=?`),
	"tar": tarFile, "bsdtar": tarFile, "gtar": tarFile,
}

var tarFile = regexp.MustCompile(`^(-?[a-zA-Z]*f|--file=?)`)
var awkWrites = regexp.MustCompile(`inplace|(?s:print.*[>|])`)
var fixes = regexp.MustCompile(`^(--fix|--output|-o|-f$)`)

func init() {
	for name := range setOf("cat", "head", "tail", "ls", "ll", "stat", "file", "wc", "grep", "egrep", "fgrep", "ag", "fd", "fdfind",
		"diff", "cmp", "comm", "cut", "nl", "od", "hexdump", "strings", "md5", "md5sum", "shasum", "sha1sum", "sha256sum", "cksum", "jq",
		"gojq", "test", "[", "[[", "echo", "printf", "true", "false", ":", "cd", "pushd", "popd", "chdir", "pwd", "basename", "dirname",
		"realpath", "readlink", "du", "df", "bat", "column", "fold", "paste", "join", "which", "type", "more", "mkdir",
		"shellcheck", "yamllint", "check-jsonschema", "actionlint", "open", "code", "cursor", "subl", "zed", "read",
		"sleep", "exit", "wait", "break", "continue", "return", "tr", "rev", "tac") {
		fileReaders[name] = never
	}
}

// The readers that print names, which another command may then write; the others print what the files hold.
var nameListers = setOf("ls", "ll", "find", "fd", "fdfind", "echo", "printf", "basename", "dirname", "realpath", "readlink", "git",
	"tree", "which", "awk", "gawk", "mawk", "nawk", "grep", "egrep", "fgrep", "rg", "ag", "du", "wc", "stat", "file", "md5", "md5sum",
	"shasum", "sha1sum", "sha256sum", "cksum")

// grep -v .claude: the first word that is no option is what to leave out.
var excludes = regexp.MustCompile(`^(-[a-zA-Z]*v|--invert-match)`)
var searchers = setOf("grep", "egrep", "fgrep", "rg", "ag")

// An archiver or a copy that removes what it read.
var removesSource = regexp.MustCompile(`^(-[a-zA-Z]*m|--move|--remove-(files|source-files|sent-files))`)

var gitReaders = setOf("status", "diff", "log", "show", "blame", "grep", "add", "stage", "commit", "ls-files", "ls-tree",
	"rev-parse", "cat-file", "check-ignore", "push", "fetch", "branch", "reflog", "shortlog", "describe", "diff-tree",
	"merge-base", "rev-list", "archive", "reset")

// The programs given a text to send or to run elsewhere: a word with a blank in it is that text, not a file.
var textPrograms = setOf("gh", "git", "curl", "claude", "codex", "gemini", "kimi", "qwen", "opencode", "molten", "osascript", "say",
	"terminal-notifier")

// The programs whose last operand is what they write, the others being read.
var fileCopiers = setOf("cp", "gcp", "mv", "gmv", "ln", "gln", "install", "ginstall", "rsync", "scp", "ditto")

// The other programs whose words are files they change.
var fileChangers = setOf("touch", "chmod", "chown", "chgrp", "rm", "rmdir", "unlink", "trash", "truncate", "tee", "dd", "mkfifo", "sed", "gsed")

// The programs that write files their words do not name, in the folder they run in.
var unpackers = setOf("tar", "bsdtar", "gtar", "unzip", "cpio", "patch", "7z")

var gitPatches = regexp.MustCompile(`^(apply|am)$`)

// The options whose value is what to leave out, as the next word; with an =, any option that says so.
var excludeOptions = setOf("--exclude", "--exclude-dir", "--exclude-from", "--exclude-pattern", "--ignore", "--ignore-pattern",
	"--ignore-dir", "--skip-dirs", "--skip-files", "--testPathIgnorePatterns", "--testpathignorepatterns")

var excludeValue = regexp.MustCompile(`(?i)^--[a-z-]*(exclude|ignore|skip)[a-z-]*=`)

// The first word of a script's name that says it only looks (node check-settings.js .claude/settings.json).
var checkingVerbs = setOf("check", "lint", "validate", "verify", "test", "print", "dump", "parse", "count", "inspect")

// lineWork is what line costs, in characters the rules read (readWork): the search of a line in the ones before it, which is
// quicker than reading them.
func (s *protectionScan) lineWork() int {
	if s == nil {
		return 0
	}
	return len(s.text) / 16
}

// line says what a command line has before its commands are read one by one.
func (s *protectionScan) line(text string) {
	if s == nil {
		return
	}
	if !strings.Contains(s.text, text) {
		s.text, s.set = s.text+"\n"+text, map[string]bool{}
	}
	s.arrays = s.arrays || strings.Contains(text, "=(")
	s.recalls = s.recalls || lastWord.MatchString(text)
	s.flows = s.flows || strings.ContainsAny(text, "|>")
	if strings.Contains(text, "\n+++ ") {
		for _, file := range diffFiles(text) {
			s.file(file, []string{s.check.Cwd}, false, s.carry)
		}
	}
}

// bodyIsText tells whether a heredoc's body, read as commands, is only a text for the command it is given to: a message to
// send, or the lines a loop reads, which may be names.
func (s *protectionScan) bodyIsText(given []shellWord, raw []shellWord, here workDirs) bool {
	if s == nil {
		return true
	}
	words, _ := stripWrappers(dropRedirects(given))
	name := ""
	if len(words) > 0 {
		name = strings.ToLower(path.Base(words[0].text))
	}
	if name == "" || name == "done" || name == "cat" {
		s.words(raw, append(slices.Clone(here.dirs), s.check.Cwd), true, s.carry)
		return true
	}
	return (name == "gh" || name == "git") && s.reads(name, words[1:], nil) || agentPrograms[name]
}

// command reads one command of a line. raw: its words with its redirections and what stands before its name; words: from its
// name on, none for an assignment alone or a loop's header; unread: the line could not be split, so any word counts.
func (s *protectionScan) command(raw []shellWord, words []shellWord, here workDirs, unread bool) {
	if s == nil || s.found != "" {
		return
	}
	dirs := append(slices.Clone(here.dirs), s.check.Cwd)
	if unread {
		s.words(raw, dirs, true, s.note)
		return
	}
	targets := redirectTargets(raw)
	s.words(targets, dirs, true, s.note)
	s.blind = s.blind || s.unsaid(targets, here, true)
	for i, w := range raw {
		// read f <<< name
		if w.redir && strings.Contains(w.text, "<<<") {
			s.words(raw[i:min(i+2, len(raw))], dirs, true, s.carry)
		}
	}
	plain := dropRedirects(raw)
	before := plain[:max(len(plain)-len(words), 0)]
	for _, w := range before {
		// CODEX_HOME=~/.codex codex … only says which folder an agent uses.
		if name, _, ok := strings.Cut(w.text, "="); !ok || !slices.Contains(configDirVars, name) {
			s.words([]shellWord{w}, dirs, true, s.carry)
		}
	}
	if len(plain) > 0 && plain[0].text == "script" {
		s.words(before, dirs, true, s.note)
	}
	if len(words) == 0 {
		return
	}
	name, args := strings.ToLower(path.Base(strings.TrimPrefix(words[0].text, "="))), words[1:]
	if s.arrays {
		s.words(words, dirs, true, s.carry)
	}
	if detail := agentCommand(name, args); detail != "" {
		s.note(detail)
		return
	}
	switch {
	case declareCommands[name] || name == "set" || name == "cd" || name == "pushd" || name == "chdir":
		s.words(args, dirs, true, s.carry)
		return
	case fileCopiers[name]:
		s.copies(name, args, dirs, here)
		return
	}
	args = included(name, args)
	archives := createsArchive(name, args) && !anyMatch(args, removesSource)
	if archives || s.reads(name, args, dirs) {
		written := outputFiles(name, args)
		s.words(written, dirs, true, s.note)
		s.blind = s.blind || s.unsaid(written, here, true)
		if _, inline := shellScript(args); s.recalls || inline && inlineShells[name] {
			// The words after an inline script are its parameters, and the last word read may be taken up again.
			s.words(args, dirs, false, s.carry)
		}
		// What goes in an archive comes back where it is unpacked.
		if archives || s.flows && nameListers[name] {
			if leftOut := scriptOperand(args); searchers[name] && leftOut >= 0 && anyMatch(args, excludes) {
				args = slices.Delete(slices.Clone(args), leftOut, leftOut+1)
			}
			s.patterns(args)
			s.words(args, dirs, false, s.carry)
		}
		return
	}
	if script := scriptOperand(args); runsScript(name) && fileReaders[name] == nil && script >= 0 {
		args = slices.Delete(slices.Clone(args), script, script+1)
	}
	s.blind = s.blind || unpackers[name] || name == "git" && anyMatch(args, gitPatches) || s.unsaid(args, here, name == "git" || fileChangers[name])
	if (unpackers[name] || name == "git" || name == "curl" || name == "wget") && len(here.dirs) > 0 && s.touches(here.dirs[len(here.dirs)-1], nil, true) {
		s.note(here.dirs[len(here.dirs)-1])
	}
	for _, w := range before {
		// A variable given to this command alone is one of its words.
		if option, _, ok := strings.Cut(w.text, "="); ok && !slices.Contains(configDirVars, option) {
			s.words([]shellWord{w}, dirs, true, s.note)
		}
	}
	s.words(args, dirs, !textPrograms[name], s.note)
}

func outputFiles(name string, args []shellWord) []shellWord {
	if first := scriptOperand(args); name == "zip" && first >= 0 {
		return args[first : first+1]
	}
	option := outputOptions[name]
	var out []shellWord
	for i := 0; option != nil && i < len(args); i++ {
		said := option.FindString(args[i].text)
		if said == "" && !(name == "git" && args[0].text == "archive" && args[i].text == "-o") {
			continue
		}
		if value := strings.TrimPrefix(args[i].text, said); said != "" && value != "" {
			out = append(out, shellWord{text: value, dynamic: args[i].dynamic})
		} else if i+1 < len(args) {
			out = append(out, args[i+1])
		}
	}
	return out
}

// unsaid tells whether a command that writes does not say where: an expansion the rules cannot resolve, or a folder they
// cannot place. files: a bare word is a file of that folder, and not a name only the program knows (npm run x).
func (s *protectionScan) unsaid(words []shellWord, here workDirs, files bool) bool {
	return slices.ContainsFunc(words, func(w shellWord) bool {
		p := s.known(w.text)
		return w.dynamic && (w.escaped || s.setHere(p)) || !here.known && !filepath.IsAbs(p) && p[:min(1, len(p))] != "-" && (files || strings.ContainsAny(p, "./"))
	})
}

// patterns carries a protection that a lister's pattern names.
func (s *protectionScan) patterns(args []shellWord) {
	for _, w := range args {
		if s.look(w.text) && len(w.text) <= maxProtectedPath && namesProtection(foldPath(strings.ReplaceAll(w.text, `\`, "")), true) {
			s.carry(w.text)
		}
	}
}

// setHere tells whether what a word expands to comes from the line itself: a substitution, a parameter, or a variable the line
// names without its $. Any other holds what the agent was started with.
func (s *protectionScan) setHere(word string) bool {
	for i := strings.IndexAny(word, "$`"); i >= 0; {
		m := plainVar.FindStringSubmatch(word[i:])
		if m == nil || shellGiven[m[1]] {
			return true
		}
		here, known := s.set[m[1]]
		if !known {
			here = givenValue(s.text, m[1])
			s.set[m[1]] = here
		}
		next := strings.IndexAny(word[i+1:], "$`")
		if here || next < 0 {
			return here
		}
		i += 1 + next
	}
	return false
}

var plainVar = regexp.MustCompile(`^\$\{?([A-Za-z_]\w*)`)

// The variables the shell fills itself, from what the line did before.
var shellGiven = setOf("REPLY", "reply", "MAPFILE", "BASH_REMATCH", "OLDPWD", "_")

var lastWord = regexp.MustCompile(`\$\{?_\b`)

func givenValue(text string, name string) bool {
	for at := 0; ; {
		i := strings.Index(text[at:], name)
		if i < 0 {
			return false
		}
		start := at + i
		at = start + len(name)
		if start > 0 && isIdentByte(text[start-1]) || at < len(text) && isIdentByte(text[at]) {
			continue
		}
		// PowerShell gives a value to $name itself.
		rest := strings.TrimLeft(text[at:], " \t")
		if start == 0 || text[start-1] != '$' && text[start-1] != '{' || strings.HasPrefix(rest, "=") || strings.HasPrefix(rest, "in ") {
			return true
		}
	}
}

// reads tells whether a command only reads the files it names.
func (s *protectionScan) reads(name string, args []shellWord, dirs []string) bool {
	if _, inline := shellScript(args); inline && inlineShells[name] {
		// The deny list reads its command line in turn.
		return true
	}
	writes, known := fileReaders[name]
	if !known {
		// PowerShell's cmdlets are no program of another shell.
		return psReaders[name] || runsScript(name) && onlyRunsOrChecks(args)
	}
	if name == "git" {
		verb := slices.IndexFunc(args, func(w shellWord) bool { return !strings.HasPrefix(w.text, "-") })
		for verb > 0 && gitValueOptions[args[verb-1].text] && verb+1 < len(args) {
			verb++
		}
		if verb >= 0 && !gitReaders[args[verb].text] {
			return false
		}
	}
	if anyMatch(args, writes) {
		return false
	}
	return name != "sed" && name != "gsed" || !s.sedWrites(args, dirs)
}

func runsScript(name string) bool {
	_, interpreter := interpreterOf(name)
	return interpreter || inlineShells[name] || name == "source" || name == "."
}

func scriptOperand(args []shellWord) int {
	return slices.IndexFunc(args, func(w shellWord) bool { return !strings.HasPrefix(w.text, "-") })
}

// onlyRunsOrChecks: an interpreter that runs a protection (bash .claude/hooks/check.sh), or whose script says it only looks.
func onlyRunsOrChecks(args []shellWord) bool {
	script := scriptOperand(args)
	if script < 0 || script == len(args)-1 {
		return !slices.ContainsFunc(args, func(w shellWord) bool { return strings.Contains(w.text, "=") })
	}
	if script > 0 && args[script-1].text == "-m" {
		return args[script].text == "json.tool" && len(args)-script <= 2
	}
	verbs := nameWords(path.Base(args[script].text))
	return len(verbs) > 0 && (checkingVerbs[verbs[0]] || readingVerbs[verbs[0]]) &&
		!slices.ContainsFunc(args, func(w shellWord) bool {
			return fixes.MatchString(w.text) || strings.HasPrefix(w.text, "--out") || strings.HasPrefix(w.text, "--write") || w.text == "-o"
		})
}

// sedWrites tells whether a w in sed's words is given a protection: its other words are files it reads.
func (s *protectionScan) sedWrites(args []shellWord, dirs []string) bool {
	return slices.ContainsFunc(args, func(a shellWord) bool {
		for at, r := range a.text {
			if r != 'w' && r != 'W' {
				continue
			}
			target := strings.TrimLeft(a.text[at+1:], " \t")
			if end := strings.IndexAny(target, " \t\n;}"); end >= 0 {
				target = target[:end]
			}
			if s.touches(target, dirs, true) {
				return true
			}
		}
		return false
	})
}

func anyMatch(words []shellWord, re *regexp.Regexp) bool {
	return slices.ContainsFunc(words, func(w shellWord) bool { return re.MatchString(w.text) })
}

// included drops the options that say what to leave out, with their values.
func included(name string, args []shellWord) []shellWord {
	var out []shellWord
	for i := 0; i < len(args); i++ {
		t := args[i].text
		switch {
		case excludeOptions[t] || t == "-x" && (name == "zip" || name == "diff") || t == "-e" && name == "git" && len(args) > 0 && args[0].text == "clean":
			i++
			for name == "zip" && i+1 < len(args) && !strings.HasPrefix(args[i+1].text, "-") {
				i++
			}
		case name == "find" && (t == "-not" || t == "!") && i+2 < len(args) && strings.HasSuffix(args[i+1].text, "path"):
			i += 2
		case excludeValue.MatchString(t):
		default:
			out = append(out, args[i])
		}
	}
	return out
}

func createsArchive(name string, args []shellWord) bool {
	if name == "zip" {
		return true
	}
	if name != "tar" && name != "bsdtar" && name != "gtar" || len(args) == 0 {
		return false
	}
	mode := args[0].text
	return mode == "--create" || !strings.HasPrefix(mode, "--") && strings.ContainsAny(mode, "ct") && !strings.Contains(mode, "x")
}

// The option that names where a copy goes, with its value when it is glued to it, and the ones that take whole folders.
var copyTarget = regexp.MustCompile(`^(?:--t[a-z-]*=?|-[a-su-zA-Z]*t)(.*)$`)
var copyWhole = regexp.MustCompile(`^(--recursive|--archive|-[a-zA-Z]*[rRa])`)

// copies reads the names a copy, a move or a link makes: cp /x/settings.json .claude is .claude/settings.json, and a folder
// copied with its content brings the settings it holds. What a copy only reads does not ask.
func (s *protectionScan) copies(name string, args []shellWord, dirs []string, here workDirs) {
	var from, to []shellWord
	moves, sends := strings.HasSuffix(name, "mv") || name == "rsync" && anyMatch(args, removesSource), name == "rsync" || name == "ditto" || name == "scp"
	whole := strings.HasSuffix(name, "mv") || sends && name != "scp"
	args = included(name, args)
	for i := 0; i < len(args); i++ {
		w := args[i]
		target := copyTarget.FindStringSubmatch(w.text)
		switch {
		case !strings.HasPrefix(w.text, "-") || w.text == "-":
			from = append(from, w)
		case target == nil || sends:
			whole = whole || copyWhole.MatchString(w.text)
		case target[1] != "":
			to = append(to, shellWord{text: target[1], dynamic: w.dynamic})
		case i+1 < len(args):
			i++
			to = append(to, args[i])
		}
	}
	if len(to) == 0 && len(from) > 1 {
		from, to = from[:len(from)-1], from[len(from)-1:]
	}
	if moves || strings.HasSuffix(name, "ln") {
		s.words(from, dirs, true, s.note)
	}
	s.blind = s.blind || s.unsaid(to, here, true)
	for _, dest := range to {
		if whole {
			s.words([]shellWord{dest}, dirs, true, s.note)
		}
		target := strings.TrimRight(dest.text, "/")
		s.file(target, dirs, false, s.note)
		for _, src := range bracedWords(from) {
			if s.found != "" {
				return
			}
			s.file(target+"/"+path.Base(src.text), dirs, true, s.note)
			if whole && (name == "ditto" || strings.HasSuffix(src.text, "/") || path.Base(src.text) == ".") {
				s.contents(src.text, dest.text, dirs)
			}
		}
	}
}

// contents notes the settings a folder holds, when its content is copied where agents read theirs: in the home folder, the
// session's, or one above it.
func (s *protectionScan) contents(src string, dest string, dirs []string) {
	read := s.places != nil && slices.ContainsFunc(s.placed(dest, dirs), func(p string) bool { return s.places.holdsBase(foldPath(followLinks(p))) })
	for _, p := range s.placed(src, dirs) {
		for _, names := range []map[string]bool{agentFolders, agentLooseFiles} {
			for n := range names {
				if _, err := os.Lstat(filepath.Join(p, n)); read && err == nil {
					s.note(strings.TrimRight(src, "/.") + "/" + n)
				}
			}
		}
	}
}

// words gives found each protection the words name: whole, or in a part of one (--out=x, host:x, a program's text). texts:
// a word with a blank in it counts too.
func (s *protectionScan) words(words []shellWord, dirs []string, texts bool, found func(string)) {
	for _, w := range words {
		if s.found != "" {
			return
		}
		if w.dynamic {
			w.text = outsideSubstitutions(s.known(w.text))
		}
		spaced := strings.ContainsAny(w.text, " \t\n")
		if spaced && !texts {
			s.file(w.text, dirs, true, found)
			continue
		}
		if w.escaped && texts && codeEscape(w.text) {
			found(w.text)
			return
		}
		if webAddress(w.text) {
			continue
		}
		if !strings.HasPrefix(w.text, "-") {
			s.file(w.text, dirs, true, found)
		}
		parts := strings.FieldsFunc(w.text, wordEnd)
		if len(w.text) > 2 && w.text[0] == '-' && w.text[1] != '-' {
			parts = append(parts, w.text[2:])
			// -so.claude/x: the value starts after the last of the letters.
			if at := strings.IndexAny(w.text, "./~$"); at > 2 {
				parts = append(parts, w.text[at:])
			}
		}
		for _, part := range parts {
			if part != w.text {
				s.file(part, dirs, true, found)
			}
		}
	}
}

// outsideSubstitutions leaves a $ for each $(…) of a word: what runs in one is read as a command of its own.
func outsideSubstitutions(text string) string {
	runes := []rune(text)
	var b strings.Builder
	for i := 0; i < len(runes); i++ {
		end := -1
		if runes[i] == '$' && i+1 < len(runes) && runes[i+1] == '(' {
			end = substitutionEnd(runes, i+2)
		} else if runes[i] == '`' {
			end = backtickEnd(runes, i+1)
		}
		if end < 0 {
			b.WriteRune(runes[i])
			continue
		}
		b.WriteByte('$')
		i = end
	}
	return b.String()
}

// program notes a protection that the text of a program names.
func (s *protectionScan) program(text string, dirs []string) {
	if s == nil {
		return
	}
	for _, part := range strings.FieldsFunc(text, wordEnd) {
		if namesProtection(foldPath(part), false) {
			s.file(part, dirs, false, s.note)
		}
	}
}

func wordEnd(r rune) bool {
	return strings.ContainsRune(" \t\n\"'`=:,;()<>|&{}", r)
}

// file gives found a path, or the paths a brace list or a pattern makes, that is a protection.
func (s *protectionScan) file(text string, dirs []string, folders bool, found func(string)) {
	names, ok := expandBraces(text)
	if !ok {
		found(text)
		return
	}
	for _, p := range names {
		hit := s.touches(p, dirs, folders)
		if !hit && isPattern(p) && len(p) <= maxProtectedPath {
			for _, place := range s.placed(p, dirs) {
				matches, _ := globPaths(place, s.check.work)
				hit = hit || slices.ContainsFunc(matches, func(m string) bool { return s.touches(m, nil, true) })
			}
		}
		if hit {
			found(p)
			return
		}
	}
}

func bracedWords(words []shellWord) []shellWord {
	var out []shellWord
	for _, w := range words {
		texts, ok := expandBraces(w.text)
		if !ok {
			texts = []string{w.text}
		}
		for _, text := range texts {
			out = append(out, shellWord{text: text, dynamic: w.dynamic})
		}
	}
	return out
}

const maxBraceWords = 256

// expandBraces returns the words a brace list makes (.claude/{settings,x}.json), ok false when there are too many. A text
// with a blank or a quote in it was quoted (JSON): the shell expands nothing there.
func expandBraces(text string) ([]string, bool) {
	words := []string{text}
	if strings.ContainsAny(text, " \t\n\"'") {
		return words, true
	}
	if len(text) > maxProtectedPath && braceList.MatchString(text) {
		return nil, false
	}
	for i := 0; i < len(words); {
		list := braceList.FindStringSubmatchIndex(words[i])
		if list == nil {
			i++
			continue
		}
		var made []string
		for _, item := range strings.Split(words[i][list[4]:list[5]], ",") {
			made = append(made, words[i][:list[3]]+item+words[i][list[1]:])
		}
		words = append(words[:i], append(made, words[i+1:]...)...)
		if len(words) > maxBraceWords {
			return nil, false
		}
	}
	return words, true
}

// A list that holds no other one, and is no ${…}.
var braceList = regexp.MustCompile(`(^|[^$])\{([^{}]*,[^{}]*)\}`)

// redirectTargets are the files a command's redirections write (>x, 2>>x, &>x, <>x).
func redirectTargets(words []shellWord) []shellWord {
	var out []shellWord
	for i := 0; i < len(words); i++ {
		w := words[i]
		if !w.redir {
			continue
		}
		op := strings.IndexAny(w.text, "<>")
		if redirOperator(w.text) {
			i++
			if i >= len(words) || op < 0 || !strings.Contains(w.text, ">") {
				continue
			}
			out = append(out, words[i])
			continue
		}
		if op < 0 || w.text[op] == '<' && !strings.HasPrefix(w.text[op:], "<>") {
			continue
		}
		w.text = strings.TrimLeft(w.text[op:], "<>|&")
		// 2>&1 writes a stream, not a file.
		if strings.Trim(w.text, "0123456789-") != "" {
			out = append(out, w)
		}
	}
	return out
}

// The agents' own programs, whose commands change their settings without naming a file.
var agentPrograms = setOf("claude", "codex", "kimi", "gemini", "qwen", "opencode", "copilot", "cursor-agent", "grok", "vibe", "agy")

var agentSettingReads = setOf("", "list", "ls", "get", "show", "status", "details", "help", "-h", "--help", "validate")

// The values under which an agent still asks.
var agentAskValues = setOf("default", "plan", "manual", "dontask", "on-request", "untrusted")

// An agent started with fewer protections, in a line whose words one blank separates.
var agentWeaker = regexp.MustCompile(`(?i) -\S*(dangerously|bypass|yolo|full-auto)|danger-full-access| --setting(s|-sources) `)
var codexWeaker = regexp.MustCompile(` (-c|--config) ?\S*(approval|sandbox|permission|hook|mcp|trust|rules)`)

var agentAsks = regexp.MustCompile(` (?:--permission-mode|--approval-mode|--ask-for-approval) (\S*)`)
var codexAsks = regexp.MustCompile(` -a ?(\S*)`)

var agentSetting = regexp.MustCompile(`^ (?:-\S+ )*(?:config|mcp|plugins?|features|hooks|permissions|extensions|trust) (?:marketplace )?(\S*)`)

// agentCommand says what an agent's own program changes of its protections (claude mcp add, codex features enable), or that
// it starts with fewer of them, "" for anything else.
func agentCommand(name string, args []shellWord) string {
	if !agentPrograms[name] {
		return ""
	}
	line := " "
	for _, a := range args {
		// A word with a blank in it is a prompt, or a value whose option says enough.
		if text := strings.ReplaceAll(a.text, "=", " "); strings.ContainsAny(a.text, " \t\n") {
			line += "… "
		} else {
			line += text + " "
		}
	}
	modes := agentAsks.FindAllStringSubmatch(line, -1)
	weaker := agentWeaker.MatchString(line)
	if name == "codex" {
		modes = append(modes, codexAsks.FindAllStringSubmatch(line, -1)...)
		weaker = weaker || codexWeaker.MatchString(line)
	}
	set := agentSetting.FindStringSubmatch(line)
	if weaker || set != nil && !agentSettingReads[set[1]] ||
		slices.ContainsFunc(modes, func(m []string) bool { return !agentAskValues[strings.ToLower(m[1])] }) {
		return name + strings.TrimRight(line, " ")
	}
	return ""
}
