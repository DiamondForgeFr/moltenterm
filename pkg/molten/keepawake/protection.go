// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// The files that hold an agent's own protections (#3217): its settings, permissions, sandbox, hooks, rules, agents, commands,
// skills and MCP servers. A write to one is the developer's to allow, each time: no coffee, no autonomous mode and no
// automatic approval by Brokk does it. A window may allow it, as for the sandbox.
//
// It matters at once: Claude Code "watches your settings files and reloads them when they change, so it applies most edits
// to the running session without a restart, including edits to permissions, hooks" (code.claude.com/docs/en/settings, "When
// edits take effect"). For any other agent nothing is taken for granted.
//
// The rules stop an accident and an agent led astray, not a program made to get past them. Only what an agent reads counts:
// the folders of the project it works in, of the folders above it, of the home folder, and the ones moved elsewhere. Notes
// beside the settings, and the examples of another tree, are ordinary work.

const reasonProtection = "may change an agent's own protections: "

const (
	// The longest path a file system takes, and its longest name.
	maxProtectedPath = 4096
	maxFileName      = 255
	// How many folders, of all the paths of one request, are looked up, and how many entries of the agents' folders are read
	// for it: a request past the first asks.
	maxFoldersRead = 40000
	maxEntriesRead = 4096
)

// The folders agents keep their settings in, in a project or in the home folder. Every agent's is protected from every
// agent. Names here and below are as foldName writes them.
var agentFolders = setOf(".claude", ".codex", ".kimi-code", ".kimi", ".gemini", ".qwen", ".opencode", ".copilot", ".cursor",
	".grok", ".vibe", ".agents", ".agent", ".antigravity")

// The same, one folder down.
var agentSubfolders = map[string]map[string]bool{
	".config": setOf("opencode", "cursor", "claude", "codex", "kimi", "gemini", "github-copilot", "copilot", "grok", "vibe"),
	".github": setOf("hooks", "copilot"),
}

// The settings files beside those folders.
var agentLooseFiles = setOf(".claude.json", ".mcp.json", "opencode.json", "opencode.jsonc")

// The folders of an agent's folder whose whole content is protected, the usual ones for a hook's scripts included. skills is
// read apart (protectedEntry).
var settingsFolderNames = setOf("hooks", "rules", "agents", "agent", "commands", "command", "plugins", "plugin", "extensions",
	"policies", "classifiers", "managed-settings.d", "hooks.d", "scripts", "lib", "utils", "helpers")

// A file directly in an agent's folder is protected when it may be settings or run as a hook, one a later version adds
// included.
var settingsExtensions = setOf(".json", ".jsonc", ".toml", ".yml", ".yaml", ".rules", ".sh", ".bash", ".zsh", ".js", ".mjs",
	".cjs", ".ts", ".py", ".rb", ".pl", ".ps1")

// The files there that change nothing an agent may do.
var ordinaryFiles = setOf("launch.json", "keybindings.json")

// The names that say settings in a folder that holds other work too (CLAUDE_CONFIG_DIR set to the home folder).
var settingsFileNames = setOf("settings.json", "settings.local.json", "hooks.json", "config.toml", "cli-config.json",
	"permissions.json", "sandbox.json", "trustedfolders.json", "hooks", "rules", "agents", "commands", "plugins")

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

// foldPath is a path's names. The data volume of macOS is seen without its own name too.
func foldPath(p string) []string {
	parts := strings.Split(path.Clean(p), "/")
	names := make([]string, 0, len(parts))
	for _, part := range parts {
		if name := foldName(part); name != "" {
			names = append(names, name)
		}
	}
	if rest, ok := under(names, []string{"system", "volumes", "data"}); ok {
		return rest
	}
	return names
}

// under returns what is left of names under dir.
func under(names []string, dir []string) ([]string, bool) {
	if len(names) < len(dir) || !slices.Equal(names[:len(dir)], dir) {
		return nil, false
	}
	return names[len(dir):], true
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

// protectedEntry tells whether what is under an agent's folder is one of its protections. folders: a command names it, so the
// whole folder, or a skill's, may be meant. A skill is ordinary work, but its SKILL.md may allow tools and declare hooks.
func protectedEntry(rest []string, folders bool) bool {
	if len(rest) == 0 {
		return folders
	}
	name := rest[0]
	switch {
	case name == "skills":
		return folders && len(rest) <= 2 || nameIn(rest[len(rest)-1], setOf("skill.md"))
	case nameIn(name, settingsFolderNames):
		return true
	case len(rest) > 1:
		return false
	}
	return isPattern(name) || settingsExtensions[path.Ext(name)] && !ordinaryFiles[name]
}

// agentsEntry tells whether names, as seen from a folder agents read, is a protection.
func agentsEntry(names []string, folders bool) bool {
	if len(names) == 0 {
		return false
	}
	if nameIn(names[0], agentFolders) && protectedEntry(names[1:], folders) || len(names) == 1 && nameIn(names[0], agentLooseFiles) {
		return true
	}
	if len(names) > 1 {
		for parent, children := range agentSubfolders {
			if nameIn(names[0], map[string]bool{parent: true}) && nameIn(names[1], children) && protectedEntry(names[2:], folders || parent == ".github" && len(names) > 2) {
				return true
			}
		}
	}
	return false
}

// namesProtection reads a path whose folder is not known: any of its folders may be one agents read.
func namesProtection(names []string, folders bool) bool {
	for i := range names {
		if agentsEntry(names[i:], folders) {
			return true
		}
	}
	return false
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

// protectedPlaces is where the agents' settings are on this computer. bases: the folders agents read them in; dirs: the
// folders moved elsewhere, or that a link leads to; paths and files: the files a link leads to, by name and by what they are.
type protectedPlaces struct {
	bases [][]string
	dirs  [][]string
	paths [][]string
	files []os.FileInfo
	// read: the entries read so far; past maxEntriesRead, the links of the folders left are not followed.
	read int
	// anywhere: the project's folders are not all known, so the name alone of a path tells.
	anywhere bool
}

func makeProtectedPlaces(c PermissionCheck) *protectedPlaces {
	places := &protectedPlaces{anywhere: !filepath.IsAbs(c.Cwd)}
	var bases []string
	if c.Home != "" {
		bases = append(bases, c.Home)
	}
	if filepath.IsAbs(c.Cwd) {
		for dir := filepath.Clean(c.Cwd); ; dir = filepath.Dir(dir) {
			bases = append(bases, dir)
			main, ok := mainCheckout(dir)
			places.anywhere = places.anywhere || !ok
			if main != "" {
				bases = append(bases, main)
			}
			if dir == filepath.Dir(dir) {
				break
			}
		}
	}
	for _, base := range bases {
		places.bases = append(places.bases, foldPath(base), foldPath(followLinks(base)))
		for name := range agentFolders {
			places.addFolder(filepath.Join(base, name))
		}
		for parent, children := range agentSubfolders {
			for name := range children {
				places.addFolder(filepath.Join(base, parent, name))
			}
		}
		for name := range agentLooseFiles {
			places.addFile(filepath.Join(base, name))
		}
	}
	for _, dir := range append(append([]string{}, managedDirs...), c.ConfigDirs...) {
		dir = expandHome(dir, c.Home)
		if !filepath.IsAbs(dir) {
			if !filepath.IsAbs(c.Cwd) {
				continue
			}
			dir = filepath.Join(c.Cwd, dir)
		}
		if places.holdsBase(foldPath(followLinks(dir))) {
			for name := range settingsFileNames {
				places.paths = append(places.paths, append(foldPath(followLinks(dir)), name))
				places.addFile(filepath.Join(dir, name))
			}
			continue
		}
		places.dirs = append(places.dirs, foldPath(followLinks(dir)))
		places.addFolder(dir)
	}
	for _, file := range c.ProtectedFiles {
		if filepath.IsAbs(file) {
			places.paths = append(places.paths, foldPath(followLinks(file)))
			places.addFile(file)
		}
	}
	return places
}

// mainCheckout is the main checkout of the linked worktree that starts in dir, whose settings an agent reads too; "" when
// none does. ok is false when what says it cannot be read or is not what git writes.
func mainCheckout(dir string) (main string, ok bool) {
	gitDir := filepath.Join(dir, ".git")
	info, err := os.Stat(gitDir)
	if err != nil {
		_, err = os.Lstat(gitDir)
		return "", errors.Is(err, fs.ErrNotExist)
	}
	if !info.IsDir() {
		said, isGit := strings.CutPrefix(readShort(gitDir), "gitdir:")
		if gitDir = strings.TrimSpace(said); !isGit || gitDir == "" {
			return "", false
		}
		if !filepath.IsAbs(gitDir) {
			gitDir = filepath.Join(dir, gitDir)
		}
	}
	if _, err := os.Lstat(filepath.Join(gitDir, "commondir")); err != nil {
		// A whole repository, or a submodule's, which the folders above hold.
		_, err := os.Stat(filepath.Join(gitDir, "HEAD"))
		return "", err == nil && filepath.Base(filepath.Dir(gitDir)) != "worktrees" || info.IsDir()
	}
	common := strings.TrimSpace(readShort(filepath.Join(gitDir, "commondir")))
	if common != "" && !filepath.IsAbs(common) {
		common = filepath.Join(gitDir, common)
	}
	if filepath.Base(common) != ".git" {
		return "", false
	}
	return filepath.Dir(common), true
}

// readShort is the text of a small file, "" for anything else.
func readShort(file string) string {
	if info, err := os.Stat(file); err != nil || !info.Mode().IsRegular() || info.Size() > maxProtectedPath {
		return ""
	}
	text, _ := os.ReadFile(file)
	return string(text)
}

// holdsBase tells whether a folder is, or holds, one agents read their settings in.
func (places *protectedPlaces) holdsBase(names []string) bool {
	return slices.ContainsFunc(places.bases, func(base []string) bool {
		_, ok := under(base, names)
		return ok
	})
}

func (places *protectedPlaces) entries(dir string) []string {
	if places.read >= maxEntriesRead {
		return nil
	}
	f, err := os.Open(dir)
	if err != nil {
		return nil
	}
	defer f.Close()
	names, _ := f.Readdirnames(maxEntriesRead - places.read)
	places.read += len(names)
	return names
}

func (places *protectedPlaces) addFolder(dir string) {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return
	}
	places.dirs = append(places.dirs, foldPath(followLinks(dir)))
	for _, name := range places.entries(dir) {
		file, folded := filepath.Join(dir, name), foldName(name)
		switch {
		case folded == "skills":
			for _, skill := range places.entries(file) {
				places.addFile(filepath.Join(file, skill, "SKILL.md"))
			}
			continue
		case !protectedEntry([]string{folded}, false):
			continue
		}
		places.addFile(file)
		if settingsFolderNames[folded] {
			for _, child := range places.entries(file) {
				places.addFile(filepath.Join(file, child))
			}
		}
	}
}

// addFile keeps a protected file, or folder, under the name its links lead to, and as the file it is.
func (places *protectedPlaces) addFile(file string) {
	info, err := os.Stat(file)
	if target := followLinks(file); target != "" && target != filepath.Clean(file) {
		if _, missing := os.Lstat(file); missing == nil {
			places.paths = append(places.paths, foldPath(target))
		}
	}
	if err == nil {
		places.files = append(places.files, info)
	}
}

func (places *protectedPlaces) holds(names []string, folders bool) bool {
	for _, base := range places.bases {
		if rest, ok := under(names, base); ok && agentsEntry(rest, folders) {
			return true
		}
	}
	for _, dir := range places.dirs {
		rest, ok := under(names, dir)
		if ok && protectedEntry(rest, folders) {
			return true
		}
	}
	return slices.ContainsFunc(places.paths, func(p []string) bool {
		_, ok := under(names, p)
		return ok
	})
}

// protectionScan reads one request for a write to a protection. The deny list walks a command line and hands each command to
// the scan (protectioncommand.go); the deny list's own reasons still come first.
type protectionScan struct {
	check  PermissionCheck
	places *protectedPlaces
	// found: the path, or the setting, that asks.
	found string
	// carried: a protection some command of the line names without writing it, whose name may reach another one. blind: a
	// command of the line writes what its own words do not say. Both together ask.
	carried string
	blind   bool
	// arrays: the line sets an array, whose words are read as a command.
	arrays bool
	// recalls: the line takes up the last word of a command before it.
	recalls bool
	// flows: what a command of the line prints may reach another one (a pipe, a file, a substitution).
	flows bool
	// text: the lines read so far; set: whether one of them gives a variable its value. looked: the folders of the paths looked
	// up so far.
	text   string
	set    map[string]bool
	looked int
}

func (s *protectionScan) note(detail string) {
	if s.found == "" {
		s.found = detail
	}
}

func (s *protectionScan) carry(detail string) {
	if s.carried == "" {
		s.carried = detail
	}
}

func (s *protectionScan) result() string {
	if s.found == "" && s.blind {
		return s.carried
	}
	return s.found
}

// touches tells whether a path is a protection's, from any of the folders it may be relative to.
func (s *protectionScan) touches(p string, dirs []string, folders bool) bool {
	p = strings.ReplaceAll(strings.TrimSpace(p), "\\", "/")
	if !s.look(p) {
		return true
	}
	if p == "" || strings.ContainsRune(p, 0) {
		return false
	}
	if strings.HasPrefix(strings.ToLower(p), "file:") {
		if u, err := url.Parse(p); err == nil && u.Path != "" {
			p = u.Path
		}
	}
	if len(p) > maxProtectedPath {
		p = path.Clean(p)
		// No file has such a name: a text, not a path.
		if slices.ContainsFunc(strings.Split(p, "/"), func(name string) bool { return len(name) > maxFileName }) {
			return false
		}
		if len(p) > maxProtectedPath {
			return true
		}
	}
	if m := configVar.FindStringSubmatch(p); m != nil && protectedEntry(foldPath(m[1]), folders) {
		return true
	}
	p = s.known(p)
	if s.places == nil {
		s.places = makeProtectedPlaces(s.check)
	}
	if i := strings.IndexAny(p, "$`"); i >= 0 {
		// What the shell puts there is not known: the names after it, and the folder before it.
		last := strings.LastIndexAny(p, "$`")
		if _, after, ok := strings.Cut(p[last:], "/"); ok && namesProtection(foldPath(strings.ReplaceAll(after, "}", "")), folders) {
			return true
		}
		if slash := strings.LastIndexByte(p[:i], '/'); slash > 0 && s.touches(p[:slash], dirs, true) {
			return true
		}
	}
	placed := false
	for _, raw := range s.placed(p, dirs) {
		if !filepath.IsAbs(raw) {
			continue
		}
		placed = true
		if !s.look(raw) {
			return true
		}
		real := followLinks(raw)
		if real == "" || s.places.anywhere && namesProtection(foldPath(raw), folders) || s.places.holds(foldPath(raw), folders) || s.places.holds(foldPath(real), folders) {
			return true
		}
		if info, err := os.Stat(real); err == nil && !info.IsDir() && slices.ContainsFunc(s.places.files, func(f os.FileInfo) bool { return os.SameFile(info, f) }) {
			return true
		}
	}
	return !placed && namesProtection(foldPath(p), folders)
}

// look counts what reading a path costs, by its folders and its length. Past the bound the request asks at once.
func (s *protectionScan) look(p string) bool {
	s.looked += 1 + strings.Count(p, "/") + len(p)/256
	if s.looked > maxFoldersRead {
		s.note(clipDetail(p))
	}
	return s.looked <= maxFoldersRead
}

// placed is a path from each folder it may be relative to, with what the rules know of its variables.
func (s *protectionScan) placed(p string, dirs []string) []string {
	p = s.known(p)
	if filepath.IsAbs(p) {
		return []string{p}
	}
	var out []string
	for _, dir := range dirs {
		if !slices.Contains(out, dir+"/"+p) {
			out = append(out, dir+"/"+p)
		}
	}
	return out
}

// A variable that holds an agent's folder, and what follows it ($CODEX_HOME/config.toml, ${CODEX_HOME:-x}/…).
var configVar = regexp.MustCompile(`(?i)[$%](?:env:|\{)?(?:` + strings.Join(configDirVars, "|") + `)(?:%|[^\w}][^}]*\}|\})?(/.*|$)`)

var knownVar = regexp.MustCompile(`^\$(?:HOME|\{HOME\}|PWD|\{PWD\}|TMPDIR|\{TMPDIR\}|env:USERPROFILE|\(pwd\))(/|$)`)

// known expands the home folder and the few variables whose value the rules know, at the start of a path.
func (s *protectionScan) known(p string) string {
	if m := knownVar.FindStringSubmatchIndex(p); m != nil {
		value := s.check.Home
		if strings.Contains(strings.ToUpper(p[:m[2]]), "PWD") {
			// From each folder the line may have moved to.
			value = "."
		} else if strings.Contains(p[:m[2]], "TMPDIR") {
			value = strings.Join(s.check.TempDirs[:min(1, len(s.check.TempDirs))], "")
		}
		if value != "" {
			return value + p[m[2]:]
		}
	}
	return expandHome(p, s.check.Home)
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
				if mode, isText := value.(string); value != nil && (!isText || mode != "acceptEdits" && !askingModes[mode]) {
					s.note("mode " + mode)
				}
			}
		}
	case strings.EqualFold(c.Tool, "Config"):
		// Claude Code's own tool for its settings, where a version has it.
		s.note(c.Tool)
	case fileTools[c.Tool] || shellTools[strings.ToLower(c.Tool)] || harmlessTools[c.Tool] || onlyReads(c.Tool):
	default:
		s.arguments("", c.Input, dirs, 0)
	}
}

// The modes in which what an agent may not do still asks, or is refused.
var askingModes = setOf("", "default", "manual", "plan", "dontAsk")

var fileWriteTools = setOf("Edit", "Write", "MultiEdit", "NotebookEdit")

var filePathKeys = setOf("filepath", "path", "notebookpath")

// The agents' own tools that change no file, whatever they name.
var harmlessTools = setOf("WebSearch", "WebFetch", "SendUserFile", "ToolSearch", "TodoWrite", "Skill", "SendMessage",
	"TaskCreate", "TaskUpdate")

// The arguments that hold a text, not a path. A patch in one is read all the same.
var textKeys = []string{"text", "content", "title", "query", "prompt", "description", "body", "message", "pattern", "url", "str"}

func (s *protectionScan) arguments(key string, value any, dirs []string, depth int) {
	if depth > maxInputDepth {
		s.note(s.check.Tool)
		return
	}
	switch v := value.(type) {
	case map[string]any:
		for name, item := range v {
			// A map of files holds their paths as its keys.
			s.arguments("", name, dirs, depth+1)
			s.arguments(sandboxOptionName(name), item, dirs, depth+1)
		}
	case []any:
		for _, item := range v {
			s.arguments(key, item, dirs, depth+1)
		}
	case string:
		v = strings.TrimSpace(v)
		for _, file := range diffFiles(v) {
			if s.touches(file, dirs, false) {
				s.note(file)
			}
		}
		isText := strings.Contains(v, "\n") || webAddress(v) || slices.ContainsFunc(textKeys, func(k string) bool { return strings.Contains(key, k) })
		if !isText && s.touches(v, dirs, false) {
			s.note(v)
		}
	}
}

func webAddress(text string) bool {
	lower := strings.ToLower(strings.TrimSpace(text))
	return slices.ContainsFunc([]string{"http://", "https://", "ws://", "wss://"}, func(p string) bool { return strings.HasPrefix(lower, p) })
}

// diffFiles are the files a patch in any of the two forms names.
func diffFiles(text string) []string {
	if !strings.Contains(text, "\n") {
		return nil
	}
	var files []string
	for _, f := range patchFiles(text) {
		files = append(files, f.path)
	}
	for _, line := range strings.Split(text, "\n") {
		for _, marker := range []string{"+++ ", "--- ", "rename to ", "copy to "} {
			if file, ok := strings.CutPrefix(strings.TrimSpace(line), marker); ok {
				file, _, _ = strings.Cut(file, "\t")
				files = append(files, file, strings.TrimPrefix(strings.TrimPrefix(file, "a/"), "b/"))
			}
		}
	}
	return files
}
