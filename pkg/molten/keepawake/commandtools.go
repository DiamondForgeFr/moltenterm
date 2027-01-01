// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Every tool that runs a command goes through the same deny list (#3217), whatever its name: Claude Code's Bash, Monitor and
// PowerShell, Codex's shell, an MCP server's. A tool that carries a command and is not one of the known shells is judged by
// the list too, and then asks whatever the list says: nothing tells in which shell, folder or computer it runs the command.

const reasonUnknownTool = "runs a command with a tool MoltenTerm does not know: "

// How deep a tool's arguments are read; past it, the request asks.
const maxInputDepth = 8

// The shells of the agents MoltenTerm answers for, in small letters. Claude Code's background commands are the same tools
// with an option; its hooks say Monitor and PowerShell by their own names. Codex says Bash for every shell of its own, and
// said the others before.
var shellTools = setOf("bash", "powershell", "pwsh", "monitor", "shell", "local_shell", "exec_command", "unified_exec")

// The tools named after a shell that run nothing: they read or stop a command that runs already.
var shellHelpers = setOf("bashoutput", "killshell", "killbash", codexStdinTool)

// The names of an argument that is a command, or the text of a program.
func commandKey(name string) bool {
	return strings.Contains(name, "command") || strings.HasSuffix(name, "cmd") || name == "argv"
}

var programKeys = setOf("script", "shellscript", "code", "program", "executable")

// The words of a tool's name that say it runs commands.
var shellNameWords = setOf("shell", "bash", "zsh", "sh", "terminal", "powershell", "pwsh", "cmd", "exec", "command")

// toolCommands are the command lines a tool's input holds. whole is false when one of them cannot be read.
func toolCommands(c PermissionCheck) (lines []string, whole bool) {
	known := shellTools[strings.ToLower(c.Tool)]
	whole = true
	var read func(value any, isCommand bool, depth int)
	read = func(value any, isCommand bool, depth int) {
		if depth > maxInputDepth {
			whole = false
			return
		}
		switch v := value.(type) {
		case nil:
		case string:
			if isCommand && strings.TrimSpace(v) != "" {
				lines = append(lines, v)
			}
		case []any:
			words, allText := textsOf(v)
			if isCommand && allText {
				lines = append(lines, joinArgv(words))
			}
			for _, item := range v {
				if text, isText := item.(string); isText {
					// A list of commands, or one command's words: nothing tells which for a tool nobody here knows.
					if isCommand && !known && strings.ContainsAny(text, " \t\n") {
						lines = append(lines, text)
					}
					continue
				}
				whole = whole && !(known && isCommand)
				read(item, isCommand, depth+1)
			}
		case map[string]any:
			for name, item := range v {
				read(item, commandKey(sandboxOptionName(name)), depth+1)
			}
		default:
			whole = whole && !(known && isCommand)
		}
	}
	if !known {
		read(c.Input, false, 0)
		return lines, whole
	}
	for name, value := range c.Input {
		if commandKey(sandboxOptionName(name)) {
			read(value, true, 1)
		}
	}
	// Monitor may watch a WebSocket in place of a command.
	return lines, whole && (len(lines) > 0 || c.Input["ws"] != nil)
}

func textsOf(items []any) ([]string, bool) {
	texts := make([]string, 0, len(items))
	for _, item := range items {
		text, isText := item.(string)
		if !isText {
			return nil, false
		}
		texts = append(texts, text)
	}
	return texts, len(texts) > 0
}

// joinArgv writes a command given as a list of words as the line a shell reads the same.
func joinArgv(words []string) string {
	quoted := make([]string, 0, len(words))
	for _, w := range words {
		quoted = append(quoted, "'"+strings.ReplaceAll(w, "'", `'\''`)+"'")
	}
	return strings.Join(quoted, " ")
}

// toolCommandReason is the deny list for the commands of any tool.
func toolCommandReason(c PermissionCheck) string {
	lines, whole := toolCommands(c)
	dir := c.Cwd
	for name, value := range c.Input {
		if key := sandboxOptionName(name); key == "workdir" || key == "cwd" || key == "workingdirectory" {
			if p, _ := value.(string); p != "" {
				dir = expandHome(p, c.Home)
				if !filepath.IsAbs(dir) {
					dir = filepath.Join(c.Cwd, dir)
				}
			}
		}
	}
	if c.Tool == codexStdinTool {
		if typed, _ := c.Input["chars"].(string); typed != "" {
			lines = append(lines, typed)
		}
	}
	for _, line := range lines {
		reason := ""
		if isPowerShell(c) {
			reason = powerShellReason(line, dir, c)
		} else {
			reason = commandDenyReason(line, dir, c)
		}
		if reason != "" {
			return reason
		}
	}
	if shellTools[strings.ToLower(c.Tool)] && !whole {
		return reasonOpaque + c.Tool
	}
	return ""
}

// unknownToolReason is why a tool that runs a command asks though the deny list found nothing: it is none of the shells
// MoltenTerm knows, or it types in a program that runs already, which the rules do not see.
func unknownToolReason(c PermissionCheck) string {
	lower := strings.ToLower(c.Tool)
	if shellTools[lower] || fileTools[c.Tool] || questionTools[c.Tool] || c.Tool == codexPatchTool {
		return ""
	}
	if c.Tool == codexStdinTool {
		if typed, isText := c.Input["chars"].(string); c.Input["chars"] == nil || isText && plainAnswer(typed) {
			return ""
		}
		return reasonUnknownTool + c.Tool
	}
	if shellHelpers[lower] {
		return ""
	}
	lines, whole := toolCommands(c)
	if len(lines) > 0 || !whole || holdsProgram(c.Input, 0) || namesShell(c.Tool) {
		return reasonUnknownTool + clipDetail(c.Tool)
	}
	return ""
}

// plainAnswer: a key, a number or a yes typed to a program's own question, never a line of its own.
func plainAnswer(typed string) bool {
	text := strings.ToLower(strings.TrimFunc(typed, func(r rune) bool { return r <= ' ' || r == 0x7f }))
	return slices.Contains([]string{"", "y", "n", "yes", "no", "q"}, text) || strings.Trim(text, "0123456789") == ""
}

func holdsProgram(value any, depth int) bool {
	if depth > maxInputDepth {
		return true
	}
	switch v := value.(type) {
	case map[string]any:
		for name, item := range v {
			if programKeys[sandboxOptionName(name)] && item != nil && item != "" {
				return true
			}
			if holdsProgram(item, depth+1) {
				return true
			}
		}
	case []any:
		for _, item := range v {
			if holdsProgram(item, depth+1) {
				return true
			}
		}
	}
	return false
}

func namesShell(tool string) bool {
	if onlyReads(tool) {
		return false
	}
	return slices.ContainsFunc(nameWords(tool), func(w string) bool { return shellNameWords[w] })
}

func isPowerShell(c PermissionCheck) bool {
	shell, _ := c.Input["shell"].(string)
	for _, name := range []string{c.Tool, shell} {
		if name = strings.ToLower(name); strings.Contains(name, "powershell") || strings.Contains(name, "pwsh") {
			return true
		}
	}
	return false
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
func powerShellReason(line string, dir string, c PermissionCheck) string {
	// A backtick escapes the next letter (Remove-`Item); nothing else here needs it.
	line = strings.ReplaceAll(line, "`", "")
	reason := commandDenyReason(line, dir, c)
	// $x = Get-Date: a variable set, which the common rules read as a command nobody can name.
	if reason != "" && !strings.HasPrefix(reason, reasonOpaque+"$") {
		return reason
	}
	if psOpaque.MatchString(line) {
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
		if psRunners[verb] {
			return reasonOpaque + words[0]
		}
		if psRemovers[verb] {
			if target := psRemoveTarget(words[1:], dir, c); target != "" {
				return reasonRemove + clipDetail(target)
			}
		}
		if psMovers[verb] && c.scan != nil {
			for _, w := range words[1:] {
				if c.scan.touches(w, []string{dir, c.Cwd}, true) {
					entered = w
				}
			}
			continue
		}
		reads := psReaders[verb] || verb == "git" && len(words) > 1 && gitReaders[words[1]]
		if reads && !strings.Contains(statement, ">") {
			continue
		}
		// What it writes from inside an agent's folder is not named by its path any more.
		if entered != "" {
			c.scan.note(entered)
		}
		for _, w := range words[1:] {
			if c.scan != nil && c.scan.touches(strings.TrimLeft(w, ">*0123456789"), []string{dir, c.Cwd}, true) {
				c.scan.note(w)
			}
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
		p := strings.ReplaceAll(t, "\\", "/")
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
