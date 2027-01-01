// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenttoolkit"
	"github.com/wavetermdev/waveterm/pkg/molten/fileconfine"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// What the message field of the conversation view adds to a message besides its text (FR-CONV-003, AC-7 to AC-9, #3070): the
// images (convimage keeps their copies), the project's files for an @ mention, and the commands the session has for a "/".
// Every command here is a window's own, called from a gesture: the route's policy lets in nothing else (route.go), and none
// types a key. What they read is the agent's own folder, found by wavesrv from the terminal, never a folder the window names.

const (
	// must match frontend/moltenterm-shell/conversation/composer/composer-wire.ts
	ConversationImageStageCommand = "moltenconvimagestage"
	ConversationImageDropCommand  = "moltenconvimagedrop"
	ConversationImageReadCommand  = "moltenconvimageread"
	ConversationFilesCommand      = "moltenconvfiles"
	ConversationSlashCommand      = "moltenconvslash"

	// MaxMentionFiles is how many entries a list holds: the list is for choosing, a longer one says it was cut.
	MaxMentionFiles = 80

	AttachOk      = "ok"
	AttachRefused = "refused"

	// What keeps an entry from being typed as a mention.
	MentionReasonName = "name"
	MentionReasonLink = "link"

	// Why a list is not given.
	AttachReasonNoAgent  = "noagent"
	AttachReasonOutside  = "outside"
	AttachReasonNoFolder = "nofolder"
	// AttachReasonNoProject: the workspace has no project and the agent's folder is in no repository.
	AttachReasonNoProject = "noproject"
	AttachReasonSearch    = "search"

	SlashSourceBuiltin = "builtin"
	SlashSourceCommand = "command"
	SlashSourceSkill   = "skill"
)

// FileMatch is one entry of a search below a folder: Name is relative to it, slash-separated.
type FileMatch struct {
	Name  string
	IsDir bool
	Link  bool
}

// FileSearcher is the file panel's own search (pkg/molten/filesearch, which registers it): this package cannot import it.
// The entries of folder whose name holds pattern, its own when recursive is false, those of every subfolder when true;
// hidden entries, .git and node_modules are left out; links are listed and never followed.
type FileSearcher func(folder string, pattern string, recursive bool) (matches []FileMatch, truncated bool, err error)

var fileSearchLock sync.Mutex
var fileSearcher FileSearcher

func UseFileSearch(s FileSearcher) {
	fileSearchLock.Lock()
	defer fileSearchLock.Unlock()
	fileSearcher = s
}

func getFileSearch() FileSearcher {
	fileSearchLock.Lock()
	defer fileSearchLock.Unlock()
	return fileSearcher
}

// ConversationImageRequest: the bytes of an image of a draft (Data), the ids of copies to delete (Ids), or the one to read (Id).
type ConversationImageRequest struct {
	BlockId string   `json:"blockid"`
	Data    []byte   `json:"data,omitempty"`
	Ids     []string `json:"ids,omitempty"`
	Id      string   `json:"id,omitempty"`
}

// ConversationImage is a copy of an image of a draft, for a window that did not add it (#3197). No Data: it is gone.
type ConversationImage struct {
	Mime string `json:"mime,omitempty"`
	Data []byte `json:"data,omitempty"`
}

// ConversationFilesRequest asks for the entries of the agent's folder whose name holds Query (its own entries when empty).
// Project: the bound the file panel keeps for the terminal's workspace, "" for none: the agent's folder must lie inside it.
type ConversationFilesRequest struct {
	BlockId string `json:"blockid"`
	Query   string `json:"query,omitempty"`
	Project string `json:"project,omitempty"`
}

// ConversationFile is one entry a mention can name: Path is relative to the agent's folder, slash-separated, with a slash
// ending a folder. Reason: why it cannot be typed ("" when it can).
type ConversationFile struct {
	Path   string `json:"path"`
	IsDir  bool   `json:"isdir,omitempty"`
	Reason string `json:"reason,omitempty"`
}

type ConversationFilesResult struct {
	Result      string             `json:"result"`
	Files       []ConversationFile `json:"files,omitempty"`
	Truncated   bool               `json:"truncated,omitempty"`
	Reason      string             `json:"reason,omitempty"`
	Message     string             `json:"message,omitempty"`
	MessageText *uimsg.Text        `json:"messagetext,omitempty"`
}

// ConversationSlashRequest asks for the commands the agent of a terminal has.
type ConversationSlashRequest struct {
	BlockId string `json:"blockid"`
}

// SlashCommand is a command the "/" list offers: Name as it is typed, with its slash. Source: builtin (one the view knows,
// whose words the window has), command or skill (the session's own, with the description its file gives). Opens: "menu"
// for a command of the view's list that opens a menu in the terminal, which the window says before it is typed.
type SlashCommand struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source"`
	Scope       string `json:"scope,omitempty"`
	Plugin      string `json:"plugin,omitempty"`
	Opens       string `json:"opens,omitempty"`
}

type ConversationSlashResult struct {
	Result      string         `json:"result"`
	Commands    []SlashCommand `json:"commands,omitempty"`
	Reason      string         `json:"reason,omitempty"`
	Message     string         `json:"message,omitempty"`
	MessageText *uimsg.Text    `json:"messagetext,omitempty"`
}

// agentFolder finds the agent of a terminal and the folder it runs in: where its session reads its own files and where an
// @ mention starts. ok false: nothing is there to read.
func (u *Updater) agentFolder(ctx context.Context, blockId string) (agent string, name string, cwd string, ok bool) {
	st, out := u.inspect(ctx, blockId)
	if out != nil || st.adapter == nil {
		return "", "", "", false
	}
	cwd = u.env.Cwd(st.agent.Pid)
	if cwd == "" {
		cwd = u.env.Cwd(st.shell.Pid)
	}
	return st.agent.Agent, st.adapter.Name(), logicalCwd(cwd, st.block), cwd != ""
}

func noAgentAttach(name string) (string, *uimsg.Text, string) {
	if name == "" {
		return AttachReasonNoAgent, uimsg.Make("termupdate.input.noagentany"), "The agent no longer runs in this terminal."
	}
	return AttachReasonNoAgent, uimsg.Make("termupdate.input.noagent", "agent", name), fmt.Sprintf("%s no longer runs in this terminal.", name)
}

// ConversationFiles lists the entries a mention can name, below the agent's folder, by the file panel's own search (hidden
// entries, .git and node_modules left out, links listed and never followed). A link is not offered: where it leads is not the
// folder's own to say. A folder outside the bound the panel keeps is not listed at all.
func (u *Updater) ConversationFiles(ctx context.Context, req ConversationFilesRequest) ConversationFilesResult {
	_, name, cwd, ok := u.agentFolder(ctx, req.BlockId)
	if !ok {
		reason, text, message := noAgentAttach(name)
		return ConversationFilesResult{Result: AttachRefused, Reason: reason, MessageText: text, Message: message}
	}
	bound := req.Project
	if bound == "" {
		bound = u.repositoryOf(cwd)
		if bound == "" {
			return ConversationFilesResult{Result: AttachRefused, Reason: AttachReasonNoProject,
				MessageText: uimsg.Make("termupdate.conversation.files.noproject"), Message: "This terminal's folder is in no project and no repository: its files are not listed."}
		}
	}
	if check := fileconfine.Check(cwd, bound); !check.Inside {
		return ConversationFilesResult{Result: AttachRefused, Reason: AttachReasonOutside,
			MessageText: uimsg.Make("termupdate.conversation.files.outside"), Message: "This terminal's folder is outside the project: its files are not listed."}
	}
	search := getFileSearch()
	if search == nil {
		return ConversationFilesResult{Result: AttachRefused, Reason: AttachReasonSearch,
			MessageText: uimsg.Make("termupdate.conversation.files.search"), Message: "The folder could not be read."}
	}
	query := strings.TrimSpace(req.Query)
	found, truncated, err := search(cwd, query, query != "")
	if err != nil {
		return ConversationFilesResult{Result: AttachRefused, Reason: AttachReasonSearch,
			MessageText: uimsg.Make("termupdate.conversation.files.search"), Message: "The folder could not be read."}
	}
	rtn := ConversationFilesResult{Result: AttachOk, Truncated: truncated}
	for _, m := range found {
		if len(rtn.Files) >= MaxMentionFiles {
			rtn.Truncated = true
			break
		}
		rtn.Files = append(rtn.Files, mentionOf(m))
	}
	return rtn
}

func (u *Updater) repositoryOf(folder string) string {
	if u.env.Repository == nil {
		return ""
	}
	return u.env.Repository(folder)
}

// projectRepository is the repository that holds folder, the bound of the @ list when the workspace has no project. A
// repository whose root is the home folder or the root of a volume is no project: an agent started in the home folder would
// list everything the home folder holds.
func projectRepository(folder string) string {
	root := molten.FindGitRoot(folder)
	if root == "" || root == filepath.VolumeName(root)+string(filepath.Separator) {
		return ""
	}
	if home, err := os.UserHomeDir(); err == nil && filepath.Clean(home) == root {
		return ""
	}
	return root
}

// mentionOf is the entry a match makes, with the reason it cannot be typed.
func mentionOf(m FileMatch) ConversationFile {
	rel := filepath.ToSlash(m.Name)
	file := ConversationFile{Path: rel, IsDir: m.IsDir}
	if file.IsDir {
		file.Path += "/"
	}
	switch {
	case m.Link:
		file.Reason = MentionReasonLink
	case !typedMentionPath(rel):
		file.Reason = MentionReasonName
	}
	return file
}

// typedMentionPath tells whether a relative path can be typed after an @ the way the agent documents it: its plain form,
// letters, digits and a few separators. A space or any other character would need a quoting the agent does not document.
func typedMentionPath(rel string) bool {
	if rel == "" || strings.HasPrefix(rel, "/") || strings.HasPrefix(rel, "-") {
		return false
	}
	for _, part := range strings.Split(rel, "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	for _, r := range rel {
		if !(unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("_./-+", r)) {
			return false
		}
	}
	return true
}

// ConversationSlash lists the commands of the agent of a terminal: the ones the view knows, then the commands and skills the
// session has. The same list decides which command a message may start with (typeConversation).
func (u *Updater) ConversationSlash(ctx context.Context, req ConversationSlashRequest) ConversationSlashResult {
	agent, name, cwd, ok := u.agentFolder(ctx, req.BlockId)
	if !ok {
		reason, text, message := noAgentAttach(name)
		return ConversationSlashResult{Result: AttachRefused, Reason: reason, MessageText: text, Message: message}
	}
	return ConversationSlashResult{Result: AttachOk, Commands: u.slashCommands(agent, cwd)}
}

// slashCommands is the list: the view's own commands, then the session's, none twice.
func (u *Updater) slashCommands(agent string, cwd string) []SlashCommand {
	var rtn []SlashCommand
	seen := map[string]bool{}
	add := func(c SlashCommand) {
		key := strings.ToLower(c.Name)
		if seen[key] {
			return
		}
		seen[key] = true
		rtn = append(rtn, c)
	}
	for _, list := range [][]string{inlineCommands[agent], menuCommands[agent]} {
		for _, name := range list {
			c := SlashCommand{Name: name, Source: SlashSourceBuiltin}
			if menuOpening(agent, name) != "" {
				c.Opens = KindMenu
			}
			add(c)
		}
	}
	if u.env.SessionCommands != nil && cwd != "" {
		for _, c := range u.env.SessionCommands(agent, cwd) {
			add(c)
		}
	}
	return rtn
}

var typedCommandName = regexp.MustCompile(`^/[A-Za-z][A-Za-z0-9_:.-]*$`)

// sessionCommands reads the commands and skills the agent's session has for the folder it runs in, through the toolkit the
// agent window already shows: names and one line of description, never a body. A skill the developer cannot type, and a name
// that is not one line of plain characters, are left out.
func sessionCommands(agent string, cwd string) []SlashCommand {
	read := agenttoolkit.ReaderFor(agent)
	if read == nil {
		return nil
	}
	tk := read(agentEnv(), cwd)
	var rtn []SlashCommand
	for _, c := range tk.Commands {
		if name := "/" + c.Name; typedCommandName.MatchString(name) {
			rtn = append(rtn, SlashCommand{Name: name, Description: c.Description, Source: SlashSourceCommand, Scope: c.Scope, Plugin: c.Plugin})
		}
	}
	for _, s := range tk.Skills {
		if s.Hidden || !agenttoolkit.ValidCommandName(s.Name) {
			continue
		}
		name := "/" + s.Name
		if s.Plugin != "" {
			name = "/" + s.Plugin + ":" + s.Name
		}
		if typedCommandName.MatchString(name) {
			rtn = append(rtn, SlashCommand{Name: name, Description: s.Description, Source: SlashSourceSkill, Scope: s.Scope, Plugin: s.Plugin})
		}
	}
	return rtn
}

// sessionKnows tells whether word (with its slash) is a command or a skill the session has. The comparison is exact: a
// name is a file's, which the agent matches as it is written.
func (u *Updater) sessionKnows(agent string, cwd string, word string) bool {
	if u.env.SessionCommands == nil || cwd == "" {
		return false
	}
	return slices.ContainsFunc(u.env.SessionCommands(agent, cwd), func(c SlashCommand) bool { return c.Name == word })
}

// slashWord is the name a message that starts with a slash begins with.
func slashWord(text string) string {
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return ""
	}
	return fields[0]
}

// imagePaths finds the copy of each id of a message's images; false when one is gone, or when no store is given.
func (u *Updater) imagePaths(blockId string, ids []string) ([]string, bool) {
	if u.env.ImagePath == nil {
		return nil, false
	}
	paths := make([]string, 0, len(ids))
	for _, id := range ids {
		path, ok := u.env.ImagePath(blockId, id)
		if !ok {
			return nil, false
		}
		paths = append(paths, path)
	}
	return paths, true
}
