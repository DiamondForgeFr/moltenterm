// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"os"
	"path"
	"path/filepath"
	"strings"
)

// #2888, round 2: the programs that run a command line of their own (git rebase -x, ssh -o ProxyCommand, sqlite3's
// .shell, vim -c, sed's e), the wrappers whose options the rules know one by one (script, flock, watch, uv run, npx),
// and the links that take a path out of the session's folder.

// The programs whose arguments carry commands of their own (vim -c, lldb -o): their names, in lower case.
var vimFamily = map[string]bool{"vim": true, "vi": true, "nvim": true, "view": true, "vimdiff": true, "gvim": true,
	"mvim": true, "rvim": true, "rview": true, "evim": true, "nvi": true}

// vim's options that run an ex command, a file of them, or read them from standard input (ex mode).
var vimCommandOptions = map[string]bool{"-c": true, "--cmd": true, "-S": true, "-e": true, "-E": true, "-s": true,
	"-es": true, "-Es": true, "-l": true, "-u": true, "-U": true, "-i": true}

// The debuggers, whose commands (lldb -o 'platform shell …', gdb -ex 'shell …') or standard input run anything.
var debuggers = map[string]bool{"lldb": true, "gdb": true}

// sqlite3's dot-commands and functions that run a program, load a library or open a pipe (.import '|cmd').
var sqliteMarkers = []string{".shell", ".system", ".load", ".import", ".output", ".once", ".read", ".excel"}

// sqlite3's options that take the next word as their value.
var sqliteValues = map[string]bool{"-cmd": true, "-init": true, "-separator": true, "-newline": true, "-nullvalue": true,
	"-escape": true, "-vfs": true, "-maxsize": true, "-mmap": true, "-heap": true}

// The tools a quoted folder may hold under a fixed name ("$VENV/bin/python" x.py): what they run is still read.
var venvTools = map[string]bool{"pip": true, "pip3": true, "pytest": true, "ruff": true, "black": true, "mypy": true,
	"node": true, "tsc": true, "eslint": true, "prettier": true, "vitest": true, "jest": true}

// strictWrapper is a program that runs the command after it, whose options the rules know one by one: an option
// they do not know may take the next word, so the command asks rather than be read from the wrong word.
type strictWrapper struct {
	// flags: the letters of the short options that take no value; long: the long options that take none.
	flags string
	long  map[string]bool
	// values: the options that take a value (the next word, the rest of a short group or a glued =value).
	values map[string]bool
	// scripts: the options whose value is a command line a shell runs (flock -c, npx -c).
	scripts map[string]bool
	// dirs: the options whose value is the folder the command runs in.
	dirs map[string]bool
	// operands: the words before the command (flock's lock file, script's log file).
	operands int
	// joined: the command's words are joined into one command line a shell runs (watch).
	joined bool
	// needsCommand: without a command it starts a shell that reads its standard input (script).
	needsCommand bool
	// ask: the command it runs cannot be found among its words (npm --prefix . exec …, npm explore).
	ask string
}

// The subcommands of the package managers that run a command, their abbreviations included (npm exe).
var packageRunVerbs = map[string]map[string]bool{
	"npm":  setOf("exec", "exe", "x", "explore", "explor", "explo"),
	"pnpm": setOf("exec", "dlx"),
	"yarn": setOf("exec", "dlx"),
	"bun":  setOf("exec", "x"),
	"uv":   setOf("run"),
	// Read like yarn exec: no option of theirs is known, so one before the command asks.
	"bundle": setOf("exec"), "poetry": setOf("run"), "pipenv": setOf("run"), "pdm": setOf("run"), "hatch": setOf("run"),
	"rye": setOf("run"), "mise": setOf("exec", "x"), "rtx": setOf("exec", "x"), "direnv": setOf("exec"),
}

// The package managers whose exec and run the switch of strictWrapperOf reads with options of their own.
var packageManagers = setOf("npm", "pnpm", "yarn", "bun", "uv")

// The programs that run a command line of their own in a way the rules do not read (hyperfine 'cmd', tmux new 'cmd',
// conda run …): they ask. A nil set: whatever their arguments; else, when one of these words is among them.
var commandRunners = map[string]map[string]bool{
	"hyperfine": nil, "screen": nil, "entr": nil, "concurrently": nil, "nodemon": nil, "watchexec": nil, "env-cmd": nil,
	"dotenv": nil, "nix-shell": nil, "cross-env-shell": nil,
	"conda": setOf("run"), "mamba": setOf("run"), "micromamba": setOf("run"), "pixi": setOf("run", "exec"),
	"nix": setOf("develop", "shell", "run"), "devbox": setOf("run"),
	"tmux": setOf("new", "new-session", "new-window", "neww", "split-window", "splitw", "respawn-pane", "respawnp",
		"respawn-window", "respawnw", "run-shell", "run", "if-shell", "if", "send-keys", "send", "display-popup", "popup",
		"pipe-pane", "pipep", "source-file", "source"),
}

func setOf(items ...string) map[string]bool {
	m := make(map[string]bool, len(items))
	for _, it := range items {
		m[it] = true
	}
	return m
}

var scriptWrapper = strictWrapper{flags: "adefkqrhp", long: setOf("--append", "--quiet", "--flush", "--force",
	"--return"), values: setOf("-F", "-t", "-T", "-E", "-I", "-O", "-B", "-m", "--log-in", "--log-out", "--log-io",
	"--log-timing", "--logging-format", "--echo", "--output-limit", "--timing"), scripts: setOf("-c", "--command"),
	operands: 1, needsCommand: true}

var flockWrapper = strictWrapper{flags: "sxeunoFhv", long: setOf("--shared", "--exclusive", "--unlock", "--nonblock",
	"--nb", "--close", "--no-fork", "--verbose"), values: setOf("-w", "-E", "--timeout", "--wait", "--conflict-exit-code"),
	scripts: setOf("-c", "--command"), operands: 1}

var watchWrapper = strictWrapper{flags: "bcCdegptwxr", long: setOf("--beep", "--color", "--no-color", "--differences",
	"--errexit", "--chgexit", "--precise", "--no-title", "--no-wrap", "--exec", "--no-rerun"),
	values: setOf("-n", "-q", "-s", "--interval", "--equexit", "--shotsdir"), joined: true}

var xcrunWrapper = strictWrapper{flags: "vlnkr", long: setOf("--verbose", "--log", "--no-cache", "--kill-cache", "--run",
	"--show-sdk-path", "--show-sdk-version", "--show-sdk-build-version", "--show-sdk-platform-path",
	"--show-sdk-platform-version", "--show-toolchain-path"), values: setOf("--sdk", "--toolchain", "-f", "--find")}

var uvRunWrapper = strictWrapper{flags: "qvmsUn", long: setOf("--no-project", "--isolated", "--frozen", "--locked",
	"--no-sync", "--all-extras", "--no-dev", "--dev", "--quiet", "--verbose", "--offline", "--active", "--no-active",
	"--exact", "--inexact", "--no-env-file", "--all-packages", "--script", "--gui-script", "--module", "--no-cache",
	"--all-groups", "--no-default-groups", "--compile-bytecode", "--managed-python", "--no-managed-python", "--refresh",
	"--upgrade", "--reinstall", "--no-build-isolation", "--no-editable", "--native-tls", "--no-progress", "--no-config",
	"--no-python-downloads", "--only-dev", "--no-build", "--no-binary", "--no-sources", "--preview"),
	values: setOf("--with", "--with-editable", "--with-requirements", "-p", "--python", "--project", "--directory",
		"--env-file", "--package", "--extra", "--group", "--only-group", "--no-group", "--index", "--default-index",
		"--index-url", "--extra-index-url", "-f", "--find-links", "--config-file", "--cache-dir", "--color",
		"--python-preference", "--index-strategy", "--keyring-provider", "--resolution", "--prerelease",
		"--exclude-newer", "--link-mode", "--refresh-package", "--reinstall-package", "--upgrade-package", "-P"),
	dirs: setOf("--directory")}

var npxWrapper = strictWrapper{flags: "yq", long: setOf("--yes", "--no", "--no-install", "--offline", "--prefer-offline",
	"--prefer-online", "--quiet", "--silent", "--ignore-existing", "--workspaces", "--include-workspace-root"),
	values: setOf("-p", "--package", "-w", "--workspace"), scripts: setOf("-c", "--call")}

var pnpmExecWrapper = strictWrapper{flags: "r", long: setOf("--recursive", "--parallel", "--no-bail",
	"--report-summary"), values: setOf("--filter", "-C", "--dir", "--workspace-concurrency", "--resume-from"),
	dirs: setOf("-C", "--dir")}

var yarnExecWrapper = strictWrapper{}

var bunExecWrapper = strictWrapper{joined: true}

// strictWrapperOf returns the wrapper words[0] (and words[1] for uv run, npm exec…) starts, and how many words name it.
func strictWrapperOf(name string, words []shellWord) (strictWrapper, int, bool) {
	second := ""
	if len(words) > 1 {
		second = strings.ToLower(words[1].text)
	}
	if verbs := packageRunVerbs[name]; verbs != nil && strings.HasPrefix(second, "-") {
		// npm --yes exec -c '…', pnpm -C . exec …: the global options before the subcommand are not read one by one,
		// so a subcommand that runs a command anywhere after them asks (#2888 review, round 2).
		for _, w := range words[2:] {
			if verbs[strings.ToLower(w.text)] {
				return strictWrapper{ask: name + " " + clipDetail(second) + " " + w.text}, 1, true
			}
		}
	}
	if verbs, ok := commandRunners[name]; ok {
		if verbs == nil {
			return strictWrapper{ask: name}, 1, true
		}
		for _, w := range words[1:] {
			if verbs[strings.ToLower(w.text)] {
				return strictWrapper{ask: name + " " + w.text}, 1, true
			}
		}
	}
	switch {
	case packageRunVerbs[name] != nil && name != "direnv" && packageRunVerbs[name][second] && !packageManagers[name]:
		return strictWrapper{}, 2, true
	case name == "direnv" && second == "exec":
		return strictWrapper{operands: 1}, 2, true
	case name == "cross-env":
		// cross-env A=1 cmd: the assignments and the command are read as the shell's.
		return strictWrapper{}, 1, true
	case name == "npm" && strings.HasPrefix(second, "explo"):
		// npm explore pkg -- cmd runs cmd in a shell, in the package's folder.
		return strictWrapper{ask: name + " " + second}, 2, true
	case name == "npm" && second == "exe":
		return npxWrapper, 2, true
	case name == "script":
		return scriptWrapper, 1, true
	case name == "flock":
		return flockWrapper, 1, true
	case name == "watch":
		return watchWrapper, 1, true
	case name == "xcrun":
		return xcrunWrapper, 1, true
	case name == "npx" || name == "bunx":
		return npxWrapper, 1, true
	case name == "uv" && second == "run":
		return uvRunWrapper, 2, true
	case name == "npm" && (second == "exec" || second == "x"):
		return npxWrapper, 2, true
	case name == "pnpm" && second == "exec":
		return pnpmExecWrapper, 2, true
	case name == "yarn" && second == "exec":
		return yarnExecWrapper, 2, true
	case name == "bun" && second == "exec":
		return bunExecWrapper, 2, true
	}
	return strictWrapper{}, 0, false
}

// readStrictWrapper reads a strict wrapper's options: rest is the command after it, scripts the command lines its
// options hold; opaque, the detail when an option is not known or a command line cannot be read.
func readStrictWrapper(name string, spec strictWrapper, words []shellWord) (rest []shellWord, scripts []string,
	movesDir bool, opaque string) {
	if spec.ask != "" {
		return nil, nil, false, spec.ask
	}
	take := func(opt string, v shellWord) string {
		if spec.scripts[opt] {
			if v.escaped {
				return reasonEscaped
			}
			scripts = append(scripts, v.text)
		}
		movesDir = movesDir || spec.dirs[opt]
		return ""
	}
	readOptions := func() string {
		for len(words) > 0 {
			w := words[0]
			t := w.text
			if t == "--" {
				words = words[1:]
				return ""
			}
			if !strings.HasPrefix(t, "-") || t == "-" {
				return ""
			}
			if w.dynamic {
				return name + " " + clipDetail(t)
			}
			words = words[1:]
			if strings.HasPrefix(t, "--") {
				opt, val, glued := t, "", false
				if eq := strings.IndexByte(t, '='); eq > 0 {
					opt, val, glued = t[:eq], t[eq+1:], true
				}
				switch {
				case spec.long[opt] && !glued:
				case spec.values[opt] || spec.scripts[opt]:
					v := shellWord{text: val, escaped: w.escaped}
					if !glued {
						if len(words) == 0 {
							return name + " " + opt
						}
						v, words = words[0], words[1:]
					}
					if detail := take(opt, v); detail != "" {
						return detail
					}
				default:
					return name + " " + clipDetail(t)
				}
				continue
			}
			for k := 1; k < len(t); k++ {
				opt := "-" + t[k:k+1]
				if strings.IndexByte(spec.flags, t[k]) >= 0 {
					continue
				}
				if !spec.values[opt] && !spec.scripts[opt] {
					return name + " " + clipDetail(t)
				}
				v := shellWord{text: t[k+1:], escaped: w.escaped}
				if k+1 == len(t) {
					if len(words) == 0 {
						return name + " " + opt
					}
					v, words = words[0], words[1:]
				}
				if detail := take(opt, v); detail != "" {
					return detail
				}
				break
			}
		}
		return ""
	}
	if detail := readOptions(); detail != "" {
		return nil, nil, false, detail
	}
	for n := 0; n < spec.operands && len(words) > 0; n++ {
		words = words[1:]
	}
	// util-linux reads options after the file too (flock x -c '…', script out.log -c '…').
	if len(words) > 0 && strings.HasPrefix(words[0].text, "-") && len(spec.scripts) > 0 {
		if detail := readOptions(); detail != "" {
			return nil, nil, false, detail
		}
	}
	if spec.joined && len(words) > 0 {
		texts := make([]string, 0, len(words))
		for _, w := range words {
			if w.escaped {
				return nil, nil, false, reasonEscaped
			}
			texts = append(texts, w.text)
		}
		return nil, append(scripts, strings.Join(texts, " ")), movesDir, ""
	}
	if spec.needsCommand && len(words) == 0 && len(scripts) == 0 {
		return nil, nil, false, name + reasonStdinDetail
	}
	return words, scripts, movesDir, ""
}

// The git settings that run nothing (the rest may name a program: core.sshCommand, alias.*, diff.*.textconv,
// filter.*, credential.helper…): their name in lower case, or its prefix ending in a dot.
var gitSafeConfigPrefixes = []string{"user.", "color.", "advice.", "log.", "status.", "column.", "i18n.", "blame.",
	"grep.", "gc.", "maintenance.", "fetch.", "pull.rebase", "pull.ff", "pull.autostash", "push.", "rebase.", "commit.", "tag.", "branch.", "init.defaultbranch",
	"safe.directory", "merge.conflictstyle", "merge.ff", "merge.log", "merge.renames", "merge.autostash",
	"merge.verbosity", "core.quotepath", "core.autocrlf", "core.safecrlf", "core.longpaths", "core.filemode",
	"core.ignorecase", "core.precomposeunicode", "core.whitespace", "core.abbrev", "core.commentchar",
	"core.commentstring", "core.untrackedcache", "core.preloadindex", "diff.noprefix", "diff.renames", "diff.algorithm",
	"diff.colormoved", "diff.mnemonicprefix", "diff.relative", "diff.context", "diff.indentheuristic", "format.pretty",
	"pack.threads", "help.autocorrect"}

// gitSafeConfig tells whether a git setting's name (in lower case) runs no program.
func gitSafeConfig(key string) bool {
	if strings.HasPrefix(key, "remote.") {
		return strings.HasSuffix(key, ".push") || strings.HasSuffix(key, ".fetch") || strings.HasSuffix(key, ".url")
	}
	for _, p := range gitSafeConfigPrefixes {
		if key == p || (strings.HasSuffix(p, ".") && strings.HasPrefix(key, p)) {
			return true
		}
	}
	return false
}

// gitConfigKey returns the name of a git -c name=value, in lower case.
func gitConfigKey(kv string) string {
	key := strings.ToLower(kv)
	if eq := strings.IndexByte(key, '='); eq >= 0 {
		key = key[:eq]
	}
	return key
}

// The options of any git command whose value is a program it starts (git push --receive-pack=…, git clone
// --template=… whose hooks run at checkout, git send-email --sendmail-cmd=…, git grep --open-files-in-pager=…).
var gitProgramOptions = []string{"--upload-pack", "--receive-pack", "--exec", "--template", "--extcmd", "--sendmail-cmd",
	"--to-cmd", "--cc-cmd", "--header-cmd", "--smtp-server", "--config-env", "--open-files-in-pager"}

// gitLongOption tells whether word is the long option opt, or the abbreviation git's parse-options takes for it
// (--exe, --receive-p=…, --upload-p): a prefix of at least two letters, with or without its =value.
func gitLongOption(word string, opt string) bool {
	// --to and --cc are options of their own (format-patch, send-email): an exact name wins over an abbreviation.
	name, _, _ := strings.Cut(strings.ToLower(word), "=")
	return abbreviates(word, opt, 2) && name != "--to" && name != "--cc"
}

// abbreviates tells whether word (with or without its =value) is the long option opt or a prefix of it of at least
// letters letters after the dashes, as getopt_long and git's parse-options take them.
func abbreviates(word string, opt string, letters int) bool {
	name, _, _ := strings.Cut(strings.ToLower(word), "=")
	return len(name) >= len("--")+letters && strings.HasPrefix(opt, name)
}

// gitLongValue returns the value glued to a long option (--exe=make), ok false when it has none.
func gitLongValue(word string) (string, bool) {
	eq := strings.IndexByte(word, '=')
	if eq < 0 {
		return "", false
	}
	return word[eq+1:], true
}

// gitCodeReason says why a git command asks for what it may run (a setting that names a program, rebase -x, an alias,
// bisect run): the detail, else the command lines the rules read again.
func gitCodeReason(args []shellWord) (string, []string) {
	i := 0
	for ; i < len(args); i++ {
		a := args[i].text
		switch {
		case a == "-c" && i+1 < len(args):
			i++
			if args[i].dynamic || !gitSafeConfig(gitConfigKey(args[i].text)) {
				return "git -c " + clipDetail(args[i].text), nil
			}
		case strings.HasPrefix(a, "--config-env") || strings.HasPrefix(a, "--exec-path="):
			return "git " + clipDetail(a), nil
		case gitValueOptions[a]:
			i++
		case strings.HasPrefix(a, "-"):
		default:
			return gitSubcommandReason(strings.ToLower(a), args[i+1:])
		}
	}
	return "", nil
}

func gitSubcommandReason(sub string, rest []shellWord) (string, []string) {
	for _, w := range rest {
		if w.text == "--" {
			break
		}
		if !strings.HasPrefix(w.text, "--") {
			continue
		}
		for _, p := range gitProgramOptions {
			if sub == "rebase" && p == "--exec" {
				continue
			}
			if gitLongOption(w.text, p) {
				return "git " + sub + " " + clipDetail(w.text), nil
			}
		}
	}
	var scripts []string
	switch sub {
	case "grep":
		// git grep -O'cmd' (or -iO'cmd': the rest of the group) opens the files in that program.
		for _, w := range rest {
			if w.text == "--" {
				break
			}
			if strings.HasPrefix(w.text, "-") && !strings.HasPrefix(w.text, "--") && strings.ContainsRune(w.text, 'O') {
				return "git grep " + clipDetail(w.text), nil
			}
		}
	case "rebase":
		for i := 0; i < len(rest); i++ {
			t := rest[i].text
			var v shellWord
			_, glued := gitLongValue(t)
			switch {
			case t == "-x" || (strings.HasPrefix(t, "--") && !glued && gitLongOption(t, "--exec")):
				if i+1 >= len(rest) {
					return "", nil
				}
				i++
				v = rest[i]
			case strings.HasPrefix(t, "--") && glued && gitLongOption(t, "--exec"):
				value, _ := gitLongValue(t)
				v = shellWord{text: value, escaped: rest[i].escaped, dynamic: rest[i].dynamic}
			case !strings.HasPrefix(t, "--") && strings.HasPrefix(t, "-") && strings.ContainsRune(t, 'x'):
				// -ix 'make', -x'make': x takes the rest of the group, else the next word.
				k := strings.IndexByte(t, 'x')
				v = shellWord{text: t[k+1:], escaped: rest[i].escaped}
				if k == len(t)-1 {
					if i+1 >= len(rest) {
						return "", nil
					}
					i++
					v = rest[i]
				}
			default:
				continue
			}
			if v.escaped || v.dynamic {
				return "git rebase --exec " + clipDetail(v.text), nil
			}
			scripts = append(scripts, v.text)
		}
	case "bisect":
		if len(rest) > 0 && rest[0].text == "run" {
			script, ok := joinWords(rest[1:])
			if !ok {
				return "git bisect run", nil
			}
			scripts = append(scripts, script)
		}
	case "submodule":
		for i, w := range rest {
			if w.text != "foreach" {
				continue
			}
			args := rest[i+1:]
			for len(args) > 0 && strings.HasPrefix(args[0].text, "-") {
				args = args[1:]
			}
			script, ok := joinWords(args)
			if !ok {
				return "git submodule foreach", nil
			}
			scripts = append(scripts, script)
			break
		}
	case "filter-branch", "instaweb":
		return "git " + sub, nil
	case "difftool":
		for _, w := range rest {
			if w.text == "-x" || (strings.HasPrefix(w.text, "-x") && !strings.HasPrefix(w.text, "--")) {
				return "git difftool -x", nil
			}
		}
	case "clone", "fetch", "pull", "ls-remote":
		for i, w := range rest {
			switch {
			case w.text == "-u":
				return "git " + sub + " -u", nil
			case (w.text == "-c" || w.text == "--config") && i+1 < len(rest):
				if !gitSafeConfig(gitConfigKey(rest[i+1].text)) {
					return "git " + sub + " -c " + clipDetail(rest[i+1].text), nil
				}
			case strings.HasPrefix(w.text, "--config="):
				if !gitSafeConfig(gitConfigKey(strings.TrimPrefix(w.text, "--config="))) {
					return "git " + sub + " " + clipDetail(w.text), nil
				}
			}
		}
	case "config":
		if key, ok := gitConfigWrite(rest); ok && !gitSafeConfig(key) {
			return "git config " + clipDetail(key), nil
		}
	}
	return "", scripts
}

// joinWords joins a command's words into the command line a shell runs, ok false when one of them cannot be read.
func joinWords(words []shellWord) (string, bool) {
	texts := make([]string, 0, len(words))
	for _, w := range words {
		if w.escaped {
			return "", false
		}
		texts = append(texts, w.text)
	}
	return strings.Join(texts, " "), true
}

// The git config forms that only read a setting.
var gitConfigReads = map[string]bool{"--get": true, "--get-all": true, "--get-regexp": true, "--get-urlmatch": true,
	"--list": true, "-l": true, "--unset": true, "--unset-all": true, "--remove-section": true, "--rename-section": true,
	"get": true, "list": true, "unset": true, "remove-section": true, "rename-section": true, "--edit": true, "-e": true,
	"edit": true}

// git config's options that take the next word as their value.
var gitConfigValues = map[string]bool{"-f": true, "--file": true, "--blob": true, "--type": true, "--default": true,
	"--comment": true, "--value": true}

// gitConfigWrite returns the name (in lower case) a git config command sets, ok false when it sets none.
func gitConfigWrite(args []shellWord) (string, bool) {
	var operands []string
	for i := 0; i < len(args); i++ {
		t := args[i].text
		// An option that reads counts anywhere; a word (get, list) only as the subcommand, the first operand: git config
		// alias.x '!…' list sets alias.x to its value (#2888 review, round 2).
		if strings.HasPrefix(t, "-") && gitConfigReads[t] {
			return "", false
		}
		if gitConfigValues[t] {
			i++
			continue
		}
		if strings.HasPrefix(t, "-") {
			continue
		}
		if len(operands) == 0 && gitConfigReads[t] {
			return "", false
		}
		operands = append(operands, t)
	}
	if len(operands) > 0 && operands[0] == "set" {
		operands = operands[1:]
	}
	if len(operands) < 2 {
		return "", false
	}
	return strings.ToLower(operands[0]), true
}

// The ssh settings that run a local command (ProxyCommand, LocalCommand, Match exec …).
var sshCommandSettings = map[string]bool{"proxycommand": true, "localcommand": true, "permitlocalcommand": true,
	"knownhostscommand": true, "match": true, "include": true}

// The letters of ssh's, scp's and sftp's options that take a value.
const sshValueLetters = "bcDEeFIiJLlmOoPpQRSWwB"

// sshReason says why ssh, scp or sftp runs a local command: -o ProxyCommand=…, scp -S program, sftp -D program.
func sshReason(name string, args []shellWord) string {
	for i := 0; i < len(args); i++ {
		t := args[i].text
		if t == "--" || !strings.HasPrefix(t, "-") || strings.HasPrefix(t, "--") {
			continue
		}
		for k := 1; k < len(t); k++ {
			letter := t[k]
			if strings.IndexByte(sshValueLetters, letter) < 0 {
				continue
			}
			v := shellWord{text: t[k+1:], dynamic: args[i].dynamic, escaped: args[i].escaped}
			if k+1 == len(t) {
				if i+1 >= len(args) {
					return ""
				}
				i++
				v = args[i]
			}
			switch {
			case letter == 'o':
				key := strings.ToLower(strings.TrimSpace(v.text))
				if cut := strings.IndexAny(key, "= \t"); cut >= 0 {
					key = key[:cut]
				}
				if v.dynamic || v.escaped || sshCommandSettings[key] {
					return name + " -o " + clipDetail(v.text)
				}
			case letter == 'F' && (v.dynamic || v.escaped || isStdinOperand(v.text) || strings.HasPrefix(v.text, "/dev/")):
				// ssh -F /dev/stdin <<< 'ProxyCommand …': a configuration read from the line itself (#2888 review, round 2).
				return name + " -F " + clipDetail(v.text)
			case letter == 'S' && name != "ssh" && path.Base(v.text) != "ssh":
				return name + " -S " + clipDetail(v.text)
			case letter == 'D' && name == "sftp":
				return name + " -D " + clipDetail(v.text)
			}
			break
		}
	}
	return ""
}

// rsyncShell returns the remote shell rsync -e or --rsh runs, a command line of its own.
func rsyncShell(args []shellWord) (shellWord, bool) {
	for i, a := range args {
		switch {
		case (a.text == "-e" || a.text == "--rsh") && i+1 < len(args):
			return args[i+1], true
		case strings.HasPrefix(a.text, "--rsh="):
			return shellWord{text: strings.TrimPrefix(a.text, "--rsh="), escaped: a.escaped, dynamic: a.dynamic}, true
		case !strings.HasPrefix(a.text, "--") && strings.HasPrefix(a.text, "-"):
			// -e'sh -c …', -ae'…', -ave ssh: e takes the rest of the group, else the next word (#2888 review, round 2).
			for k := 1; k < len(a.text); k++ {
				if strings.IndexByte("avzrlptgoDhPnuciqWHAXSxRbdEIkKLmOJyU8", a.text[k]) >= 0 {
					continue
				}
				if a.text[k] != 'e' {
					break
				}
				if k+1 < len(a.text) {
					return shellWord{text: a.text[k+1:], escaped: a.escaped, dynamic: a.dynamic}, true
				}
				if i+1 < len(args) {
					return args[i+1], true
				}
				break
			}
		}
	}
	return shellWord{}, false
}

// toolReason says why a program that runs commands of its own asks: sqlite3's .shell, vim -c, lldb, GNU sed's e,
// deno eval. "" when the rules read nothing that runs.
func toolReason(key string, name string, args []shellWord) string {
	switch {
	case key == "sqlite3" || key == "sqlite":
		return sqliteReason(name, args)
	case key == "ex" || key == "nex":
		return reasonOpaque + name
	case vimFamily[key]:
		return vimReason(name, args)
	case key == "emacs" || key == "emacsclient":
		for _, a := range args {
			t := a.text
			if t == "-e" || t == "-l" || t == "-f" || t == "-x" || t == "-eval" || t == "-funcall" || t == "-script" ||
				strings.HasPrefix(t, "--eval") || strings.HasPrefix(t, "--execute") || strings.HasPrefix(t, "--load") ||
				strings.HasPrefix(t, "--funcall") || strings.HasPrefix(t, "--script") || t == "-execute" {
				return reasonOpaque + name + " " + clipDetail(t)
			}
		}
	case key == "less" || key == "more":
		for _, a := range args {
			if strings.HasPrefix(a.text, "+") && !strings.HasPrefix(a.text, "+/") &&
				strings.Trim(a.text[1:], "0123456789GgFfpP%") != "" {
				return reasonOpaque + name + " " + clipDetail(a.text)
			}
		}
	case key == "man":
		for _, a := range args {
			if a.text == "-P" || strings.HasPrefix(a.text, "--pager") || a.text == "-H" || strings.HasPrefix(a.text, "--html") {
				return reasonOpaque + name + " " + clipDetail(a.text)
			}
		}
	case debuggers[key]:
		if len(args) == 1 && (printOnlyOptions[args[0].text] || args[0].text == "--help" || args[0].text == "-h") {
			return ""
		}
		return reasonOpaque + name
	case key == "sed" || key == "gsed":
		return sedReason(name, args)
	case key == "deno":
		return denoReason(name, args)
	case key == "fc" || name == "r":
		// fc -s and zsh's r run a command of the history, which is not on the line. zsh's builtin is r alone: R is
		// the R language.
		if key == "fc" && len(args) > 0 && strings.HasPrefix(args[0].text, "-") && strings.ContainsRune(args[0].text, 'l') {
			return ""
		}
		return reasonOpaque + name
	default:
		for _, a := range args {
			if opt := programOption(key, a.text); opt != "" {
				return reasonOpaque + name + " " + clipDetail(opt)
			}
		}
	}
	return ""
}

// The options whose value is a command line or a program the tool runs (make --eval='$(shell …)', tar
// --to-command=…, zip -TT …, fd -x …), by tool.
var programOptions = map[string][]string{
	"make":  {"--eval", "-E"},
	"gmake": {"--eval", "-E"},
	"tar": {"--to-command", "--use-compress-program", "-I", "--checkpoint-action", "--info-script", "-F",
		"--new-volume-script", "--rsh-command"},
	"gtar": {"--to-command", "--use-compress-program", "-I", "--checkpoint-action", "--info-script", "-F",
		"--new-volume-script", "--rsh-command"},
	"zip":    {"-TT", "--unzip-command"},
	"fd":     {"-x", "--exec", "-X", "--exec-batch"},
	"fdfind": {"-x", "--exec", "-X", "--exec-batch"},
}

// programOption returns the option of word that names what key runs, "" when there is none.
func programOption(key string, word string) string {
	for _, opt := range programOptions[key] {
		if word == opt || strings.HasPrefix(word, opt+"=") || (strings.HasPrefix(opt, "--") && strings.HasPrefix(word, opt)) {
			return opt
		}
	}
	return ""
}

// cmakeRemove returns rm's arguments for cmake -E rm (and remove, remove_directory, which remove folders), ok false
// for any other cmake command.
func cmakeRemove(args []shellWord) ([]shellWord, bool) {
	if len(args) < 2 || args[0].text != "-E" {
		return nil, false
	}
	switch args[1].text {
	case "rm", "remove":
		return args[2:], true
	case "remove_directory":
		return append([]shellWord{{text: "-r"}}, args[2:]...), true
	}
	return nil, false
}

func sqliteReason(name string, args []shellWord) string {
	operands := 0
	for i := 0; i < len(args); i++ {
		a := args[i]
		if detail := sqliteWordReason(a, operands > 0); detail != "" {
			return reasonOpaque + name + " " + detail
		}
		// sqlite3 takes --cmd for -cmd.
		t := strings.ToLower(a.text)
		if strings.HasPrefix(t, "--") {
			t = t[1:]
		}
		switch {
		case t == "-version" || t == "-help":
			return ""
		case sqliteValues[t]:
			if i+1 >= len(args) {
				continue
			}
			i++
			v := args[i]
			switch {
			case t == "-cmd":
				// -cmd's value is read like the SQL, and is no operand: without SQL after the database, sqlite3 still
				// reads its standard input (#2888 review, round 2).
				if detail := sqliteWordReason(v, true); detail != "" {
					return reasonOpaque + name + " " + detail
				}
			case t == "-init" && (v.dynamic || v.escaped || isStdinOperand(v.text) || strings.HasPrefix(v.text, "/dev/")):
				return reasonOpaque + name + " -init " + clipDetail(v.text)
			}
		case strings.HasPrefix(t, "-") && len(t) > 1:
		default:
			operands++
		}
	}
	// Without its SQL on the line, sqlite3 reads it from standard input, dot-commands included.
	if operands < 2 {
		return reasonOpaque + name + reasonStdinDetail
	}
	return ""
}

// sqliteWordReason says why one of sqlite3's words may run something (a dot-command that runs or opens a program, a
// function that does): "" when it runs nothing. sql: the word is SQL or a dot-command, not the database's name.
func sqliteWordReason(a shellWord, sql bool) string {
	t := strings.ToLower(a.text)
	if a.dynamic || a.escaped {
		return clipDetail(a.text)
	}
	for _, m := range sqliteMarkers {
		if strings.Contains(t, m) {
			return m
		}
	}
	if callsFunction(t, "edit") || callsFunction(t, "load_extension") || (sql && sqliteDotCommand(t)) {
		return clipDetail(a.text)
	}
	return ""
}

// The dot-commands sqlite3 also takes abbreviated (.sh, .sy, .i): those that run a program, load a library, open a
// pipe or a file of commands.
var sqliteRunning = []string{"shell", "system", "load", "import", "output", "once", "read", "excel", "www"}

// sqliteDotCommand tells whether an argument is a dot-command, whatever its abbreviation, that may run something.
func sqliteDotCommand(t string) bool {
	t = strings.TrimLeft(t, " \t\r\n")
	if !strings.HasPrefix(t, ".") {
		return false
	}
	cmd := t[1:]
	if cut := strings.IndexAny(cmd, " \t\r\n"); cut >= 0 {
		cmd = cmd[:cut]
	}
	if cmd == "" {
		return false
	}
	for _, r := range sqliteRunning {
		if strings.HasPrefix(r, cmd) {
			return true
		}
	}
	return false
}

// callsFunction tells whether a text calls the function fn (edit('x', 'rm …')), not a name that ends with it.
func callsFunction(text string, fn string) bool {
	for i := 0; ; {
		k := strings.Index(text[i:], fn)
		if k < 0 {
			return false
		}
		k += i
		before := byte(' ')
		if k > 0 {
			before = text[k-1]
		}
		after := strings.TrimLeft(text[k+len(fn):], " \t\n")
		if !isIdentByte(before) && strings.HasPrefix(after, "(") {
			return true
		}
		i = k + len(fn)
	}
}

func isIdentByte(b byte) bool {
	return b == '_' || (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

func vimReason(name string, args []shellWord) string {
	for i, a := range args {
		t := a.text
		switch {
		case t == "-u" && i+1 < len(args) && (args[i+1].text == "NONE" || args[i+1].text == "NORC" ||
			args[i+1].text == "DEFAULTS"):
		case vimCommandOptions[t] || strings.HasPrefix(t, "--remote") || strings.HasPrefix(t, "--cmd"):
			return reasonOpaque + name + " " + clipDetail(t)
		case !strings.HasPrefix(t, "--") && strings.HasPrefix(t, "-") && strings.ContainsAny(t[1:], "cSeEslUu"):
			// vim -Nesc '!…': its short options group, and c, S, e, s… still run commands (#2888 review, round 2).
			return reasonOpaque + name + " " + clipDetail(t)
		case strings.HasPrefix(t, "+") && !strings.HasPrefix(t, "+/") && strings.Trim(t[1:], "0123456789") != "":
			return reasonOpaque + name + " " + clipDetail(t)
		}
	}
	return ""
}

// sedReason reads sed's scripts (-e, --expression, or its first operand): GNU sed's e command and s///e flag run a
// command line, and a script the rules cannot read asks.
func sedReason(name string, args []shellWord) string {
	var scripts []shellWord
	explicit := false
	var operands []shellWord
	for i := 0; i < len(args); i++ {
		a := args[i]
		t := a.text
		switch {
		case t == "--":
			operands = append(operands, args[i+1:]...)
			i = len(args)
		case strings.HasPrefix(t, "--") && (abbreviates(t, "--expression", 1) || abbreviates(t, "--file", 2)):
			// GNU sed takes --e and --fi for --expression and --file (getopt_long, #2888 review, round 2).
			explicit = true
			v, glued := gitLongValue(t)
			w := shellWord{text: v, dynamic: a.dynamic, escaped: a.escaped}
			if !glued {
				if i+1 >= len(args) {
					continue
				}
				i++
				w = args[i]
			}
			if abbreviates(t, "--expression", 1) {
				scripts = append(scripts, w)
			} else if sedScriptFromLine(w) {
				return reasonOpaque + name + " --file " + clipDetail(w.text)
			}
		case strings.HasPrefix(t, "--"):
		case t == "-i" && i+1 < len(args) && args[i+1].text == "":
			// BSD sed's -i '' (no backup file).
			i++
		case strings.HasPrefix(t, "-") && len(t) > 1:
			for k := 1; k < len(t); k++ {
				switch t[k] {
				case 'e', 'f', 'l':
					v := shellWord{text: t[k+1:], dynamic: a.dynamic, escaped: a.escaped}
					if k+1 == len(t) && i+1 < len(args) {
						i++
						v = args[i]
					}
					if t[k] == 'e' {
						scripts = append(scripts, v)
					}
					if t[k] == 'f' && sedScriptFromLine(v) {
						return reasonOpaque + name + " -f " + clipDetail(v.text)
					}
					explicit = explicit || t[k] != 'l'
				case 'i':
					// GNU's -i.bak: the rest of the group is the suffix.
				default:
					continue
				}
				break
			}
		default:
			operands = append(operands, a)
		}
	}
	if !explicit && len(operands) > 0 {
		scripts = append(scripts, operands[0])
	}
	for _, s := range scripts {
		if s.dynamic || s.escaped || sedRunsCommand(s.text) {
			return reasonOpaque + name + " " + clipDetail(s.text)
		}
	}
	return ""
}

// sedScriptFromLine tells whether sed -f reads its script from the line itself (-f -, /dev/stdin, <(…)): what it holds
// is not read by the rules.
func sedScriptFromLine(w shellWord) bool {
	return w.dynamic || w.escaped || isStdinOperand(w.text) || strings.HasPrefix(w.text, "/dev/")
}

// sedRunsCommand tells whether a sed script holds GNU's e command or s///e flag, or something the rules cannot read.
func sedRunsCommand(script string) bool {
	s := []rune(script)
	n := len(s)
	i := 0
	skipBlanks := func() {
		for i < n && (s[i] == ' ' || s[i] == '\t') {
			i++
		}
	}
	// readDelimited reads up to the unescaped delimiter d, ok false when the script ends first.
	readDelimited := func(d rune) bool {
		for i < n {
			if s[i] == '\\' {
				i += 2
				continue
			}
			if s[i] == d {
				i++
				return true
			}
			i++
		}
		return false
	}
	toLineEnd := func() {
		for i < n && s[i] != '\n' {
			if s[i] == '\\' {
				i++
			}
			i++
		}
	}
	toLabelEnd := func() {
		for i < n && s[i] != '\n' && s[i] != ';' && s[i] != '}' {
			i++
		}
	}
	readAddress := func() bool {
		switch {
		case i < n && s[i] >= '0' && s[i] <= '9':
			for i < n && s[i] >= '0' && s[i] <= '9' {
				i++
			}
			if i < n && s[i] == '~' {
				i++
				for i < n && s[i] >= '0' && s[i] <= '9' {
					i++
				}
			}
		case i < n && s[i] == '$':
			i++
		case i < n && s[i] == '/':
			i++
			if !readDelimited('/') {
				return false
			}
		case i+1 < n && s[i] == '\\':
			d := s[i+1]
			i += 2
			if !readDelimited(d) {
				return false
			}
		default:
			return true
		}
		for i < n && (s[i] == 'I' || s[i] == 'M') {
			i++
		}
		return true
	}
	for i < n {
		for i < n && strings.ContainsRune(" \t\n;", s[i]) {
			i++
		}
		if i >= n {
			return false
		}
		if !readAddress() {
			return true
		}
		skipBlanks()
		if i < n && s[i] == ',' {
			i++
			skipBlanks()
			if i < n && (s[i] == '+' || s[i] == '~') {
				i++
				for i < n && s[i] >= '0' && s[i] <= '9' {
					i++
				}
			} else if !readAddress() {
				return true
			}
		}
		skipBlanks()
		for i < n && (s[i] == '!' || s[i] == ' ' || s[i] == '\t') {
			i++
		}
		if i >= n {
			return false
		}
		c := s[i]
		i++
		switch {
		case c == '{' || c == '}':
		case c == 'e':
			return true
		case c == 's':
			if i >= n {
				return true
			}
			d := s[i]
			i++
			if d == '\n' || d == '\\' || !readDelimited(d) || !readDelimited(d) {
				return true
			}
			for i < n && !strings.ContainsRune(" \t\n;}", s[i]) {
				f := s[i]
				i++
				switch {
				case f == 'e':
					return true
				case f == 'w':
					toLineEnd()
				case strings.ContainsRune("gpiImM0123456789", f):
				default:
					return true
				}
			}
		case c == 'y':
			if i >= n {
				return true
			}
			d := s[i]
			i++
			if !readDelimited(d) || !readDelimited(d) {
				return true
			}
		case strings.ContainsRune("aicrRwW#", c):
			toLineEnd()
		case strings.ContainsRune(":btTv", c):
			toLabelEnd()
		case strings.ContainsRune("qQlL", c):
			skipBlanks()
			for i < n && s[i] >= '0' && s[i] <= '9' {
				i++
			}
		case strings.ContainsRune("=dDgGhHnNpPxzF", c):
		default:
			return true
		}
	}
	return false
}

// denoReason: deno eval, deno repl and a bare deno run code from the line or standard input; deno run - or a URL runs
// a program the rules cannot read.
func denoReason(name string, args []shellWord) string {
	sub := ""
	k := 0
	for ; k < len(args); k++ {
		if !strings.HasPrefix(args[k].text, "-") {
			sub = strings.ToLower(args[k].text)
			break
		}
		if len(args) == 1 && (printOnlyOptions[args[k].text] || args[k].text == "--help" || args[k].text == "-h") {
			return ""
		}
	}
	switch sub {
	case "":
		return reasonOpaque + name + reasonStdinDetail
	case "eval", "repl":
		return reasonOpaque + name + " " + sub
	case "run":
		for _, a := range args[k+1:] {
			t := a.text
			if strings.HasPrefix(t, "-") && t != "-" {
				continue
			}
			if t == "-" || a.dynamic || strings.Contains(t, "://") || strings.HasPrefix(t, "data:") {
				return reasonOpaque + name + " run " + clipDetail(t)
			}
			return ""
		}
	}
	return ""
}

// setsAutoCD tells whether a setopt, shopt or set turns on zsh's autocd or cdablevars, or bash's: a bare folder's
// name then changes the folder.
func setsAutoCD(args []shellWord) bool {
	for _, a := range args {
		t := strings.ReplaceAll(strings.ToLower(a.text), "_", "")
		if a.dynamic || strings.Contains(t, "autocd") || strings.Contains(t, "cdablevars") {
			return true
		}
	}
	return false
}

// makesLink tells whether a command line may make a link: ln or cp with a symbolic link option, cp -R, mv, rsync or
// an archive tool. A path through the link it makes cannot be placed before it exists.
func makesLink(line string) bool {
	text := strings.NewReplacer("\\\n", "", "\\", "", "'", "", "\"", "").Replace(strings.ToLower(line))
	// Each command on its own: cp a b && rm -rf x is no cp -r.
	for _, segment := range strings.FieldsFunc(text, func(r rune) bool { return strings.ContainsRune("\n;&|(){}`", r) }) {
		fields := strings.FieldsFunc(segment, func(r rune) bool { return strings.ContainsRune(" \t\r<>$=", r) })
		linker := false
		for _, f := range fields {
			switch path.Base(f) {
			case "ln", "gln", "cp", "gcp":
				linker = true
				continue
			case "mv", "gmv", "rsync", "ditto", "tar", "gtar", "bsdtar", "unzip", "cpio", "pax":
				// mv lnk lnk2, rsync -a, an archive unpacked: a link that was there, or in the archive, gets a new
				// name (#2888 review, round 2).
				return true
			}
			if !linker {
				continue
			}
			// cp -R, -a, -P copy a link as a link (the line is in lower case: -p is taken for -P).
			if strings.HasPrefix(f, "--sym") || strings.HasPrefix(f, "--recursive") || strings.HasPrefix(f, "--archive") ||
				strings.HasPrefix(f, "--no-dereference") || (strings.HasPrefix(f, "-") && !strings.HasPrefix(f, "--") &&
				strings.ContainsAny(f[1:], "sradp")) {
				return true
			}
		}
	}
	return false
}

// physicalPath returns the folder or file a path reaches once the links on its way are followed, as the system
// finds it: a ".." after a link leaves the link's target. last: the final name is followed too (rm -rf link/, whose
// trailing slash removes what the link points to). "" when a link leads where the rules cannot see, or when the request was
// read past its bound: each look at the disk is counted.
func physicalPath(raw string, last bool, work *readWork) string {
	parts := strings.Split(raw, "/")
	final := -1
	for k, p := range parts {
		if p != "" {
			final = k
		}
	}
	cur := "/"
	for k, part := range parts {
		if part == "" || part == "." {
			continue
		}
		if part == ".." {
			cur = filepath.Dir(cur)
			continue
		}
		next := filepath.Join(cur, part)
		if k == final && !last {
			cur = next
			continue
		}
		if !work.affords(lookUpWork) {
			return ""
		}
		info, err := os.Lstat(next)
		if err != nil {
			// Nothing there: the rest is read as written.
			return filepath.Clean(filepath.Join(append([]string{next}, parts[k+1:]...)...))
		}
		if info.Mode()&os.ModeSymlink == 0 {
			cur = next
			continue
		}
		if !work.affords(lookUpWork * (1 + strings.Count(next, "/"))) {
			return ""
		}
		target, err := filepath.EvalSymlinks(next)
		if err != nil {
			return ""
		}
		cur = target
	}
	return cur
}

// physicalDir is a folder with the links on its way followed, the folder itself when the rules cannot follow them.
func physicalDir(dir string) string {
	if p := physicalPath(dir, true, &readWork{}); p != "" {
		return p
	}
	return filepath.Clean(dir)
}

// venvCommand returns a command name made of a quoted expansion and a fixed name ("$VENV/bin/python"), read as
// that tool when it is one whose arguments the rules still read; ok false otherwise.
func venvCommand(w shellWord) (shellWord, bool) {
	if !w.dynamic || w.fixedTail == "" || w.glob || w.escaped || w.latent {
		return w, false
	}
	slash := strings.LastIndexByte(w.fixedTail, '/')
	if slash < 0 {
		return w, false
	}
	base := strings.ToLower(w.fixedTail[slash+1:])
	if base == "" || !(venvTools[base] || isPythonName(base)) {
		return w, false
	}
	return shellWord{text: w.text}, true
}

// isPythonName: python, python3, python3.12.
func isPythonName(name string) bool {
	if !strings.HasPrefix(name, "python") {
		return false
	}
	return strings.Trim(name[len("python"):], "0123456789.") == ""
}
