// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"cmp"
	"os"
	"path"
	"path/filepath"
	"slices"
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
	// How many $(…) a command line may hold before it stays with the person (#2888).
	maxSubstitutions = 256
	// How many folders a command may run in before the line stays with the person (#3217): each is looked at in turn.
	maxWorkDirs    = 64
	reasonManyDirs = "too many folders"
	// How many characters the rules read of one request, each as many times as they come back to it (readWork), what they look
	// up on the disk being counted in characters too. An ordinary command is read a few times whatever its length; one that
	// makes the rules read its end again and again, or look up thousands of paths, stays with the person, in about a second.
	maxReadWork   = 6_000_000
	reasonTooMuch = "a text too long to be read whole"
	// What a look at one file or folder counts for, and the name of one in a folder that is listed.
	lookUpWork = 60
	nameWork   = 12
	// What comparing one path with the session's folder and the temporary ones counts for, its look-ups aside.
	pathWork = 250
	// What asking git for the branch of a folder counts for: it starts a program.
	branchWork = 100_000
)

// reasonQuestionUnread is a question the conversation view cannot show in full (a text past the limits of
// pkg/molten/agentquestion, a choice twice, a shape it does not know): never answered from there, never guessed at.
const reasonQuestionUnread = "a question MoltenTerm cannot show in full"

// The tools whose request is a question to the person: approving it would answer it with nothing. request_user_input is
// Codex's own (#3071): no hook of Codex is documented to carry it, and if one ever did, no coffee and no mode may approve it.
var questionTools = map[string]bool{"AskUserQuestion": true, "ExitPlanMode": true, "request_user_input": true}

// The tools whose input names a file to read or write.
var fileTools = map[string]bool{"Read": true, "Edit": true, "Write": true, "MultiEdit": true, "NotebookEdit": true, "Grep": true, "Glob": true}

var fileInputKeys = []string{"file_path", "path", "notebook_path"}

var mainBranches = map[string]bool{"main": true, "master": true, "develop": true, "trunk": true}

// Programs that run the next word as the command. builtin, noglob, nocorrect and - are zsh's precommand modifiers;
// busybox and arch run the program they are given (#2888).
var commandWrappers = map[string]bool{"sudo": true, "env": true, "command": true, "nice": true, "nohup": true, "time": true,
	"exec": true, "doas": true, "timeout": true, "caffeinate": true, "stdbuf": true, "builtin": true, "noglob": true,
	"nocorrect": true, "-": true, "busybox": true, "arch": true}

// The wrappers' options that take the next word as their value (sudo -u root rm …, nice -n 5 rm …, exec -a x rm …).
var wrapperValueOptions = map[string]map[string]bool{
	"sudo": {"-u": true, "-g": true, "-C": true, "-D": true, "-h": true, "-p": true, "-U": true, "-r": true, "-t": true, "-T": true,
		"--user": true, "--group": true, "--chdir": true},
	"doas":       {"-u": true, "-C": true},
	"env":        {"-u": true, "-C": true, "-P": true, "--unset": true, "--chdir": true},
	"nice":       {"-n": true, "--adjustment": true},
	"timeout":    {"-s": true, "-k": true, "--signal": true, "--kill-after": true},
	"caffeinate": {"-t": true, "-w": true},
	"stdbuf":     {"-i": true, "-o": true, "-e": true},
	"exec":       {"-a": true},
	"time":       {"-o": true, "-f": true, "--output": true, "--format": true},
	"arch":       {"-arch": true, "-d": true, "-e": true},
}

// The wrappers whose first operand is a value, not the command (timeout 60 rm …).
var wrapperLeadingOperand = map[string]bool{"timeout": true}

// The shell's reserved words that may stand before a command (#2888): skipped, the command after them is read
// (if true; then rm …; fi, ! rm …, { rm …; }). Quoted, they would be a command's name: skipping them reads more.
var reservedWords = map[string]bool{"if": true, "then": true, "elif": true, "else": true, "fi": true, "do": true,
	"done": true, "while": true, "until": true, "!": true, "{": true, "}": true, "coproc": true, "esac": true,
	"always": true, "end": true}

// The reserved words that open a header holding no command of its own (for x in …, case … in): the command is
// skipped, its substitutions being read apart.
var headerWords = map[string]bool{"for": true, "select": true, "case": true, "foreach": true}

// The reserved words followed by one word that is no command: a function's name, zsh's repeat count.
var namedWords = map[string]bool{"function": true, "repeat": true}

// Shells whose -c argument is a command line of its own.
var inlineShells = map[string]bool{"sh": true, "bash": true, "zsh": true, "fish": true, "dash": true, "ksh": true,
	"tcsh": true, "csh": true, "ash": true, "mksh": true, "yash": true, "posh": true}

// The shells' options that take the next word as their value (bash -o pipefail -c '…').
var shellValueOptions = map[string]bool{"-o": true, "+o": true, "-O": true, "+O": true, "--rcfile": true, "--init-file": true}

// find's actions that delete or run another program.
var findActions = map[string]bool{"-delete": true, "-exec": true, "-execdir": true, "-ok": true, "-okdir": true}

// git's options that take the next word as their value.
var gitValueOptions = map[string]bool{"-C": true, "-c": true, "--git-dir": true, "--work-tree": true, "--namespace": true, "--exec-path": true}

// PermissionCheck is one request as the rules read it.
type PermissionCheck struct {
	Tool  string
	Input map[string]any
	// Provider: the agent MoltenTerm recorded for the terminal (PermissionRequest.Provider).
	Provider string
	// Cwd: the session's folder; Home: the user's; TempDirs: folders whose content is scratch.
	Cwd      string
	Home     string
	TempDirs []string
	// Branch: the branch checked out in a folder, "" when unknown; nil: always unknown.
	Branch func(dir string) string
	// ConfigDirs: the folders the agents' settings were moved to; ProtectedFiles: the settings files of the run itself (#3217).
	ConfigDirs     []string
	ProtectedFiles []string
	// linked: the command line makes a symbolic link (ln -s), so no path it removes can be placed (#2888).
	linked bool
	// scan looks for a write to an agent's own protections in each command the rules read; nil: nobody does.
	scan *protectionScan
	// notes gathers every reason of the deny list; nil: the reading ends at the first one, which is enough to judge.
	notes *ruleNotes
	// work is what reading the request cost so far, one count for all of its texts.
	work *readWork
}

type readWork struct {
	spent int
	// refused: how many times the bound was met.
	refused int
	// dirs: where the folders a path is compared with lead, each looked up once.
	dirs map[string]string
}

// affords counts what the rules are about to read, and tells whether it stays within the bound. What does not is not read, and
// the request asks (readWhole); what was found before it is still read, as long as it fits.
func (w *readWork) affords(characters int) bool {
	if w.spent+characters > maxReadWork {
		w.refused++
		return false
	}
	w.spent += characters
	return true
}

// physicalDir is physicalDir for one of the folders every path of a request is compared with.
func (w *readWork) physicalDir(dir string) string {
	known, ok := w.dirs[dir]
	if !ok {
		if w.dirs == nil {
			w.dirs = map[string]string{}
		}
		known = physicalDir(dir)
		w.dirs[dir] = known
	}
	return known
}

// lineWork is what reading a line once costs: a substitution is read again with each one that it may stand in.
func lineWork(line string) int {
	nests := 0
	for _, open := range []string{"$(", "${(", "<(", ">("} {
		nests += strings.Count(line, open)
	}
	return len(line) * (1 + nests)
}

// ruleNotes are the reasons of every rule that matched a request, one for each risk a window says (riskText).
type ruleNotes struct {
	reasons []string
	risks   map[string]bool
	// counts tells which reasons are kept; nil: all.
	counts func(reason string) bool
}

func (n *ruleNotes) note(reason string) {
	if n.counts != nil && !n.counts(reason) {
		return
	}
	risk := riskText(reason)
	key := risk.Code + " " + risk.Vars["branch"]
	if n.risks[key] {
		return
	}
	if n.risks == nil {
		n.risks = map[string]bool{}
	}
	n.risks[key] = true
	n.reasons = append(n.reasons, reason)
}

// stops tells whether the reading ends at a reason, "" being none: unless every one is gathered, it does.
func (c PermissionCheck) stops(reason string) bool {
	if reason == "" || c.notes == nil {
		return reason != ""
	}
	c.notes.note(reason)
	return false
}

// readApart reads a part of a request some of whose reasons do not count. It is read to its end: a reason that does not count
// stands before none that does.
func (c PermissionCheck) readApart(counts func(reason string) bool, read func(part PermissionCheck) string) string {
	part := c
	part.notes = &ruleNotes{counts: counts}
	part.stops(read(part))
	for _, reason := range part.notes.reasons {
		if c.stops(reason) {
			return reason
		}
	}
	return ""
}

// DenyReason says why a request stays with the person, "" when nothing here keeps it. AskReason adds what else no mode
// approves.
func DenyReason(c PermissionCheck) string {
	c.work = &readWork{}
	return denyReason(c)
}

// verdict is why a request is the developer's alone, each part "" when it has nothing to say. Each but tool is allowed in two
// steps in a window (asksTwice), deny for a Claude Code only (holdsDenied), and no automatic mode answers any.
type verdict struct {
	deny       string
	protection string
	sandbox    string
	tool       string
	// denied: every reason of the deny list and of the protections, deny first, when deny has something to say.
	denied []string
}

func judge(c PermissionCheck) verdict {
	c.work = &readWork{}
	c.scan = &protectionScan{check: c}
	if deny := denyReason(c); deny != "" {
		return verdict{deny: deny, denied: everyReason(c, deny)}
	}
	v := verdict{sandbox: sandboxReason(SandboxOf(c.Provider, c.Tool, c.Input)), tool: unknownToolReason(c)}
	c.scan.tool()

	if said := c.scan.result(); said != "" {
		v.protection = reasonProtection + clipDetail(said)
	}
	return v
}

// everyReason reads a request the deny list keeps once more, to its end, for what an allow in a window risks. It judges
// nothing: the request is the developer's already.
func everyReason(c PermissionCheck, deny string) []string {
	c.work, c.notes = &readWork{}, &ruleNotes{}
	c.scan = &protectionScan{check: c}
	c.notes.note(deny)
	if questionTools[c.Tool] {
		return c.notes.reasons
	}
	c.stops(denyReason(c))
	c.scan.tool()
	if said := c.scan.result(); said != "" {
		c.notes.note(reasonProtection + clipDetail(said))
	}
	return c.notes.reasons
}

func (v verdict) reason() string {
	return cmp.Or(v.deny, v.protection, v.sandbox, v.tool)
}

// kept is what a window says of a request no automatic mode may approve, the reason that comes first before the others. The
// sandbox is aside: a card words it by itself.
func (v verdict) kept() []string {
	if v.deny != "" {
		return v.denied
	}
	return slices.DeleteFunc([]string{v.protection, v.tool}, func(reason string) bool { return reason == "" })
}

func firstOf(reasons []string) string {
	if len(reasons) == 0 {
		return ""
	}
	return reasons[0]
}

func denyReason(c PermissionCheck) string {
	if reason := ruleReason(c); c.stops(reason) {
		return reason
	}
	return readWhole(c)
}

// readWhole is why a request asks whose reading went past the bound, whatever the rule that was reading it found.
func readWhole(c PermissionCheck) string {
	if c.work.refused > 0 {
		return reasonOpaque + reasonTooMuch
	}
	return ""
}

func ruleReason(c PermissionCheck) string {
	if questionTools[c.Tool] {
		return reasonQuestion
	}
	// An MCP tool's path arguments are read the same way (a filesystem server's read_file).
	if fileTools[c.Tool] || strings.HasPrefix(c.Tool, "mcp__") {
		for _, key := range fileInputKeys {
			if p, ok := c.Input[key].(string); ok && p != "" && isCredentialPath(p, c.Home) && c.stops(reasonCredential+clipDetail(p)) {
				return reasonCredential + clipDetail(p)
			}
		}
	}
	if fileTools[c.Tool] {
		return ""
	}
	if c.Tool == codexPatchTool {
		patch, _ := c.Input["command"].(string)
		return patchDenyReason(patch, c)
	}
	return toolCommandReason(c)
}

// Codex's file edits (FR-SHELL-064): the apply_patch tool, its patch in tool_input.command, each file it touches on
// a "*** Add File:", "*** Update File:", "*** Delete File:" or "*** Move to:" line.
const codexPatchTool = "apply_patch"

var patchFileMarkers = []string{"*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "}

const patchDeleteMarker = "*** Delete File: "

// patchDenyReason keeps a patch that touches a credential file, or deletes a file outside the session's folder and
// the temporary folders, for the person.
func patchDenyReason(patch string, c PermissionCheck) string {
	files := patchFiles(patch)
	if len(files) == 0 {
		return reasonOpaque + codexPatchTool
	}
	for _, f := range files {
		if isCredentialPath(f.path, c.Home) && c.stops(reasonCredential+clipDetail(f.path)) {
			return reasonCredential + clipDetail(f.path)
		}
		if f.marker == patchDeleteMarker && deletesOutsideSession(f.path, c) && c.stops(reasonRemove+clipDetail(f.path)) {
			return reasonRemove + clipDetail(f.path)
		}
	}
	return ""
}

type patchFile struct {
	marker string
	path   string
}

// patchFiles are the files a patch names. Codex reads a marker with blanks before it too (#3217).
func patchFiles(patch string) []patchFile {
	var files []patchFile
	for _, line := range strings.Split(patch, "\n") {
		line = strings.TrimSpace(line)
		for _, marker := range patchFileMarkers {
			if p := strings.TrimSpace(strings.TrimPrefix(line, marker)); strings.HasPrefix(line, marker) && p != "" {
				files = append(files, patchFile{marker, p})
			}
		}
	}
	return files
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
		p = sessionDir + "/" + p
	}
	// The links on the way are followed (#2888): a link in the session's folder may lead out of it.
	return !removablePath(p, false, sessionDir, c)
}

// DenyReasonText is the code of a DenyReason for the windows (#656), nil for "". The reason itself stays English: it
// is also the answer the agent reads.
func DenyReasonText(reason string) *uimsg.Text {
	switch {
	case reason == "":
		return nil
	case reason == reasonQuestion:
		return uimsg.Make("keepawake.deny.question")
	case reason == reasonQuestionUnread:
		return uimsg.Make("keepawake.deny.questionunread")
	case reason == reasonTooLong:
		return uimsg.Make("keepawake.gate.toolong")
	case reason == reasonKeychain:
		return uimsg.Make("keepawake.deny.keychain")
	case reason == reasonSandbox:
		return uimsg.Make("keepawake.deny.sandbox")
	case reason == reasonSandboxMaybe:
		return uimsg.Make("keepawake.deny.sandboxmaybe")
	case strings.HasPrefix(reason, reasonProtection):
		return uimsg.Make("keepawake.deny.protection", "detail", strings.TrimPrefix(reason, reasonProtection))
	case strings.HasPrefix(reason, reasonUnknownTool):
		return uimsg.Make("keepawake.deny.unknowntool", "tool", strings.TrimPrefix(reason, reasonUnknownTool))
	case strings.HasPrefix(reason, reasonRemove):
		return uimsg.Make("keepawake.deny.remove", "detail", strings.TrimPrefix(reason, reasonRemove))
	case strings.HasPrefix(reason, reasonForcePush):
		return uimsg.Make("keepawake.deny.forcepush", "detail", strings.TrimPrefix(reason, reasonForcePush))
	case strings.HasPrefix(reason, reasonCredential):
		return uimsg.Make("keepawake.deny.credential", "detail", strings.TrimPrefix(reason, reasonCredential))
	case reason == reasonOpaque+reasonTooDeep:
		return uimsg.Make("keepawake.deny.toodeep")
	case reason == reasonOpaque+reasonTooMuch:
		return uimsg.Make("keepawake.deny.toomuch")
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

// shellWord is one word of a command; dynamic: it holds an expansion ($, a backtick, an ANSI-C escape, a brace list)
// the rules cannot resolve; shebang: it starts with an unquoted #!, a comment to the shell and never a command (#2885);
// glob: it holds an unquoted pattern (*, ?, […]) the shell may expand to another name (#2888).
//
// #2888 review: redir: an unquoted redirection (>x, 2>&1, <<<…), never a command or an operand; escaped: an ANSI-C
// quote with an escape, whose text is not what the shell gets, so it is not read again as a command line; latent: a
// quoted $(…) or backtick the shell may still run later (bash arithmetic on a[$(…)], zsh's ${(e)…}, PS4).
//
// #2888, round 2: fixedTail: the text after the word's last expansion when every expansion in it was double-quoted
// ("$VENV/bin/python" gives /bin/python), "" otherwise.
type shellWord struct {
	text      string
	dynamic   bool
	shebang   bool
	glob      bool
	redir     bool
	escaped   bool
	latent    bool
	fixedTail string
}

// splitResult is a command line as the rules read it.
type splitResult struct {
	cmds [][]shellWord
	// patterns: the command is a case pattern (*) …, a|b) …), ended by a ")" no "(" opened: no command runs it.
	patterns []bool
	// fromBody: the command a heredoc's body was given to, from 1, for a command read from that body; 0 for the others.
	fromBody []int
	// subs: the bodies of the command substitutions ($(…), `…`) found outside single quotes and outside the heredoc
	// bodies read as data. The shell runs each before the command it stands in, so each is read as a command line of
	// its own (#2888).
	subs []string
	// rest: the line without the heredoc bodies read as data, checked word by word when ok is false.
	rest string
	ok   bool
	// unfollowable: a substitution the shells may end at different places; the line asks (#2888).
	unfollowable bool
}

// The ends a reader of a substitution or a quote returns when it finds none: noEnd, the line leaves it open (the shell
// refuses it too); cannotFollow, the shells may end it at different places.
const (
	noEnd        = -1
	cannotFollow = -2
)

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
func heredocLineAllows(cmds [][]shellWord, glued []bool, fromBody []int) bool {
	for i, words := range cmds {
		if fromBody[i] > 0 {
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
	// A target glued to >& or >| stays what it was before the redirections were read as words (#2887).
	for _, w := range words {
		if w.redir && strings.ContainsAny(w.text, "&|") {
			return false
		}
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
	s := splitShell(line, true, true)
	return s.cmds, s.rest, s.ok
}

// splitShell is splitCommands; heredocs false reads a heredoc's own body, where << is no operator. A heredoc is only
// followed while the line is plain: a nesting ($(…), ${…}, (( … ))), a comment, a backtick or an ANSI-C quote before
// its body means the rules might end the body where the shell does not, so the line is then read as before #2885,
// the body as commands.
//
// #2888: a backslash-newline joins the lines; a comment's quotes are text, its words still read; a bare { or ]] ends
// the command before the next one; the body of every $(…) and `…` outside single quotes is kept in subs.
func splitShell(line string, heredocs bool, data bool) splitResult {
	var cmds [][]shellWord
	var subs []string
	var piped []bool
	// glued: the command starts right after >&, <& or >|, so its first word is a redirection's target, not a command.
	var glued []bool
	// fromBody: the command was read from a heredoc's body, which this shell does not run; the one it feeds, from 1, else 0.
	var fromBody []int
	startsGlued := false
	var cur []shellWord
	var word strings.Builder
	var pending []heredoc
	var cuts [][2]int
	inWord, dynamic, shebang, quoted, glob, brace, bracket := false, false, false, false, false, false, false
	redir, escaped, latent := false, false, false
	// bareDyn: the word holds an expansion outside double quotes; tailStart: where the text after its last quoted
	// expansion starts.
	bareDyn, tailStart := false, -1
	// comment: past an unquoted # at a word's start, up to the line's end.
	comment := false
	// parens: the "(" still open; a ")" past them ends a case pattern.
	parens := 0
	var patterns []bool
	plain := heredocs
	runes := []rune(line)
	// endWord ends the word; it tells whether the word was a bare { or ]], after which a command starts ({ rm -rf /;}).
	endWord := func() bool {
		bare := false
		if inWord {
			text := word.String()
			// A brace list ({a,b}, {1..3}) expands to other words.
			if brace && strings.Contains(text, "}") && (strings.Contains(text, ",") || strings.Contains(text, "..")) {
				dynamic, bareDyn = true, true
			}
			tail := ""
			if dynamic && !bareDyn && !comment && tailStart >= 0 && tailStart <= len(text) {
				tail = text[tailStart:]
			}
			cur = append(cur, shellWord{text: text, dynamic: dynamic, shebang: shebang, glob: glob, redir: redir && !comment,
				escaped: escaped, latent: latent, fixedTail: tail})
			bare = !quoted && !comment && (text == "{" || text == "]]")
		}
		word.Reset()
		inWord, dynamic, shebang, quoted, glob, brace, bracket = false, false, false, false, false, false, false
		redir, escaped, latent = false, false, false
		bareDyn, tailStart = false, -1
		return bare
	}
	endCmd := func(pipe bool) {
		endWord()
		if len(cur) > 0 {
			cmds = append(cmds, cur)
			piped = append(piped, pipe)
			glued = append(glued, startsGlued)
			fromBody = append(fromBody, 0)
			patterns = append(patterns, false)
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
	fail := func(unfollowable bool) splitResult {
		endCmd(false)
		if readsBodies() {
			return splitShell(line, heredocs, false)
		}
		return splitResult{cmds: cmds, patterns: patterns, subs: subs, rest: cutRunes(runes, cuts), unfollowable: unfollowable}
	}
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		if comment && r != '\n' {
			// A comment's quotes and expansions are text, but its words are still read: an interactive zsh without
			// interactive_comments runs them.
			switch {
			case r == ' ' || r == '\t' || r == '\r':
				endWord()
			case strings.ContainsRune(";&|()", r):
				endCmd(false)
			default:
				word.WriteRune(r)
				inWord = true
			}
			continue
		}
		switch {
		case r == '\\' && i+1 < len(runes):
			i++
			if runes[i] == '\n' {
				// A line continuation: the shell joins the two lines, inside a word too (r\<newline>m is rm).
				plain = false
				continue
			}
			word.WriteRune(runes[i])
			latent = latent || runes[i] == '$' || runes[i] == '`'
			inWord, quoted = true, true
		case r == '\'':
			end := indexRune(runes, i+1, '\'')
			if end < 0 {
				return fail(false)
			}
			body := string(runes[i+1 : end])
			latent = latent || holdsSubstitution(body)
			word.WriteString(body)
			inWord, quoted, i = true, true, end
		case r == '$' && i+1 < len(runes) && runes[i+1] == '\'':
			// An ANSI-C quote: an escape in it ($'\x72m') makes a text the rules do not decode.
			end := ansiEnd(runes, i+2)
			if end < 0 {
				return fail(false)
			}
			body := string(runes[i+2 : end])
			if strings.ContainsRune(body, '\\') {
				dynamic, escaped, bareDyn = true, true, true
			}
			latent = latent || holdsSubstitution(body) || codeEscape(body)
			word.WriteString(body)
			inWord, quoted, plain, i = true, true, false, end
		case r == '"':
			d := readDouble(runes, i+1)
			if d.end < 0 {
				return fail(d.end == cannotFollow)
			}
			if d.evalFlag {
				return fail(true)
			}
			subs = append(subs, d.subs...)
			if d.dynamic {
				tailStart = word.Len() + d.dynEnd
				bareDyn = bareDyn || d.tailBad
			}
			word.WriteString(d.text)
			dynamic = dynamic || d.dynamic
			latent = latent || d.latent
			plain = plain && !d.unplain
			inWord, quoted, i = true, true, d.end
		case r == '$' && i+1 < len(runes) && runes[i+1] == '(':
			end := substitutionEnd(runes, i+2)
			if end < 0 {
				return fail(end == cannotFollow)
			}
			subs = append(subs, string(runes[i+2:end]))
			word.WriteString(string(runes[i : end+1]))
			inWord, dynamic, plain, i, bareDyn = true, true, false, end, true
		case r == '`':
			end := backtickEnd(runes, i+1)
			if end < 0 {
				return fail(false)
			}
			subs = append(subs, unescapeBacktick(runes[i+1:end]))
			word.WriteString(string(runes[i : end+1]))
			inWord, dynamic, plain, i, bareDyn = true, true, false, end, true
		case r == '$':
			if i+1 < len(runes) && strings.ContainsRune(`"{[`, runes[i+1]) {
				plain = false
			}
			// zsh's ${(e)x} expands the value again, its $(…) included: what runs is not on the line.
			if zshEvalFlag(runes, i) {
				return fail(true)
			}
			dynamic, bareDyn = true, true
			word.WriteRune(r)
			inWord = true
		case r == '#' && !inWord:
			plain = false
			comment = true
			shebang = i+1 < len(runes) && runes[i+1] == '!'
			word.WriteRune(r)
			inWord = true
		case (r == '<' || r == '>') && i+1 < len(runes) && runes[i+1] == '(' && !redir:
			// A process substitution <(…) is an operand, a file the shell names (/dev/fd/63), not a redirection: ssh -F
			// <(…) and sed -f <(…) read their settings or script from it (#2888 review, round 2).
			end := substitutionEnd(runes, i+2)
			if end < 0 {
				return fail(end == cannotFollow)
			}
			subs = append(subs, string(runes[i+2:end]))
			word.WriteString(string(runes[i : end+1]))
			inWord, dynamic, plain, i, bareDyn = true, true, false, end, true
		case (r == '<' || r == '>') && inWord && !redir && !fdPrefix(word.String(), quoted, dynamic):
			// A redirection glued to a word (rm>/dev/null, bash<<<'…', cd ..>x) is a word of its own: the word before
			// it keeps its name.
			endWord()
			i--
		case r == '<' && plain && i+2 < len(runes) && runes[i+1] == '<' && runes[i+2] == '<':
			word.WriteString("<<<")
			inWord, redir, i = true, true, i+2
		case r == '<' && plain && i+1 < len(runes) && runes[i+1] == '<':
			op, j := "<<", i+2
			if j < len(runes) && runes[j] == '-' {
				op, j = "<<-", j+1
			}
			delim, delimQuoted, end, open := readDelimiter(runes, j)
			if open {
				return fail(false)
			}
			if delim == "" || strings.ContainsAny(delim, "$`\n") {
				plain = false
				word.WriteRune(r)
				inWord = true
				continue
			}
			// The file descriptor glued before it (0<<EOF) is part of the redirection, not an operand.
			fd := ""
			if inWord {
				fd = word.String()
				word.Reset()
				inWord = false
			}
			endWord()
			cur = append(cur, shellWord{text: fd + op + delim, redir: true})
			pending = append(pending, heredoc{delim: delim, tabs: op == "<<-", quoted: delimQuoted, cmd: len(cmds)})
			i = end - 1
		case r == '<' || r == '>':
			word.WriteRune(r)
			inWord, redir = true, true
		case (r == '&' || r == '|') && inWord && redir && endsRedirOperator(word.String(), r):
			// >&2, <&0, >| x: the & or | belongs to the redirection.
			word.WriteRune(r)
		case r == '&' && i+1 < len(runes) && runes[i+1] == '>' && !(i > 0 && runes[i-1] == '&'):
			// &>file and &>>file redirect both outputs: no command ends there.
			endWord()
			word.WriteRune(r)
			inWord, redir = true, true
		case r == '(' && inWord && glob:
			// zsh's glob qualifiers (*(e:'…':), *(+f)) run code for each name the glob matches.
			return fail(true)
		case r == '\n':
			comment = false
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
							body := splitShell(string(runes[start:pos]), false, false)
							if !body.ok {
								return fail(body.unfollowable)
							}
							subs = append(subs, body.subs...)
							cmds = append(cmds, body.cmds...)
							patterns = append(patterns, body.patterns...)
							piped = append(piped, make([]bool, len(body.cmds))...)
							glued = append(glued, make([]bool, len(body.cmds))...)
							for range body.cmds {
								fromBody = append(fromBody, h.cmd+1)
							}
						}
					}
					pos = lineEnd + 1
				}
				if !found {
					return fail(false)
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
			before := len(cmds)
			endCmd(pipe)
			startsGlued = redirect
			switch {
			case r == '(':
				parens++
			case r == ')' && parens > 0:
				parens--
			case r == ')' && len(cmds) > before:
				// A case pattern and its alternatives (a|b|*): words to match, not commands.
				for j := len(cmds) - 1; j >= 0 && (j == len(cmds)-1 || piped[j]); j-- {
					patterns[j] = true
				}
			}
		case r == ' ' || r == '\t' || r == '\r':
			if endWord() {
				endCmd(false)
			}
		default:
			switch r {
			case '{':
				plain, brace = false, true
			case '[':
				plain, bracket = false, true
			case ']':
				plain = false
				glob = glob || bracket
			case '}':
				plain = false
			case '*', '?':
				glob = true
			}
			word.WriteRune(r)
			inWord = true
		}
	}
	endCmd(false)
	if len(pending) > 0 && plain {
		return fail(false)
	}
	if readsBodies() {
		return splitShell(line, heredocs, false)
	}
	return splitResult{cmds: cmds, patterns: patterns, fromBody: fromBody, subs: subs, rest: line, ok: true}
}

// doubleQuoted is a double-quoted string as splitShell reads it: its text, the index of its closing quote (noEnd or
// cannotFollow when there is none), the bodies of its substitutions, whether it holds an expansion, and unplain: an
// expansion form after which a heredoc is not followed.
type doubleQuoted struct {
	text    string
	end     int
	subs    []string
	dynamic bool
	unplain bool
	// latent: an escaped \$ or \` the shell may run later; evalFlag: a zsh ${(e)…}.
	latent   bool
	evalFlag bool
	// dynEnd: where the text after the last expansion starts; tailBad: an expansion's end is not followed (${…}).
	dynEnd  int
	tailBad bool
}

func isNameStart(r rune) bool {
	return r == '_' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

// fdPrefix tells whether a word before a < or > is the file descriptor of the redirection (2>x, {fd}>x).
func fdPrefix(text string, quoted bool, dynamic bool) bool {
	if quoted || dynamic || text == "" {
		return false
	}
	// {fd}>x names a variable; {rm,-rf,/x}>y is a brace list that bash 3.2 expands into a command.
	if strings.HasPrefix(text, "{") && strings.HasSuffix(text, "}") && len(text) > 2 {
		for i, r := range text[1 : len(text)-1] {
			if !(r == '_' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (i > 0 && r >= '0' && r <= '9')) {
				return false
			}
		}
		return true
	}
	for _, r := range text {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// endsRedirOperator tells whether a redirection word ends where r continues its operator (>&, <&, >|).
func endsRedirOperator(text string, r rune) bool {
	if text == "" {
		return false
	}
	last := text[len(text)-1]
	if r == '|' {
		return last == '>'
	}
	return last == '<' || last == '>'
}

// holdsSubstitution tells whether a quoted text holds what the shell would run if it read it again.
func holdsSubstitution(text string) bool {
	return strings.Contains(text, "$(") || strings.Contains(text, "`") || strings.Contains(text, "$[")
}

// codeEscape tells whether an ANSI-C quote's text holds an escape that may stand for $, a backtick or a parenthesis
// (\x24, \044, $): \n, \t and the other letters stand for blanks only.
func codeEscape(body string) bool {
	for i := 0; i < len(body); i++ {
		if body[i] != '\\' {
			continue
		}
		if i+1 >= len(body) || !strings.ContainsRune(`abefnrtvE\'"?`, rune(body[i+1])) {
			return true
		}
		i++
	}
	return false
}

// zshEvalFlag tells whether the $ at runes[i] opens a zsh ${(…)…} whose flags hold e, which expands the value again.
func zshEvalFlag(runes []rune, i int) bool {
	if i+2 >= len(runes) || runes[i+1] != '{' || runes[i+2] != '(' {
		return false
	}
	end := indexRune(runes, i+3, ')')
	return end < 0 || strings.ContainsRune(string(runes[i+3:end]), 'e')
}

// redirOperator tells whether a redirection word is its operator alone (>, 2>, >>, <&, &>, <<<), its target being the
// next word.
func redirOperator(text string) bool {
	t := strings.TrimLeft(text, "0123456789")
	if strings.HasPrefix(t, "{") {
		if end := strings.IndexByte(t, '}'); end >= 0 {
			t = t[end+1:]
		}
	}
	switch t {
	case "<", ">", ">>", "<>", ">|", "<&", ">&", "&>", "&>>", ">>&", "<<<", "<<", "<<-":
		return true
	}
	return false
}

// dropRedirects returns a command's words without its redirections and their targets: what is left is the command
// and its operands, as the shell runs them.
func dropRedirects(words []shellWord) []shellWord {
	out := make([]shellWord, 0, len(words))
	for i := 0; i < len(words); i++ {
		if !words[i].redir {
			out = append(out, words[i])
			continue
		}
		if redirOperator(words[i].text) {
			i++
		}
	}
	return out
}

// readDouble reads a double-quoted string whose text starts at runes[i]: a backslash escapes only $ ` " \ and the
// newline, and the substitutions in it run.
func readDouble(runes []rune, i int) doubleQuoted {
	var d doubleQuoted
	var b strings.Builder
	inName := false
	for ; i < len(runes); i++ {
		r := runes[i]
		switch {
		case r == '"':
			d.text, d.end = b.String(), i
			return d
		case r == '\\' && i+1 < len(runes) && strings.ContainsRune("$`\"\\\n", runes[i+1]):
			i++
			if runes[i] == '\n' {
				d.unplain = true
				continue
			}
			d.latent = d.latent || runes[i] == '$' || runes[i] == '`'
			b.WriteRune(runes[i])
			inName = false
		case r == '$' && zshEvalFlag(runes, i):
			d.evalFlag = true
			d.end = i
			return d
		case r == '$' && i+1 < len(runes) && runes[i+1] == '(':
			end := substitutionEnd(runes, i+2)
			if end < 0 {
				d.end = end
				return d
			}
			d.subs = append(d.subs, string(runes[i+2:end]))
			b.WriteString(string(runes[i : end+1]))
			d.dynamic, d.unplain, i = true, true, end
			d.dynEnd, inName = b.Len(), false
		case r == '`':
			end := backtickEnd(runes, i+1)
			if end < 0 {
				d.end = end
				return d
			}
			d.subs = append(d.subs, unescapeBacktick(runes[i+1:end]))
			b.WriteString(string(runes[i : end+1]))
			d.dynamic, d.unplain, i = true, true, end
			d.dynEnd, inName = b.Len(), false
		case r == '$':
			d.dynamic = true
			d.unplain = d.unplain || (i+1 < len(runes) && strings.ContainsRune("{[", runes[i+1]))
			// Only $NAME is followed to its end: ${…} and the special parameters leave no fixed tail.
			d.tailBad = d.tailBad || i+1 >= len(runes) || !isNameStart(runes[i+1])
			b.WriteRune(r)
			d.dynEnd, inName = b.Len(), true
		default:
			b.WriteRune(r)
			if inName && r < 128 && isIdentByte(byte(r)) {
				d.dynEnd = b.Len()
			} else {
				// zsh reads "$A[@]" as an array splice: each element is a word of its own, so no tail is fixed (#2888
				// review, round 2).
				d.tailBad = d.tailBad || (inName && r == '[')
				inName = false
			}
		}
	}
	d.end = noEnd
	return d
}

// substitutionEnd returns the index of the ")" that closes the "$(" whose body starts at runes[i], noEnd when the line
// leaves it open, cannotFollow when the shells may end it at different places (#2888):
//   - a heredoc in the body is skipped by bash 4+ and zsh, while bash 3.2 scans its body like any text, so a ")" in it
//     ends the substitution there and what follows runs outside. Both readings must end at the same place, or bash 3.2
//     find no end at all (a syntax error, nothing runs). Its comment rule is not known for sure, so it is read both ways;
//   - a case in the body, whose patterns end in ")", is not followed.
func substitutionEnd(runes []rune, i int) int {
	end := parenEnd(runes, i, true, true)
	if end < 0 {
		return end
	}
	if runsCase(string(runes[i:end])) {
		return cannotFollow
	}
	for _, broad := range []bool{false, true} {
		if naive := parenEnd(runes, i, false, broad); naive != noEnd && naive != end {
			return cannotFollow
		}
	}
	return end
}

// runsCase tells whether a command line holds a case command, read as splitShell reads it (a word "case" in a heredoc
// or a quoted message is none).
func runsCase(line string) bool {
	s := splitShell(line, true, true)
	if !s.ok {
		return hasWord(line, "case")
	}
	for _, words := range s.cmds {
		for len(words) > 0 && reservedWords[words[0].text] {
			words = words[1:]
		}
		if len(words) > 0 && words[0].text == "case" {
			return true
		}
	}
	return false
}

// parenEnd finds the ")" that closes a "$(" whose body starts at runes[i]. aware: heredoc bodies are skipped (bash 4+,
// zsh), else scanned as text (bash 3.2); broad: a # right after an operator starts a comment too, not only after a
// blank.
func parenEnd(runes []rune, i int, aware bool, broad bool) int {
	start := i
	depth := 0
	var pending []heredoc
	for ; i < len(runes); i++ {
		r := runes[i]
		next := rune(0)
		if i+1 < len(runes) {
			next = runes[i+1]
		}
		end := i
		switch {
		case r == '\\':
			end = i + 1
		case r == '\'':
			end = indexRune(runes, i+1, '\'')
		case r == '"':
			end = doubleEnd(runes, i+1, aware, broad)
		case r == '`':
			end = backtickEnd(runes, i+1)
		case r == '$' && next == '(':
			end = parenEnd(runes, i+2, aware, broad)
		case r == '$' && next == '{':
			end = braceEnd(runes, i+2, aware, broad)
		case r == '$' && next == '\'':
			end = ansiEnd(runes, i+2)
		case r == '#' && commentStarts(runes, start, i, broad):
			nl := indexRune(runes, i, '\n')
			if nl < 0 {
				return noEnd
			}
			end = nl - 1
		case r == '(':
			depth++
		case r == ')':
			if depth == 0 {
				return i
			}
			depth--
		case aware && r == '<' && next == '<':
			if i+2 < len(runes) && runes[i+2] == '<' {
				end = i + 2
				break
			}
			j, tabs := i+2, false
			if j < len(runes) && runes[j] == '-' {
				j, tabs = j+1, true
			}
			delim, _, dEnd, open := readDelimiter(runes, j)
			if open {
				return noEnd
			}
			if delim != "" {
				pending = append(pending, heredoc{delim: delim, tabs: tabs})
			}
			end = dEnd - 1
		case r == '\n' && len(pending) > 0:
			pos := i + 1
			for _, h := range pending {
				if pos = heredocBodyEnd(runes, pos, h); pos < 0 {
					return noEnd
				}
			}
			pending = nil
			end = pos - 1
		}
		if end < 0 {
			return end
		}
		i = end
	}
	return noEnd
}

// heredocBodyEnd returns the index after the line that ends a heredoc's body starting at runes[pos], noEnd if none.
func heredocBodyEnd(runes []rune, pos int, h heredoc) int {
	for pos < len(runes) {
		lineEnd := indexRune(runes, pos, '\n')
		if lineEnd < 0 {
			lineEnd = len(runes)
		}
		text := string(runes[pos:lineEnd])
		if h.tabs {
			text = strings.TrimLeft(text, "\t")
		}
		if text == h.delim {
			return lineEnd + 1
		}
		pos = lineEnd + 1
	}
	return noEnd
}

// commentStarts tells whether a # at runes[i] of a substitution's body starting at start begins a comment.
func commentStarts(runes []rune, start int, i int, broad bool) bool {
	if i == start {
		return broad
	}
	prev := runes[i-1]
	return prev == ' ' || prev == '\t' || prev == '\n' || (broad && strings.ContainsRune(";&|()<>", prev))
}

// doubleEnd returns the index of the quote that closes a double-quoted string starting at runes[i].
func doubleEnd(runes []rune, i int, aware bool, broad bool) int {
	for ; i < len(runes); i++ {
		r := runes[i]
		end := i
		switch {
		case r == '"':
			return i
		case r == '\\':
			end = i + 1
		case r == '`':
			end = backtickEnd(runes, i+1)
		case r == '$' && i+1 < len(runes) && runes[i+1] == '(':
			end = parenEnd(runes, i+2, aware, broad)
		case r == '$' && i+1 < len(runes) && runes[i+1] == '{':
			end = braceEnd(runes, i+2, aware, broad)
		}
		if end < 0 {
			return end
		}
		i = end
	}
	return noEnd
}

// braceEnd returns the index of the "}" that closes a "${" whose text starts at runes[i]. A ")" or a single quote in it
// is read differently by the shells (bash 3.2 ends a substitution at ${x:-)}, a quoted ${…} keeps ' as text), so the
// rules do not follow it.
func braceEnd(runes []rune, i int, aware bool, broad bool) int {
	depth := 0
	for ; i < len(runes); i++ {
		r := runes[i]
		end := i
		switch {
		case r == '\\':
			end = i + 1
		case r == ')' || r == '\'':
			return cannotFollow
		case r == '"':
			end = doubleEnd(runes, i+1, aware, broad)
		case r == '`':
			end = backtickEnd(runes, i+1)
		case r == '$' && i+1 < len(runes) && runes[i+1] == '(':
			end = parenEnd(runes, i+2, aware, broad)
		case r == '{':
			depth++
		case r == '}':
			if depth == 0 {
				return i
			}
			depth--
		}
		if end < 0 {
			return end
		}
		i = end
	}
	return noEnd
}

// backtickEnd returns the index of the backtick that closes one whose body starts at runes[i]: the first one not
// escaped, whatever the quotes, as bash and zsh read it.
func backtickEnd(runes []rune, i int) int {
	for ; i < len(runes); i++ {
		switch runes[i] {
		case '\\':
			i++
		case '`':
			return i
		}
	}
	return noEnd
}

// ansiEnd returns the index of the quote that closes an ANSI-C quote ($'…') whose text starts at runes[i].
func ansiEnd(runes []rune, i int) int {
	for ; i < len(runes); i++ {
		switch runes[i] {
		case '\\':
			i++
		case '\'':
			return i
		}
	}
	return noEnd
}

// unescapeBacktick returns the command line of a backtick substitution: in it, \\, \` and \$ stand for \, ` and $.
func unescapeBacktick(body []rune) string {
	var b strings.Builder
	for i := 0; i < len(body); i++ {
		if body[i] == '\\' && i+1 < len(body) && strings.ContainsRune("\\`$", body[i+1]) {
			i++
		}
		b.WriteRune(body[i])
	}
	return b.String()
}

// hasWord tells whether a command line holds the bare word w.
func hasWord(line string, w string) bool {
	fields := strings.FieldsFunc(line, func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || strings.ContainsRune(";&|()", r)
	})
	for _, f := range fields {
		if f == w {
			return true
		}
	}
	return false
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
		// >&0, <&3, >| x: a duplicated descriptor may be its own standard input.
		if w.redir && strings.ContainsAny(w.text, "&|") {
			return false
		}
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

// commandDenyReason reads a command line that starts in one of dirs.
func commandDenyReason(line string, dirs []string, c PermissionCheck) string {
	// Each $(…) is read again with what it nests: past a bound, the reading would cost more than it is worth.
	if strings.Count(line, "$(") > maxSubstitutions {
		return reasonOpaque + reasonTooDeep
	}
	return scriptDenyReason(line, c, workDirs{dirs: dirs, known: true}, 0)
}

// The detail of a line whose substitution the shells may end at different places (#2888).
const reasonUnfollowable = "a command substitution the shells may end at different places"

// #2888 review: the details of a command line given to a shell in an ANSI-C quote with escapes, of a quoted
// substitution kept in a variable, and of a variable that makes a shell or a program run a file.
const (
	reasonEscaped = "a command line in an ANSI-C quote with escapes"
	reasonLatent  = "a variable holding a command substitution"
	reasonEnvCode = "a variable that runs code: "
)

// The builtins whose operands are assignments (export X=…, declare -i x=…): checked like a prefix assignment.
var declareCommands = map[string]bool{"export": true, "declare": true, "typeset": true, "local": true, "readonly": true,
	"integer": true, "float": true, "let": true}

// The variables whose value is a command line a program runs (GIT_EDITOR='…' git rebase -i): the value is read again.
var commandVars = map[string]bool{"GIT_EDITOR": true, "GIT_SEQUENCE_EDITOR": true, "EDITOR": true, "VISUAL": true,
	"GIT_PAGER": true, "PAGER": true, "MANPAGER": true, "GIT_SSH_COMMAND": true, "GIT_SSH": true, "GIT_EXTERNAL_DIFF": true,
	"GIT_ASKPASS": true, "SSH_ASKPASS": true, "SUDO_ASKPASS": true, "LESSOPEN": true, "LESSCLOSE": true,
	"PROMPT_COMMAND": true, "GIT_PROXY_COMMAND": true, "FCEDIT": true, "RSYNC_RSH": true, "BROWSER": true,
	"GH_PAGER": true, "GH_EDITOR": true, "GH_BROWSER": true, "SUDO_EDITOR": true, "PSQL_PAGER": true, "BAT_PAGER": true}

// The variables that make a shell or a program load a file or a library of code: they ask.
var codeFileVars = map[string]bool{"BASH_ENV": true, "ENV": true, "ZDOTDIR": true, "LD_PRELOAD": true,
	"DYLD_INSERT_LIBRARIES": true, "PERL5OPT": true, "RUBYOPT": true, "SHELLOPTS": true, "BASHOPTS": true,
	"GIT_EXEC_PATH": true, "GIT_TEMPLATE_DIR": true, "VIMINIT": true, "EXINIT": true, "GVIMINIT": true}

// assignmentRisk reads a NAME=value word: opaque, the detail when it asks; script, a command line to read again.
func assignmentRisk(w shellWord) (opaque string, script string) {
	eq := strings.IndexByte(w.text, '=')
	if eq <= 0 || strings.ContainsAny(w.text[:eq], "/-") {
		return "", ""
	}
	if w.latent {
		return reasonLatent, ""
	}
	name := strings.ToUpper(strings.TrimSuffix(strings.SplitN(w.text[:eq], "[", 2)[0], "+"))
	value := w.text[eq+1:]
	switch {
	// GIT_CONFIG_PARAMETERS, GIT_CONFIG_KEY_0…, GIT_CONFIG_GLOBAL: settings that may name a program, like git -c.
	case codeFileVars[name] || strings.HasPrefix(name, "BASH_FUNC_") || strings.HasPrefix(name, "GIT_CONFIG"):
		return reasonEnvCode + name, ""
	case name == "NODE_OPTIONS" && (strings.Contains(value, "-r") || strings.Contains(value, "require") ||
		strings.Contains(value, "import") || strings.Contains(value, "loader")):
		return reasonEnvCode + name, ""
	case (name == "LESS" || name == "MORE") && strings.Contains(value, "+"):
		// LESS='+!cmd' runs cmd as less starts, like less '+!cmd' (#2888 review, round 2).
		return reasonEnvCode + name, ""
	case commandVars[name]:
		return "", strings.TrimPrefix(strings.TrimPrefix(value, "||"), "|")
	}
	return "", ""
}

// latentAssignments checks the assignments given to export, declare and the like: the reason when one asks, else the
// command lines their values hold (export GIT_EDITOR='…').
func latentAssignments(key string, args []shellWord) (string, []string) {
	if !declareCommands[key] {
		return "", nil
	}
	var scripts []string
	for _, a := range args {
		if key == "let" && a.latent {
			return reasonOpaque + reasonLatent, nil
		}
		opaque, script := assignmentRisk(a)
		if opaque != "" {
			return reasonOpaque + opaque, nil
		}
		if script != "" {
			scripts = append(scripts, script)
		}
	}
	return "", scripts
}

// lineHasArithmetic tells whether a command line may evaluate a variable as arithmetic.
func lineHasArithmetic(line string) bool {
	if strings.Contains(line, "((") || strings.Contains(line, "$[") || strings.Contains(line, "[[") ||
		strings.Contains(line, "${") {
		return true
	}
	for _, w := range []string{"let", "declare", "typeset", "local", "integer", "readonly", "export", "test", "["} {
		if hasWord(line, w) {
			return true
		}
	}
	return false
}

// splitLatent tells whether a split line, its substitutions included, holds a quoted substitution.
func splitLatent(s splitResult, depth int) bool {
	for _, words := range s.cmds {
		for _, w := range words {
			if w.latent {
				return true
			}
		}
	}
	if depth > maxShellDepth {
		return false
	}
	for _, body := range s.subs {
		if sub := splitShell(body, true, true); sub.ok && splitLatent(sub, depth+1) {
			return true
		}
	}
	return false
}

// lineSetsCDPATH tells whether a command line assigns CDPATH (zsh's cdpath too).
func lineSetsCDPATH(cmds [][]shellWord) bool {
	for _, words := range cmds {
		for _, w := range words {
			if strings.HasPrefix(strings.ToUpper(w.text), "CDPATH=") || strings.HasPrefix(w.text, "cdpath+=") {
				return true
			}
		}
	}
	return false
}

// The characters an unreadable line's words are trimmed of before they are compared with a command's name: the quotes,
// substitutions and groups glued to them (`rm, $(rm, {rm).
const fallbackTrim = "'\"`$(){};&|!"

// scriptDenyReason reads one command line; depth counts the shells (sh -c, eval) and the substitutions it was found
// in. A command line given to a shell is one quoted word: it is read again by the same rules, as the shell would run
// it. So is the body of each substitution ($(…), `…`), in a folder the rules no longer know.
func scriptDenyReason(line string, c PermissionCheck, wd workDirs, depth int) string {
	if depth > maxShellDepth {
		return reasonOpaque + reasonTooDeep
	}
	if !c.work.affords(lineWork(line) + c.scan.lineWork()) {
		return reasonOpaque + reasonTooMuch
	}
	if !c.linked && makesLink(line) {
		c.linked = true
	}
	s := splitShell(line, true, true)
	cmds := s.cmds
	c.scan.line(line)
	// bash evaluates a variable's value again in arithmetic ($((x)), [[ $x -eq 1 ]], ${a[x]}): a quoted a[$(…)] given to
	// a variable anywhere on the line (x='…', read x <<< '…', printf -v x '…') runs there.
	if s.ok && lineHasArithmetic(line) && splitLatent(s, 0) && c.stops(reasonOpaque+reasonLatent) {
		return reasonOpaque + reasonLatent
	}
	// What asks only when nothing more precise does: the reason names the command the rules found.
	deferred := ""
	if s.unfollowable {
		deferred = reasonOpaque + reasonUnfollowable
	}
	if !s.ok {
		// Unreadable: every word is checked, and any command the rules know in it is taken at its worst.
		var words []shellWord
		// Split at the operators too: a word glued to one (true;rm, x&&rm, rm>/x) still names its command (#2888 review).
		fields := strings.FieldsFunc(s.rest, func(r rune) bool { return strings.ContainsRune(" \t\n\r;&|()<>", r) })
		for _, f := range fields {
			words = append(words, shellWord{text: strings.Trim(f, fallbackTrim), dynamic: strings.ContainsAny(f, "$`"),
				shebang: strings.HasPrefix(f, "#!")})
		}
		cmds = [][]shellWord{words}
		// Each of them is read with all that follows it.
		left := len(s.rest)
		for i, w := range words {
			if i > 0 && !w.shebang && watchedCommand(strings.ToLower(path.Base(w.text))) {
				if !c.work.affords(left) {
					deferred = reasonOpaque + reasonTooMuch
					break
				}
				cmds = append(cmds, words[i:])
			}
			left -= len(w.text) + 1
		}
	}
	// zsh and bash keep CDPATH for the line: a cd to a bare name may go anywhere it lists.
	cdpath := lineSetsCDPATH(cmds)
	for k, words := range cmds {
		for _, w := range words {
			if p := credentialInWord(w.text, c.Home); p != "" && c.stops(reasonCredential+clipDetail(p)) {
				return reasonCredential + clipDetail(p)
			}
			// zsh evaluates a subscript's quoted $(…): ${a['$(…)']} runs it.
			if w.latent && strings.Contains(w.text, "${") && c.stops(reasonOpaque+reasonLatent) {
				return reasonOpaque + reasonLatent
			}
		}
		raw := words
		words, head := stripWrappers(dropRedirects(words))
		if head.opaque != "" && c.stops(reasonOpaque+head.opaque) {
			return reasonOpaque + head.opaque
		}
		// GIT_EDITOR='…' git rebase -i, PAGER='…' git log: the value of such a variable is a command line.
		for _, script := range head.scripts {
			if reason := scriptDenyReason(script, c, workDirs{}, depth+1); c.stops(reason) {
				return reason
			}
		}
		here := wd
		if head.movesDir {
			here = workDirs{}
		}
		switch {
		case !s.ok:
			c.scan.command(raw, words, here, true)
		case s.fromBody[k] > 0 && c.scan.bodyIsText(s.cmds[s.fromBody[k]-1], raw, here):
		case !s.patterns[k]:
			c.scan.command(raw, words, here, false)
		}
		for _, script := range head.inline {
			if reason := scriptDenyReason(script, c, here, depth+1); c.stops(reason) {
				return reason
			}
		}
		if len(words) == 0 || words[0].shebang {
			continue
		}
		// "$VENV/bin/python": a quoted folder and a fixed name of a tool whose arguments the rules read (#2888).
		if w, ok := venvCommand(words[0]); ok {
			words = append([]shellWord{w}, words[1:]...)
		}
		// A command whose name is an expansion ($CMD, $(…), $'\x72m', {rm,-rf,/x}, /bin/r?) is anything at all (#2888):
		// it asks, after what the rules can name. A case pattern (*) …) is no command.
		if words[0].dynamic || words[0].glob {
			if s.ok && s.patterns[k] {
				continue
			}
			if deferred == "" {
				deferred = reasonOpaque + clipDetail(words[0].text)
			}
			continue
		}
		// zsh expands =rm to the path of rm. The name is compared in lower case: on a case-insensitive file system (the
		// default on macOS) RM, Bash or GIT run rm, bash and git.
		name := path.Base(strings.TrimPrefix(words[0].text, "="))
		key := strings.ToLower(name)
		reason, scripts := latentAssignments(key, words[1:])
		if c.stops(reason) {
			return reason
		}
		for _, script := range scripts {
			if reason := scriptDenyReason(script, c, workDirs{}, depth+1); c.stops(reason) {
				return reason
			}
		}
		switch {
		case key == "cd" || key == "pushd" || key == "chdir":
			if wd = wd.cd(words[1:], c.Home, cdpath); len(wd.dirs) > maxWorkDirs {
				if c.stops(reasonOpaque + reasonManyDirs) {
					return reasonOpaque + reasonManyDirs
				}
				wd = workDirs{}
			}
		case key == "popd":
			wd = workDirs{}
		case key == "security":
			if c.stops(reasonKeychain) {
				return reasonKeychain
			}
		case key == "rm":
			if target := here.removeTarget(words[1:], c); target != "" && c.stops(reasonRemove+clipDetail(target)) {
				return reasonRemove + clipDetail(target)
			}
		case key == "cmake":
			if args, ok := cmakeRemove(words[1:]); ok {
				if target := here.removeTarget(args, c); target != "" && c.stops(reasonRemove+clipDetail(target)) {
					return reasonRemove + clipDetail(target)
				}
			}
		case key == "git":
			if branch := here.forcePushTarget(words[1:], c); branch != "" && c.stops(reasonForcePush+clipDetail(branch)) {
				return reasonForcePush + clipDetail(branch)
			}
			// git -c alias.x='!…', rebase -x, bisect run: what git runs is a command line of its own (#2888).
			detail, scripts := gitCodeReason(words[1:])
			if detail != "" && c.stops(reasonOpaque+detail) {
				return reasonOpaque + detail
			}
			for _, script := range scripts {
				if reason := scriptDenyReason(script, c, workDirs{}, depth+1); c.stops(reason) {
					return reason
				}
			}
		case key == "ssh" || key == "scp" || key == "sftp" || key == "slogin" || key == "autossh":
			if detail := sshReason(key, words[1:]); detail != "" && c.stops(reasonOpaque+detail) {
				return reasonOpaque + detail
			}
		case key == "rsync":
			if rsh, ok := rsyncShell(words[1:]); ok {
				if rsh.escaped && c.stops(reasonOpaque+reasonEscaped) {
					return reasonOpaque + reasonEscaped
				}
				if reason := scriptDenyReason(rsh.text, c, workDirs{}, depth+1); c.stops(reason) {
					return reason
				}
			}
		case key == "setopt" || key == "shopt" || key == "set" || key == "unsetopt":
			// zsh's autocd and cdablevars, bash's autocd: a folder's bare name is a cd (#2888).
			if setsAutoCD(words[1:]) {
				wd = workDirs{}
			}
		case inlineShells[key]:
			if script, ok := shellScript(words[1:]); ok {
				if script.escaped && c.stops(reasonOpaque+reasonEscaped) {
					return reasonOpaque + reasonEscaped
				}
				if setsAutoCD(words[1:]) {
					here = workDirs{}
				}
				if reason := scriptDenyReason(script.text, c, here, depth+1); c.stops(reason) {
					return reason
				}
			} else if shellReadsStdin(words[1:]) && c.stops(reasonOpaque+name+reasonStdinDetail) {
				return reasonOpaque + name + reasonStdinDetail
			}
		case key == "su":
			// su runs its -c command line through the user's shell, else a shell reading its standard input.
			script, ok := suScript(words[1:])
			if !ok && c.stops(reasonOpaque+name+reasonStdinDetail) {
				return reasonOpaque + name + reasonStdinDetail
			}
			if script.escaped && c.stops(reasonOpaque+reasonEscaped) {
				return reasonOpaque + reasonEscaped
			}
			if reason := scriptDenyReason(script.text, c, workDirs{}, depth+1); c.stops(reason) {
				return reason
			}
		case key == "source" || key == ".":
			if (len(words) < 2 || isStdinOperand(words[1].text)) && c.stops(reasonOpaque+name+reasonStdinDetail) {
				return reasonOpaque + name + reasonStdinDetail
			}
			// A sourced file may change the folder (a cd in it): what follows runs in a folder the rules do not know.
			wd = workDirs{dirs: wd.dirs}
		case key == "eval":
			texts := make([]string, 0, len(words)-1)
			for _, w := range words[1:] {
				if w.escaped && c.stops(reasonOpaque+reasonEscaped) {
					return reasonOpaque + reasonEscaped
				}
				texts = append(texts, w.text)
			}
			if reason := scriptDenyReason(strings.Join(texts, " "), c, here, depth+1); c.stops(reason) {
				return reason
			}
			// eval cd /x changes the folder of what follows.
			wd = workDirs{dirs: wd.dirs}
		case key == "trap" || key == "alias":
			// trap's action and an alias's value are command lines the shell runs later (on a signal, at exit, on the
			// next line).
			for _, w := range words[1:] {
				if w.escaped && c.stops(reasonOpaque+reasonEscaped) {
					return reasonOpaque + reasonEscaped
				}
			}
			for _, script := range deferredScripts(key, words[1:]) {
				if reason := scriptDenyReason(script, c, workDirs{}, depth+1); c.stops(reason) {
					return reason
				}
			}
		case key == "hash":
			// hash -p /bin/rm x, zsh's hash x=/bin/rm: a name now runs another program.
			for _, w := range words[1:] {
				if (w.text == "-p" || strings.Contains(w.text, "=")) && c.stops(reasonOpaque+"hash "+clipDetail(w.text)) {
					return reasonOpaque + "hash " + clipDetail(w.text)
				}
			}
		case key == "xargs" || key == "parallel":
			// xargs and parallel run their command on words they read at run time: the rules cannot see them.
			if c.stops(reasonOpaque + name) {
				return reasonOpaque + name
			}
		case key == "find":
			for _, w := range words[1:] {
				if findActions[w.text] && c.stops(reasonOpaque+"find "+w.text) {
					return reasonOpaque + "find " + w.text
				}
			}
		default:
			if spec, ok := interpreterOf(key); ok {
				if reason := interpreterReason(name, spec, words[1:]); c.stops(reason) {
					return reason
				}
			}
			if reason := toolReason(key, name, words[1:]); c.stops(reason) {
				return reason
			}
		}
	}
	if c.scan != nil {
		c.scan.flows = true
	}
	for _, body := range s.subs {
		if reason := scriptDenyReason(body, c, workDirs{}, depth+1); c.stops(reason) {
			return reason
		}
	}
	return deferred
}

// workDirs are the folders a command may run in (#2888): a cd may fail, or run in a subshell or a pipeline, so the
// folders before it stay possible. known false: one of them is unknown.
type workDirs struct {
	dirs  []string
	known bool
}

// cd adds the folder a cd, pushd or chdir goes to. Its options (-P, -L, --) are skipped; cdpath: the line sets CDPATH,
// so a bare name may be another folder.
func (wd workDirs) cd(args []shellWord, home string, cdpath bool) workDirs {
	next := workDirs{dirs: append([]string(nil), wd.dirs...), known: wd.known}
	// The last folder is the one the cd reaches when nothing fails; each is kept once.
	add := func(dir string) {
		next.dirs = append(slices.DeleteFunc(next.dirs, func(d string) bool { return d == dir }), dir)
	}
	args = cdOperands(args)
	if cdpath && len(args) > 0 && !filepath.IsAbs(args[0].text) && !strings.HasPrefix(args[0].text, "~") &&
		args[0].text != "." && args[0].text != ".." && !strings.HasPrefix(args[0].text, "./") &&
		!strings.HasPrefix(args[0].text, "../") {
		next.known = false
		return next
	}
	if !wd.known {
		dir, ok := changeDir("", false, args, home)
		if ok {
			add(dir)
		}
		return next
	}
	for _, d := range wd.dirs {
		dir, ok := changeDir(d, true, args, home)
		if !ok {
			next.known = false
			continue
		}
		add(dir)
	}
	return next
}

// removeTarget is removeTarget in each folder the command may run in.
func (wd workDirs) removeTarget(args []shellWord, c PermissionCheck) string {
	if !wd.known || len(wd.dirs) == 0 {
		return removeTarget(args, "", false, c)
	}
	for _, d := range wd.dirs {
		if target := removeTarget(args, d, true, c); target != "" {
			return target
		}
	}
	return ""
}

// forcePushTarget is forcePushTarget in each folder the command may run in.
func (wd workDirs) forcePushTarget(args []shellWord, c PermissionCheck) string {
	if !wd.known || len(wd.dirs) == 0 {
		return forcePushTarget(args, "", false, c)
	}
	for _, d := range wd.dirs {
		if branch := forcePushTarget(args, d, true, c); branch != "" {
			return branch
		}
	}
	return ""
}

// deferredScripts returns the command lines trap or alias keeps for later: trap's action (its first operand), each
// alias's value (name=value).
func deferredScripts(name string, args []shellWord) []string {
	var scripts []string
	for _, a := range args {
		switch {
		case name == "trap" && strings.HasPrefix(a.text, "-"):
		case name == "trap":
			return []string{a.text}
		case strings.HasPrefix(a.text, "-"):
		default:
			if eq := strings.IndexByte(a.text, '='); eq > 0 {
				scripts = append(scripts, a.text[eq+1:])
			}
		}
	}
	return scripts
}

// suScript returns the command line of su -c '…' (also --command, --command=…), ok false when su starts a shell.
func suScript(args []shellWord) (shellWord, bool) {
	for i, a := range args {
		switch {
		case (a.text == "-c" || a.text == "--command") && i+1 < len(args):
			return args[i+1], true
		case strings.HasPrefix(a.text, "--command="):
			return shellWord{text: strings.TrimPrefix(a.text, "--command="), escaped: a.escaped}, true
		}
	}
	return shellWord{}, false
}

// watchedCommand: the commands an unreadable line is searched for.
func watchedCommand(name string) bool {
	switch name {
	case "rm", "git", "security", "eval", "xargs", "parallel", "find", "source", "su", "trap", "alias", "hash":
		return true
	}
	_, interpreter := interpreterOf(name)
	return inlineShells[name] || interpreter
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
			return shellWord{text: strings.TrimPrefix(a, "--command="), dynamic: args[i].dynamic, escaped: args[i].escaped}, true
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

// Options that print and exit: `python3 --version` reads no program.
var printOnlyOptions = map[string]bool{"--version": true, "-V": true, "-v": true, "--help": true, "-h": true}

// isStdinOperand: the operand names standard input (-, /dev/stdin, a redirection, a process substitution <(…),
// which splitCommands leaves as a bare "<").
//
// #2888 review: a path is compared once cleaned (//dev/stdin, /dev/./stdin), any /proc/<pid>/fd/ counts, and zsh's
// =(…), which splitCommands leaves as a bare "=", is a file the substitution wrote.
func isStdinOperand(op string) bool {
	if strings.HasPrefix(op, "/") {
		op = path.Clean(op)
	}
	return op == "-" || op == "=" || strings.HasPrefix(op, "<") || op == "/dev/stdin" || strings.HasPrefix(op, "/dev/fd/") ||
		(strings.HasPrefix(op, "/proc/") && strings.Contains(op, "/fd/"))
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

// interpreterSpec says how an interpreter takes its program (#664, #2888).
type interpreterSpec struct {
	// inline: the letters of the short options whose value is the program (python -c, perl -e); long: the long options
	// that are (node --eval).
	inline string
	long   []string
	// values: its options that take the next words as their value, and how many.
	values map[string]int
	// files: the options whose value is the file of its program (awk -f, jq -f): standard input there asks.
	files []string
	// operandProgram: its first operand is the program itself (awk, jq), so standard input is only its data.
	operandProgram bool
	// runsCommands: such a program can start commands (awk's system() and pipes): one that may asks.
	runsCommands bool
}

var nodeSpec = interpreterSpec{inline: "eEp", long: []string{"--eval", "--print"},
	values: map[string]int{"-r": 1, "--require": 1, "--import": 1, "--loader": 1, "-C": 1, "--conditions": 1}}

var pythonSpec = interpreterSpec{inline: "c", values: map[string]int{"-W": 1, "-X": 1}}

var awkSpec = interpreterSpec{inline: "e", long: []string{"--source"}, operandProgram: true, runsCommands: true,
	files: []string{"-f", "--file", "-E", "--exec"},
	values: map[string]int{"-f": 1, "--file": 1, "-E": 1, "--exec": 1, "-i": 1, "--include": 1, "-v": 1, "--assign": 1,
		"-F": 1, "--field-separator": 1, "-l": 1, "--load": 1}}

var jqSpec = interpreterSpec{operandProgram: true, files: []string{"-f", "--from-file"},
	values: map[string]int{"-f": 1, "--from-file": 1, "--arg": 2, "--argjson": 2, "--slurpfile": 2, "--rawfile": 2,
		"--indent": 1, "-L": 1}}

// The interpreters whose program the rules cannot read, by name in lower case; python*, pypy* are pythonSpec. Each one that takes
// its program from standard input when given no file asks then (#2888: php, lua, R, osascript and the others).
var interpreters = map[string]interpreterSpec{
	"node": nodeSpec, "nodejs": nodeSpec,
	"perl":       {inline: "eEp"},
	"ruby":       {inline: "eEp", values: map[string]int{"-I": 1, "-r": 1, "-C": 1}},
	"irb":        {values: map[string]int{"-I": 1, "-r": 1}},
	"php":        {inline: "rBRE", files: []string{"-f", "-F"}, values: map[string]int{"-f": 1, "-F": 1, "-c": 1, "-d": 1, "-z": 1}},
	"lua":        {inline: "e", values: map[string]int{"-l": 1}},
	"luajit":     {inline: "e", values: map[string]int{"-l": 1}},
	"rscript":    {inline: "e"},
	"r":          {inline: "e", files: []string{"-f", "--file"}, values: map[string]int{"-f": 1}},
	"osascript":  {inline: "e", values: map[string]int{"-l": 1, "-s": 1}},
	"tclsh":      {},
	"wish":       {},
	"expect":     {inline: "c", files: []string{"-f"}, values: map[string]int{"-f": 1}},
	"julia":      {inline: "eE", values: map[string]int{"-L": 1}},
	"guile":      {inline: "c"},
	"racket":     {inline: "e"},
	"elixir":     {inline: "e"},
	"groovy":     {inline: "e"},
	"bun":        {inline: "ep", long: []string{"--eval", "--print"}},
	"ipython":    {inline: "c", values: map[string]int{"-m": 1}},
	"pwsh":       {inline: "cCeE"},
	"powershell": {inline: "cCeE"},
	"awk":        awkSpec, "gawk": awkSpec, "mawk": awkSpec, "nawk": awkSpec,
	"jq": jqSpec, "gojq": jqSpec,
}

func interpreterOf(name string) (interpreterSpec, bool) {
	if strings.HasPrefix(name, "python") || strings.HasPrefix(name, "pypy") {
		return pythonSpec, true
	}
	spec, ok := interpreters[name]
	return spec, ok
}

// interpreterReason says why an interpreter's command asks: its program is on the command line (python -c, an awk
// program that may run commands) or comes from standard input (… | python3, php, awk -f -).
func interpreterReason(name string, spec interpreterSpec, args []shellWord) string {
	// Read once without the options' values and once with them: an option the rules do not know may hide the next.
	for _, values := range []bool{false, true} {
		if opt := inlineProgramOption(spec, args, values); opt != "" {
			return reasonOpaque + name + " " + opt
		}
	}
	if interpreterReadsStdin(name, spec, args) {
		return reasonOpaque + name + reasonStdinDetail
	}
	return ""
}

// inlineProgramOption returns the option that gives an interpreter its program on the command line (python -c,
// node -e / -p, perl -e / -E, ruby -e), or "program" for an awk program that may run commands; "" when it runs a
// file. values: the options' values are skipped.
func inlineProgramOption(spec interpreterSpec, args []shellWord, values bool) string {
	fromFile := false
	for i := 0; i < len(args); i++ {
		t := args[i].text
		switch {
		case t == "--":
			return operandProgram(spec, args, i+1, fromFile)
		case longInline(spec, t):
			return t
		case strings.HasPrefix(t, "-") && len(t) > 1:
			if !strings.HasPrefix(t, "--") && strings.ContainsAny(t[1:], spec.inline) {
				return t
			}
			if _, _, exact, ok := fileOption(spec, t); ok && exact {
				fromFile = true
			}
			if values {
				i += spec.values[t]
			}
		default:
			return operandProgram(spec, args, i, fromFile)
		}
	}
	return ""
}

// operandProgram returns "program" when args[i] is an awk program that may start a command (system(), a pipe).
func operandProgram(spec interpreterSpec, args []shellWord, i int, fromFile bool) string {
	if !spec.runsCommands || fromFile || i >= len(args) {
		return ""
	}
	if p := args[i].text; args[i].dynamic || strings.Contains(p, "system") || strings.Contains(p, "|") {
		return "program"
	}
	return ""
}

func longInline(spec interpreterSpec, t string) bool {
	for _, l := range spec.long {
		if t == l || strings.HasPrefix(t, l+"=") {
			return true
		}
	}
	return false
}

// fileOption reads an option of spec that names its program's file: -f x, -fx, --file=x, or the letter among others
// (-rf x). value: the file when glued; next: the file is the next word; exact: the option is that one alone, not a
// letter among others whose values the rules may misread (awk -vfile=x).
func fileOption(spec interpreterSpec, t string) (value string, next bool, exact bool, ok bool) {
	for _, f := range spec.files {
		switch {
		case t == f:
			return "", true, true, true
		case strings.HasPrefix(t, f+"="):
			return t[len(f)+1:], false, true, true
		case strings.HasPrefix(f, "--") || strings.HasPrefix(t, "--"):
		case strings.HasPrefix(t, f):
			return t[len(f):], false, true, true
		case strings.ContainsRune(t[1:], rune(f[1])):
			k := strings.IndexRune(t[1:], rune(f[1])) + 1
			return t[k+1:], k == len(t)-1, false, true
		}
	}
	return "", false, false, false
}

// interpreterReadsStdin tells whether an interpreter without an inline program takes it from standard input
// (… | python3, node -, perl < x, awk -f -).
func interpreterReadsStdin(name string, spec interpreterSpec, args []shellWord) bool {
	fromFile := false
	for i := 0; i < len(args); i++ {
		a := args[i].text
		value, next, exact, isFile := "", false, false, false
		if strings.HasPrefix(a, "-") && len(a) > 1 {
			value, next, exact, isFile = fileOption(spec, a)
		}
		switch {
		case a == "--":
		case len(args) == 1 && printOnlyOptions[a] && spec.values[a] == 0:
			return false
		case a == "-m" && strings.HasPrefix(strings.ToLower(name), "python"):
			return false
		case isFile:
			if next && i+1 < len(args) {
				i++
				value = args[i].text
			}
			if isStdinOperand(value) {
				return true
			}
			fromFile = fromFile || exact
		case strings.HasPrefix(a, "-") && len(a) > 1:
			i += spec.values[a]
		default:
			if fromFile || spec.operandProgram {
				return false
			}
			return isStdinOperand(a)
		}
	}
	return !fromFile && !spec.operandProgram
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

// commandHead is what stood before a command's name. movesDir: a wrapper runs it in another folder (env -C, sudo -D);
// opaque: the detail of a wrapper that runs what the rules cannot read (env -S, a sudo -s reading its standard input).
type commandHead struct {
	movesDir bool
	opaque   string
	// scripts: the command lines held by the variables set before the name (GIT_EDITOR='…').
	scripts []string
	// inline: the command lines a wrapper runs in the same folder (flock -c '…', watch …, npx -c '…') (#2888).
	inline []string
}

// stripWrappers drops what stands before a command's name: leading assignments (FOO=bar), the shell's reserved words
// (#2888) and the programs that run the next word (sudo, env…), with their options.
func stripWrappers(words []shellWord) ([]shellWord, commandHead) {
	var head commandHead
	for len(words) > 0 {
		w := words[0].text
		switch {
		case headerWords[w]:
			return nil, head
		case reservedWords[w]:
			words = words[1:]
			continue
		case namedWords[w]:
			words = words[min(2, len(words)):]
			continue
		}
		if eq := strings.IndexByte(w, '='); eq > 0 && !strings.ContainsAny(w[:eq], "/-") {
			opaque, script := assignmentRisk(words[0])
			if opaque != "" {
				head.opaque = opaque
				return nil, head
			}
			if script != "" {
				head.scripts = append(head.scripts, script)
			}
			words = words[1:]
			continue
		}
		name := strings.ToLower(path.Base(w))
		if spec, n, ok := strictWrapperOf(name, words); ok {
			rest, scripts, moves, opaque := readStrictWrapper(name, spec, words[n:])
			if opaque != "" {
				head.opaque = opaque
				return nil, head
			}
			head.inline = append(head.inline, scripts...)
			head.movesDir = head.movesDir || moves
			words = rest
			continue
		}
		if !commandWrappers[name] {
			return words, head
		}
		words = words[1:]
		shell := false
		for len(words) > 0 && strings.HasPrefix(words[0].text, "-") && words[0].text != "-" {
			opt := words[0].text
			words = words[1:]
			if opt == "--" {
				break
			}
			short := !strings.HasPrefix(opt, "--")
			switch name {
			case "env":
				if strings.HasPrefix(opt, "--split-string") || (short && strings.ContainsRune(opt[1:], 'S')) {
					// env -S splits a string into a command line of its own.
					head.opaque = "env -S"
					return nil, head
				}
				head.movesDir = head.movesDir || strings.HasPrefix(opt, "--chdir") || (short && strings.ContainsRune(opt[1:], 'C'))
			case "sudo", "doas":
				shell = shell || opt == "--shell" || opt == "--login" || (short && strings.ContainsAny(opt[1:], "si"))
				head.movesDir = head.movesDir || strings.HasPrefix(opt, "--chdir") || opt == "-D"
			}
			if (wrapperValueOptions[name][opt] || (short && lastTakesValue(name, opt))) && len(words) > 0 {
				words = words[1:]
			}
		}
		if wrapperLeadingOperand[name] && len(words) > 0 {
			words = words[1:]
		}
		if shell && len(words) == 0 {
			// sudo -s and sudo -i without a command start a shell that reads its standard input.
			head.opaque = name + reasonStdinDetail
			return nil, head
		}
	}
	return words, head
}

// lastTakesValue tells whether a group of short options (env -iu X, sudo -nu root) ends with one that takes the next
// word as its value: the letters before it take none, else the rest of the group is the value (sudo -uroot).
func lastTakesValue(name string, opt string) bool {
	if len(opt) < 3 {
		return false
	}
	for i := 1; i < len(opt); i++ {
		if wrapperValueOptions[name]["-"+opt[i:i+1]] {
			return i == len(opt)-1
		}
	}
	return false
}

// cdOperands drops cd's options (-P, -L, -e, -@, zsh's -q and -s, and --) before its folder.
func cdOperands(args []shellWord) []shellWord {
	for len(args) > 0 {
		t := args[0].text
		if t == "--" {
			return args[1:]
		}
		if len(t) < 2 || t[0] != '-' || strings.Trim(t[1:], "PLe@qs") != "" {
			return args
		}
		args = args[1:]
	}
	return args
}

func changeDir(cwd string, known bool, args []shellWord, home string) (string, bool) {
	if len(args) == 0 {
		return home, home != ""
	}
	arg := args[0]
	// -, +1, -2: the previous folder or the directory stack; ~user, ~+, ~-: another user's home or a folder of the
	// stack. None of them is known.
	// cd ln?: a pattern may name a link, whose target the rules would not follow (#2888 review, round 2).
	if arg.dynamic || arg.glob || strings.HasPrefix(arg.text, "-") || strings.HasPrefix(arg.text, "+") ||
		(strings.HasPrefix(arg.text, "~") && arg.text != "~" && !strings.HasPrefix(arg.text, "~/")) {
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
//
// #2888, round 2: a long option may be abbreviated (--rec),
// a path is compared once the links on its way are followed, a pattern whose name starts with a dot may match ".."
// (bash 3.2's .*), and on a line that makes a link no operand can be placed.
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
			// GNU rm takes any unambiguous start of a long option: --rec, --for.
			forced = forced || a.dynamic || (len(a.text) > 2 && (strings.HasPrefix("--recursive", a.text) ||
				strings.HasPrefix("--force", a.text)))
			continue
		}
		if options && strings.HasPrefix(a.text, "-") && len(a.text) > 1 {
			forced = forced || a.dynamic || strings.ContainsAny(a.text[1:], "rRf")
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
		if op.dynamic || c.linked || strings.HasPrefix(op.text, "~") || dotPattern(op) {
			return op.text
		}
		raw := op.text
		if !filepath.IsAbs(raw) {
			if curDir == "" {
				return op.text
			}
			raw = curDir + "/" + raw
		}
		last := strings.HasSuffix(op.text, "/")
		if !removablePath(raw, last, sessionDir, c) {
			return op.text
		}
		if !op.glob {
			continue
		}
		// rm -rf ln?/sub: the names a pattern matches are followed one by one, as the shell will find them (#2888
		// review, round 2). zsh's **/ and ***/ walk folders (***/ through links): they ask.
		matches, ok := globPaths(raw, c.work)
		if !ok || slices.ContainsFunc(matches, func(m string) bool { return !removablePath(m, last, sessionDir, c) }) {
			return op.text
		}
	}
	return ""
}

// removablePath tells whether rm -r may remove raw: with its links followed, it is in a temporary folder or inside the
// session's own folder. Past the bound it is not looked up, and the request asks by itself (readWhole).
func removablePath(raw string, last bool, sessionDir string, c PermissionCheck) bool {
	refused := c.work.refused
	if !c.work.affords(pathWork) {
		return true
	}
	p := physicalPath(raw, last, c.work)
	if c.work.refused > refused {
		return true
	}
	if p == "" {
		return false
	}
	if inTempDir(p, c) {
		return true
	}
	if sessionDir != "" {
		sessionDir = c.work.physicalDir(sessionDir)
	}
	return sessionDir != "" && within(p, sessionDir) && p != sessionDir
}

// globPaths returns the paths a pattern matches now, ok false when the rules cannot list them. Each folder it lists is
// counted: past the bound it stops, and the request asks by itself (readWhole).
func globPaths(pattern string, work *readWork) ([]string, bool) {
	if strings.Contains(pattern, "**") {
		return nil, false
	}
	pattern = strings.ReplaceAll(pattern, "[!", "[^")
	if _, err := filepath.Match(pattern, ""); err != nil {
		return nil, false
	}
	found := []string{""}
	if !filepath.IsAbs(pattern) {
		found = []string{"."}
	}
	for _, part := range strings.Split(pattern, "/") {
		if part == "" {
			continue
		}
		var next []string
		for _, dir := range found {
			if !work.affords(lookUpWork) {
				return nil, true
			}
			if !strings.ContainsAny(part, `*?[\`) {
				if _, err := os.Lstat(dir + "/" + part); err == nil {
					next = append(next, dir+"/"+part)
				}
				continue
			}
			for _, name := range namesIn(dir+"/", work) {
				if ok, _ := filepath.Match(part, name); ok {
					next = append(next, dir+"/"+name)
				}
			}
		}
		found = next
	}
	return found, true
}

// namesIn lists a folder a part at a time, so that a huge one is not read past the bound.
func namesIn(dir string, work *readWork) []string {
	const atOnce = 1024
	f, err := os.Open(dir)
	if err != nil {
		return nil
	}
	defer f.Close()
	var names []string
	for {
		more, err := f.Readdirnames(atOnce)
		names = append(names, more...)
		if !work.affords(nameWork*len(more)) || err != nil {
			return names
		}
	}
}

// inTempDir tells whether p, with its links followed, is inside one of the temporary folders, theirs followed too.
func inTempDir(p string, c PermissionCheck) bool {
	for _, t := range c.TempDirs {
		if t == "" {
			continue
		}
		dir := c.work.physicalDir(t)
		if within(p, dir) && p != dir {
			return true
		}
	}
	return false
}

// dotPattern tells whether an rm operand is a pattern one of whose names starts with a dot: bash 3.2 matches .* with
// "." and "..", so rm -rf .* removes the folder above.
func dotPattern(op shellWord) bool {
	if !op.glob {
		return false
	}
	for _, part := range strings.Split(op.text, "/") {
		if strings.HasPrefix(part, ".") && strings.ContainsAny(part, "*?[") {
			return true
		}
	}
	return false
}

// forcePushTarget returns the main branch a forced or deleting git push would change, "" when it changes none.
func forcePushTarget(args []shellWord, cwd string, cwdKnown bool, c PermissionCheck) string {
	dir, dirKnown := cwd, cwdKnown
	// pushConfig: git -c push.default=matching or -c remote.x.push=… sets what a push without a refspec pushes.
	pushConfig := false
	i := 0
	for ; i < len(args); i++ {
		a := args[i].text
		if a == "-C" && i+1 < len(args) {
			dir, dirKnown = changeDir(dir, dirKnown, args[i+1:i+2], c.Home)
			i++
			continue
		}
		if a == "-c" && i+1 < len(args) {
			v := strings.ToLower(args[i+1].text)
			pushConfig = pushConfig || strings.HasPrefix(v, "push.") || strings.HasPrefix(v, "remote.")
		}
		// --git-dir, --work-tree: another repository, whose branch the rules do not know.
		if strings.HasPrefix(a, "--git-dir") || strings.HasPrefix(a, "--work-tree") {
			dirKnown = false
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
	if pushConfig && len(refspecs) == 0 {
		// The configured refspec may force (+refs/heads/*:refs/heads/*) without -f on the line.
		return "the refspecs set by git -c"
	}
	if !forced {
		return ""
	}
	if all {
		return "every branch"
	}
	for _, r := range refspecs {
		// ":" and "+:" push the matching branches; a pattern (refs/heads/*) pushes every branch it matches.
		spec := strings.TrimPrefix(r.text, "+")
		if spec == "" || spec == ":" || strings.Contains(spec, "*") {
			return "every matching branch (" + clipDetail(r.text) + ")"
		}
	}
	current := func() string {
		if !dirKnown || c.Branch == nil || !c.work.affords(branchWork) {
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
		// git completes heads/main to refs/heads/main.
		dst = strings.TrimPrefix(strings.TrimPrefix(dst, "refs/"), "heads/")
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
