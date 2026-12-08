// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"path"
	"path/filepath"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The deny list of the coffee approvals (FR-SHELL-063, DS-SHELL-111): what still prompts while a coffee holds.
// Destructive deletions outside the session's folder and the temporary folders, force pushes and deletions of the
// main branches, and credential files. The rules read a Bash command as a shell would split it, roughly: a command
// they cannot read is checked word by word, so a doubt prompts. They never run anything but `git symbolic-ref`,
// through PermissionCheck.Branch.

const (
	reasonQuestion   = "a question only you can answer"
	reasonRemove     = "deletes outside the session's folder: "
	reasonForcePush  = "force push or deletion of a main branch: "
	reasonCredential = "reads or writes a credential file: "
	reasonKeychain   = "reads the keychain"
	reasonOpaque     = "runs a command the rules cannot read: "
	reasonTooDeep    = "shells nested too deep"
	// What a reason shows of the path or the branch.
	maxReasonDetail = 120
	// How many shells deep (bash -c 'eval …') a command is read again; past it, the command stays with the person.
	maxShellDepth = 4
)

// The tools whose request is a question to the person: approving it would answer it with nothing.
var questionTools = map[string]bool{"AskUserQuestion": true, "ExitPlanMode": true}

// The tools whose input names a file to read or write.
var fileTools = map[string]bool{"Read": true, "Edit": true, "Write": true, "MultiEdit": true, "NotebookEdit": true, "Grep": true, "Glob": true}

var fileInputKeys = []string{"file_path", "path", "notebook_path"}

var mainBranches = map[string]bool{"main": true, "master": true, "develop": true, "trunk": true}

// Programs that run the next word as the command.
var commandWrappers = map[string]bool{"sudo": true, "env": true, "command": true, "nice": true, "nohup": true, "time": true,
	"exec": true, "doas": true, "timeout": true, "caffeinate": true, "stdbuf": true}

// The wrappers' options that take the next word as their value (sudo -u root rm …, nice -n 5 rm …).
var wrapperValueOptions = map[string]map[string]bool{
	"sudo":       {"-u": true, "-g": true, "-C": true, "-D": true, "-h": true, "-p": true, "-U": true, "-r": true, "-t": true, "-T": true},
	"doas":       {"-u": true, "-C": true},
	"env":        {"-u": true, "-C": true, "-P": true},
	"nice":       {"-n": true},
	"timeout":    {"-s": true, "-k": true, "--signal": true, "--kill-after": true},
	"caffeinate": {"-t": true, "-w": true},
	"stdbuf":     {"-i": true, "-o": true, "-e": true},
}

// The wrappers whose first operand is a value, not the command (timeout 60 rm …).
var wrapperLeadingOperand = map[string]bool{"timeout": true}

// Shells whose -c argument is a command line of its own.
var inlineShells = map[string]bool{"sh": true, "bash": true, "zsh": true, "fish": true, "dash": true, "ksh": true}

// The shells' options that take the next word as their value (bash -o pipefail -c '…').
var shellValueOptions = map[string]bool{"-o": true, "+o": true, "-O": true, "+O": true, "--rcfile": true, "--init-file": true}

// Interpreters whose -c / -e argument is a program the rules cannot read.
var inlineInterpreters = map[string]bool{"node": true, "nodejs": true, "perl": true, "ruby": true}

// find's actions that delete or run another program.
var findActions = map[string]bool{"-delete": true, "-exec": true, "-execdir": true, "-ok": true, "-okdir": true}

// git's options that take the next word as their value.
var gitValueOptions = map[string]bool{"-C": true, "-c": true, "--git-dir": true, "--work-tree": true, "--namespace": true, "--exec-path": true}

// PermissionCheck is one request as the rules read it.
type PermissionCheck struct {
	Tool  string
	Input map[string]any
	// Cwd: the session's folder; Home: the user's; TempDirs: folders whose content is scratch.
	Cwd      string
	Home     string
	TempDirs []string
	// Branch: the branch checked out in a folder, "" when unknown; nil: always unknown.
	Branch func(dir string) string
}

// DenyReason says why a request stays with the person, "" when it may be approved.
func DenyReason(c PermissionCheck) string {
	if questionTools[c.Tool] {
		return reasonQuestion
	}
	// An MCP tool's path arguments are read the same way (a filesystem server's read_file).
	if fileTools[c.Tool] || strings.HasPrefix(c.Tool, "mcp__") {
		for _, key := range fileInputKeys {
			if p, ok := c.Input[key].(string); ok && p != "" && isCredentialPath(p, c.Home) {
				return reasonCredential + clipDetail(p)
			}
		}
		return ""
	}
	if c.Tool == codexPatchTool {
		patch, _ := c.Input["command"].(string)
		return patchDenyReason(patch, c)
	}
	if c.Tool != "Bash" {
		return ""
	}
	command, _ := c.Input["command"].(string)
	return commandDenyReason(command, c)
}

// Codex's file edits (FR-SHELL-064): the apply_patch tool, its patch in tool_input.command, each file it touches on
// a "*** Add File:", "*** Update File:", "*** Delete File:" or "*** Move to:" line.
const codexPatchTool = "apply_patch"

var patchFileMarkers = []string{"*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "}

const patchDeleteMarker = "*** Delete File: "

// patchDenyReason keeps a patch that touches a credential file, or deletes a file outside the session's folder and
// the temporary folders, for the person.
func patchDenyReason(patch string, c PermissionCheck) string {
	for _, line := range strings.Split(patch, "\n") {
		line = strings.TrimRight(line, "\r")
		for _, marker := range patchFileMarkers {
			if !strings.HasPrefix(line, marker) {
				continue
			}
			p := strings.TrimSpace(strings.TrimPrefix(line, marker))
			if p == "" {
				continue
			}
			if isCredentialPath(p, c.Home) {
				return reasonCredential + clipDetail(p)
			}
			if marker == patchDeleteMarker && deletesOutsideSession(p, c) {
				return reasonRemove + clipDetail(p)
			}
		}
	}
	return ""
}

// deletesOutsideSession tells whether deleting p leaves the session's own folder and the temporary folders.
func deletesOutsideSession(p string, c PermissionCheck) bool {
	sessionDir := ""
	if c.Cwd != "" && filepath.IsAbs(c.Cwd) {
		sessionDir = filepath.Clean(c.Cwd)
	}
	if sessionDir == "/" || (c.Home != "" && sessionDir == filepath.Clean(c.Home)) {
		sessionDir = ""
	}
	if strings.HasPrefix(p, "~") {
		return true
	}
	if !filepath.IsAbs(p) {
		if sessionDir == "" {
			return true
		}
		p = filepath.Join(sessionDir, p)
	}
	p = filepath.Clean(p)
	if inTempDir(p, c.TempDirs) {
		return false
	}
	return sessionDir == "" || !within(p, sessionDir) || p == sessionDir
}

// DenyReasonText is the code of a DenyReason for the windows (#656), nil for "". The reason itself stays English: it
// is also the answer the agent reads.
func DenyReasonText(reason string) *uimsg.Text {
	switch {
	case reason == "":
		return nil
	case reason == reasonQuestion:
		return uimsg.Make("keepawake.deny.question")
	case reason == reasonKeychain:
		return uimsg.Make("keepawake.deny.keychain")
	case strings.HasPrefix(reason, reasonRemove):
		return uimsg.Make("keepawake.deny.remove", "detail", strings.TrimPrefix(reason, reasonRemove))
	case strings.HasPrefix(reason, reasonForcePush):
		return uimsg.Make("keepawake.deny.forcepush", "detail", strings.TrimPrefix(reason, reasonForcePush))
	case strings.HasPrefix(reason, reasonCredential):
		return uimsg.Make("keepawake.deny.credential", "detail", strings.TrimPrefix(reason, reasonCredential))
	case reason == reasonOpaque+reasonTooDeep:
		return uimsg.Make("keepawake.deny.toodeep")
	case strings.HasPrefix(reason, reasonOpaque) && strings.HasSuffix(reason, reasonStdinDetail):
		program := strings.TrimSuffix(strings.TrimPrefix(reason, reasonOpaque), reasonStdinDetail)
		return uimsg.Make("keepawake.deny.stdin", "program", program)
	case strings.HasPrefix(reason, reasonOpaque):
		return uimsg.Make("keepawake.deny.opaque", "detail", strings.TrimPrefix(reason, reasonOpaque))
	}
	return nil
}

func clipDetail(s string) string {
	if len(s) > maxReasonDetail {
		return s[:maxReasonDetail] + "…"
	}
	return s
}

// shellWord is one word of a command; dynamic: it holds an expansion ($, a backtick) the rules cannot resolve;
// shebang: it starts with an unquoted #!, a comment to the shell and never a command (#2885).
type shellWord struct {
	text    string
	dynamic bool
	shebang bool
}

// heredoc is a here-document whose body starts on the line after its operator (#2885). cmd: the index of the command
// it feeds; quoted: its delimiter was quoted, so the shell expands nothing in the body.
type heredoc struct {
	delim  string
	tabs   bool
	quoted bool
	cmd    int
}

// The programs whose standard input, a quoted heredoc's body, is only data they copy (cat > run.sh <<'EOF').
var heredocDataCommands = map[string]bool{"cat": true, "tee": true}

// The folders a cat or tee given by its path may be in: ./cat or /tmp/x/cat may be anything.
var heredocDataDirs = map[string]bool{"/bin": true, "/usr/bin": true}

// The output operands through which cat or tee would write the body back to their own standard input.
var heredocStdinTargets = []string{"/dev/stdin", "/dev/fd/", "/proc/"}

// The commands, by their bare name, that may stand on a line whose heredoc bodies are data (#2887 review, round 3): none
// of them can change what a later cat runs. A line is allowed, never searched for what could rebind a name.
// printf, test and [ are left out (round 4): zsh reads a numeric printf argument as arithmetic (printf '%d' 'PATH=0'
// sets PATH), and test -v evaluates a subscript.
var heredocLineCommands = map[string]bool{"mkdir": true, "chmod": true, "touch": true, "echo": true, "true": true,
	"ls": true, "cd": true, "pwd": true}

// The variables an assignment on such a line may not set: they change what a name runs or what the shell runs on its
// own. Compared in capitals: zsh ties path, cdpath, fpath and module_path to their capital forms. Any BASH*, LD_* and
// DYLD_* name is refused too.
var heredocLineForbiddenVars = map[string]bool{"PATH": true, "IFS": true, "ENV": true, "CDPATH": true, "FPATH": true,
	"MODULE_PATH": true, "EXECIGNORE": true, "PS4": true, "PROMPT_COMMAND": true, "HOME": true, "OLDPWD": true}

// heredocLineAllows tells whether every command of a line, the heredoc bodies aside, is one the allowlist knows, so its
// quoted bodies written by cat or tee may be data. Anything else (a keyword, a loop, ., source, builtin, exec, a
// wrapper, a redirection or an expansion before the name, a target glued to >&) puts every body back.
func heredocLineAllows(cmds [][]shellWord, glued []bool, fromBody []bool) bool {
	for i, words := range cmds {
		if fromBody[i] {
			continue
		}
		if glued[i] || !heredocLineCommand(words) {
			return false
		}
	}
	return true
}

// heredocLineCommand tells whether one command is on the allowlist, its name as its first word.
func heredocLineCommand(words []shellWord) bool {
	first := words[0]
	if first.dynamic || first.shebang {
		return false
	}
	if len(words) == 1 && plainAssignment(first.text) {
		return true
	}
	if heredocDataCommands[path.Base(first.text)] {
		return feedsData(words)
	}
	return heredocLineCommands[first.text]
}

// plainAssignment tells whether a word is NAME=value for a variable the allowlist lets a line set.
func plainAssignment(word string) bool {
	eq := strings.IndexByte(word, '=')
	if eq <= 0 {
		return false
	}
	name := word[:eq]
	for i, r := range name {
		if !(r == '_' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (i > 0 && r >= '0' && r <= '9')) {
			return false
		}
	}
	name = strings.ToUpper(name)
	return !heredocLineForbiddenVars[name] && !strings.HasPrefix(name, "LD_") && !strings.HasPrefix(name, "DYLD_") &&
		!strings.HasPrefix(name, "BASH")
}

// splitCommands splits a command line into simple commands (on ; & | newlines and parentheses), each a list of words,
// quotes removed. ok is false when a quote is left open: the caller then checks the words of rest one by one, rest
// being the line without the heredoc bodies read as data before the open quote.
func splitCommands(line string) ([][]shellWord, string, bool) {
	return splitShell(line, true, true)
}

// splitShell is splitCommands; heredocs false reads a heredoc's own body, where << is no operator. A heredoc is only
// followed while the line is plain: a nesting ($(…), ${…}, (( … ))), a comment, a backtick or an ANSI-C quote before
// its body means the rules might end the body where the shell does not, so the line is then read as before #2885,
// the body as commands.
func splitShell(line string, heredocs bool, data bool) ([][]shellWord, string, bool) {
	var cmds [][]shellWord
	var piped []bool
	// glued: the command starts right after >&, <& or >|, so its first word is a redirection's target, not a command.
	var glued []bool
	// fromBody: the command was read from a heredoc's body, which this shell does not run.
	var fromBody []bool
	startsGlued := false
	var cur []shellWord
	var word strings.Builder
	var pending []heredoc
	var cuts [][2]int
	inWord, dynamic, shebang := false, false, false
	plain := heredocs
	runes := []rune(line)
	endWord := func() {
		if inWord {
			cur = append(cur, shellWord{text: word.String(), dynamic: dynamic, shebang: shebang})
		}
		word.Reset()
		inWord, dynamic, shebang = false, false, false
	}
	endCmd := func(pipe bool) {
		endWord()
		if len(cur) > 0 {
			cmds = append(cmds, cur)
			piped = append(piped, pipe)
			glued = append(glued, startsGlued)
			fromBody = append(fromBody, false)
		}
		startsGlued = false
		cur = nil
	}
	// The bodies stay data only on a line the rules followed to its end and the allowlist knows. Once the line held what
	// the rules may read differently from the shell (a comment, a quote or expansion form, a bracket, a continuation:
	// plain is false), a later word may hide a command that runs what a body wrote ($[PATH=0], a backtick, a quote the
	// rules close early), so the bodies are read as commands.
	readsBodies := func() bool {
		return data && len(cuts) > 0 && (!plain || !heredocLineAllows(cmds, glued, fromBody))
	}
	fail := func() ([][]shellWord, string, bool) {
		endCmd(false)
		if readsBodies() {
			return splitShell(line, heredocs, false)
		}
		return cmds, cutRunes(runes, cuts), false
	}
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		switch {
		case r == '\\' && i+1 < len(runes):
			if runes[i+1] == '\n' {
				plain = false
			}
			i++
			word.WriteRune(runes[i])
			inWord = true
		case r == '\'':
			end := indexRune(runes, i+1, '\'')
			if end < 0 {
				return fail()
			}
			word.WriteString(string(runes[i+1 : end]))
			inWord, i = true, end
		case r == '"':
			end := i + 1
			for ; end < len(runes) && runes[end] != '"'; end++ {
				if runes[end] == '\\' {
					end++
				} else if runes[end] == '$' || runes[end] == '`' {
					dynamic = true
					if runes[end] == '`' || (end+1 < len(runes) && strings.ContainsRune("({[", runes[end+1])) {
						plain = false
					}
				}
			}
			if end >= len(runes) {
				return fail()
			}
			word.WriteString(string(runes[i+1 : end]))
			inWord, i = true, end
		case r == '$' || r == '`':
			if r == '`' || (i+1 < len(runes) && strings.ContainsRune(`'"({[`, runes[i+1])) {
				plain = false
			}
			dynamic = true
			word.WriteRune(r)
			inWord = true
		case r == '#' && !inWord:
			plain = false
			shebang = i+1 < len(runes) && runes[i+1] == '!'
			word.WriteRune(r)
			inWord = true
		case r == '<' && plain && i+2 < len(runes) && runes[i+1] == '<' && runes[i+2] == '<':
			word.WriteString("<<<")
			inWord, i = true, i+2
		case r == '<' && plain && i+1 < len(runes) && runes[i+1] == '<':
			op, j := "<<", i+2
			if j < len(runes) && runes[j] == '-' {
				op, j = "<<-", j+1
			}
			delim, quoted, end, open := readDelimiter(runes, j)
			if open {
				return fail()
			}
			if delim == "" || strings.ContainsAny(delim, "$`\n") {
				plain = false
				word.WriteRune(r)
				inWord = true
				continue
			}
			endWord()
			cur = append(cur, shellWord{text: op + delim})
			pending = append(pending, heredoc{delim: delim, tabs: op == "<<-", quoted: quoted, cmd: len(cmds)})
			i = end - 1
		case r == '\n':
			endCmd(false)
			if len(pending) == 0 {
				continue
			}
			if !plain {
				pending = nil
				continue
			}
			pos := i + 1
			for _, h := range pending {
				start := pos
				found := false
				for pos < len(runes) && !found {
					lineEnd := indexRune(runes, pos, '\n')
					if lineEnd < 0 {
						lineEnd = len(runes)
					}
					text := string(runes[pos:lineEnd])
					if h.tabs {
						text = strings.TrimLeft(text, "\t")
					}
					found = text == h.delim
					if found {
						if h.quoted && h.cmd < len(cmds) && !piped[h.cmd] && !glued[h.cmd] && data && feedsData(cmds[h.cmd]) {
							cuts = append(cuts, [2]int{start, min(lineEnd+1, len(runes))})
						} else {
							body, _, ok := splitShell(string(runes[start:pos]), false, false)
							if !ok {
								return fail()
							}
							cmds = append(cmds, body...)
							piped = append(piped, make([]bool, len(body))...)
							glued = append(glued, make([]bool, len(body))...)
							for range body {
								fromBody = append(fromBody, true)
							}
						}
					}
					pos = lineEnd + 1
				}
				if !found {
					return fail()
				}
			}
			pending = nil
			i = pos - 1
		case r == ';' || r == '&' || r == '|' || r == '(' || r == ')':
			if r == '(' || r == ')' {
				plain = false
			}
			pipe := r == '|' && !(i+1 < len(runes) && runes[i+1] == '|') && !(i > 0 && runes[i-1] == '|')
			redirect := i > 0 && ((r == '&' && (runes[i-1] == '<' || runes[i-1] == '>')) || (r == '|' && runes[i-1] == '>') ||
				(r == '|' && runes[i-1] == '&' && startsGlued && len(cur) == 0))
			endCmd(pipe)
			startsGlued = redirect
		case r == ' ' || r == '\t' || r == '\r':
			endWord()
		default:
			if strings.ContainsRune("{}[]", r) {
				plain = false
			}
			word.WriteRune(r)
			inWord = true
		}
	}
	endCmd(false)
	if len(pending) > 0 && plain {
		return fail()
	}
	if readsBodies() {
		return splitShell(line, heredocs, false)
	}
	return cmds, line, true
}

// readDelimiter reads a heredoc's delimiter from runes[i:], quotes removed, up to the next blank or operator. quoted:
// part of it was quoted or escaped; open: a quote is left open.
func readDelimiter(runes []rune, i int) (string, bool, int, bool) {
	for i < len(runes) && (runes[i] == ' ' || runes[i] == '\t') {
		i++
	}
	var b strings.Builder
	quoted := false
	for ; i < len(runes); i++ {
		r := runes[i]
		switch {
		case strings.ContainsRune(" \t\n;&|()<>", r):
			return b.String(), quoted, i, false
		case r == '\\' && i+1 < len(runes):
			quoted = true
			i++
			b.WriteRune(runes[i])
		case r == '\'':
			end := indexRune(runes, i+1, '\'')
			if end < 0 {
				return "", false, i, true
			}
			b.WriteString(string(runes[i+1 : end]))
			quoted, i = true, end
		case r == '"':
			quoted = true
			end := i + 1
			for ; end < len(runes) && runes[end] != '"'; end++ {
				if runes[end] == '\\' && end+1 < len(runes) && strings.ContainsRune("$`\"\\\n", runes[end+1]) {
					end++
				}
				b.WriteRune(runes[end])
			}
			if end >= len(runes) {
				return "", false, i, true
			}
			i = end
		default:
			b.WriteRune(r)
		}
	}
	return b.String(), quoted, i, false
}

// feedsData tells whether a command only copies its standard input (cat, tee): a quoted heredoc's body given to it is
// data, while one given to a shell, an interpreter or a remote command (ssh) is a program.
//
// It reads the command strictly (#2887 review): cat or tee as the first word (no wrapper, assignment or redirection
// before it), by name or in /bin and /usr/bin only, and no output to its own standard input.
func feedsData(words []shellWord) bool {
	if len(words) == 0 || words[0].dynamic {
		return false
	}
	name := words[0].text
	if strings.Contains(name, "/") && !heredocDataDirs[path.Dir(name)] {
		return false
	}
	if !heredocDataCommands[path.Base(name)] {
		return false
	}
	// cat >&0, cat >| x: the split ended the command at the redirection's & or |, so its target is not in words.
	if last := words[len(words)-1].text; strings.HasSuffix(last, ">") || strings.HasSuffix(last, "<") {
		return false
	}
	for _, w := range words[1:] {
		target := path.Clean(trimRedirect(w.text))
		for _, s := range heredocStdinTargets {
			if target == s || (strings.HasSuffix(s, "/") && strings.HasPrefix(target, s)) {
				return false
			}
		}
	}
	return true
}

// cutRunes returns runes without the ranges in cuts, which are in order and do not overlap.
func cutRunes(runes []rune, cuts [][2]int) string {
	var b strings.Builder
	from := 0
	for _, c := range cuts {
		b.WriteString(string(runes[from:c[0]]))
		from = c[1]
	}
	b.WriteString(string(runes[from:]))
	return b.String()
}

func indexRune(runes []rune, from int, r rune) int {
	for i := from; i < len(runes); i++ {
		if runes[i] == r {
			return i
		}
	}
	return -1
}

func commandDenyReason(line string, c PermissionCheck) string {
	return scriptDenyReason(line, c, c.Cwd, true, 0)
}

// scriptDenyReason reads one command line; depth counts the shells (sh -c, eval) it was found in. A command line
// given to a shell is one quoted word: it is read again by the same rules, as the shell would run it.
func scriptDenyReason(line string, c PermissionCheck, cwd string, cwdKnown bool, depth int) string {
	if depth > maxShellDepth {
		return reasonOpaque + reasonTooDeep
	}
	cmds, rest, ok := splitCommands(line)
	if !ok {
		// Unreadable: every word is checked, and any command the rules know in it is taken at its worst.
		var words []shellWord
		for _, f := range strings.Fields(rest) {
			words = append(words, shellWord{text: strings.Trim(f, `'"`), dynamic: strings.ContainsAny(f, "$`"),
				shebang: strings.HasPrefix(f, "#!")})
		}
		cmds = [][]shellWord{words}
		for i := 1; i < len(words); i++ {
			if !words[i].shebang && watchedCommand(path.Base(words[i].text)) {
				cmds = append(cmds, words[i:])
			}
		}
	}
	for _, words := range cmds {
		for _, w := range words {
			if p := credentialInWord(w.text, c.Home); p != "" {
				return reasonCredential + clipDetail(p)
			}
		}
		words = stripWrappers(words)
		if len(words) == 0 || words[0].shebang {
			continue
		}
		// Inside a shell's command line, a command whose name is an expansion ($CMD, $(…)) is anything at all.
		if depth > 0 && words[0].dynamic {
			return reasonOpaque + clipDetail(words[0].text)
		}
		name := path.Base(words[0].text)
		switch {
		case name == "cd":
			cwd, cwdKnown = changeDir(cwd, cwdKnown, words[1:], c.Home)
		case name == "security":
			return reasonKeychain
		case name == "rm":
			if target := removeTarget(words[1:], cwd, cwdKnown, c); target != "" {
				return reasonRemove + clipDetail(target)
			}
		case name == "git":
			if branch := forcePushTarget(words[1:], cwd, cwdKnown, c); branch != "" {
				return reasonForcePush + clipDetail(branch)
			}
		case inlineShells[name]:
			if script, ok := shellScript(words[1:]); ok {
				if reason := scriptDenyReason(script.text, c, cwd, cwdKnown, depth+1); reason != "" {
					return reason
				}
			} else if shellReadsStdin(words[1:]) {
				return reasonOpaque + name + reasonStdinDetail
			}
		case name == "source" || name == ".":
			if len(words) < 2 || isStdinOperand(words[1].text) {
				return reasonOpaque + name + reasonStdinDetail
			}
		case name == "eval":
			texts := make([]string, 0, len(words)-1)
			for _, w := range words[1:] {
				texts = append(texts, w.text)
			}
			if reason := scriptDenyReason(strings.Join(texts, " "), c, cwd, cwdKnown, depth+1); reason != "" {
				return reason
			}
		case name == "xargs":
			// xargs runs its command on words it reads at run time: the rules cannot see them.
			return reasonOpaque + "xargs"
		case name == "find":
			for _, w := range words[1:] {
				if findActions[w.text] {
					return reasonOpaque + "find " + w.text
				}
			}
		case isInterpreter(name):
			if opt := inlineProgramOption(name, words[1:]); opt != "" {
				return reasonOpaque + name + " " + opt
			}
			if interpreterReadsStdin(name, words[1:]) {
				return reasonOpaque + name + reasonStdinDetail
			}
		}
	}
	return ""
}

// watchedCommand: the commands an unreadable line is searched for.
func watchedCommand(name string) bool {
	switch name {
	case "rm", "git", "security", "eval", "xargs", "find", "source":
		return true
	}
	return inlineShells[name] || isInterpreter(name)
}

// shellScript returns the command line of `sh -c '…'` (also -ec, -lc…), ok false when the shell runs a script file
// or reads its standard input.
func shellScript(args []shellWord) (shellWord, bool) {
	inline := false
	for i := 0; i < len(args); i++ {
		a := args[i].text
		if a == "--" {
			continue
		}
		if shellValueOptions[a] {
			i++
			continue
		}
		// fish's long form: --command='…' or --command '…'.
		if strings.HasPrefix(a, "--command=") {
			return shellWord{text: strings.TrimPrefix(a, "--command="), dynamic: args[i].dynamic}, true
		}
		if a == "--command" {
			inline = true
			continue
		}
		if strings.HasPrefix(a, "--") {
			continue
		}
		if (strings.HasPrefix(a, "-") || strings.HasPrefix(a, "+")) && len(a) > 1 {
			inline = inline || strings.ContainsRune(a[1:], 'c')
			continue
		}
		if inline {
			return args[i], true
		}
		return shellWord{}, false
	}
	return shellWord{}, false
}

const reasonStdinDetail = " reads its program from standard input"

// The interpreters' options that take the next word as their value; -m runs a module, not standard input.
var interpreterValueOptions = map[string]bool{"-W": true, "-X": true, "-r": true, "--require": true, "--import": true,
	"--loader": true, "-C": true, "--conditions": true, "-I": true}

// Options that print and exit: `python3 --version` reads no program.
var printOnlyOptions = map[string]bool{"--version": true, "-V": true, "-v": true, "--help": true, "-h": true}

// isStdinOperand: the operand names standard input (-, /dev/stdin, a redirection, a process substitution <(…),
// which splitCommands leaves as a bare "<").
func isStdinOperand(op string) bool {
	return op == "-" || strings.HasPrefix(op, "<") || op == "/dev/stdin" || strings.HasPrefix(op, "/dev/fd/") ||
		strings.HasPrefix(op, "/proc/self/fd/")
}

// shellReadsStdin tells whether a shell without -c takes its commands from standard input: piped (… | sh), sh -s,
// bash -, bash <(curl …). A script file (bash x.sh) is not read here.
func shellReadsStdin(args []shellWord) bool {
	for i := 0; i < len(args); i++ {
		a := args[i].text
		switch {
		case a == "--":
		case printOnlyOptions[a]:
			return false
		case shellValueOptions[a]:
			i++
		case strings.HasPrefix(a, "--"):
		case (strings.HasPrefix(a, "-") || strings.HasPrefix(a, "+")) && len(a) > 1:
			if strings.ContainsRune(a[1:], 's') {
				return true
			}
		default:
			return isStdinOperand(a)
		}
	}
	return true
}

// interpreterReadsStdin tells whether an interpreter without an inline program takes it from standard input
// (… | python3, node -, perl < x).
func interpreterReadsStdin(name string, args []shellWord) bool {
	for i := 0; i < len(args); i++ {
		a := args[i].text
		switch {
		case a == "--":
		case printOnlyOptions[a]:
			return false
		case a == "-m" && strings.HasPrefix(name, "python"):
			return false
		case interpreterValueOptions[a]:
			i++
		case strings.HasPrefix(a, "-") && len(a) > 1:
		default:
			return isStdinOperand(a)
		}
	}
	return true
}

func isInterpreter(name string) bool {
	return inlineInterpreters[name] || strings.HasPrefix(name, "python")
}

// inlineProgramOption returns the option that gives an interpreter its program on the command line (python -c,
// node -e / -p, perl -e / -E, ruby -e), "" when it runs a file.
func inlineProgramOption(name string, args []shellWord) string {
	letters := "eEp"
	if strings.HasPrefix(name, "python") {
		letters = "c"
	}
	for _, a := range args {
		t := a.text
		switch {
		case t == "--":
			return ""
		case t == "--eval" || t == "--print" || strings.HasPrefix(t, "--eval=") || strings.HasPrefix(t, "--print="):
			return t
		case strings.HasPrefix(t, "--"):
		case strings.HasPrefix(t, "-") && len(t) > 1:
			if strings.ContainsAny(t[1:], letters) {
				return t
			}
		default:
			return ""
		}
	}
	return ""
}

// credentialInWord returns the credential path a word names, "". A word with spaces is a quoted string (a message,
// a script): each token in it that looks like a path is checked, so `ssh host 'cat ~/.ssh/id_rsa'` asks while
// `git commit -m 'fix .env loading'` does not.
func credentialInWord(word string, home string) string {
	if !strings.ContainsAny(word, " \t\n") {
		if isCredentialPath(trimRedirect(word), home) {
			return word
		}
		return ""
	}
	for _, token := range strings.Fields(word) {
		token = strings.Trim(token, `'"();|&`)
		if !strings.Contains(token, "/") && !strings.HasPrefix(token, "~") {
			continue
		}
		if isCredentialPath(trimRedirect(token), home) {
			return token
		}
	}
	return ""
}

// trimRedirect drops a redirection (<, 2>, &>), the @ of curl's -d @file and an option's name (--file=…).
func trimRedirect(word string) string {
	if eq := strings.LastIndexByte(word, '='); eq >= 0 && strings.HasPrefix(word, "-") {
		word = word[eq+1:]
	}
	return strings.TrimLeft(word, "<>&@0123456789")
}

// stripWrappers drops leading assignments (FOO=bar) and the programs that run the next word (sudo, env…), with their
// options.
func stripWrappers(words []shellWord) []shellWord {
	for len(words) > 0 {
		w := words[0].text
		if eq := strings.IndexByte(w, '='); eq > 0 && !strings.ContainsAny(w[:eq], "/-") {
			words = words[1:]
			continue
		}
		name := path.Base(w)
		if !commandWrappers[name] {
			return words
		}
		words = words[1:]
		for len(words) > 0 && strings.HasPrefix(words[0].text, "-") {
			opt := words[0].text
			words = words[1:]
			if wrapperValueOptions[name][opt] && len(words) > 0 {
				words = words[1:]
			}
		}
		if wrapperLeadingOperand[name] && len(words) > 0 {
			words = words[1:]
		}
	}
	return words
}

func changeDir(cwd string, known bool, args []shellWord, home string) (string, bool) {
	if len(args) == 0 {
		return home, home != ""
	}
	arg := args[0]
	if arg.dynamic || arg.text == "-" {
		return "", false
	}
	dir := expandHome(arg.text, home)
	if filepath.IsAbs(dir) {
		return filepath.Clean(dir), true
	}
	if !known || cwd == "" {
		return "", false
	}
	return filepath.Join(cwd, dir), true
}

func expandHome(p string, home string) string {
	if home == "" {
		return p
	}
	if p == "~" {
		return home
	}
	if strings.HasPrefix(p, "~/") {
		return filepath.Join(home, p[2:])
	}
	return p
}

// within tells whether p is dir or inside it.
func within(p string, dir string) bool {
	if dir == "" {
		return false
	}
	rel, err := filepath.Rel(dir, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, "../")
}

// removeTarget returns the first operand of a recursive or forced rm that lies outside the session's folder and the
// temporary folders, "" when there is none.
func removeTarget(args []shellWord, cwd string, cwdKnown bool, c PermissionCheck) string {
	forced := false
	var operands []shellWord
	options := true
	for _, a := range args {
		if options && a.text == "--" {
			options = false
			continue
		}
		if options && strings.HasPrefix(a.text, "--") {
			forced = forced || a.text == "--recursive" || a.text == "--force"
			continue
		}
		if options && strings.HasPrefix(a.text, "-") && len(a.text) > 1 {
			forced = forced || strings.ContainsAny(a.text[1:], "rRf")
			continue
		}
		operands = append(operands, a)
	}
	if !forced {
		return ""
	}
	// Operands resolve against the current folder (after a cd); they must stay in the session's own folder.
	curDir := ""
	if cwdKnown && cwd != "" && filepath.IsAbs(cwd) {
		curDir = filepath.Clean(cwd)
	}
	sessionDir := ""
	if c.Cwd != "" && filepath.IsAbs(c.Cwd) {
		sessionDir = filepath.Clean(c.Cwd)
	}
	// A session started in the home folder or at the root has no folder of its own to clean.
	if sessionDir == "/" || (c.Home != "" && sessionDir == filepath.Clean(c.Home)) {
		sessionDir = ""
	}
	for _, op := range operands {
		if op.dynamic || strings.HasPrefix(op.text, "~") {
			return op.text
		}
		p := op.text
		if !filepath.IsAbs(p) {
			if curDir == "" {
				return op.text
			}
			p = filepath.Join(curDir, p)
		}
		p = filepath.Clean(p)
		if inTempDir(p, c.TempDirs) {
			continue
		}
		if sessionDir != "" && within(p, sessionDir) && p != sessionDir {
			continue
		}
		return op.text
	}
	return ""
}

func inTempDir(p string, temps []string) bool {
	for _, t := range temps {
		if t != "" && within(p, filepath.Clean(t)) && p != filepath.Clean(t) {
			return true
		}
	}
	return false
}

// forcePushTarget returns the main branch a forced or deleting git push would change, "" when it changes none.
func forcePushTarget(args []shellWord, cwd string, cwdKnown bool, c PermissionCheck) string {
	dir, dirKnown := cwd, cwdKnown
	i := 0
	for ; i < len(args); i++ {
		a := args[i].text
		if a == "-C" && i+1 < len(args) {
			dir, dirKnown = changeDir(dir, dirKnown, args[i+1:i+2], c.Home)
			i++
			continue
		}
		if gitValueOptions[a] {
			i++
			continue
		}
		if !strings.HasPrefix(a, "-") {
			break
		}
	}
	if i >= len(args) || args[i].text != "push" {
		return ""
	}
	forced, all := false, false
	var positional []shellWord
	for _, a := range args[i+1:] {
		t := a.text
		switch {
		case t == "--force" || t == "--delete" || t == "--mirror" || t == "--force-if-includes" || strings.HasPrefix(t, "--force-with-lease"):
			forced = true
			all = all || t == "--mirror"
		case t == "--all" || t == "--branches":
			all = true
		case strings.HasPrefix(t, "--"):
		case strings.HasPrefix(t, "-") && len(t) > 1:
			forced = forced || strings.ContainsAny(t[1:], "fd")
		default:
			positional = append(positional, a)
		}
	}
	var refspecs []shellWord
	if len(positional) > 1 {
		refspecs = positional[1:]
	}
	for _, r := range refspecs {
		if strings.HasPrefix(r.text, "+") || strings.HasPrefix(r.text, ":") {
			forced = true
		}
	}
	if !forced {
		return ""
	}
	if all {
		return "every branch"
	}
	current := func() string {
		if !dirKnown || c.Branch == nil {
			return ""
		}
		return c.Branch(dir)
	}
	if len(refspecs) == 0 {
		branch := current()
		if branch == "" {
			return "the current branch (unknown)"
		}
		if mainBranches[branch] {
			return branch
		}
		return ""
	}
	for _, r := range refspecs {
		if r.dynamic {
			return r.text
		}
		dst := strings.TrimPrefix(r.text, "+")
		if colon := strings.LastIndexByte(dst, ':'); colon >= 0 {
			dst = dst[colon+1:]
		}
		dst = strings.TrimPrefix(dst, "refs/heads/")
		if dst == "HEAD" || dst == "@" {
			dst = current()
			if dst == "" {
				return "HEAD (unknown branch)"
			}
		}
		if mainBranches[dst] {
			return dst
		}
	}
	return ""
}

var credentialNames = map[string]bool{
	".netrc": true, ".git-credentials": true, ".npmrc": true, ".pypirc": true,
	"id_rsa": true, "id_ed25519": true, "id_ecdsa": true, "id_dsa": true,
}

var credentialExts = []string{".pem", ".p12", ".pfx", ".key"}

var credentialSuffixes = []string{"/.aws/credentials", "/.docker/config.json", "/.kube/config", "/.config/gh/hosts.yml"}

var credentialDirs = []string{"/.ssh", "/.gnupg", "/.password-store", "/library/keychains"}

var envExampleSuffixes = []string{".example", ".sample", ".template", ".dist"}

// isCredentialPath tells whether a path names a credential file or folder (DS-SHELL-111).
func isCredentialPath(p string, home string) bool {
	if p == "" {
		return false
	}
	p = strings.ToLower("/" + strings.TrimPrefix(expandHome(p, home), "/"))
	p = strings.TrimSuffix(p, "/")
	base := path.Base(p)
	if credentialNames[base] {
		return true
	}
	for _, ext := range credentialExts {
		if len(base) > len(ext) && strings.HasSuffix(base, ext) {
			return true
		}
	}
	for _, s := range credentialSuffixes {
		if strings.HasSuffix(p, s) {
			return true
		}
	}
	for _, d := range credentialDirs {
		if strings.HasSuffix(p, d) || strings.Contains(p, d+"/") {
			return true
		}
	}
	if base == ".env" || strings.HasPrefix(base, ".env.") {
		for _, s := range envExampleSuffixes {
			if strings.HasSuffix(base, s) {
				return false
			}
		}
		return true
	}
	return false
}
