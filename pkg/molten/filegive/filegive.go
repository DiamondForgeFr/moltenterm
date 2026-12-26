// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package filegive gives the files selected in a file panel to an agent, with the developer's own instruction
// (FR-FILE-006 AC-13 to AC-17, ticket #2899). The panel's window asks two things of wavesrv: Check, what each file and
// each agent of the panel's view would do (read when the dialog opens and each time an agent changes), and Give, which
// builds the message, checks it again and types it into the agent's prompt.
//
// This types into a terminal, so the rules are in one place and nothing is left to the window:
//   - the message is built here, never taken from the window: the instruction as the developer typed it (cleaned by the
//     path every typed message takes, termupdate.CleanMessage), a line "Files:" and one path per line;
//   - it is typed through termupdate.TypeMessageLine and never another way in, so the agent's state, its prompt's draft
//     and shell mode, and the paste's guarantees are those of every message MoltenTerm types;
//   - a path holding a control character (or whose edge a trim would move) is left out and never typed, a message over
//     termupdate.MaxTypedMessage characters is refused and never cut, and the agent must be in the panel's own view and
//     ready at the moment of sending, not at the moment the dialog opened.
//
// An agent that receives the message gets paths only: no access is added (the project's bound is a guardrail of the
// file panels, not of an agent), so the files outside it are named in the dialog before the developer sends.
package filegive

import (
	"context"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/fileconfine"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/remote/conncontroller"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

const (
	RouteId      = "molten:filegive"
	CheckCommand = "moltenfilegivecheck"
	GiveCommand  = "moltenfilegive"

	// FilesHeading is the line before the paths; frontend/moltenterm-shell/file-select/give-model.ts words the
	// preview with the same one (give-cases.json keeps both in step).
	FilesHeading = "Files:"

	// What a file would do: ok, or why it is left out of the message.
	FileOk        = "ok"
	FileControl   = "control"
	FileSpace     = "space"
	FileInvalid   = "invalid"
	FileRelative  = "relative"
	FileHidden    = "hidden"
	FileMention   = "mention"
	FileBackslash = "backslash"

	// What an agent of the panel's view would do.
	AgentReady     = "ready"
	AgentWorking   = "working"
	AgentWaiting   = "waiting"
	AgentError     = "error"
	AgentNotLocal  = "notlocal"
	AgentNoAdapter = "noadapter"
	AgentNoAgent   = "noagent"
	AgentOtherTab  = "othertab"
	AgentGone      = "gone"

	ResultSent    = termupdate.InputSent
	ResultRefused = termupdate.InputRefused

	// Codes of the refusals that are this package's own; the others are termupdate's reasons.
	CodeNoInstruction = "noinstruction"
	CodeNoFiles       = "nofiles"
	CodeTooLong       = "toolong"
	CodeUnsafe        = "unsafe"
	CodeChanged       = "changed"
)

// Env is what the give needs from wavesrv; tests replace it.
type Env struct {
	// TabOf is the tab a block is in.
	TabOf func(ctx context.Context, blockId string) (string, error)
	// LoadJob reads a terminal's block and its shell job.
	LoadJob  func(ctx context.Context, blockId string) (*waveobj.Block, *waveobj.Job, error)
	AgentRun func(blockId string) (molten.AgentRunInfo, bool)
	// HasAdapter: MoltenTerm can type into this agent (the catalog agents with an adapter, agentcontinuity.Find).
	HasAdapter func(agent string) bool
	// Inside resolves path and the bound's root and tells whether the first lies in the second.
	Inside func(path string, project string) fileconfine.CheckResult
	// Type is the shared way into an agent's prompt.
	Type func(ctx context.Context, blockId string, message string) termupdate.AgentInputResult
}

type Giver struct {
	env Env
}

func MakeGiver(env Env) *Giver {
	return &Giver{env: env}
}

// CheckRequest: the panel's selection and the agents its view holds. Project is the bound's root the panel shows
// ("" when the workspace has none): it only tells which files lie outside, the message is the same.
type CheckRequest struct {
	PanelBlockId  string   `json:"panelblockid"`
	Paths         []string `json:"paths"`
	Conn          string   `json:"conn,omitempty"`
	Project       string   `json:"project,omitempty"`
	AgentBlockIds []string `json:"agentblockids"`
	// CallerTab is the tab of the window that asked, as the router proves it: set by the route, never read from the
	// request. The panel and the agents must be in it.
	CallerTab string `json:"-"`
}

// FileCheck: what the agent would receive for Path (Text, "" when the file is left out) or why it is left out.
type FileCheck struct {
	Path    string `json:"path"`
	Text    string `json:"text,omitempty"`
	Status  string `json:"status"`
	Outside bool   `json:"outside,omitempty"`
}

// AgentCheck: what the agent of BlockId would do now, and which agent it is (its provider, the run and the session it
// reported): the window sends them back with the giving, so that another agent started in the same panel between the
// dialog and Send never receives what the developer meant for this one.
type AgentCheck struct {
	BlockId   string `json:"blockid"`
	Status    string `json:"status"`
	Agent     string `json:"agent,omitempty"`
	Started   int64  `json:"started,omitempty"`
	SessionId string `json:"sessionid,omitempty"`
}

type CheckResult struct {
	Files  []FileCheck  `json:"files"`
	Agents []AgentCheck `json:"agents"`
	// Limit: the most characters of a message, the instruction and the paths together.
	Limit int `json:"limit"`
}

// GiveRequest: the instruction as the developer typed it, the selection and the agent chosen. The message is not part
// of it.
type GiveRequest struct {
	PanelBlockId string   `json:"panelblockid"`
	AgentBlockId string   `json:"agentblockid"`
	Instruction  string   `json:"instruction"`
	Paths        []string `json:"paths"`
	Conn         string   `json:"conn,omitempty"`
	// Agent, Started and SessionId name the agent the dialog showed (AgentCheck): another one in the same pane is
	// refused. A session the dialog did not know yet (SessionId "") is not compared.
	Agent     string `json:"agent"`
	Started   int64  `json:"started,omitempty"`
	SessionId string `json:"sessionid,omitempty"`
	CallerTab string `json:"-"`
}

// GiveResult: sent (typed in the agent's prompt) or refused (nothing typed). A sent message that is not Submitted was
// typed without Enter, because the prompt may hold a draft or its shell mode is not known: the window says so.
type GiveResult struct {
	Result    string `json:"result"`
	Submitted bool   `json:"submitted,omitempty"`
	// Code: why nothing was typed (this package's Code… or termupdate's reasons), "" once typed.
	Code        string      `json:"code,omitempty"`
	AgentName   string      `json:"agentname,omitempty"`
	Message     string      `json:"message"`
	MessageText *uimsg.Text `json:"messagetext,omitempty"`
	// Count and Limit: the characters of the message that was too long, and the most there may be.
	Count int `json:"count,omitempty"`
	Limit int `json:"limit,omitempty"`
	// Left: how many of the files were left out of the message.
	Left int `json:"left,omitempty"`
}

// PathText is the path as the message names it: a file of this computer by its path, one of another by the address the
// panel uses for it (wsh://<connection>/<path>, as Copy paths writes it). A folder's path may come with the separator it
// was listed with, which is not part of its name.
func PathText(conn string, path string) string {
	clean := withoutTrailingSeparator(path)
	if conncontroller.IsLocalConnName(conn) {
		if strings.HasPrefix(clean, "~") {
			if expanded, err := wavebase.ExpandHomeDir(clean); err == nil {
				return expanded
			}
		}
		return clean
	}
	return "wsh://" + conn + "/" + clean
}

func withoutTrailingSeparator(path string) string {
	if len(path) <= 1 || !strings.HasSuffix(path, "/") {
		return path
	}
	if trimmed := strings.TrimRight(path, "/"); trimmed != "" {
		return trimmed
	}
	return "/"
}

// Compose is the message typed into the agent: the instruction (already cleaned), the line FilesHeading, one path per
// line in the order given.
func Compose(instruction string, texts []string) string {
	return instruction + "\n" + FilesHeading + "\n" + strings.Join(texts, "\n")
}

// Length is the message's length in characters, the unit of termupdate.MaxTypedMessage.
func Length(message string) int {
	return utf8.RuneCountInString(message)
}

// hiddenInName: characters that draw nothing and have no ordinary use in a name. A model reads them as text (tag
// characters spell a sentence, variation selectors and Hangul fillers carry bytes), the developer reads nothing, so a name
// that holds one is left out. The other characters that draw nothing (the joiners, U+FE0F, direction marks, a soft
// hyphen) stay: emoji and Persian names need them, and the dialog shows each as its code point.
//
// U+FEFF is the one white space of JavaScript (so of the agents' prompts: their trim, their "\s") that Go does not
// count as white space (unicode.IsSpace), so the checks of the edges, of "@" after white space and of a final backslash
// would let a name through whose "@" or backslash the prompt reads as one. It has no use in a name either.
func hiddenInName(r rune) bool {
	switch {
	case r == 0xFEFF:
		return true
	case r >= 0xE0000 && r <= 0xE007F: // tag characters
		return true
	case r >= 0xE0100 && r <= 0xE01EF: // supplementary variation selectors
		return true
	case r == 0x115F || r == 0x1160 || r == 0x3164 || r == 0xFFA0: // Hangul fillers
		return true
	}
	return false
}

// mentionsAFile: an agent reads "@" after white space as the start of a file to load, so such a name would make it
// load another file than the one named. Precautionary: no real agent was tried with it.
func mentionsAFile(text string) bool {
	var prev rune
	runes := []rune(text)
	for i, r := range runes {
		if r == '@' && i > 0 && unicode.IsSpace(prev) && i+1 < len(runes) && !unicode.IsSpace(runes[i+1]) {
			return true
		}
		prev = r
	}
	return false
}

// fileStatus tells whether text can be one line of the message. A control character (a key, the end of the paste, a
// line break inside a name) and the line and paragraph separators leave it out; so does text that is not valid, one
// that holds characters nothing shows (hiddenInName), one whose edge the message's trim would move, which would name
// another file, one that ends with a backslash (the agent takes it for a line that goes on and swallows the Enter) and
// one with a mention of a file inside. Direction marks and the other format characters that have a use are kept: they
// press no key and end nothing, and the dialog shows them.
func fileStatus(local bool, text string) string {
	if !utf8.ValidString(text) || strings.ContainsRune(text, utf8.RuneError) {
		return FileInvalid
	}
	for _, r := range text {
		if unicode.IsControl(r) || unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r) {
			return FileControl
		}
	}
	for _, r := range text {
		if hiddenInName(r) {
			return FileHidden
		}
	}
	if strings.TrimSpace(text) != text {
		return FileSpace
	}
	if local && !strings.HasPrefix(text, "/") && !filepath.IsAbs(text) {
		return FileRelative
	}
	if strings.HasSuffix(text, `\`) {
		return FileBackslash
	}
	if mentionsAFile(text) {
		return FileMention
	}
	return FileOk
}

func (g *Giver) checkFiles(req CheckRequest) []FileCheck {
	local := conncontroller.IsLocalConnName(req.Conn)
	rtn := make([]FileCheck, 0, len(req.Paths))
	for _, path := range req.Paths {
		text := PathText(req.Conn, path)
		file := FileCheck{Path: path, Status: fileStatus(local, text)}
		if file.Status == FileOk {
			file.Text = text
		}
		if file.Status == FileOk && local && req.Project != "" {
			file.Outside = !g.env.Inside(path, req.Project).Inside
		}
		rtn = append(rtn, file)
	}
	return rtn
}

// sendable returns the lines the files give, in order, and how many were left out.
func sendable(conn string, paths []string) ([]string, int) {
	local := conncontroller.IsLocalConnName(conn)
	texts := make([]string, 0, len(paths))
	for _, path := range paths {
		text := PathText(conn, path)
		if fileStatus(local, text) != FileOk {
			continue
		}
		texts = append(texts, text)
	}
	return texts, len(paths) - len(texts)
}

// Check tells what each file and each of the view's agents would do now.
func (g *Giver) Check(ctx context.Context, req CheckRequest) CheckResult {
	rtn := CheckResult{Files: g.checkFiles(req), Agents: make([]AgentCheck, 0, len(req.AgentBlockIds)), Limit: termupdate.MaxTypedMessage}
	tab, ok := g.callersPanelTab(ctx, req.PanelBlockId, req.CallerTab)
	for _, blockId := range req.AgentBlockIds {
		check := AgentCheck{BlockId: blockId, Status: AgentOtherTab}
		if ok {
			var run molten.AgentRunInfo
			check.Status, _, run = g.agentStatus(ctx, tab, blockId)
			if run.Running {
				check.Agent, check.Started, check.SessionId = run.Agent, run.Started, run.SessionId
			}
		}
		rtn.Agents = append(rtn.Agents, check)
	}
	return rtn
}

// callersPanelTab is the tab of the panel, and whether it is the tab of the window that asked: a window gives files of
// its own tab to the agents of that tab, and no other.
func (g *Giver) callersPanelTab(ctx context.Context, panelBlockId string, callerTab string) (string, bool) {
	tab, err := g.env.TabOf(ctx, panelBlockId)
	if err != nil || tab == "" || callerTab == "" || tab != callerTab {
		return "", false
	}
	return tab, true
}

// agentStatus tells whether the agent of blockId can receive a message from a panel of tab, the agent's name when it is
// known, and its run. It is read again at the moment of sending: a state the dialog showed is never trusted.
func (g *Giver) agentStatus(ctx context.Context, tab string, blockId string) (string, string, molten.AgentRunInfo) {
	agentTab, err := g.env.TabOf(ctx, blockId)
	if err != nil || agentTab == "" {
		return AgentGone, "", molten.AgentRunInfo{}
	}
	if agentTab != tab {
		return AgentOtherTab, "", molten.AgentRunInfo{}
	}
	block, job, err := g.env.LoadJob(ctx, blockId)
	if err != nil || block == nil {
		return AgentGone, "", molten.AgentRunInfo{}
	}
	// Brokk's own session is no agent of any list (FR-BOSS-009): the window never offers it, and a request that names it
	// is no one's to answer.
	if molten.IsOwnSession(block.Meta) {
		return AgentNoAgent, "", molten.AgentRunInfo{}
	}
	run, ok := g.env.AgentRun(blockId)
	name := ""
	if ok && run.Agent != "" {
		name = molten.AgentDisplayName(run.Agent)
	}
	isCommand := block.Meta.GetString(waveobj.MetaKey_Cmd, "") != ""
	if !termupdate.IsLocalShellJob(job, isCommand) {
		return AgentNotLocal, name, run
	}
	if !ok || !run.Running {
		return AgentNoAgent, name, run
	}
	if !g.env.HasAdapter(run.Agent) {
		return AgentNoAdapter, name, run
	}
	switch run.State {
	case molten.AgentStateWorking:
		return AgentWorking, name, run
	case molten.AgentStateWaiting:
		return AgentWaiting, name, run
	case molten.AgentStateError:
		return AgentError, name, run
	}
	return AgentReady, name, run
}

// sameAgent: the run in the pane is the one the dialog showed, whichever state it is in now.
func sameAgent(req GiveRequest, run molten.AgentRunInfo) bool {
	if req.Agent == "" || req.Agent != run.Agent || req.Started != run.Started {
		return false
	}
	return req.SessionId == "" || req.SessionId == run.SessionId
}

func refused(code string, name string, text *uimsg.Text, english string) GiveResult {
	return GiveResult{Result: ResultRefused, Code: code, AgentName: name, Message: english, MessageText: text}
}

// refusalOf words an agent that cannot receive, with the sentences the typing path gives for the same state.
func refusalOf(status string, name string) GiveResult {
	agent := name
	if agent == "" {
		agent = "The agent"
	}
	switch status {
	case AgentWorking:
		return refused(termupdate.InputReasonWorking, name, uimsg.Make("termupdate.line.working", "agent", agent),
			agent+" is working: wait for its turn to end.")
	case AgentWaiting:
		return refused(termupdate.InputReasonWaiting, name, uimsg.Make("termupdate.input.waiting", "agent", agent),
			agent+" is waiting for your answer: answer it first.")
	case AgentError:
		return refused(AgentError, name, uimsg.Make("filegive.error", "agent", agent),
			agent+" stopped on an error: nothing was typed.")
	case AgentOtherTab:
		return refused(AgentOtherTab, name, uimsg.Make("filegive.othertab"),
			"This agent is not in this view: nothing was typed.")
	case AgentNoAdapter:
		return refused(AgentNoAdapter, name, uimsg.Make("filegive.noadapter", "agent", agent),
			"MoltenTerm cannot type into "+agent+" yet: nothing was typed.")
	case AgentNotLocal:
		return refused(termupdate.InputReasonUnavailable, name, uimsg.Make("termupdate.input.notlocal"),
			"Only a local terminal can be typed into: nothing was typed.")
	case AgentNoAgent:
		return refused(termupdate.InputReasonNoAgent, name, uimsg.Make("termupdate.input.noagentany"),
			"The agent no longer runs in this terminal: nothing was typed.")
	}
	return refused(termupdate.InputReasonTerminalGone, name, uimsg.Make("termupdate.input.terminalgone"),
		"The agent's terminal is closed or its shell ended: nothing was typed.")
}

// Give builds the message and types it into the agent's prompt, or says why nothing was typed.
func (g *Giver) Give(ctx context.Context, req GiveRequest) GiveResult {
	instruction := termupdate.CleanMessage(req.Instruction)
	if instruction == "" {
		return refused(CodeNoInstruction, "", uimsg.Make("filegive.noinstruction"),
			"Write what the agent should do with these files: nothing was typed.")
	}
	texts, left := sendable(req.Conn, req.Paths)
	if len(texts) == 0 {
		return refused(CodeNoFiles, "", uimsg.Make("filegive.nofiles"),
			"None of these files can be named to an agent: nothing was typed.")
	}
	message := Compose(instruction, texts)
	if count := Length(message); count > termupdate.MaxTypedMessage {
		rtn := refused(CodeTooLong, "", uimsg.Make("filegive.toolong", "count", strconv.Itoa(count), "limit", strconv.Itoa(termupdate.MaxTypedMessage)),
			"The message would be "+strconv.Itoa(count)+" characters, over the "+strconv.Itoa(termupdate.MaxTypedMessage)+
				" an agent can be given at once: shorten the instruction or give fewer files. Nothing was typed.")
		rtn.Count, rtn.Limit = count, termupdate.MaxTypedMessage
		return rtn
	}
	if termupdate.CleanMessage(message) != message {
		return refused(CodeUnsafe, "", uimsg.Make("filegive.unsafe"),
			"The message holds what cannot be typed: nothing was typed.")
	}
	tab, ok := g.callersPanelTab(ctx, req.PanelBlockId, req.CallerTab)
	if !ok {
		return refusalOf(AgentOtherTab, "")
	}
	status, name, run := g.agentStatus(ctx, tab, req.AgentBlockId)
	if run.Running && !sameAgent(req, run) {
		return refused(CodeChanged, name, uimsg.Make("filegive.changed"),
			"The agent in this panel is not the one the dialog showed: nothing was typed. Close the window and give the files again.")
	}
	if status != AgentReady {
		return refusalOf(status, name)
	}
	out := g.env.Type(ctx, req.AgentBlockId, message)
	rtn := GiveResult{
		Result:      out.Result,
		Submitted:   out.Submitted,
		Code:        out.Reason,
		AgentName:   out.AgentName,
		Message:     out.Message,
		MessageText: out.MessageText,
		Left:        left,
	}
	if rtn.AgentName == "" {
		rtn.AgentName = name
	}
	return rtn
}
