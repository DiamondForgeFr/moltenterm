// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Every tool that runs a command goes through the same deny list (#3217), whatever its name: Claude Code's Bash, Monitor and
// PowerShell, Codex's shell, an MCP server's. A tool that is not one of the known shells and whose name says that it runs
// things then asks whatever the list says: nothing tells in which shell, folder or computer it runs them.

const reasonUnknownTool = "may run a command with a tool MoltenTerm does not know: "

// How deep a tool's arguments are read; past it, the request asks.
const maxInputDepth = 8

// The shells of the agents MoltenTerm answers for, in small letters. Claude Code's background commands are the same tools
// with an option; its hooks say Monitor and PowerShell by their own names. Codex says Bash for every shell of its own, and
// said the others before.
var shellTools = setOf("bash", "powershell", "pwsh", "monitor", "shell", "local_shell", "exec_command", "unified_exec")

// The tools named after a shell that run nothing: they read or stop a command that runs already.
var shellHelpers = setOf("bashoutput", "killshell", "killbash")

// The names of an argument that is a command, or the text of a program.
func commandKey(name string) bool {
	return strings.Contains(name, "command") || strings.HasSuffix(name, "cmd") || name == "argv"
}

var programKeys = setOf("script", "shellscript", "code", "program", "executable")

// runnable tells a command line from a word that is one of a tool's own choices (update_content).
func runnable(line string) bool {
	return strings.ContainsAny(strings.TrimSpace(line), " \t\n/")
}

// The words of a tool's name that say it runs things.
var runningWords = setOf("shell", "bash", "zsh", "sh", "terminal", "powershell", "pwsh", "cmd", "command", "exec", "execute",
	"run", "eval", "evaluate", "repl", "workflow")

// toolTexts are the texts a tool's input holds: its command lines, and the programs it is given. whole is false when a
// command of a known shell cannot be read.
func toolTexts(c PermissionCheck) (lines []string, programs []string, whole bool) {
	known := shellTools[strings.ToLower(c.Tool)]
	whole = true
	var read func(name string, value any, depth int)
	read = func(name string, value any, depth int) {
		isCommand := commandKey(name)
		if depth > maxInputDepth {
			whole = false
			return
		}
		switch v := value.(type) {
		case nil:
		case string:
			switch {
			case strings.TrimSpace(v) == "":
			case isCommand:
				lines = append(lines, v)
			case programKeys[name] && !known:
				programs = append(programs, v)
			}
		case []any:
			words, allText := textsOf(v)
			if isCommand && allText {
				lines = append(lines, joinArgv(words))
			}
			if programKeys[name] && !known && len(words) > 1 {
				// The lines of one program, or the words of a command. Each text is read by itself too.
				programs = append(programs, strings.Join(words, "\n"), joinArgv(words))
			}
			for _, item := range v {
				if text, isText := item.(string); isText {
					if programKeys[name] {
						read(name, text, depth+1)
					}
					// A list of commands, or one command's words: nothing tells which for a tool nobody here knows.
					if isCommand && !known && strings.ContainsAny(text, " \t\n") {
						lines = append(lines, text)
					}
					continue
				}
				whole = whole && !(known && isCommand)
				if !known {
					read(name, item, depth+1)
				}
			}
		case map[string]any:
			whole = whole && !(known && isCommand)
			if !known || name == "" {
				// In one order, so that a request read again says the same.
				for _, key := range slices.Sorted(maps.Keys(v)) {
					read(sandboxOptionName(key), v[key], depth+1)
				}
			}
		default:
			whole = whole && !(known && isCommand)
		}
	}
	read("", c.Input, 0)
	// Monitor may watch a WebSocket in place of a command.
	return lines, programs, whole && (!known || len(lines) > 0 || c.Input["ws"] != nil)
}

// textsOf are the texts of a list, and whether it holds nothing else.
func textsOf(items []any) ([]string, bool) {
	texts := make([]string, 0, len(items))
	for _, item := range items {
		if text, isText := item.(string); isText {
			texts = append(texts, text)
		}
	}
	return texts, len(texts) > 0 && len(texts) == len(items)
}

// joinArgv writes a command given as a list of words as the line a shell reads the same.
func joinArgv(words []string) string {
	quoted := make([]string, 0, len(words))
	for _, w := range words {
		quoted = append(quoted, "'"+strings.ReplaceAll(w, "'", `'\''`)+"'")
	}
	return strings.Join(quoted, " ")
}

// toolDirs are the folders a tool may run its command in: the session's, which a tool may use whatever its input says, and each
// one it names.
func toolDirs(c PermissionCheck) []string {
	var dirs []string
	for name, value := range c.Input {
		if key := sandboxOptionName(name); key != "workdir" && key != "cwd" && key != "workingdirectory" {
			continue
		}
		if dir, _ := value.(string); dir != "" {
			if dir = expandHome(dir, c.Home); !filepath.IsAbs(dir) {
				dir = filepath.Join(c.Cwd, dir)
			}
			dirs = append(dirs, dir)
		}
	}
	slices.Sort(dirs)
	return slices.Compact(append([]string{c.Cwd}, dirs...))
}

// toolCommandReason is the deny list for the commands of any tool.
func toolCommandReason(c PermissionCheck) string {
	lines, programs, whole := toolTexts(c)
	dirs := toolDirs(c)
	if c.Tool == codexStdinTool {
		if typed, _ := c.Input["chars"].(string); typed != "" {
			lines = append(lines, typed)
		}
	}
	for _, line := range lines {
		reason := ""
		if isPowerShell(c) {
			reason = powerShellReason(line, dirs, c)
		} else {
			reason = commandDenyReason(line, dirs, c)
		}
		if c.stops(reason) {
			return reason
		}
	}
	// A program of another language, or a text that is none: only what the list names in it counts, never a command it cannot
	// follow. What it did not read counts.
	counts := func(reason string) bool {
		return reason == reasonOpaque+reasonTooMuch || reason == reasonOpaque+reasonTooDeep ||
			!strings.HasPrefix(reason, reasonOpaque) && reason != reasonKeychain
	}
	for _, program := range programs {
		c.scan.program(program, dirs)
		reason := c.readApart(counts, func(part PermissionCheck) string {
			// Its words are no command line: only the program's own scan reads them for the protections.
			part.scan = nil
			return scriptDenyReason(program, part, workDirs{dirs: dirs, known: true}, 0)
		})
		if reason != "" {
			return reason
		}
	}
	if shellTools[strings.ToLower(c.Tool)] && !whole && c.stops(reasonOpaque+c.Tool) {
		return reasonOpaque + c.Tool
	}
	return ""
}

// unknownToolReason is why a tool that runs things asks though the deny list found nothing: it is none of the shells
// MoltenTerm knows, or it types in a program that runs already, which the rules do not see.
func unknownToolReason(c PermissionCheck) string {
	lower := strings.ToLower(c.Tool)
	if shellTools[lower] || shellHelpers[lower] || fileTools[c.Tool] || questionTools[c.Tool] || c.Tool == codexPatchTool {
		return ""
	}
	if c.Tool == codexStdinTool {
		if typed, isText := c.Input["chars"].(string); c.Input["chars"] == nil || isText && plainAnswer(typed) {
			return ""
		}
		return reasonUnknownTool + c.Tool
	}
	if lines, _, whole := toolTexts(c); !whole || runsThings(c.Tool) || slices.ContainsFunc(lines, runnable) {
		return reasonUnknownTool + clipDetail(c.Tool)
	}
	return ""
}

// plainAnswer: a key, a number or a yes typed to a program's own question, never a line of its own.
func plainAnswer(typed string) bool {
	text := strings.ToLower(strings.TrimFunc(typed, func(r rune) bool { return r <= ' ' || r == 0x7f }))
	return slices.Contains([]string{"", "y", "n", "yes", "no", "q"}, text) || strings.Trim(text, "0123456789") == ""
}

// runsThings reads a tool's name, then its server's: the first word that says what it does decides (get_run_output reads,
// execute_code runs), unless it does two things (read_and_run).
func runsThings(tool string) bool {
	server, own, isMcp := strings.Cut(strings.TrimPrefix(tool, "mcp__"), "__")
	if !isMcp {
		server, own = "", tool
	}
	for _, name := range []string{own, server} {
		words := nameWords(name)
		if slices.Contains(words, "notifier") || slices.Contains(words, "notification") {
			return false
		}
		for _, w := range words {
			if runningWords[w] {
				return true
			}
			if readingVerbs[w] && !slices.Contains(words, "and") {
				return false
			}
		}
	}
	return false
}

// The words that open the name of a tool that reads, and those that say it does more.
var readingVerbs = setOf("read", "get", "list", "search", "find", "view", "show", "stat", "describe", "query", "fetch", "grep",
	"glob", "directory", "tree", "lsp")
var writingVerbs = setOf("write", "edit", "create", "update", "delete", "remove", "move", "rename", "set", "put", "patch",
	"save", "append", "replace", "copy", "insert", "run", "exec", "execute", "add", "apply", "and", "or")

// onlyReads reads a tool's name: an MCP server's own word, and no less sure than what the tool does.
func onlyReads(tool string) bool {
	words := nameWords(tool[strings.LastIndex(tool, "__")+1:])
	return len(words) > 0 && readingVerbs[words[0]] && !slices.ContainsFunc(words, func(w string) bool { return writingVerbs[w] })
}

var wordBreak = regexp.MustCompile(`([\p{Ll}\d])(\p{Lu})|[^\p{L}\d]+`)

// nameWords cuts a tool's name into its words, in small letters (run_shell-command, RunShellCommand).
func nameWords(name string) []string {
	return strings.Fields(strings.ToLower(wordBreak.ReplaceAllString(name, "$1 $2")))
}

// isPowerShell: a tool named so, or one that is told which shell to use. Bash is Bash, whatever else its input says.
func isPowerShell(c PermissionCheck) bool {
	names := []string{c.Tool}
	if shell, _ := c.Input["shell"].(string); !strings.EqualFold(c.Tool, "bash") {
		names = append(names, shell)
	}
	return slices.ContainsFunc(names, func(name string) bool {
		name = strings.ToLower(name)
		return strings.Contains(name, "powershell") || strings.Contains(name, "pwsh")
	})
}

// PowerShell's own ways to remove, to run a text as a program, and to read without writing. In small letters.
var psRemovers = setOf("remove-item", "ri", "rm", "rmdir", "rd", "del", "erase")

var psRunners = setOf("invoke-expression", "iex", "invoke-command", "icm", "start-process", "saps", "start", "start-job", "sajb",
	"add-type", "invoke-item", "ii", "cmd", "cmd.exe")

var psReaders = setOf("get-content", "gc", "cat", "type", "get-childitem", "gci", "ls", "dir", "get-item", "gi", "test-path",
	"select-string", "sls", "write-output", "write-host", "echo", "get-filehash", "resolve-path", "set-location", "cd",
	"grep", "rg", "jq", "where-object", "foreach-object", "select-object", "convertfrom-json", "measure-object")

var psMovers = setOf("set-location", "sl", "cd", "chdir", "push-location", "pushd")

// A call of a variable or a block, a .NET method, or the option that hides a program in base64.
var psOpaque = regexp.MustCompile(`(?i)(^|[;|({\n=]|&)\s*[&.]\s*[$({"']|\[[\w.]+\]::|\s-e(nc?|ncodedcommand)?\s`)

// powerShellReason is the deny list for a PowerShell line: the common rules, which read the programs both shells start, then
// the cmdlets only PowerShell has. It is not a reader of the language: what it does not follow and could run anything asks.
func powerShellReason(line string, dirs []string, c PermissionCheck) string {
	// A backtick escapes the next letter (Remove-`Item); nothing else here needs it. A backslash is its slash.
	line = strings.ReplaceAll(strings.ReplaceAll(line, "`", ""), "\\", "/")
	// $x = Get-Date: a variable set, which the common rules read as a command nobody can name.
	counts := func(reason string) bool { return !strings.HasPrefix(reason, reasonOpaque+"$") }
	if reason := c.readApart(counts, func(part PermissionCheck) string { return commandDenyReason(line, dirs, part) }); reason != "" {
		return reason
	}
	if psOpaque.MatchString(line) && c.stops(reasonOpaque+"PowerShell") {
		return reasonOpaque + "PowerShell"
	}
	entered := ""
	for _, statement := range strings.FieldsFunc(line, func(r rune) bool { return strings.ContainsRune(";|&\n\r(){}", r) }) {
		words := strings.FieldsFunc(statement, func(r rune) bool { return strings.ContainsRune(" \t,\"'=", r) })
		if len(words) > 1 && strings.HasPrefix(words[0], "$") {
			words = words[1:]
		}
		if len(words) == 0 {
			continue
		}
		verb := strings.ToLower(words[0])
		if psRunners[verb] && c.stops(reasonOpaque+words[0]) {
			return reasonOpaque + words[0]
		}
		if psRemovers[verb] {
			for _, dir := range dirs {
				if target := psRemoveTarget(words[1:], dir, c); target != "" && c.stops(reasonRemove+clipDetail(target)) {
					return reasonRemove + clipDetail(target)
				}
			}
		}
		if c.scan == nil {
			continue
		}
		if psMovers[verb] {
			for _, w := range words[1:] {
				if c.scan.touches(w, append(dirs, c.Cwd), true) {
					entered = w
				}
			}
		} else if entered != "" && !psReaders[verb] {
			// What it writes from inside an agent's folder is not named by its path any more.
			c.scan.note(entered)
		}
	}
	return ""
}

// psRemoveTarget is removeTarget for Remove-Item: what a recursive or forced one removes outside the session's folder.
func psRemoveTarget(args []string, dir string, c PermissionCheck) string {
	forced := false
	var targets []string
	for _, a := range args {
		lower := strings.ToLower(a)
		switch {
		case strings.HasPrefix(lower, "-r") || strings.HasPrefix(lower, "-fo"):
			forced = true
		case strings.HasPrefix(a, "-"):
		default:
			targets = append(targets, a)
		}
	}
	if !forced {
		return ""
	}
	if len(targets) == 0 {
		return "PowerShell"
	}
	for _, t := range targets {
		p := t
		if drive := strings.IndexByte(p, ':'); drive == 1 && !filepath.IsAbs(p) {
			return t
		}
		if !filepath.IsAbs(p) && !strings.HasPrefix(p, "~") {
			p = dir + "/" + p
		}
		if strings.ContainsAny(t, "$%*?[") || deletesOutsideSession(p, c) {
			return t
		}
	}
	return ""
}
