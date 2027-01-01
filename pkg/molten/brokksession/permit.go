// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentquestion"
	"github.com/wavetermdev/waveterm/pkg/molten/keepawake"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// His agent's permission requests, in his layer (#2257): the developer never has to open his terminal to let him run a
// command or edit a file. The request comes through the agent's own PermissionRequest hook (Claude Code's and Codex's
// structured hook, `molten agent permission`, which MoltenTerm's launcher adds), never from the screen of his
// terminal: the hook hands it to wavesrv, which keeps it until the developer answers in his talk window, and the
// hook gives the answer back to the agent as the hook's own decision.
//
//   - Each request has an id of its own, random, kept in memory: an answer counts only for the request still waiting
//     under that id in that terminal, so no answer is ever replayed after a restart, after the hook gave up, or after
//     a newer request of the same agent took its place (it was answered in his terminal).
//   - A request MoltenTerm cannot read for sure (a tool it does not know, a field that is not what it expects) is
//     never guessed at: it goes to his terminal's own prompt, and the window says so plainly.
//   - Nothing is approved without the developer, unless he turned boss:autoapprove on himself; even then the guarded
//     requests (permitguard.go) still ask, and each approval shows as a line in his talk window.

const (
	PermitCommand = "moltenbrokkpermit"

	// Decisions the window sends.
	PermitAllow  = "allow"
	PermitAlways = "always"
	PermitDeny   = "deny"

	// Kinds of request, as the window words them.
	PermitKindCommand = "command"
	PermitKindEdit    = "edit"
	PermitKindWrite   = "write"
	PermitKindRead    = "read"
	PermitKindFetch   = "fetch"
	PermitKindSearch  = "search"
	// PermitKindPatch: Codex's apply_patch; the subject lists "add|update|delete <path>", one per line.
	PermitKindPatch = "patch"
	// PermitKindFind: files searched by name (Glob); the subject is the pattern, after its folder when one is named.
	PermitKindFind = "find"
	// PermitKindGrep: the content of files searched (Grep); the subject is the pattern, then the folder and the file
	// filter, one per line.
	PermitKindGrep = "grep"
	// PermitKindTool: a tool of an MCP server; the subject is the tool's name, then its input as sent.
	PermitKindTool = "tool"
	// PermitKindQuestion: his agent asks the developer (Claude Code's AskUserQuestion, #2382); Questions holds them.
	PermitKindQuestion = "question"

	// PermitAnswer: the developer's answers to a question (PermitRequest.Answers).
	PermitAnswer = "answer"

	// Results of an answer.
	PermitAnswered = "answered"
	PermitGone     = "gone"
	PermitInvalid  = "invalid"

	maxPermitSubject = 2000
	// A question of his agent (AskUserQuestion) is read, and answered, by pkg/molten/agentquestion, with its limits: a
	// question past them is not read, his terminal asks it.
	mcpToolPrefix = "mcp__"
	// How many approvals made without asking the window keeps, and for how long.
	maxAutoApprovals = 50
	autoApprovalKeep = 30 * time.Minute

	denyMessage = "The developer denied this in MoltenTerm."
	// orphanMessage: said to an agent whose session was left and that nobody follows any more (#3108).
	orphanMessage = "This session was left in MoltenTerm: nobody reads its work, so the request was not approved. Stop here."

	// How often a waiting request checks whether his agent went on without it, and how long after the request a new
	// state counts as going on (the request's own waiting may come a moment after it).
	permitMovedEvery   = time.Second
	permitMovedSlackMs = 1000
)

// AutoApproveConsentKey is the developer's confirmation of boss:autoapprove, written by the window in the client's
// meta when he confirms it, removed when he turns it off (#2257). A terminal cannot write molten:* keys on the client
// (pkg/molten/metaguard), nor set boss:autoapprove (pkg/wshrpc/wshserver configguard); an agent writing settings.json
// by hand gets the setting without the confirmation, which counts as off.
const AutoApproveConsentKey = "molten:brokkautoapprove"

// AutoApproveOn: the setting and the developer's confirmation agree.
func AutoApproveOn(setting bool, clientMeta map[string]any) bool {
	if !setting {
		return false
	}
	at, ok := clientMeta[AutoApproveConsentKey].(float64)
	return ok && at > 0
}

// PermissionAsk is a request as the window shows it: what is asked (Kind), the exact command or path (Subject), and
// whether the agent offers to always allow it.
type PermissionAsk struct {
	Id      string `json:"id"`
	BlockId string `json:"blockid"`
	Agent   string `json:"agent,omitempty"`
	Tool    string `json:"tool"`
	Kind    string `json:"kind"`
	Subject string `json:"subject"`
	Always  bool   `json:"always,omitempty"`
	At      int64  `json:"at"`
	// Sandbox: what the request says of his agent's sandbox (keepawake.SandboxOf), "" when it stays inside. Otherwise it is
	// the developer's to allow each time: never by itself, never for always (#3205).
	Sandbox string `json:"sandbox,omitempty"`
	// ReasonText: why no automatic mode allows it, the sandbox aside (keepawake.KeptReason, #3217), nil when one may. Like
	// what leaves the sandbox, it is the developer's to allow each time.
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
	// Words: the reason his agent gives for a command (Codex's justification), as it wrote it.
	Words string `json:"words,omitempty"`
	// Questions: what a question asks (PermitKindQuestion), each with its choices.
	Questions []AgentQuestion `json:"questions,omitempty"`
	// Cwd: where his agent runs it, for the guard (permitguard.go); not shown.
	Cwd string `json:"-"`
}

// AgentQuestion is one question of his agent to the developer, as AskUserQuestion sends it: the question, its short
// header, its choices, and whether several may be picked.
type AgentQuestion = agentquestion.Question

type AgentChoice = agentquestion.Choice

// AutoApproval is a request boss:autoapprove let through, for the line in his talk window.
type AutoApproval struct {
	Id      string `json:"id"`
	Kind    string `json:"kind"`
	Subject string `json:"subject"`
	At      int64  `json:"at"`
}

// PermitRequest is the window's answer to one request.
type PermitRequest struct {
	Id       string `json:"id"`
	BlockId  string `json:"blockid"`
	Decision string `json:"decision"`
	// Answers: with PermitAnswer, the developer's answer to each question, by the question's text.
	Answers map[string]string `json:"answers,omitempty"`
}

type PermitResult struct {
	Status string `json:"status"`
}

type pendingAsk struct {
	ask         PermissionAsk
	suggestions []any
	// input: the tool's input as his agent sent it, given back with a question's answers.
	input  map[string]any
	answer chan permitAnswer
	// gone is closed when a newer request of the same terminal takes its place.
	gone chan struct{}
}

type permitAnswer struct {
	decision string
	answers  map[string]string
}

// PermitEnv is what the broker reaches outside itself; the tests give fakes.
type PermitEnv struct {
	// IsOwn tells whether the block is his session's: every terminal with his marker, a session left or retired included.
	IsOwn func(ctx context.Context, blockId string) bool
	// Orphan tells whether the block is a session left that nobody follows any more (its last answer is read, or it was
	// never followed after a restart), and whether the proof that nobody typed in it holds. Such a session's work is wanted
	// by no one: its request is refused when nobody typed there, so that its agent comes to rest and the terminal can
	// close, and otherwise left to its own prompt, where whoever typed may answer (#3108). nil: none is one.
	Orphan func(ctx context.Context, blockId string) (orphan bool, untouched bool)
	// AutoApprove reads boss:autoapprove, read at each request: turning it off applies to the next one.
	AutoApprove func() bool
	// Guard names why a request still asks with boss:autoapprove on, "" when it may go (permitguard.go).
	Guard func(ask PermissionAsk) string
	// Approvals keeps the approvals made without asking (approvallog.go): written before the agent gets the allow, read
	// by the window, so a burst or a restart loses none. nil: kept in memory only.
	Approvals *ApprovalLog
	// Moved tells whether his agent reported a state other than waiting after at (Unix milliseconds): it went on,
	// the request was answered elsewhere.
	Moved func(blockId string, at int64) bool
	NewId func() string
	Now   func() time.Time
}

type PermitBroker struct {
	env PermitEnv

	lock    sync.Mutex
	pending map[string]*pendingAsk
	auto    []AutoApproval
	// changed is told when a request comes or goes (the talk shows it in every window at once, #2382).
	changed func()
}

// OnChange sets what is told when a request comes or goes; it is called outside the broker's lock.
func (b *PermitBroker) OnChange(fn func()) {
	b.lock.Lock()
	defer b.lock.Unlock()
	b.changed = fn
}

func (b *PermitBroker) changedFn() func() {
	b.lock.Lock()
	defer b.lock.Unlock()
	return b.changed
}

func (b *PermitBroker) notify() {
	if fn := b.changedFn(); fn != nil {
		fn()
	}
}

func MakePermitBroker(env PermitEnv) *PermitBroker {
	if env.NewId == nil {
		env.NewId = newPermitId
	}
	if env.Now == nil {
		env.Now = time.Now
	}
	return &PermitBroker{env: env, pending: map[string]*pendingAsk{}}
}

func newPermitId() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

// Ask is keepawake's OwnSessionAsker: it answers the requests of his session's terminal, and only those.
func (b *PermitBroker) Ask(ctx context.Context, req keepawake.PermissionRequest) (keepawake.PermissionAnswer, bool) {
	if !req.FromBlock || req.BlockId == "" || b.env.IsOwn == nil || !b.env.IsOwn(ctx, req.BlockId) {
		return keepawake.PermissionAnswer{}, false
	}
	if b.env.Orphan != nil {
		if orphan, untouched := b.env.Orphan(ctx, req.BlockId); orphan {
			// Never the ordinary path, which a coffee would approve on: his marker is answered here, or by the agent's own
			// prompt.
			if untouched {
				return keepawake.PermissionAnswer{Decision: keepawake.PermissionDeny, Message: orphanMessage}, true
			}
			return keepawake.PermissionAnswer{}, true
		}
	}
	ask, readable := MapPermission(req)
	if !readable {
		// Never a guess: his agent's own prompt asks, and the window says so (needsanswer, his terminal aside).
		return keepawake.PermissionAnswer{}, true
	}
	ask.Id, ask.BlockId, ask.At = b.env.NewId(), req.BlockId, b.env.Now().UnixMilli()
	// A question is the developer's to answer, and so are what leaves the agent's sandbox (#3205) and whatever a coffee would
	// not approve (#3217): boss:autoapprove never answers them, and no rule of the agent's own is kept to answer the next one.
	autoApprovable := ask.Kind != PermitKindQuestion
	suggestions := req.Suggestions
	if check := keepawake.CheckOf(req); keepawake.AskReason(check) != "" {
		autoApprovable, suggestions, ask.Always = false, nil, false
		if ask.Kind != PermitKindQuestion {
			ask.ReasonText = keepawake.DenyReasonText(keepawake.KeptReason(check))
		}
	}
	if autoApprovable && b.env.AutoApprove != nil && b.env.AutoApprove() && (b.env.Guard == nil || b.env.Guard(ask) == "") {
		// Nothing runs unseen: an approval that could not be written down asks instead.
		if b.noteAuto(ask) {
			return keepawake.PermissionAnswer{Decision: keepawake.PermissionAllow}, true
		}
	}
	p := b.add(ask, suggestions, req.ToolInput)
	b.notify()
	defer b.notify()
	defer b.remove(p)
	ticker := time.NewTicker(permitMovedEvery)
	defer ticker.Stop()
	for {
		select {
		case answer := <-p.answer:
			return answerOf(answer, p.suggestions, p.input), true
		case <-p.gone:
			return keepawake.PermissionAnswer{}, true
		case <-ctx.Done():
			// Left to his agent's own prompt: the hook prints nothing.
			return keepawake.PermissionAnswer{}, true
		case <-ticker.C:
			// His agent went on (answered in his terminal): the request is over, and no answer may reach it.
			if b.env.Moved != nil && b.env.Moved(ask.BlockId, ask.At) {
				return keepawake.PermissionAnswer{}, true
			}
		}
	}
}

func answerOf(answer permitAnswer, suggestions []any, input map[string]any) keepawake.PermissionAnswer {
	switch answer.decision {
	case PermitAllow:
		return keepawake.PermissionAnswer{Decision: keepawake.PermissionAllow}
	case PermitAlways:
		return keepawake.PermissionAnswer{Decision: keepawake.PermissionAllow, Updated: suggestions}
	case PermitAnswer:
		return keepawake.PermissionAnswer{Decision: keepawake.PermissionAllow, Input: agentquestion.UpdatedInput(input, answer.answers)}
	}
	return keepawake.PermissionAnswer{Decision: keepawake.PermissionDeny, Message: denyMessage}
}

// add keeps the request, in place of an older one of the same terminal: an agent asks one thing at a time, so an older
// request still kept was answered in his terminal and its hook is gone.
func (b *PermitBroker) add(ask PermissionAsk, suggestions []any, input map[string]any) *pendingAsk {
	p := &pendingAsk{ask: ask, suggestions: suggestions, input: input, answer: make(chan permitAnswer, 1), gone: make(chan struct{})}
	b.lock.Lock()
	defer b.lock.Unlock()
	for id, old := range b.pending {
		if old.ask.BlockId == ask.BlockId {
			close(old.gone)
			delete(b.pending, id)
		}
	}
	b.pending[ask.Id] = p
	return p
}

func (b *PermitBroker) remove(p *pendingAsk) {
	b.lock.Lock()
	defer b.lock.Unlock()
	if b.pending[p.ask.Id] == p {
		delete(b.pending, p.ask.Id)
	}
}

func (b *PermitBroker) noteAuto(ask PermissionAsk) bool {
	approval := AutoApproval{Id: ask.Id, Kind: ask.Kind, Subject: ask.Subject, At: ask.At}
	if b.env.Approvals != nil {
		return b.env.Approvals.Append(approval) == nil
	}
	b.lock.Lock()
	defer b.lock.Unlock()
	b.auto = append(b.auto, approval)
	if len(b.auto) > maxAutoApprovals {
		b.auto = b.auto[len(b.auto)-maxAutoApprovals:]
	}
	return true
}

// Answer gives the developer's decision to the request waiting under that id in that terminal; anything else is gone.
// A question takes answers (PermitAnswer) or a deny, a permission an allow, an always allow (when offered) or a deny.
func (b *PermitBroker) Answer(req PermitRequest) PermitResult {
	if req.Decision != PermitAllow && req.Decision != PermitAlways && req.Decision != PermitDeny && req.Decision != PermitAnswer {
		return PermitResult{Status: PermitInvalid}
	}
	result := b.answer(req)
	if result.Status == PermitAnswered {
		b.notify()
	}
	return result
}

func (b *PermitBroker) answer(req PermitRequest) PermitResult {
	b.lock.Lock()
	defer b.lock.Unlock()
	p := b.pending[req.Id]
	if p == nil || req.Id == "" || p.ask.BlockId != req.BlockId {
		return PermitResult{Status: PermitGone}
	}
	question := p.ask.Kind == PermitKindQuestion
	if req.Decision == PermitAlways && (!p.ask.Always || question || p.ask.Sandbox != "" || p.ask.ReasonText != nil) {
		return PermitResult{Status: PermitInvalid}
	}
	if question && req.Decision == PermitAllow {
		return PermitResult{Status: PermitInvalid}
	}
	var answers map[string]string
	if req.Decision == PermitAnswer {
		var ok bool
		if answers, ok = agentquestion.CleanAnswers(p.ask.Questions, req.Answers); !question || !ok {
			return PermitResult{Status: PermitInvalid}
		}
	}
	delete(b.pending, req.Id)
	p.answer <- permitAnswer{decision: req.Decision, answers: answers}
	return PermitResult{Status: PermitAnswered}
}

// Pending is the request waiting in the terminal, if any.
func (b *PermitBroker) Pending(blockId string) *PermissionAsk {
	b.lock.Lock()
	defer b.lock.Unlock()
	for _, p := range b.pending {
		if p.ask.BlockId == blockId {
			return copyAsk(p.ask)
		}
	}
	return nil
}

// PendingAny is the request waiting, whatever the terminal: the broker keeps only his session's (Ask checks IsOwn), and
// the talk shows it before it knows his terminal (a restart, #2382). The newest one when two terminals ever asked.
func (b *PermitBroker) PendingAny() *PermissionAsk {
	b.lock.Lock()
	defer b.lock.Unlock()
	var newest *pendingAsk
	for _, p := range b.pending {
		if newest == nil || p.ask.At > newest.ask.At || (p.ask.At == newest.ask.At && p.ask.Id > newest.ask.Id) {
			newest = p
		}
	}
	if newest == nil {
		return nil
	}
	return copyAsk(newest.ask)
}

func copyAsk(ask PermissionAsk) *PermissionAsk {
	rtn := ask
	rtn.Questions = agentquestion.Copy(ask.Questions)
	return &rtn
}

// AutoApproved lists the approvals made without asking since after (Unix milliseconds), of the last half hour.
func (b *PermitBroker) AutoApproved(after int64) []AutoApproval {
	since := max(after, b.env.Now().Add(-autoApprovalKeep).UnixMilli())
	if b.env.Approvals != nil {
		return b.env.Approvals.Since(since, maxAutoApprovals)
	}
	b.lock.Lock()
	defer b.lock.Unlock()
	var rtn []AutoApproval
	for _, a := range b.auto {
		if a.At >= since {
			rtn = append(rtn, a)
		}
	}
	return rtn
}

// MapPermission reads a request in plain terms: false when MoltenTerm cannot be sure what it asks. Claude Code's tools
// by their names and fields; Codex sends the same input for its shell tool.
func MapPermission(req keepawake.PermissionRequest) (PermissionAsk, bool) {
	sandbox := keepawake.SandboxOf(req.Provider, req.ToolName, req.ToolInput)
	ask := PermissionAsk{
		Agent: req.Agent, Tool: req.ToolName, Always: len(req.Suggestions) > 0 && sandbox == "", Cwd: req.Cwd, Sandbox: sandbox,
	}
	field := func(name string) (string, bool) {
		v, ok := req.ToolInput[name].(string)
		v = strings.TrimSpace(v)
		return v, ok && v != ""
	}
	// The fields a card shows on lines of their own: each one there must be a text without a line break, or the request
	// is not read (a break would read as another line of the card).
	oneLine := func(names ...string) bool {
		for _, name := range names {
			raw, present := req.ToolInput[name]
			if !present || raw == nil {
				continue
			}
			s, isText := raw.(string)
			if !isText || strings.ContainsAny(s, "\r\n") {
				return false
			}
		}
		return true
	}
	set := func(kind string, subject string) (PermissionAsk, bool) {
		if strings.ContainsAny(subject, "\x00") || len(subject) > maxPermitSubject {
			return PermissionAsk{}, false
		}
		ask.Kind, ask.Subject = kind, subject
		return ask, true
	}
	switch req.ToolName {
	case "Bash", "shell", "local_shell", "exec_command":
		words, whole := codexWords(req, sandbox)
		if !whole {
			return PermissionAsk{}, false
		}
		ask.Words = words
		if command, ok := field("command"); ok {
			return set(PermitKindCommand, command)
		}
		if parts, ok := req.ToolInput["command"].([]any); ok && len(parts) > 0 {
			words := make([]string, 0, len(parts))
			for _, p := range parts {
				w, ok := p.(string)
				if !ok {
					return PermissionAsk{}, false
				}
				words = append(words, w)
			}
			return set(PermitKindCommand, strings.Join(words, " "))
		}
	case "Edit", "MultiEdit":
		if path, ok := field("file_path"); ok {
			return set(PermitKindEdit, path)
		}
	case "Write":
		if path, ok := field("file_path"); ok {
			return set(PermitKindWrite, path)
		}
	case "NotebookEdit":
		if path, ok := field("notebook_path"); ok {
			return set(PermitKindEdit, path)
		}
	case "Read":
		if path, ok := field("file_path"); ok {
			return set(PermitKindRead, path)
		}
	case "WebFetch":
		if url, ok := field("url"); ok {
			return set(PermitKindFetch, url)
		}
	case "WebSearch":
		if query, ok := field("query"); ok {
			return set(PermitKindSearch, query)
		}
	case "apply_patch":
		// Codex's patch: the files it touches, each named on its own header line; a patch without one is not read.
		if patch, ok := field("command"); ok {
			if files := patchFiles(patch); len(files) > 0 {
				return set(PermitKindPatch, strings.Join(files, "\n"))
			}
		}
	case "Glob":
		// A search for files by name: the pattern, in its folder when one is named (#2382).
		pattern, ok := field("pattern")
		if !ok || !oneLine("pattern", "path") {
			break
		}
		if dir, ok := field("path"); ok && !strings.HasPrefix(pattern, "/") {
			return set(PermitKindFind, strings.TrimRight(dir, "/")+"/"+pattern)
		}
		return set(PermitKindFind, pattern)
	case "Grep":
		// A search in the files' content: the pattern, then the folder and the file filter it names, one per line (#2382).
		pattern, ok := field("pattern")
		if !ok || !oneLine("pattern", "path", "glob") {
			break
		}
		lines := []string{pattern}
		for _, name := range []string{"path", "glob"} {
			if v, ok := field(name); ok {
				lines = append(lines, v)
			}
		}
		return set(PermitKindGrep, strings.Join(lines, "\n"))
	case "LS":
		if dir, ok := field("path"); ok && oneLine("path") {
			return set(PermitKindRead, dir)
		}
	case agentquestion.Tool:
		// His agent's question to the developer (#2382): answered in his window, never guessed.
		if questions, ok := agentquestion.Read(req.ToolInput); ok {
			texts := make([]string, len(questions))
			for i, q := range questions {
				texts[i] = q.Question
			}
			if ask, ok := set(PermitKindQuestion, strings.Join(texts, "\n")); ok {
				ask.Always, ask.Questions = false, questions
				return ask, true
			}
		}
	default:
		// A tool of an MCP server: its name and its input as sent, which the card shows as they are (#2382).
		if strings.HasPrefix(req.ToolName, mcpToolPrefix) && len(req.ToolName) > len(mcpToolPrefix) {
			input, err := json.Marshal(req.ToolInput)
			if err != nil || req.ToolInput == nil {
				input = []byte("{}")
			}
			return set(PermitKindTool, req.ToolName+"\n"+string(input))
		}
	}
	return PermissionAsk{}, false
}

// codexWords is the reason Codex gives for a command, "" when it gives none and for any other agent: Claude Code's description
// comes with every command and is not one. whole is false when the card, which has the command and the reason alone, would
// leave out something the request asks of the sandbox: his terminal's own prompt then asks.
func codexWords(req keepawake.PermissionRequest, sandbox string) (words string, whole bool) {
	if req.Agent != molten.AgentIdCodex || sandbox == "" {
		return "", true
	}
	for name, value := range req.ToolInput {
		if name == "command" || value == nil {
			continue
		}
		if text, isText := value.(string); name == "description" && isText && len(text) <= maxPermitSubject {
			words = strings.TrimSpace(text)
			continue
		}
		if sandbox != keepawake.SandboxOutside || name == "description" {
			return "", false
		}
	}
	return words, true
}

var patchFileLine = regexp.MustCompile(`(?m)^[ \t]*\*\*\* (?:(Add|Update|Delete) File|Move to): (.+)$`)

// patchFiles lists what a patch touches. A file moved is added under its new name: the card and the guard see it (#3217).
func patchFiles(patch string) []string {
	var files []string
	for _, m := range patchFileLine.FindAllStringSubmatch(patch, -1) {
		verb := strings.ToLower(m[1])
		if verb == "" {
			verb = "add"
		}
		files = append(files, verb+" "+strings.TrimSpace(m[2]))
	}
	return files
}
