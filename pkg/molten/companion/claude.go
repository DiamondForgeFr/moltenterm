// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Claude Code keeps one JSONL transcript per session in <config>/projects/<slugified cwd>/<session id>.jsonl, the
// config folder being $CLAUDE_CONFIG_DIR or ~/.claude. Each line is one record: user prompts and tool results
// ("user"), one content block of the model's message per line ("assistant": text, thinking, tool_use), attachments
// (task reminders among them) and bookkeeping records this adapter ignores.

const claudeSlugMax = 200

// A sub-agent's facts (#601) are read from the end of its transcript; its meta files are small and few.
const (
	claudeSubagentTailBytes = 256 * 1024
	claudeMaxSubagentMetas  = 200
	claudeMaxMetaBytes      = 64 * 1024
)

var claudeSlugRegex = regexp.MustCompile(`[^A-Za-z0-9]`)

// Records Claude Code writes that carry nothing for the companion; a record with a session id is known too.
var claudeQuietTypes = map[string]bool{
	"system": true, "summary": true, "file-history-snapshot": true, "file-history-delta": true,
	"permission-mode": true, "mode": true, "last-prompt": true, "ai-title": true, "custom-title": true,
	"pr-link": true, "frame-link": true, "queue-operation": true, "tag": true,
	// Hooks' and shells' progress while a call runs: the call's result tells the rest.
	"progress": true,
}

// An agent id names a file: letters, digits, dashes and underscores only.
var claudeAgentIdRegex = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)

type ClaudeAdapter struct {
	roots []string
}

// MakeClaudeAdapter reads sessions under the given roots, or Claude Code's own and the
// configured ones (agent:sessionroots) when roots is nil.
func MakeClaudeAdapter(roots []string) *ClaudeAdapter {
	if roots == nil {
		config := os.Getenv("CLAUDE_CONFIG_DIR")
		if config == "" {
			if home := homeDir(); home != "" {
				config = filepath.Join(home, ".claude")
			}
		}
		if config != "" {
			roots = []string{filepath.Join(config, "projects")}
		}
		roots = withExtraRoots(molten.AgentIdClaude, roots)
	}
	return &ClaudeAdapter{roots: roots}
}

func (a *ClaudeAdapter) Id() string {
	return molten.AgentIdClaude
}

// ReadsConversation: the conversation view shows a Claude Code session (agentcontinuity: the conversation feature).
func (a *ClaudeAdapter) ReadsConversation() bool {
	return true
}

func (a *ClaudeAdapter) Roots() []string {
	return a.roots
}

// ClaudeSlug is the folder name Claude Code gives a working directory: every character but letters and digits
// becomes a dash.
func ClaudeSlug(cwd string) string {
	return claudeSlugRegex.ReplaceAllString(cwd, "-")
}

// <slug>/<session>.jsonl, nothing deeper (sub-agents' transcripts live in <slug>/<session>/subagents/).
func (a *ClaudeAdapter) ValidLayout(rel string) bool {
	parts := strings.Split(rel, "/")
	if len(parts) != 2 {
		return false
	}
	return parts[0] != "" && !strings.HasPrefix(parts[1], ".") && strings.HasSuffix(parts[1], ".jsonl")
}

// SubagentWritten reads when a sub-agent last wrote <slug>/<session>/subagents/agent-<id>.jsonl.
func (a *ClaudeAdapter) SubagentWritten(sessionPath string, agentId string) int64 {
	if !claudeAgentIdRegex.MatchString(agentId) || !strings.HasSuffix(sessionPath, ".jsonl") {
		return 0
	}
	dir := strings.TrimSuffix(sessionPath, ".jsonl")
	info, err := os.Stat(filepath.Join(dir, "subagents", "agent-"+agentId+".jsonl"))
	if err != nil || !info.Mode().IsRegular() {
		return 0
	}
	return info.ModTime().UnixMilli()
}

// SubagentIds reads the sub-agents' agent-<id>.meta.json files next to the session: each names the call that started
// its agent (toolUseId), foreground agents included. The most recently written are read first (#2397).
func (a *ClaudeAdapter) SubagentIds(sessionPath string) map[string]string {
	if !strings.HasSuffix(sessionPath, ".jsonl") {
		return nil
	}
	dir := claudeSubagentDir(sessionPath)
	entries := claudeSubagentEntries(dir)
	if entries == nil {
		return nil
	}
	rtn := map[string]string{}
	for i, e := range entries {
		if i >= claudeMaxSubagentMetas {
			break
		}
		agentId := e.id
		meta, ok := readClaudeSubagentMeta(filepath.Join(dir, "agent-"+agentId+".meta.json"))
		if !ok || meta.ToolUseId == "" {
			continue
		}
		rtn[meta.ToolUseId] = agentId
	}
	return rtn
}

// ReadSubagent reads the end of a sub-agent's transcript for its latest model (the model's own answers) and effort,
// and its branch from its own folder on disk (#967): its worktree's (agent-<id>.meta.json), else the worktree its tool
// calls work in (#2522), else its records' cwd. The branch its records name is never taken: Claude Code shares it
// across the worktrees of one process.
func (a *ClaudeAdapter) ReadSubagent(sessionPath string, agentId string) (SubagentFacts, bool) {
	if !claudeAgentIdRegex.MatchString(agentId) || !strings.HasSuffix(sessionPath, ".jsonl") {
		return SubagentFacts{}, false
	}
	subs := filepath.Join(strings.TrimSuffix(sessionPath, ".jsonl"), "subagents")
	path := filepath.Join(subs, "agent-"+agentId+".jsonl")
	if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() {
		return SubagentFacts{}, false
	}
	tail, err := readFileTail(path, claudeSubagentTailBytes)
	if err != nil {
		return SubagentFacts{}, false
	}
	meta, _ := readClaudeSubagentMeta(filepath.Join(subs, "agent-"+agentId+".meta.json"))
	dir := meta.WorktreePath
	tf := claudeTailFacts(tail, dir == "", dir == "")
	if dir == "" {
		dir = claudeSubagentWorkFolder(tf.cwd, tf.folders)
	}
	model, effort := a.withAgentDefinition(tf.model, tf.effort, meta.AgentType, dir)
	facts := SubagentFacts{Model: model, Effort: effort, Worktree: dir}
	facts.Branch = FolderBranch(dir)
	return facts, facts.Model != "" || facts.Effort != "" || facts.Branch != ""
}

type claudeTailRec struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Cwd       string `json:"cwd"`
	Effort    string `json:"effort"`
	Message   struct {
		Model   string          `json:"model"`
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

func claudeTailRecord(line []byte) (claudeTailRec, bool) {
	var rec claudeTailRec
	if len(line) == 0 || json.Unmarshal(line, &rec) != nil {
		return claudeTailRec{}, false
	}
	return rec, true
}

func splitLines(tail []byte) [][]byte {
	return bytes.Split(tail, []byte("\n"))
}

func (a *ClaudeAdapter) projectDirs(root string, cwd string) []string {
	slug := ClaudeSlug(filepath.Clean(cwd))
	if len(slug) <= claudeSlugMax {
		return []string{filepath.Join(root, slug)}
	}
	// A long path's folder is cut and suffixed with a hash: match the cut part.
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var rtn []string
	for _, e := range entries {
		if e.IsDir() && strings.HasPrefix(e.Name(), slug[:claudeSlugMax]) {
			rtn = append(rtn, filepath.Join(root, e.Name()))
		}
	}
	return rtn
}

func (a *ClaudeAdapter) Discover(cwd string, since time.Time) []Candidate {
	// The shell's folder may be a symlink's path (/tmp on macOS) while Claude Code names the folder after the real one.
	cwds := []string{filepath.Clean(cwd)}
	if real, err := filepath.EvalSymlinks(cwd); err == nil && real != cwds[0] {
		cwds = append(cwds, real)
	}
	var rtn []Candidate
	seen := map[string]bool{}
	for _, root := range a.roots {
		for _, c := range cwds {
			for _, dir := range a.projectDirs(root, c) {
				if seen[dir] {
					continue
				}
				seen[dir] = true
				rtn = append(rtn, a.discoverDir(dir, cwd, since)...)
			}
		}
	}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].Modified > rtn[j].Modified })
	return rtn
}

func (a *ClaudeAdapter) discoverDir(dir string, cwd string, since time.Time) []Candidate {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var rtn []Candidate
	folder := makeQueryFolder(cwd)
	for _, e := range entries {
		name := e.Name()
		if !e.Type().IsRegular() || !strings.HasSuffix(name, ".jsonl") || strings.HasPrefix(name, ".") {
			continue
		}
		info, err := e.Info()
		if err != nil || info.ModTime().Before(since.Add(-startSlack)) {
			continue
		}
		path := filepath.Join(dir, name)
		head := cachedHead(a, path, info, folder, claudeHead)
		c := Candidate{Path: path, Id: strings.TrimSuffix(name, ".jsonl"), Modified: info.ModTime().UnixMilli(),
			Started: head.started, Prompt: head.prompt, Command: head.command, cwd: head.cwd}
		if c.cwd != "" && !head.in(folder) {
			continue
		}
		rtn = append(rtn, c)
	}
	return rtn
}

// claudeHead reads a session's folder, start and first prompt from the head of its transcript.
func claudeHead(path string) headFacts {
	var h headFacts
	hp, atEnd := readHeadUntil(path, headMaxLines, func(rec map[string]any) bool {
		if boolean(rec, "isSidechain") {
			return false
		}
		if h.cwd == "" {
			h.cwd = str(rec, "cwd")
		}
		if h.started == 0 {
			h.started = parseTime(str(rec, "timestamp"))
		}
		if h.prompt == "" && str(rec, "type") == "user" && !boolean(rec, "isMeta") && !boolean(rec, "isCompactSummary") {
			text := WithoutPasteTags(claudePromptText(obj(rec, "message")))
			if h.command == "" {
				h.command = commandName(text)
			}
			h.prompt = titleOf(titlePrompt(text))
		}
		return h.cwd != "" && h.started != 0 && h.prompt != ""
	})
	h.hp, h.complete = hp, !atEnd
	return h
}

// claudePromptText is the text of a user message: a plain string, or its text blocks (tool results are not prompts).
func claudePromptText(msg map[string]any) string {
	if msg == nil {
		return ""
	}
	if s, ok := msg["content"].(string); ok {
		return s
	}
	var parts []string
	for _, item := range arr(msg, "content") {
		block := asObj(item)
		if str(block, "type") == "text" {
			parts = append(parts, str(block, "text"))
		}
	}
	return strings.Join(parts, "\n")
}

func (a *ClaudeAdapter) Parse(rec map[string]any, s *Session) bool {
	kind := str(rec, "type")
	if v := str(rec, "version"); v != "" {
		s.Format = "Claude Code " + v
	}
	if boolean(rec, "isSidechain") {
		return true
	}
	at := parseTime(str(rec, "timestamp"))
	s.SetRecordTime(at)
	s.NoteRecordId(str(rec, "uuid"))
	if s.Id == "" {
		s.Id = str(rec, "sessionId")
	}
	if cwd := str(rec, "cwd"); cwd != "" {
		s.Cwd = cwd
	}
	// After the record: a prompt that comes with a new branch gives it to its own topic, not to the one before.
	defer s.SetBranch(str(rec, "gitBranch"))
	switch kind {
	case "user":
		s.CapDialogEnds(at)
		a.parseUser(rec, s, at)
		return true
	case "assistant":
		s.CapDialogEnds(at)
		a.parseAssistant(rec, s, at)
		return true
	case "attachment":
		a.parseAttachment(obj(rec, "attachment"), s, at)
		return true
	case "queue-operation":
		// A background agent's end is queued for the main agent: it may reach it as a queued command (an
		// attachment) rather than as a message of the user, so the queue tells it first.
		op := str(rec, "operation")
		if op == "enqueue" && !a.parseNotifications(str(rec, "content"), s) {
			s.NoteQueue(op, WithoutPasteTags(str(rec, "content")), at)
		} else if op == "remove" {
			s.NoteQueue(op, WithoutPasteTags(str(rec, "content")), at)
		} else if op != "enqueue" {
			s.NoteQueue(op, "", at)
		}
		return true
	case "ai-title":
		s.SetSessionName(str(rec, "aiTitle"), false)
		return true
	case "custom-title":
		name := str(rec, "customTitle")
		if name == "" {
			name = str(rec, "title")
		}
		s.SetSessionName(name, true)
		return true
	case "pr-link":
		if n, ok := num(rec, "prNumber"); ok {
			s.AddPRLink(int(n), str(rec, "prUrl"))
		}
		return true
	case "frame-link":
		// A page shown to the user (FR-MAT-001 signal 1); the records without a path only count them.
		if path, url := str(rec, "path"), str(rec, "frameUrl"); path != "" && url != "" {
			s.NotePublication(Publication{Path: path, Url: url, Title: str(rec, "title")}, at)
		}
		return true
	case "system":
		switch sub := str(rec, "subtype"); sub {
		case "turn_duration", "stop_hook_summary":
			s.NoteTurnEnd(at)
			s.NoteDialogEnd(at)
		case "compact_boundary":
			s.NoteCompact(at)
		case "local_command":
			// A slash command's own echo and output: the trials of #3070 found it was noise, and the command shows in the
			// terminal as it ran (#3097). It is the record of a command the prompt took, so no dialog was open then.
			s.NoteDialogEnd(at)
			claudeContextOutput(s, str(rec, "content"), false, at)
		default:
			if claudeHoldsMessage(rec) || claudeSystemNotice(rec) {
				s.NoteUnknown("system", sub, at)
			}
		}
		return true
	}
	if claudeQuietTypes[kind] {
		return true
	}
	// Known to Parse (a record with a session id counts as known) is not known to the conversation: it shows what it
	// cannot show, when the record holds a message. Claude Code writes records of its own book-keeping with each version
	// (session-owner, tools-used, api-request, call-started and more, #3097), and a line "Shown in the terminal" for each would
	// bury the conversation, while a list of them would never be whole: a record with no message is nothing to show.
	if !claudeHoldsMessage(rec) {
		return kind != "" && str(rec, "sessionId") != ""
	}
	if kind == "" {
		s.NoteUnknown("record", "", at)
	} else {
		s.NoteUnknown(kind, "", at)
	}
	return kind != "" && str(rec, "sessionId") != ""
}

// claudeHoldsMessage tells whether a record carries a message of the conversation: a "message" with a content, in a record
// of the conversation's own chain (a uuid, which every record of the conversation has). A record without them is the CLI's
// book-keeping, which the terminal does not show either: api-request-blob holds the request sent to the model, a message
// with a role and a content but no uuid (point 12 of the review of #3102).
func claudeHoldsMessage(rec map[string]any) bool {
	if str(rec, "uuid") == "" {
		return false
	}
	msg := obj(rec, "message")
	if msg == nil {
		return false
	}
	switch content := msg["content"].(type) {
	case string:
		return strings.TrimSpace(content) != ""
	case []any:
		return len(content) > 0
	}
	return false
}

// claudeSystemNotice tells whether a system record of a subtype the conversation does not know is a notice the terminal
// shows: Claude Code puts a notice's text at the top level of the record, and marks a problem with a level (point 4 of the
// review of #3102). Only its line is shown, never its text.
func claudeSystemNotice(rec map[string]any) bool {
	if content, ok := rec["content"].(string); ok && strings.TrimSpace(content) != "" {
		return true
	}
	switch strings.ToLower(str(rec, "level")) {
	case "error", "warning":
		return true
	}
	return false
}

func (a *ClaudeAdapter) parseUser(rec map[string]any, s *Session, at int64) {
	msg := obj(rec, "message")
	isMeta := boolean(rec, "isMeta")
	if text, ok := msg["content"].(string); ok {
		if a.parseNotifications(text, s) {
			s.StartTurn(at)
			s.NoteAgentTurn(at)
			return
		}
		text = WithoutPasteTags(text)
		s.NoteCommand(commandName(text))
		claudeContextOutput(s, text, isMeta, at)
		claudeDialogEnd(s, text, isMeta, at)
		unanswered := s.turnUnanswered
		if !isMeta && !boolean(rec, "isCompactSummary") && cleanTitleText(text) != "" && !isCommandRecord(text) {
			s.StartTurn(at)
			s.AddPrompt(titlePrompt(text), at)
		}
		claudeKeepUnanswered(s, text, unanswered)
		a.noteMessage(rec, s, text, at, false, 0)
		return
	}
	prompt := false
	callId := ""
	closedKnown := false
	images := 0
	var texts []string
	for _, item := range arr(msg, "content") {
		block := asObj(item)
		switch str(block, "type") {
		case "tool_result":
			id := str(block, "tool_use_id")
			if callId == "" {
				callId = id
			}
			if s.isPending(id) {
				closedKnown = true
			}
			s.ResolveTool(id)
			s.NoteToolResult(id, block["content"], boolean(block, "is_error"))
			result := obj(rec, "toolUseResult")
			if !boolean(block, "is_error") {
				s.NoteToolAnswers(id, obj(result, "answers"))
			}
			s.SubagentResult(id, str(result, "status") == "async_launched", boolean(block, "is_error"), str(result, "resolvedModel"))
			s.SetSubagentId(id, str(result, "agentId"))
			a.parseResume(result, s, at)
			a.parseTaskStop(result, s)
			claudeTaskResult(id, boolean(block, "is_error"), result, s)
		case "text":
			text := str(block, "text")
			if a.parseNotifications(text, s) {
				s.NoteAgentTurn(at)
				continue
			}
			text = WithoutPasteTags(text)
			s.NoteCommand(commandName(text))
			claudeContextOutput(s, text, isMeta, at)
			claudeDialogEnd(s, text, isMeta, at)
			if !isCommandRecord(text) && cleanTitleText(text) != "" {
				prompt = true
				texts = append(texts, text)
			}
		case "image":
			prompt = true
			images++
		default:
			s.NoteUnknown("user", str(block, "type"), at)
		}
	}
	if callId != "" {
		s.NoteResultEnd(at, closedKnown)
	}
	if prompt && !isMeta && callId == "" {
		unanswered := s.turnUnanswered
		s.StartTurn(at)
		if !boolean(rec, "isCompactSummary") {
			s.AddPrompt(titlePrompt(strings.Join(texts, "\n")), at)
		}
		claudeKeepUnanswered(s, strings.Join(texts, "\n"), unanswered)
		a.noteMessage(rec, s, strings.Join(texts, "\n"), at, false, images)
	}
	if result := obj(rec, "toolUseResult"); result != nil {
		a.parseEdits(result, callId, s, at)
		a.parsePublication(result, callId, s, at)
	}
}

// parsePublication reads the result of Claude Code's Artifact tool (FR-MAT-001 signal 1): {url, path, artifact_id,
// title, updated, seq (the page's version at its address), files_written: [{path}]}; the call's own files map adds
// the linked files it sent.
func (a *ClaudeAdapter) parsePublication(result map[string]any, callId string, s *Session, at int64) {
	sources := s.takePublishInput(callId)
	url, path := str(result, "url"), str(result, "path")
	if url == "" || path == "" || str(result, "artifact_id") == "" {
		return
	}
	var input []any
	for published := range sources {
		input = append(input, published)
	}
	files := signalFiles(arr(result, "files_written"), arr(result, "new_files"), arr(result, "own_files"), input)
	sort.Strings(files)
	version := 0
	if n, ok := num(result, "seq"); ok && n > 0 && n < 1e6 {
		version = int(n)
	}
	s.NotePublication(Publication{Path: path, Url: url, Title: str(result, "title"), ArtifactId: str(result, "artifact_id"), Updated: boolean(result, "updated"), Version: version, Files: files, Sources: sources}, at)
}

// claudePublishFiles reads the linked files an Artifact call sends: files maps each published path (relative to the
// page) to its source, a path or {from}.
func claudePublishFiles(input map[string]any) map[string]string {
	rtn := map[string]string{}
	switch files := input["files"].(type) {
	case map[string]any:
		for published, source := range files {
			switch src := source.(type) {
			case string:
				rtn[published] = src
			case map[string]any:
				if from := str(src, "from"); from != "" {
					rtn[published] = from
				}
			}
			if len(rtn) >= MaxSignalFiles {
				break
			}
		}
	case []any:
		for _, f := range files {
			if p := str(asObj(f), "path"); p != "" {
				rtn[p] = ""
			}
		}
	}
	return rtn
}

// parseEdits reads the file changes of a tool result: Edit and Write give a structured patch (Write of a new file,
// its content); a shell command that edited files gives bashEditDiff.
func (a *ClaudeAdapter) parseEdits(result map[string]any, callId string, s *Session, at int64) {
	if path := str(result, "filePath"); path != "" {
		if _, hasPatch := result["structuredPatch"]; hasPatch {
			if s.EditSeen(callId) {
				return
			}
			kind := FileUpdated
			diff := hunksDiff(arr(result, "structuredPatch"))
			if str(result, "type") == "create" {
				kind = FileAdded
				if diff == "" {
					diff = contentDiff(str(result, "content"))
				}
			}
			s.AddFileEdit(path, kind, diff, at)
		}
		return
	}
	bash := obj(result, "bashEditDiff")
	if bash == nil || s.EditSeen(callId) {
		return
	}
	for _, f := range arr(bash, "files") {
		file := asObj(f)
		path := str(file, "filePath")
		if path == "" {
			continue
		}
		kind := FileUpdated
		if boolean(file, "created") {
			kind = FileAdded
		} else if boolean(file, "deleted") {
			kind = FileDeleted
		}
		s.AddFileEdit(path, kind, hunksDiff(arr(file, "hunks")), at)
	}
}

func (a *ClaudeAdapter) parseAssistant(rec map[string]any, s *Session, at int64) {
	msg := obj(rec, "message")
	s.noteContextAsked(false)
	if claudeAnswers(msg) {
		s.NoteAgentRecord()
	}
	s.NoteMessageId(str(msg, "id"))
	s.SetModelEffort(str(msg, "model"), str(rec, "effort"))
	if text, ok := msg["content"].(string); ok {
		s.AddText(text, at)
		return
	}
	for _, item := range arr(msg, "content") {
		block := asObj(item)
		switch str(block, "type") {
		case "text":
			s.AddText(str(block, "text"), at)
		case "tool_use":
			name := str(block, "name")
			input := obj(block, "input")
			s.AddToolCall(str(block, "id"), name, argsJSON(input), at)
			s.NoteToolInput(str(block, "id"), input)
			claudeContextCall(s, str(block, "id"), name, input)
			s.NoteActivity(name, activityTarget(input), at)
			if name == "Bash" {
				s.NoteShellCommand(shellLine(input))
			}
			if name == "Artifact" {
				s.notePublishInput(str(block, "id"), claudePublishFiles(input))
			}
			claudeTaskCall(str(block, "id"), name, input, s)
			a.parseSubagent(str(block, "id"), name, input, s, at)
		case "thinking", "redacted_thinking":
		default:
			s.NoteUnknown("assistant", str(block, "type"), at)
		}
	}
}

// claudeAnswers tells whether a message of the agent answers the developer's: anything but its thinking, which Claude Code
// writes before it answers, so a stop right after it may still put the message back (point 6 of the review of #3102).
func claudeAnswers(msg map[string]any) bool {
	if _, ok := msg["content"].(string); ok {
		return true
	}
	for _, item := range arr(msg, "content") {
		switch str(asObj(item), "type") {
		case "thinking", "redacted_thinking":
		default:
			return true
		}
	}
	return false
}

var claudeInterruptRegex = regexp.MustCompile(`^\[Request interrupted by user[^\]]*\]$`)

// claudeKeepUnanswered: Claude Code's mark of an interruption is no message of the developer, and says nothing of whether the
// agent wrote anything for the one before (#3097): the turn stays as unanswered as it was. Whether Claude Code writes the
// mark when it is stopped before any answer is not settled, so the mark never counts as an answer either.
func claudeKeepUnanswered(s *Session, text string, unanswered bool) {
	if claudeInterruptRegex.MatchString(strings.TrimSpace(cleanUserText(text))) {
		s.turnUnanswered = unanswered
	}
}

// claudeContextOutput follows /context and what comes right after it (NoteContextOutput). A message that quotes the record of
// a command holds something else too, and is a message.
func claudeContextOutput(s *Session, text string, isMeta bool, at int64) {
	switch name := commandName(text); {
	case name != "":
		s.noteContextAsked(name == contextReportCommand && cleanUserText(text) == "")
	case isMeta, isCommandRecord(text):
		s.NoteContextOutput(text, isMeta, at)
	default:
		s.noteContextAsked(false)
	}
}

// claudeContextCall notes what a call of the agent brings into its context.
func claudeContextCall(s *Session, id string, name string, input map[string]any) {
	switch name {
	case "Read":
		s.NoteContextRead(id, str(input, "file_path"))
	case "NotebookRead":
		s.NoteContextRead(id, str(input, "notebook_path"))
	case "Skill":
		s.NoteContextSkill(str(input, "skill"))
	default:
		s.NoteContextTool(name)
	}
}

// claudeDialogEnd notes a record of the developer's that says a dialog of the agent's ended (Session.dialogEndAt): the mark
// of an interruption ("No" or Escape in a dialog writes it), or the record of a command the prompt took. Claude Code's own
// book-keeping (ai-title, last-prompt, mode, api-request-route...) never reaches here, and the CLI's meta records do not count.
func claudeDialogEnd(s *Session, text string, isMeta bool, at int64) {
	if isMeta {
		return
	}
	if claudeInterruptRegex.MatchString(strings.TrimSpace(cleanUserText(text))) || isCommandRecord(text) {
		s.NoteDialogEnd(at)
	}
}

// noteMessage shows a user record in the conversation: what the developer typed, without the CLI's own markup. The
// records that hold none of it (the CLI's context for the agent, its commands' output, a compaction's summary, an
// interruption) show as what they are, or not at all. images: how many the message holds, which the view draws at their
// place.
func (a *ClaudeAdapter) noteMessage(rec map[string]any, s *Session, text string, at int64, viaQueue bool, images int) {
	if s.Timeline() == nil || boolean(rec, "isMeta") {
		return
	}
	if boolean(rec, "isCompactSummary") {
		s.NoteCompact(at)
		return
	}
	if line := commandLine(text); line != "" {
		if commandName(text) == claudeClearCommand {
			s.NoteClear(at)
			return
		}
		s.NoteUserMessage(line, nil, at, viaQueue)
		return
	}
	if isCommandRecord(text) {
		if !commandOutputEmpty(text) {
			s.NoteUnknown("command output", "", at)
		}
		return
	}
	clean := strings.TrimSpace(cleanUserText(text))
	if claudeInterruptRegex.MatchString(clean) {
		s.NoteInterrupted(at)
		return
	}
	s.NoteUserMessage(clean, claudeConvImages(rec, images, at), at, viaQueue)
}

// claudeClearCommand is the command that clears the conversation: Claude Code goes on in a session of its own.
const claudeClearCommand = "/clear"

// claudeConvImages numbers the images of a message as their placeholders are: by imagePasteIds, or by their order in a
// record of an older version that has none (ImageRecord reads them the same way, which is why it also gets the time).
func claudeConvImages(rec map[string]any, count int, at int64) []ConvImage {
	if count <= 0 {
		return nil
	}
	ids := claudePasteIds(rec)
	rtn := make([]ConvImage, 0, min(count, convMaxImages))
	for i := 0; i < count && i < convMaxImages; i++ {
		n := i + 1
		if len(ids) > 0 {
			n = 0
			if i < len(ids) {
				n = ids[i]
			}
		}
		rtn = append(rtn, ConvImage{N: n, At: at})
	}
	return rtn
}

// parseSubagent follows the agents the main one starts: its Agent call (Task in older versions) names them; a
// background one's call returns at once and its end comes as a notification.
func (a *ClaudeAdapter) parseSubagent(id string, tool string, input map[string]any, s *Session, at int64) {
	if tool != "Agent" && tool != "Task" {
		return
	}
	background := boolean(input, "run_in_background") || str(input, "run_in_background") == "true"
	s.StartSubagent(id, str(input, "description"), str(input, "subagent_type"), str(input, "model"), str(input, "effort"), background, at)
}

// parseResume sends back to work an agent that SendMessage resumed after it ended (#1941): the parent writes no new
// Agent call, only this result, {resumedAgentId, revivedAgentId}. A message queued for a running agent gives neither.
func (a *ClaudeAdapter) parseResume(result map[string]any, s *Session, at int64) {
	agentId := str(result, "resumedAgentId")
	if agentId == "" {
		agentId = str(result, "revivedAgentId")
	}
	s.WakeSubagent(agentId, at)
}

// parseTaskStop reads the result of a TaskStop that stopped an agent: {message: "Successfully stopped task: …",
// task_id, task_type: "local_agent"}. A TaskStop that found nothing to stop gives an error text instead.
func (a *ClaudeAdapter) parseTaskStop(result map[string]any, s *Session) {
	if str(result, "task_type") != "local_agent" || !strings.HasPrefix(str(result, "message"), "Successfully stopped task") {
		return
	}
	s.StoppedSubagentTask(str(result, "task_id"))
}

// parseNotifications ends the background agents a record notifies about; true when the text holds nothing else (it
// is the agent's own message, not a prompt of the user).
func (a *ClaudeAdapter) parseNotifications(text string, s *Session) bool {
	ends, only := taskNotifications(text)
	for _, end := range ends {
		s.EndSubagent(end[0], end[1])
	}
	return only
}

// Task reminders repeat the task list as Claude Code sees it (claudetasks.go).
func (a *ClaudeAdapter) parseAttachment(att map[string]any, s *Session, at int64) {
	switch str(att, "type") {
	case "queued_command":
		prompt, images := claudeQueuedPrompt(att)
		switch {
		case prompt == "" && images == 0:
		case a.parseNotifications(prompt, s):
			s.NoteAgentTurn(at)
		default:
			a.noteMessage(att, s, WithoutPasteTags(prompt), at, true, images)
		}
	case "task_reminder", "todo_reminder":
		claudeReadTaskList(arr(att, "content"), s)
	}
}
