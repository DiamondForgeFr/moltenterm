// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Codex keeps one JSONL "rollout" per session in <home>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, the home being
// $CODEX_HOME or ~/.codex. Each line is {timestamp, type, payload}: session_meta (folder, version, source),
// response_item (the model's messages and tool calls, as sent to the API), event_msg (what the interface shows:
// prompts, turn starts and ends, approval requests, file changes, settings changes, and the plan's rate limits of
// each token_count), turn_context (each turn's folder, model and effort) and bookkeeping this adapter ignores. The oldest rollouts wrote the response items bare, without the wrapper.

const codexMaxDays = 7

var codexResponseTypes = map[string]bool{
	"message": true, "function_call": true, "function_call_output": true, "custom_tool_call": true,
	"custom_tool_call_output": true, "local_shell_call": true, "reasoning": true,
}

var codexQuietTypes = map[string]bool{
	"turn_context": true, "world_state": true, "token_usage_record": true,
	"inter_agent_communication_metadata": true,
}

type CodexAdapter struct {
	roots []string
	// lock guards the sub-agent caches (codexsubagents.go).
	lock sync.Mutex
	// heads: what each rollout's header says (it never changes), by path; rollouts: a sub-agent's rollout by thread id.
	heads    map[string]codexHead
	rollouts map[string]string
	// nameIndexes: what each session index last said of the threads' names (codexnames.go), by path.
	nameIndexes map[string]*codexNameIndex
	// scans: what each sub-agent's rollout said of its latest turn when it was last read (codexrolloutscan.go), by
	// path; scanLock guards it and the reads that update it.
	scanLock sync.Mutex
	scans    map[string]*codexScan
}

// MakeCodexAdapter reads sessions under the given roots, or Codex's own and the
// configured ones (agent:sessionroots) when roots is nil.
func MakeCodexAdapter(roots []string) *CodexAdapter {
	if roots == nil {
		home := os.Getenv("CODEX_HOME")
		if home == "" {
			if h := homeDir(); h != "" {
				home = filepath.Join(h, ".codex")
			}
		}
		if home != "" {
			roots = []string{filepath.Join(home, "sessions")}
		}
		roots = withExtraRoots(molten.AgentIdCodex, roots)
	}
	return &CodexAdapter{roots: roots}
}

func (a *CodexAdapter) Id() string {
	return molten.AgentIdCodex
}

func (a *CodexAdapter) Roots() []string {
	return a.roots
}

func allDigits(s string, n int) bool {
	if len(s) != n {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// YYYY/MM/DD/rollout-*.jsonl
func (a *CodexAdapter) ValidLayout(rel string) bool {
	parts := strings.Split(rel, "/")
	if len(parts) != 4 {
		return false
	}
	return allDigits(parts[0], 4) && allDigits(parts[1], 2) && allDigits(parts[2], 2) &&
		strings.HasPrefix(parts[3], "rollout-") && strings.HasSuffix(parts[3], ".jsonl")
}

func (a *CodexAdapter) Discover(cwd string, since time.Time) []Candidate {
	var rtn []Candidate
	now := time.Now()
	first := since.Add(-24 * time.Hour)
	if now.Sub(first) > codexMaxDays*24*time.Hour {
		first = now.Add(-codexMaxDays * 24 * time.Hour)
	}
	seen := map[string]bool{}
	for _, root := range a.roots {
		// Folders are named by date (local or UTC depending on the version): one day of margin on both sides.
		for day := first; !day.After(now.Add(24 * time.Hour)); day = day.Add(24 * time.Hour) {
			dir := filepath.Join(root, day.Format("2006"), day.Format("01"), day.Format("02"))
			if seen[dir] {
				continue
			}
			seen[dir] = true
			rtn = append(rtn, a.discoverDir(dir, cwd, since)...)
		}
	}
	sort.Slice(rtn, func(i, j int) bool { return rtn[i].Modified > rtn[j].Modified })
	return rtn
}

func (a *CodexAdapter) discoverDir(dir string, cwd string, since time.Time) []Candidate {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var rtn []Candidate
	folder := makeQueryFolder(cwd)
	for _, e := range entries {
		name := e.Name()
		if !e.Type().IsRegular() || !strings.HasPrefix(name, "rollout-") || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		info, err := e.Info()
		if err != nil || info.ModTime().Before(since.Add(-startSlack)) {
			continue
		}
		path := filepath.Join(dir, name)
		// Every project's rollouts share the dated folders: once read, one of another folder is skipped unread.
		head := cachedHead(a, path, info, folder, codexDiscoveryHead)
		c := Candidate{Path: path, Modified: info.ModTime().UnixMilli(), Id: head.id, Started: head.started, Prompt: head.prompt, cwd: head.cwd}
		// Without its folder a rollout cannot be told apart: only a hook's report links it.
		if head.subagent || !head.in(folder) {
			continue
		}
		rtn = append(rtn, c)
	}
	return rtn
}

// codexDiscoveryHead reads a rollout's folder, thread, start and first prompt from its head.
func codexDiscoveryHead(path string) headFacts {
	var h headFacts
	metaSeen := false
	hp, atEnd := readHeadUntil(path, 50, func(rec map[string]any) bool {
		payload := obj(rec, "payload")
		switch str(rec, "type") {
		case "session_meta":
			// A sub-agent's rollout copies its parent's history after its own header, the parent's
			// session_meta included (#799): only the first one is the rollout's.
			if metaSeen {
				return false
			}
			metaSeen = true
			h.cwd = str(payload, "cwd")
			h.id = str(payload, "id")
			h.started = parseTime(str(payload, "timestamp"))
			h.subagent = codexSubagent(payload)
		case "event_msg":
			if h.prompt == "" {
				if text, ok := codexPromptEvent(payload); ok {
					h.prompt = titleOf(cleanTitleText(text))
				}
			}
		}
		return h.cwd != "" && h.prompt != ""
	})
	h.hp, h.complete = hp, !atEnd
	return h
}

// A Codex thread id is a UUID; anything else is never looked up.
var codexThreadIdRegex = regexp.MustCompile(`^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$`)

// How many dated folders, newest first, a lookup by id reads after the last days: a resumed session older than
// about a year is linked by folder discovery or the picker instead.
const codexFindMaxDays = 400

// SessionMatches tells whether a rollout path is the one of a thread id.
func (a *CodexAdapter) SessionMatches(path string, id string) bool {
	name := filepath.Base(path)
	return codexThreadIdRegex.MatchString(id) && strings.HasPrefix(name, "rollout-") && strings.HasSuffix(strings.ToLower(name), "-"+strings.ToLower(id)+".jsonl")
}

// FindSession finds the rollout of a thread id (rollout-<time>-<id>.jsonl): in the folders of the last days first,
// where a session that just ended a turn almost always is, then in the older dated folders, newest first, for a
// resumed session.
func (a *CodexAdapter) FindSession(id string) (string, bool) {
	if !codexThreadIdRegex.MatchString(id) {
		return "", false
	}
	suffix := "-" + strings.ToLower(id) + ".jsonl"
	now := time.Now()
	seen := map[string]bool{}
	for _, root := range a.roots {
		for day := now.Add(24 * time.Hour); !day.Before(now.Add(-codexMaxDays * 24 * time.Hour)); day = day.Add(-24 * time.Hour) {
			dir := filepath.Join(root, day.Format("2006"), day.Format("01"), day.Format("02"))
			seen[dir] = true
			if path, ok := codexRolloutIn(dir, suffix); ok {
				return path, true
			}
		}
	}
	for _, root := range a.roots {
		read := 0
		for _, dir := range codexDayDirs(root) {
			if seen[dir] {
				continue
			}
			if read++; read > codexFindMaxDays {
				break
			}
			if path, ok := codexRolloutIn(dir, suffix); ok {
				return path, true
			}
		}
	}
	return "", false
}

func (a *CodexAdapter) IsSubagent(path string) bool {
	for _, rec := range readHead(path, 50) {
		if str(rec, "type") == "session_meta" {
			return codexSubagent(obj(rec, "payload"))
		}
	}
	return false
}

// codexDayDirs lists a root's YYYY/MM/DD folders, newest first.
func codexDayDirs(root string) []string {
	var rtn []string
	for _, year := range codexDigitDirs(root, 4) {
		for _, month := range codexDigitDirs(year, 2) {
			rtn = append(rtn, codexDigitDirs(month, 2)...)
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(rtn)))
	return rtn
}

func codexDigitDirs(dir string, n int) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var rtn []string
	for _, e := range entries {
		if e.IsDir() && allDigits(e.Name(), n) {
			rtn = append(rtn, filepath.Join(dir, e.Name()))
		}
	}
	return rtn
}

func codexRolloutIn(dir string, suffix string) (string, bool) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", false
	}
	for _, e := range entries {
		name := e.Name()
		if e.Type().IsRegular() && strings.HasPrefix(name, "rollout-") && strings.HasSuffix(strings.ToLower(name), suffix) {
			return filepath.Join(dir, name), true
		}
	}
	return "", false
}

// Sub-agents and reviewers write their own rollouts next to the session that started them.
func codexSubagent(meta map[string]any) bool {
	if src := obj(meta, "source"); src != nil && src["subagent"] != nil {
		return true
	}
	switch str(meta, "thread_source") {
	case "subagent", "guardian_review":
		return true
	}
	return str(meta, "parent_thread_id") != ""
}

func (a *CodexAdapter) Parse(rec map[string]any, s *Session) bool {
	kind := str(rec, "type")
	payload := obj(rec, "payload")
	at := parseTime(str(rec, "timestamp"))
	s.SetRecordTime(at)
	if payload == nil && codexResponseTypes[kind] {
		a.parseItem(rec, s, at)
		return true
	}
	switch kind {
	case "session_meta":
		if s.metaSeen {
			// The parent's header a sub-agent's rollout copies (discoverDir).
			return true
		}
		s.metaSeen = true
		if v := str(payload, "cli_version"); v != "" {
			s.Format = "Codex " + v
		}
		if cwd := str(payload, "cwd"); cwd != "" {
			s.Cwd = cwd
		}
		if id := str(payload, "id"); id != "" && s.Id == "" && !codexSubagent(payload) {
			s.Id = id
		}
		if !codexSubagent(payload) {
			s.SetBranch(str(obj(payload, "git"), "branch"))
		}
		return true
	case "turn_context":
		if cwd := str(payload, "cwd"); cwd != "" {
			s.Cwd = cwd
		}
		s.SetModelEffort(codexSettingText(payload["model"]), codexSettingText(payload["effort"]))
		return true
	case "response_item":
		a.parseItem(payload, s, at)
		return true
	case "event_msg":
		a.parseEvent(payload, s, at)
		return true
	case "compacted":
		s.NoteCompact(at)
		return true
	}
	if codexQuietTypes[kind] {
		return true
	}
	// Plan mode's bookkeeping of an answered question (codex-cli 0.167, written just before the question's output, which
	// the step shows): that pair only, another payload of retained_context stays unknown.
	if kind == "retained_context" && str(payload, "type") == "verified_answer" {
		return true
	}
	// The oldest rollouts start with a bare header.
	if kind == "" && str(rec, "id") != "" && rec["instructions"] != nil {
		return true
	}
	// Known to Parse (a record with a type and a payload counts as known) is not known to the conversation.
	s.NoteUnknown("record", kind, at)
	return kind != "" && payload != nil
}

func (a *CodexAdapter) parseItem(item map[string]any, s *Session, at int64) {
	kind := str(item, "type")
	switch kind {
	case "message":
		if str(item, "role") != "assistant" {
			for _, c := range arr(item, "content") {
				if name := codexSkillFragment(str(asObj(c), "text")); name != "" {
					s.NoteContextSkill(name)
				}
			}
			return
		}
		a.noteCallId(s, "msg", str(item, "id"))
		for _, c := range arr(item, "content") {
			block := asObj(c)
			switch str(block, "type") {
			case "output_text", "text":
				s.AddText(codexPlanText(str(block, "text")), at)
			}
		}
	case "function_call":
		name := str(item, "name")
		args := str(item, "arguments")
		callId := codexCallId(item)
		var parsed map[string]any
		_ = json.Unmarshal([]byte(args), &parsed)
		shown := parsed
		if str(item, "namespace") == codexCollaboration {
			shown = codexCollaborationKept(parsed)
			args = codexCollaborationArgs(parsed)
			a.parseCollaboration(callId, name, parsed, s, at)
		}
		a.noteCallId(s, "call", callId)
		s.AddToolCall(callId, name, args, at)
		s.NoteContextTool(codexToolName(str(item, "namespace"), name))
		if shown != nil {
			s.NoteToolInput(callId, shown)
		}
		s.NoteActivity(name, activityTarget(parsed), at)
		if codexShellTools[name] {
			s.NoteShellCommand(shellLine(parsed))
		}
		if name == "update_plan" {
			var input map[string]any
			if json.Unmarshal([]byte(args), &input) == nil {
				s.SetTodos(codexPlan(arr(input, "plan")))
			}
		}
	case "custom_tool_call":
		callId := codexCallId(item)
		a.noteCallId(s, "call", callId)
		s.AddToolCall(callId, str(item, "name"), compactJSON(item["input"]), at)
		if s.Timeline() != nil {
			s.NoteToolInput(callId, map[string]any{"input": item["input"]})
		}
		s.NoteActivity(str(item, "name"), "", at)
		if input, ok := item["input"].(string); ok && codexShellTools[str(item, "name")] {
			s.NoteShellCommand(input)
		}
		if input, ok := item["input"].(string); ok && str(item, "name") == codexExecTool {
			if line := codexExecShellLine(input); line != "" {
				s.NoteShellCommand(line)
			}
		}
	case "local_shell_call":
		callId := codexCallId(item)
		a.noteCallId(s, "call", callId)
		s.AddToolCall(callId, "shell", argsJSON(item["action"]), at)
		if action := obj(item, "action"); action != nil {
			s.NoteToolInput(callId, action)
		}
		s.NoteActivity("shell", activityTarget(obj(item, "action")), at)
		s.NoteShellCommand(shellLine(obj(item, "action")))
	case "function_call_output", "custom_tool_call_output":
		callId := codexCallId(item)
		a.noteCallId(s, "out", callId)
		s.ResolveTool(callId)
		if s.Timeline() != nil {
			content := codexOutputContent(item["output"])
			// Read on the output as Codex wrote it: a line the command printed is never its header.
			failed := codexOutputFailed(content)
			if kind == "custom_tool_call_output" {
				content = codexScriptOutput(content)
			}
			s.NoteToolResult(callId, content, failed)
			if kind == "function_call_output" {
				s.NoteToolAnswersById(callId, codexAnswers(content))
			}
		}
		if output, ok := item["output"].(string); ok && strings.HasPrefix(output, `{"task_name"`) {
			var result struct {
				TaskName string `json:"task_name"`
			}
			if json.Unmarshal([]byte(output), &result) == nil {
				s.SetSubagentPath(callId, result.TaskName)
			}
		}
	case "web_search_call":
		a.noteCallId(s, "search", str(item, "id"))
		s.NoteShownCall("web_search", obj(item, "action"), at)
	case "compaction", "compaction_summary":
		s.NoteCompact(at)
	default:
		if !codexQuietItems[kind] {
			s.NoteUnknown("item", kind, at)
		}
	}
}

func codexCallId(item map[string]any) string {
	if id := str(item, "call_id"); id != "" {
		return id
	}
	return str(item, "id")
}

func codexPlan(items []any) []Todo {
	var todos []Todo
	for _, it := range items {
		step := asObj(it)
		text := str(step, "step")
		if text == "" {
			text = str(step, "text")
		}
		status := str(step, "status")
		if boolean(step, "completed") {
			status = TodoCompleted
		}
		if text != "" {
			todos = append(todos, Todo{Text: text, Status: status})
		}
	}
	return todos
}

func (a *CodexAdapter) parseEvent(ev map[string]any, s *Session, at int64) {
	if text, ok := codexPromptEvent(ev); ok {
		s.StartTurn(at)
		// A version that writes the prompt both as user_message and as a UserMessage item counts it once.
		if clean := cleanTitleText(text); !s.PromptInTurn(clean) {
			s.AddPrompt(clean, at)
			if s.Timeline() != nil {
				s.NoteTaskMessage(text, codexConvImages(text, at), at)
			}
		}
		return
	}
	kind := str(ev, "type")
	switch kind {
	case "thread_settings_applied":
		if settings, ok := codexThreadSettings(ev, s.Id); ok {
			s.SetModelEffort(settings.Model, settings.Effort)
		}
	case "task_started", "turn_started":
		s.NoteTaskStart(str(ev, "turn_id"), at)
		s.StartTurn(at)
	case "task_complete", "turn_complete":
		s.EndTurn()
		s.NoteTaskEnd()
	case "turn_aborted":
		if str(ev, "reason") == "interrupted" {
			s.NoteInterrupted(at)
		}
		s.EndTurn()
		s.NoteTaskEnd()
	case "context_compacted":
		s.NoteCompact(at)
	case "exec_approval_request":
		s.MarkApproval(str(ev, "call_id"), "exec", argsJSON(ev["command"]), at)
	case "apply_patch_approval_request":
		s.MarkApproval(str(ev, "call_id"), "apply_patch", strings.Join(codexChangePaths(obj(ev, "changes")), "\n"), at)
	case "exec_command_begin", "exec_command_end", "patch_apply_end":
		s.ResolveTool(str(ev, "call_id"))
	case "patch_apply_begin":
		callId := str(ev, "call_id")
		s.ResolveTool(callId)
		if !s.EditSeen(callId) {
			s.NoteEditCall(callId, at)
			a.parseChanges(obj(ev, "changes"), s, at)
		}
	case "plan_update":
		s.SetTodos(codexPlan(arr(ev, "plan")))
	case "token_count":
		s.AddCodexRateLimits(ev["rate_limits"], at)
		a.noteContext(ev, s)
	case "item_completed":
		a.parseCompletedItem(obj(ev, "item"), s, at)
	case "mcp_tool_call_end":
		// The same record in a session kept in the older form.
		call := obj(ev, "invocation")
		s.NoteContextTool(codexServerTool(str(call, "server"), str(call, "tool")))
	default:
		if !codexQuietEvents[kind] {
			s.NoteUnknown("event", kind, at)
		}
	}
}

func (a *CodexAdapter) parseCompletedItem(item map[string]any, s *Session, at int64) {
	kind := str(item, "type")
	switch kind {
	case "FileChange":
		switch str(item, "status") {
		case "declined", "failed":
			return
		}
		if !s.EditSeen(str(item, "id")) {
			s.NoteEditCall(str(item, "id"), at)
			a.parseChanges(obj(item, "changes"), s, at)
		}
	case "SubAgentActivity":
		a.parseSubagentActivity(item, s, at)
	case "TodoList", "todo_list", "todoList", "Plan":
		// A plan-mode Plan item holds the plan as text ({id, text}), with no steps: it leaves the list as it is.
		for _, field := range []string{"items", "plan"} {
			if _, ok := item[field]; ok {
				s.SetTodos(codexPlan(arr(item, field)))
				return
			}
		}
		// Its text is the plan the assistant's message holds next ({id, text}, codex-cli 0.167): shown once, there.
		if _, text := item["text"].(string); kind == "Plan" && !text {
			s.NoteUnknown("item", kind, at)
		}
	case "ContextCompaction":
		s.NoteCompact(at)
	case "McpToolCall":
		s.NoteContextTool(codexServerTool(str(item, "server"), str(item, "tool")))
	case "CommandExecution":
		a.noteCommandExecution(item, s)
	case "CollabAgentToolCall":
		// It repeats a collaboration call the steps show (wait_agent...). One that did not complete keeps its line.
		if str(item, "status") != "completed" {
			s.NoteUnknown("item", kind, at)
		}
	default:
		if !codexQuietCompleted[kind] {
			s.NoteUnknown("item", kind, at)
		}
	}
}

// codexPromptEvent reads a prompt of the user from an event: user_message until codex-cli 0.161, an item_completed
// UserMessage item ({content: [{type: "text", text}]}) since 0.162, which writes no user_message any more (#799).
func codexPromptEvent(ev map[string]any) (string, bool) {
	switch str(ev, "type") {
	case "user_message":
		return str(ev, "message"), true
	case "item_completed":
		item := obj(ev, "item")
		if str(item, "type") != "UserMessage" {
			return "", false
		}
		var parts []string
		for _, c := range arr(item, "content") {
			block := asObj(c)
			switch str(block, "type") {
			case "text", "input_text":
				if text := str(block, "text"); text != "" {
					parts = append(parts, text)
				}
			}
		}
		return strings.Join(parts, "\n"), true
	}
	return "", false
}

func codexChangePaths(changes map[string]any) []string {
	paths := make([]string, 0, len(changes))
	for path := range changes {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return paths
}

// parseChanges reads a patch's changes, {path: change}, in either shape Codex wrote: {type, content | unified_diff,
// move_path} or {add: {content}} / {update: {unified_diff, move_path}} / {delete: {}}.
func (a *CodexAdapter) parseChanges(changes map[string]any, s *Session, at int64) {
	for _, path := range codexChangePaths(changes) {
		change := asObj(changes[path])
		kind := str(change, "type")
		body := change
		for _, k := range []string{FileAdded, FileUpdated, FileDeleted} {
			if inner := obj(change, k); inner != nil {
				kind, body = k, inner
			}
		}
		target := path
		if move := str(body, "move_path"); move != "" {
			target = move
		}
		target = a.absolute(target, s)
		switch kind {
		case FileAdded:
			s.AddFileEdit(target, FileAdded, contentDiff(str(body, "content")), at)
		case FileDeleted:
			s.AddFileEdit(target, FileDeleted, "", at)
		case FileUpdated:
			s.AddFileEdit(target, FileUpdated, str(body, "unified_diff"), at)
		}
	}
}

func (a *CodexAdapter) absolute(path string, s *Session) string {
	if filepath.IsAbs(path) || s.Cwd == "" {
		return path
	}
	return filepath.Join(s.Cwd, path)
}
