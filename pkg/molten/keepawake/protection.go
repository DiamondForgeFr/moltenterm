// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// The files that hold an agent's own protections (#3217): its settings, permissions, sandbox, hooks and rules. A write to
// one is the developer's to allow, each time: no coffee, no autonomous mode and no automatic approval by Brokk does it. A
// window may allow it, as for the sandbox: with no automatic mode the request is answered where it always was.
//
// It matters at once: Claude Code "watches your settings files and reloads them when they change, so it applies most edits
// to the running session without a restart, including edits to permissions, hooks" (code.claude.com/docs/en/settings, "When
// edits take effect"). For any other agent nothing is taken for granted.
//
// In an agent's folder everything asks but what is known to be ordinary work, so a file a later version adds asks too. What
// a path names is read three ways: as it is written, once the links on its way are followed, and by the file it is.

const reasonProtection = "changes an agent's own protections: "

const maxProtectedPath = 4096

// The folders agents keep their settings in, in a project or in the home folder. Every agent's is protected from every
// agent. Names here and below are as foldName writes them.
var agentFolders = setOf(".claude", ".codex", ".kimi-code", ".kimi", ".gemini", ".qwen", ".opencode", ".copilot", ".cursor",
	".grok", ".vibe", ".agents", ".agent", ".antigravity")

// The same, one folder down.
var agentSubfolders = map[string]map[string]bool{
	".config": setOf("opencode", "cursor", "claude", "codex", "kimi", "gemini", "github-copilot", "copilot", "grok", "vibe"),
	".github": setOf("hooks", "copilot"),
}

// The files that hold settings wherever they are.
var agentLooseFiles = setOf(".claude.json", ".mcp.json", "opencode.json", "opencode.jsonc", "managed-settings.json",
	"managed-mcp.json", "managed_config.toml")

// What an agent's folder holds that is ordinary work: instructions, notes, plans, records, and the worktrees, whose content
// is a project like another. skills is read apart (protectedEntry).
var ordinaryEntries = setOf("worktrees", "projects", "plans", "todos", "tasks", "sessions", "archived_sessions", "jobs",
	"memories", "memory", "agent-memory", "agent-memory-local", "log", "logs", "debug", "tmp", "cache", "image-cache",
	"paste-cache", "file-history", "uploads", "downloads", "attachments", "generated_images", "brain", "prompts", "docs",
	"templates", "output-styles", "claude.md", "claude.local.md", "agents.md", "agents.override.md", "gemini.md", "qwen.md",
	"readme.md", ".gitignore")

// The names that say a settings file by themselves, where the folder is not known (cd "$X" && … > settings.json).
var settingsFileNames = setOf("settings.json", "settings.local.json", "hooks.json", "config.toml", "cli-config.json",
	"permissions.json", "sandbox.json", "trustedfolders.json", "skill.md")

// What is protected in a configuration folder that holds other work too (CLAUDE_CONFIG_DIR set to the home folder).
var settingsFolderNames = setOf("hooks", "rules", "agents", "commands", "plugins")

// The variables that move an agent's folder, and whose value is that folder.
var configDirVars = []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME", "KIMI_CODE_HOME", "COPILOT_HOME", "OPENCODE_CONFIG_DIR",
	"CURSOR_CONFIG_DIR", "GROK_HOME", "VIBE_HOME", "QWEN_HOME"}

// The folders of the settings an organization sets for a whole computer.
var managedDirs = []string{"/etc/claude-code", "/etc/codex", "/Library/Application Support/ClaudeCode"}

// AgentConfigDirs are the folders an environment moves the agents' settings to. The permission hook runs in its agent's
// environment, so what it reads there is what the run uses.
func AgentConfigDirs(getenv func(string) string) []string {
	var dirs []string
	for _, name := range configDirVars {
		if dir := getenv(name); dir != "" {
			dirs = append(dirs, dir)
		}
	}
	if dir := getenv("XDG_CONFIG_HOME"); dir != "" {
		dirs = append(dirs, filepath.Join(dir, "opencode"))
	}
	return dirs
}

// foldName is a file's name as a file system that ignores the case may read it: the full case folding APFS does (the long s
// is an s, a ligature two letters), no hidden character, no trailing dot or space.
func foldName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Variation_Selector, r) {
			return -1
		}
		return r
	}, name)
	return strings.TrimRight(norm.NFC.String(cases.Fold().String(norm.NFC.String(name))), " .")
}

func foldPath(p string) []string {
	parts := strings.Split(path.Clean(strings.ReplaceAll(p, "\\", "/")), "/")
	names := make([]string, 0, len(parts))
	for _, part := range parts {
		// The end of ${DIR:-$HOME/.claude}/x, or a quote a reader of another shell left.
		if name := foldName(strings.Trim(part, `{}"'`)); name != "" {
			names = append(names, name)
		}
	}
	return names
}

func isPattern(name string) bool {
	return strings.ContainsAny(name, "*?[")
}

// nameIn tells whether a name, or a pattern the shell expands, is one of names. A pattern matches a hidden name only when it
// starts with the dot itself.
func nameIn(name string, names map[string]bool) bool {
	if !isPattern(name) {
		return names[name]
	}
	pattern := strings.ReplaceAll(name, "[!", "[^")
	for n := range names {
		if strings.HasPrefix(n, ".") && !strings.HasPrefix(pattern, ".") {
			continue
		}
		if ok, err := path.Match(pattern, n); ok || err != nil {
			return true
		}
	}
	return false
}

// protectedEntry tells whether what is under an agent's folder is one of its protections: the folder itself, or anything that
// is not known to be ordinary. A skill is ordinary work, but its SKILL.md may allow tools and declare hooks. folders: a
// command names it, so a skill's whole folder may be meant.
func protectedEntry(rest []string, folders bool) bool {
	if len(rest) == 0 {
		return true
	}
	if rest[0] == "skills" {
		return folders && len(rest) <= 2 || nameIn(rest[len(rest)-1], setOf("skill.md"))
	}
	return !ordinaryEntries[rest[0]]
}

// settingsEntry is protectedEntry for a folder that holds other work: only the names that say settings.
func settingsEntry(rest []string) bool {
	return len(rest) > 0 && (isSettingsFile(rest[0]) || settingsFolderNames[rest[0]] || agentLooseFiles[rest[0]])
}

func isSettingsFile(name string) bool {
	return settingsFileNames[name] || strings.HasSuffix(name, ".config.toml")
}

// namesProtection reads a path as it is written.
func namesProtection(names []string, folders bool) bool {
	for i, name := range names {
		if nameIn(name, agentFolders) && protectedEntry(names[i+1:], folders) {
			return true
		}
		if i+1 < len(names) {
			for parent, children := range agentSubfolders {
				if nameIn(name, map[string]bool{parent: true}) && nameIn(names[i+1], children) && protectedEntry(names[i+2:], folders) {
					return true
				}
			}
		}
	}
	return len(names) > 0 && agentLooseFiles[names[len(names)-1]]
}

// followLinks is the path a write reaches once every link on its way is followed, one that leads to nothing yet included:
// writing through it makes the file it names. "" when the links do not end.
func followLinks(raw string) string {
	todo := strings.Split(filepath.ToSlash(raw), "/")
	cur := "/"
	if vol := filepath.VolumeName(raw); vol != "" {
		cur, todo = vol+string(filepath.Separator), todo[1:]
	}
	for links := 0; len(todo) > 0; {
		part := todo[0]
		todo = todo[1:]
		switch part {
		case "", ".":
			continue
		case "..":
			cur = filepath.Dir(cur)
			continue
		}
		next := filepath.Join(cur, part)
		target, err := os.Readlink(next)
		if err != nil {
			cur = next
			continue
		}
		if links++; links > 40 {
			return ""
		}
		if filepath.IsAbs(target) {
			cur = "/"
		}
		todo = append(strings.Split(filepath.ToSlash(target), "/"), todo...)
	}
	return cur
}

// protectedPlaces is what of the agents' settings is under another name than theirs: the folders moved elsewhere, and the
// files and folders a link leads to.
type protectedPlaces struct {
	dirs  []protectedDir
	paths [][]string
	files []os.FileInfo
}

type protectedDir struct {
	names []string
	// shared: the folder holds other work, so only the names that say settings are protected in it.
	shared bool
}

// The data volume of macOS, whose files are seen without it too.
var dataVolume = []string{"system", "volumes", "data"}

func placeNames(p string) []string {
	names := foldPath(p)
	if rest, ok := under(names, dataVolume); ok {
		return rest
	}
	return names
}

// under returns what is left of names under dir.
func under(names []string, dir []string) ([]string, bool) {
	if len(names) < len(dir) {
		return nil, false
	}
	for i := range dir {
		if names[i] != dir[i] {
			return nil, false
		}
	}
	return names[len(dir):], true
}

func makeProtectedPlaces(c PermissionCheck) *protectedPlaces {
	places := &protectedPlaces{}
	bases := []string{}
	if c.Home != "" {
		bases = append(bases, c.Home)
	}
	if filepath.IsAbs(c.Cwd) {
		for dir := filepath.Clean(c.Cwd); ; dir = filepath.Dir(dir) {
			bases = append(bases, dir)
			if dir == filepath.Dir(dir) {
				break
			}
		}
	}
	for _, base := range bases {
		for name := range agentFolders {
			places.addFolder(filepath.Join(base, name), false)
		}
		for parent, children := range agentSubfolders {
			for name := range children {
				places.addFolder(filepath.Join(base, parent, name), false)
			}
		}
		for name := range agentLooseFiles {
			places.addFile(filepath.Join(base, name))
		}
	}
	home, cwd := placeNames(followLinks(c.Home)), placeNames(followLinks(c.Cwd))
	for _, dir := range append(append([]string{}, managedDirs...), c.ConfigDirs...) {
		dir = expandHome(dir, c.Home)
		if !filepath.IsAbs(dir) {
			if !filepath.IsAbs(c.Cwd) {
				continue
			}
			dir = filepath.Join(c.Cwd, dir)
		}
		names := placeNames(followLinks(dir))
		_, holdsHome := under(home, names)
		_, holdsCwd := under(cwd, names)
		places.dirs = append(places.dirs, protectedDir{names, c.Home != "" && holdsHome || c.Cwd != "" && holdsCwd})
		places.addFolder(dir, holdsHome || holdsCwd)
	}
	for _, file := range c.ProtectedFiles {
		if filepath.IsAbs(file) {
			places.paths = append(places.paths, placeNames(followLinks(file)))
			places.addFile(file)
		}
	}
	return places
}

func (places *protectedPlaces) addFolder(dir string, shared bool) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	if !shared {
		places.dirs = append(places.dirs, protectedDir{names: placeNames(followLinks(dir))})
	}
	for _, e := range entries {
		rest := []string{foldName(e.Name())}
		if shared && settingsEntry(rest) || !shared && protectedEntry(rest, false) {
			places.addFile(filepath.Join(dir, e.Name()))
		}
	}
}

// addFile keeps a protected file, or folder, under the name its links lead to, and as the file it is.
func (places *protectedPlaces) addFile(file string) {
	link, err := os.Lstat(file)
	if err != nil {
		return
	}
	if link.Mode()&os.ModeSymlink != 0 {
		if target := followLinks(file); target != "" {
			places.paths = append(places.paths, placeNames(target))
		}
	}
	if info, err := os.Stat(file); err == nil {
		places.files = append(places.files, info)
	}
}

func (places *protectedPlaces) holds(real string, folders bool) bool {
	names := placeNames(real)
	for _, dir := range places.dirs {
		rest, ok := under(names, dir.names)
		if ok && (dir.shared && settingsEntry(rest) || !dir.shared && protectedEntry(rest, folders)) {
			return true
		}
	}
	for _, p := range places.paths {
		if _, ok := under(names, p); ok {
			return true
		}
	}
	info, err := os.Stat(real)
	if err != nil {
		return false
	}
	for _, file := range places.files {
		if os.SameFile(info, file) {
			return true
		}
	}
	return false
}

// protectionScan reads one request for a write to a protection. The deny list walks a command line; it hands each command to
// the scan, which keeps the first write it finds: the deny list's own reasons still come first.
type protectionScan struct {
	check  PermissionCheck
	places *protectedPlaces
	// found: the path, or the setting, that asks.
	found string
	// mentioned: a protection a variable or a loop of the line holds, which a later command may write.
	mentioned string
}

func (s *protectionScan) note(detail string) {
	if s.found == "" {
		s.found = detail
	}
}

// touches tells whether a path is a protection's, from any of the folders it may be relative to.
func (s *protectionScan) touches(p string, dirs []string, folders bool) bool {
	p = strings.TrimSpace(p)
	if p == "" || len(p) > maxProtectedPath || strings.ContainsRune(p, 0) {
		return false
	}
	if strings.HasPrefix(strings.ToLower(p), "file:") {
		if u, err := url.Parse(p); err == nil && u.Path != "" {
			p = u.Path
		}
	} else if strings.Contains(p, "://") {
		return false
	}
	p = strings.ReplaceAll(p, "\\", "/")
	if rest, ok := underConfigVar(p); ok && protectedEntry(foldPath(rest), folders) {
		return true
	}
	p = expandHome(s.expandKnownVars(p), s.check.Home)
	if namesProtection(foldPath(p), folders) {
		return true
	}
	if filepath.IsAbs(p) {
		dirs = []string{""}
	}
	for _, dir := range dirs {
		if !filepath.IsAbs(p) && !filepath.IsAbs(dir) {
			continue
		}
		raw := p
		if dir != "" {
			raw = dir + "/" + p
		}
		real := followLinks(raw)
		if real == "" || namesProtection(foldPath(real), folders) || namesProtection(foldPath(raw), folders) {
			return true
		}
		if s.places == nil {
			s.places = makeProtectedPlaces(s.check)
		}
		if s.places.holds(real, folders) {
			return true
		}
	}
	return false
}

// underConfigVar returns what follows a variable that holds an agent's folder ($CODEX_HOME/config.toml, ${CODEX_HOME:-x}/…).
func underConfigVar(p string) (string, bool) {
	lower := strings.ToLower(p)
	for _, name := range configDirVars {
		name = strings.ToLower(name)
		for _, form := range []string{"$" + name, "$env:" + name, "%" + name + "%"} {
			if _, rest, ok := strings.Cut(lower, form); ok && (rest == "" || rest[0] == '/') {
				return rest, true
			}
		}
		if _, rest, ok := strings.Cut(lower, "${"+name); ok && rest != "" && !isIdentByte(rest[0]) {
			if end := strings.LastIndexByte(rest, '}'); end >= 0 {
				return rest[end+1:], true
			}
		}
	}
	return "", false
}

func (s *protectionScan) expandKnownVars(p string) string {
	for _, v := range []struct{ name, value string }{{"HOME", s.check.Home}, {"PWD", s.check.Cwd}, {"env:USERPROFILE", s.check.Home}} {
		if v.value == "" {
			continue
		}
		for _, form := range []string{"$" + v.name, "${" + v.name + "}"} {
			if rest, ok := strings.CutPrefix(p, form); ok && (rest == "" || rest[0] == '/') {
				return v.value + rest
			}
		}
	}
	return p
}

// tool reads the request of a tool that is no shell: the files it edits, or, for a tool nobody here knows, any of its
// arguments that names a protection, unless its own name says it only reads.
func (s *protectionScan) tool() {
	c := s.check
	dirs := []string{c.Cwd}
	switch {
	case c.Tool == codexPatchTool:
		patch, _ := c.Input["command"].(string)
		for _, f := range patchFiles(patch) {
			if s.touches(f.path, dirs, false) {
				s.note(f.path)
			}
		}
	case fileWriteTools[c.Tool]:
		named := false
		for name, value := range c.Input {
			if !filePathKeys[sandboxOptionName(name)] {
				continue
			}
			p, isText := value.(string)
			named = named || p != ""
			if !isText || s.touches(p, dirs, false) {
				s.note(strings.TrimSpace(p))
			}
		}
		if !named {
			s.note(c.Tool)
		}
	case c.Tool == "Agent" || c.Tool == "Task":
		// A sub-agent started without its permission prompts would never send its requests here.
		for name, value := range c.Input {
			if key := sandboxOptionName(name); key == "mode" || key == "permissionmode" {
				if mode, isText := value.(string); value != nil && (!isText || !askingModes[mode]) {
					s.note("mode " + mode)
				}
			}
		}
	case strings.EqualFold(c.Tool, "Config"):
		// Claude Code's own tool for its settings, where a version has it.
		s.note(c.Tool)
	case fileTools[c.Tool] || shellTools[strings.ToLower(c.Tool)] || onlyReads(c.Tool):
	default:
		s.arguments(c.Input, dirs, 0)
	}
}

// The modes of a sub-agent in which what it may not do still asks, or is refused.
var askingModes = setOf("", "default", "manual", "plan", "acceptEdits", "dontAsk")

var fileWriteTools = setOf("Edit", "Write", "MultiEdit", "NotebookEdit")

var filePathKeys = setOf("filepath", "path", "notebookpath")

func (s *protectionScan) arguments(value any, dirs []string, depth int) {
	if depth > maxInputDepth {
		s.note(s.check.Tool)
		return
	}
	switch v := value.(type) {
	case map[string]any:
		for _, item := range v {
			s.arguments(item, dirs, depth+1)
		}
	case []any:
		for _, item := range v {
			s.arguments(item, dirs, depth+1)
		}
	case string:
		if !strings.Contains(v, "\n") && s.touches(v, dirs, false) && !s.isSentence(v, dirs) {
			s.note(v)
		}
	}
}

// isSentence tells a text that only speaks of a path (See .claude/settings.json) from a path with a space in it: one that is
// written from a root, or whose folder is there.
func (s *protectionScan) isSentence(text string, dirs []string) bool {
	text = strings.TrimSpace(text)
	if !strings.ContainsAny(text, " \t\n") || strings.HasPrefix(text, "/") || strings.HasPrefix(text, "~/") || strings.HasPrefix(text, "$HOME/") {
		return false
	}
	for _, dir := range dirs {
		if info, err := os.Stat(filepath.Dir(filepath.Join(dir, text))); err == nil && info.IsDir() {
			return false
		}
	}
	return true
}

// The words that open the name of a tool that reads, and those that say it does more.
var readingVerbs = setOf("read", "get", "list", "search", "find", "view", "show", "stat", "describe", "query", "fetch", "grep",
	"glob", "directory", "tree", "lsp")
var writingVerbs = setOf("write", "edit", "create", "update", "delete", "remove", "move", "rename", "set", "put", "patch",
	"save", "append", "replace", "copy", "insert", "run", "exec", "execute", "add", "apply", "and", "or")

// onlyReads reads a tool's name: an MCP server's own word, and no less sure than what the tool does.
func onlyReads(tool string) bool {
	words := nameWords(tool[strings.LastIndex(tool, "__")+1:])
	if len(words) == 0 || !readingVerbs[words[0]] {
		return false
	}
	for _, w := range words {
		if writingVerbs[w] {
			return false
		}
	}
	return true
}

// nameWords cuts a tool's name into its words, in small letters (run_shell-command, RunShellCommand).
func nameWords(name string) []string {
	var b strings.Builder
	lower := false
	for _, r := range name {
		if unicode.IsUpper(r) && lower {
			b.WriteByte(' ')
		}
		lower = unicode.IsLower(r) || unicode.IsDigit(r)
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			r = ' '
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return strings.Fields(b.String())
}

// command reads one command of a line. raw: its words with its redirections and what stands before its name; words: from its
// name on, none for an assignment alone or a loop's header; unread: the line could not be split, so any word counts.
func (s *protectionScan) command(raw []shellWord, words []shellWord, here workDirs, unread bool) {
	if s == nil || s.found != "" {
		return
	}
	at := writePlace{dirs: append(append([]string{}, here.dirs...), s.check.Cwd), known: here.known && len(here.dirs) > 0}
	if unread {
		for _, w := range raw {
			s.operand(w, at, true)
		}
		return
	}
	targets := redirectTargets(raw)
	for _, w := range targets {
		s.path(w, w.text, at, true)
	}
	plain := dropRedirects(raw)
	name, args := "", []shellWord(nil)
	if len(words) > 0 {
		name, args = strings.ToLower(path.Base(strings.TrimPrefix(words[0].text, "="))), words[1:]
	}
	before := s.mentioned
	// A wrapper may run it in another folder (env -C .claude tee hooks/x), which its words before the name say.
	s.mentions(plain[:max(len(plain)-len(words), 0)], name == "" || !at.known, at)
	if declareCommands[name] {
		s.mentions(args, false, at)
		return
	}
	if (name == "cd" || name == "pushd" || name == "chdir") && hasDynamic(args) {
		s.mentions(args, true, at)
	}
	reads := name == "" || onlyReadsFiles(name, args)
	// A protection kept in a variable or a loop is written by the command that is given it, which only says $F; so is one
	// under a folder the rules cannot place (cd "$X/.claude").
	lost := !at.known && (len(targets) > 0 || !reads)
	if s.mentioned != "" && (lost || hasDynamic(targets) || !reads && (hasDynamic(args) || s.mentioned != before)) {
		s.note(s.mentioned)
	}
	if name == "" {
		return
	}
	if detail := agentCommand(name, args); detail != "" {
		s.note(detail)
		return
	}
	s.scriptWrites(name, args, at)
	if reads {
		// An option may still name a file to write (git diff --output=…).
		for _, w := range args {
			if strings.HasPrefix(w.text, "-") && !leavesOut(name, w.text) {
				s.operand(w, at, false)
			}
		}
		return
	}
	s.copies(name, args, at)
	for _, w := range writtenOperands(name, args) {
		s.operand(w, at, fileWriters[name])
	}
}

// mentions keeps the protection an assignment names, or any word of a loop's header (header).
func (s *protectionScan) mentions(words []shellWord, header bool, at writePlace) {
	found, at := s.found, writePlace{at.dirs, at.known, true}
	for _, w := range words {
		name, value, assigns := strings.Cut(w.text, "=")
		switch {
		case assigns && !movesConfig(name):
			s.path(w, value, at, false)
		case !assigns && header:
			s.path(w, w.text, at, false)
		}
	}
	if s.found != found {
		s.found, s.mentioned = found, s.found
	}
}

func hasDynamic(words []shellWord) bool {
	for _, w := range words {
		if w.dynamic {
			return true
		}
	}
	return false
}

// movesConfig: an assignment that only says which folder an agent uses (CODEX_HOME=~/.codex codex …).
func movesConfig(name string) bool {
	for _, v := range configDirVars {
		if name == v {
			return true
		}
	}
	return false
}

// writePlace is where a command may write from: the folders it may run in. known: it runs in one of them. held: the words
// are kept for a later command (an assignment, a loop's header), so a skill's whole folder is ordinary work there, and its
// SKILL.md is caught by its name.
type writePlace struct {
	dirs  []string
	known bool
	held  bool
}

// The commands whose operands are the files they write, move or remove.
var fileWriters = setOf("tee", "cp", "gcp", "mv", "gmv", "ln", "gln", "install", "ginstall", "rsync", "scp", "ditto", "dd",
	"touch", "truncate", "sed", "gsed", "rm", "unlink", "rmdir", "chmod", "chown", "patch", "sponge")

// The commands that give a file, or a folder, a new name or a copy.
var fileCopiers = setOf("cp", "gcp", "mv", "gmv", "ln", "gln", "install", "ginstall", "rsync", "scp", "ditto")

// The commands that write no file their operands name. mkdir is one: an empty folder protects nothing and allows nothing.
var fileReaders = setOf("cat", "head", "tail", "ls", "ll", "stat", "file", "wc", "grep", "egrep", "fgrep", "rg", "ag", "fd",
	"fdfind", "diff", "cmp", "comm", "cut", "nl", "od", "hexdump", "strings", "md5", "md5sum", "shasum", "sha1sum",
	"sha256sum", "cksum", "jq", "gojq", "test", "[", "[[", "echo", "printf", "true", "false", ":", "cd", "pushd", "popd",
	"chdir", "pwd", "basename", "dirname", "realpath", "readlink", "du", "df", "bat", "column", "fold", "paste", "join",
	"which", "type", "less", "more", "mkdir", "shellcheck", "awk", "gawk", "mawk", "nawk")

var gitReaders = setOf("status", "diff", "log", "show", "blame", "grep", "add", "stage", "commit", "ls-files", "ls-tree",
	"rev-parse", "cat-file", "check-ignore", "push", "fetch", "branch", "reflog", "shortlog", "describe", "diff-tree",
	"merge-base", "rev-list")

func onlyReadsFiles(name string, args []shellWord) bool {
	switch name {
	case "git":
		for i := 0; i < len(args); i++ {
			switch {
			case gitValueOptions[args[i].text]:
				i++
			case !strings.HasPrefix(args[i].text, "-"):
				return gitReaders[args[i].text]
			}
		}
		return true
	case "sed", "gsed":
		for _, a := range args {
			if strings.HasPrefix(a.text, "--i") || strings.HasPrefix(a.text, "-") && !strings.HasPrefix(a.text, "--") && strings.Contains(a.text, "i") {
				return false
			}
		}
		return true
	case "find":
		for _, a := range args {
			if strings.HasPrefix(a.text, "-fprint") || a.text == "-fls" {
				return false
			}
		}
		return true
	case "tree", "sort":
		for _, a := range args {
			if strings.HasPrefix(a.text, "--o") || strings.HasPrefix(a.text, "-") && !strings.HasPrefix(a.text, "--") && strings.Contains(a.text, "o") {
				return false
			}
		}
		return true
	case "gawk", "awk":
		for _, a := range args {
			if strings.Contains(a.text, "inplace") {
				return false
			}
		}
	}
	// PowerShell's cmdlets are no program of another shell.
	return fileReaders[name] || psReaders[name]
}

// scriptWrites reads what a sed or an awk program writes: sed's w command and flag, a file name quoted in awk.
func (s *protectionScan) scriptWrites(name string, args []shellWord, at writePlace) {
	switch name {
	case "sed", "gsed":
		for _, a := range args {
			for i, r := range a.text {
				if r == 'w' || r == 'W' {
					target, _, _ := strings.Cut(a.text[i+1:], "\n")
					s.path(a, target, at, false)
				}
			}
		}
	case "awk", "gawk", "mawk", "nawk":
		for _, a := range args {
			if !strings.Contains(a.text, ">") {
				continue
			}
			for _, part := range strings.FieldsFunc(a.text, func(r rune) bool { return strings.ContainsRune("\"(){};> \t\n", r) }) {
				s.path(a, part, at, false)
			}
		}
	}
}

// writtenOperands drops what a command only reads: what it is told to leave out, the script an interpreter runs, cp's
// sources.
func writtenOperands(name string, args []shellWord) []shellWord {
	_, interpreter := interpreterOf(name)
	script := interpreter || inlineShells[name] || name == "source" || name == "."
	var out []shellWord
	target := false
	for i := 0; i < len(args); i++ {
		t := args[i].text
		if leavesOut(name, t) {
			if !strings.Contains(t, "=") {
				i++
			}
			continue
		}
		if script && !strings.HasPrefix(t, "-") {
			script = false
			continue
		}
		target = target || isTargetOption(t)
		out = append(out, args[i])
	}
	if (name == "cp" || name == "gcp") && !target && len(out) > 1 {
		return out[len(out)-1:]
	}
	return out
}

// The options whose value is what to leave out, by their exact names: one that only looks like them takes no value, and the
// word after it is an operand.
var excludeOptions = setOf("--exclude", "--exclude-dir", "--exclude-pattern", "--ignore-pattern", "--ignore-dir")

func leavesOut(name string, option string) bool {
	opt, _, _ := strings.Cut(option, "=")
	return excludeOptions[opt] && (!fileWriters[name] || name == "rsync")
}

// copies reads the names a copy, a move or a link makes: cp /x/settings.json .claude is .claude/settings.json, and a folder
// copied with its content brings the settings it holds.
func (s *protectionScan) copies(name string, args []shellWord, at writePlace) {
	if !fileCopiers[name] {
		return
	}
	var operands, dests []shellWord
	for i := 0; i < len(args); i++ {
		t := args[i].text
		switch {
		case leavesOut(name, t):
			if !strings.Contains(t, "=") {
				i++
			}
		case !strings.HasPrefix(t, "-"):
			operands = append(operands, args[i])
		case isTargetOption(t):
			// cp -t dir, -tdir, --target-directory=dir: the folder may be any word, or in this one.
			dests = append(dests, args...)
			if _, dir, ok := strings.Cut(t, "="); ok {
				dests = append(dests, shellWord{text: dir, dynamic: args[i].dynamic})
			} else if at := strings.IndexByte(t, 't'); !strings.HasPrefix(t, "--") && at+1 < len(t) {
				dests = append(dests, shellWord{text: t[at+1:], dynamic: args[i].dynamic})
			}
		}
	}
	if len(operands) > 1 {
		dests = append(dests, operands[len(operands)-1])
	}
	for _, dest := range dests {
		if strings.HasPrefix(dest.text, "-") {
			continue
		}
		home := s.agentsReadIn(dest.text, at)
		for _, src := range operands {
			if src == dest {
				continue
			}
			s.path(shellWord{dynamic: src.dynamic || dest.dynamic}, strings.TrimRight(dest.text, "/")+"/"+path.Base(src.text), at, true)
			if home && (strings.HasSuffix(src.text, "/") || strings.HasSuffix(src.text, "/.") || src.text == ".") {
				s.contents(src.text, at)
			}
		}
	}
}

func isTargetOption(option string) bool {
	if strings.HasPrefix(option, "--") {
		return strings.HasPrefix(option, "--t")
	}
	return strings.HasPrefix(option, "-") && strings.Contains(option, "t")
}

// agentsReadIn tells whether a folder is one agents read their settings in: the home folder, the session's, or one above it.
func (s *protectionScan) agentsReadIn(dest string, at writePlace) bool {
	home, cwd := placeNames(followLinks(s.check.Home)), placeNames(followLinks(s.check.Cwd))
	for _, dir := range at.dirs {
		p := expandHome(s.expandKnownVars(dest), s.check.Home)
		if !filepath.IsAbs(p) {
			p = dir + "/" + p
		}
		names := placeNames(followLinks(p))
		_, holdsHome := under(home, names)
		_, holdsCwd := under(cwd, names)
		if holdsHome || holdsCwd {
			return true
		}
	}
	return false
}

// contents notes the settings a folder holds, when its content is copied.
func (s *protectionScan) contents(src string, at writePlace) {
	for _, dir := range at.dirs {
		p := expandHome(s.expandKnownVars(src), s.check.Home)
		if !filepath.IsAbs(p) {
			p = filepath.Join(dir, p)
		}
		for _, names := range []map[string]bool{agentFolders, agentLooseFiles} {
			for n := range names {
				if _, err := os.Lstat(filepath.Join(p, n)); err == nil {
					s.note(strings.TrimRight(src, "/.") + "/" + n)
				}
			}
		}
	}
}

// operand reads a word that may name a file: whole, after an option's name or a host.
func (s *protectionScan) operand(w shellWord, at writePlace, writes bool) {
	t := w.text
	s.path(w, t, at, writes)
	if eq := strings.IndexByte(t, '='); eq >= 0 {
		s.path(w, t[eq+1:], at, writes)
	}
	if strings.HasPrefix(t, "-") && !strings.HasPrefix(t, "--") && len(t) > 2 {
		s.path(w, t[2:], at, writes)
		if i := strings.IndexAny(t, "./~$"); i > 2 {
			s.path(w, t[i:], at, writes)
		}
	}
	if colon := strings.LastIndexByte(t, ':'); colon >= 0 && !strings.Contains(t, "://") {
		s.path(w, t[colon+1:], at, writes)
	}
}

// path notes a file a command names when it is a protection. writes: the command is known to write it, so a name that says
// settings is enough where the folder is not known, and an escape the rules do not decode asks.
func (s *protectionScan) path(w shellWord, text string, at writePlace, writes bool) {
	text = strings.TrimSpace(text)
	if s.found != "" || text == "" {
		return
	}
	if writes && w.escaped && codeEscape(text) {
		s.note(text)
		return
	}
	names, ok := expandBraces(text)
	if !ok {
		s.note(text)
		return
	}
	for _, p := range names {
		if !writes && s.isSentence(p, at.dirs) {
			continue
		}
		if s.touches(p, at.dirs, !at.held) || isPattern(p) && s.matchTouches(p, at.dirs) {
			s.note(p)
			return
		}
		if !writes || !w.dynamic && (at.known || filepath.IsAbs(p) || strings.HasPrefix(p, "~")) {
			continue
		}
		rest := strings.Split(p, "/")
		for i := len(rest) - 1; i >= 0; i-- {
			if strings.ContainsAny(rest[i], "$`") {
				rest = rest[i+1:]
				break
			}
		}
		if last := foldPath(strings.Join(rest, "/")); len(rest) > 0 && len(last) == 1 && isSettingsFile(last[0]) {
			s.note(p)
			return
		}
	}
}

// matchTouches reads the files a pattern matches now.
func (s *protectionScan) matchTouches(pattern string, dirs []string) bool {
	pattern = expandHome(s.expandKnownVars(pattern), s.check.Home)
	if filepath.IsAbs(pattern) {
		dirs = []string{"/"}
	}
	for _, dir := range dirs {
		if !filepath.IsAbs(dir) {
			continue
		}
		matches, _ := globPaths(filepath.Join(dir, pattern))
		for _, m := range matches {
			if s.touches(m, nil, true) {
				return true
			}
		}
	}
	return false
}

const maxBraceWords = 256

// expandBraces returns the words a brace list makes (.claude/{settings,x}.json), ok false when there are too many. A text
// with a blank or a quote in it was quoted (JSON): the shell expands nothing there.
func expandBraces(text string) ([]string, bool) {
	words := []string{text}
	if strings.ContainsAny(text, " \t\n\"'") {
		return words, true
	}
	for i := 0; i < len(words); {
		pre, items, post, ok := braceList(words[i])
		if !ok {
			i++
			continue
		}
		made := make([]string, 0, len(items))
		for _, item := range items {
			made = append(made, pre+item+post)
		}
		words = append(words[:i], append(made, words[i+1:]...)...)
		if len(words) > maxBraceWords {
			return nil, false
		}
	}
	return words, true
}

// braceList reads the first list of a word that holds no other one.
func braceList(text string) (pre string, items []string, post string, ok bool) {
	open := -1
	for i := 0; i < len(text); i++ {
		switch text[i] {
		case '{':
			open = i
			if i > 0 && text[i-1] == '$' {
				open = -1
			}
		case '}':
			if open >= 0 && strings.Contains(text[open:i], ",") {
				return text[:open], strings.Split(text[open+1:i], ","), text[i+1:], true
			}
			open = -1
		}
	}
	return "", nil, "", false
}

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
		out = append(out, w)
	}
	return out
}

// The agents' own programs, whose commands change their settings without naming a file.
var agentPrograms = setOf("claude", "codex", "kimi", "gemini", "qwen", "opencode", "copilot", "cursor-agent", "grok", "vibe", "agy")

var agentSettingCommands = setOf("config", "mcp", "plugin", "plugins", "features", "hooks", "permissions", "extensions", "trust")

var agentSettingReads = setOf("", "list", "ls", "get", "show", "status", "details", "help", "-h", "--help", "validate")

// agentCommand says what an agent's own program changes of its protections (claude mcp add, codex features enable), or that
// it starts without them, "" for anything else.
func agentCommand(name string, args []shellWord) string {
	if !agentPrograms[name] {
		return ""
	}
	first := ""
	for i, a := range args {
		t := a.text
		lower := strings.ToLower(t)
		if strings.Contains(lower, "dangerously") || strings.Contains(lower, "bypasspermissions") || lower == "--yolo" || lower == "danger-full-access" {
			return name + " " + t
		}
		if first != "" || strings.HasPrefix(t, "-") {
			continue
		}
		first = t
		if !agentSettingCommands[t] {
			continue
		}
		next := ""
		if i+1 < len(args) {
			next = args[i+1].text
		}
		if !agentSettingReads[next] {
			return name + " " + t + " " + next
		}
	}
	return ""
}

// reportedProtections are what the launcher says a run uses: its folder, and the settings files MoltenTerm wrote for it.
func reportedProtections(report molten.AgentIntegrationReport) (dirs []string, files []string) {
	if report.ConfigDir != nil && *report.ConfigDir != "" {
		dirs = append(dirs, *report.ConfigDir)
	}
	for _, file := range []string{report.Settings, report.McpConfig} {
		if file != "" {
			files = append(files, file)
		}
	}
	return dirs, files
}
