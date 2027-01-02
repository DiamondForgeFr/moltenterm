// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"encoding/json"
	"os"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentquestion"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The coffee approvals (FR-SHELL-063, DS-SHELL-110 to DS-SHELL-112): while a workspace's coffee holds, the agents'
// PermissionRequest hooks (`molten agent permission`) get an allow for what the deny list lets through. The keeper
// holds the coffees, so it answers; the decision comes from memory, the deny list's `git symbolic-ref` aside.

const (
	PermissionCommand = "keepawakepermission"
	// PermissionWaitCommand awaits a request PermissionCommand said is held (PermissionAnswer.Wait).
	PermissionWaitCommand = "keepawakepermissionwait"

	PermissionAllow  = "allow"
	ApprovalApproved = "approved"
	ApprovalAsked    = "asked"

	// The source of an approval made by an agent session the developer set to approve its own requests (#2474,
	// FR-SHELL-063 AC9 to AC12); a coffee's approvals have none.
	ApprovalSourceAutonomous = "autonomous"

	// MaxApprovals caps the decisions kept in the state; the log file keeps them all.
	MaxApprovals      = 200
	maxApprovalDetail = 300
)

// PermissionRequest is what `molten agent permission` sends of a hook's input.
type PermissionRequest struct {
	BlockId string `json:"blockid"`
	// Agent is what the hook says it is; Provider is what MoltenTerm knows.
	Agent          string         `json:"agent,omitempty"`
	SessionId      string         `json:"sessionid,omitempty"`
	Cwd            string         `json:"cwd,omitempty"`
	PermissionMode string         `json:"permissionmode,omitempty"`
	ToolName       string         `json:"toolname"`
	ToolInput      map[string]any `json:"toolinput,omitempty"`
	// Suggestions: the rules the agent offers for "always allow" (Claude Code's permission_suggestions), none when it
	// offers none (#2257).
	Suggestions []any `json:"suggestions,omitempty"`
	// AgentId: the sub-agent that asks, "" for the main session. ToolCall: the call it asks for, as agenthook.ToolCallKey
	// tells it from another (#3203).
	AgentId  string `json:"agentid,omitempty"`
	ToolCall string `json:"toolcall,omitempty"`
	// HoldMs: how long the hook may wait for an answer, its own budget less a margin; 0 for an answer at once.
	HoldMs int64 `json:"holdms,omitempty"`
	// Pid: the hook's own process, from which wavesrv finds the agent run the request comes from (#2474).
	Pid int32 `json:"pid,omitempty"`
	// FromBlock: the caller's token names BlockId, so the request is that terminal's own. Set by wavesrv, never read
	// from the caller.
	FromBlock bool `json:"-"`
	// Arrived: when wavesrv received the request, which the time a hold has counts from. Set by wavesrv.
	Arrived time.Time `json:"-"`
	// Flight: the number the request was given when it began to be followed as one that may be on the agent's screen
	// (flight.go). Set by wavesrv.
	Flight int64 `json:"-"`
	// Provider: the agent MoltenTerm recorded for the terminal (service.providerOf), "" when it knows none or when the request
	// names another one. What a request says of the agent's sandbox is read by it (#3205). Set by wavesrv.
	Provider string `json:"-"`
	// Coffee: a coffee covered the session when the request came, and left it to the developer (#3205). Set by wavesrv.
	Coffee bool `json:"-"`
	// Kept: why no automatic mode approves it though a window may (judge), the reason that comes first before the others. A tool
	// MoltenTerm does not know is among them only when a mode is on, for it takes one step like any other (#3217, #3221).
	Kept []string `json:"-"`
	// ConfigDirs: the folders the agents keep their settings in, when the environment of the agent moves them (#3217): what
	// the hook reads in its own, and what wavesrv knows of them. They only add to what asks.
	ConfigDirs []string `json:"configdirs,omitempty"`
	// ProtectedFiles: the settings files the launcher wrote for the run. Set by wavesrv.
	ProtectedFiles []string `json:"-"`
}

// PermissionAnswer: Decision is PermissionAllow, PermissionDeny (Brokk's own session, #2257), or empty to leave the
// request to the agent's prompt. Updated: the agent's own suggested rules to apply ("always allow"); Message: why a
// deny, for the agent; Input: the tool's input to run it with, an allow's only (the developer's answers to a question
// of Brokk's agent, #2382, or of the conversation view, #3070).
type PermissionAnswer struct {
	Decision string         `json:"decision,omitempty"`
	Reason   string         `json:"reason,omitempty"`
	Updated  []any          `json:"updated,omitempty"`
	Message  string         `json:"message,omitempty"`
	Input    map[string]any `json:"input,omitempty"`
	// Wait: the request is held for the companion under this id; the hook awaits its answer with
	// PermissionWaitCommand, for WaitMs at most. Only then does it wait longer than a request that is answered at once
	// (#2474).
	Wait   string `json:"wait,omitempty"`
	WaitMs int64  `json:"waitms,omitempty"`
	// Waiting: the agent's dialog is in the terminal while the request is held, so the hook tells the pane its agent waits
	// before it awaits the answer (#3203).
	Waiting bool `json:"waiting,omitempty"`
}

// PermissionWait is the hook's second call: it awaits the request opened under Id in its terminal.
type PermissionWait struct {
	BlockId string `json:"blockid"`
	Id      string `json:"id"`
}

// PermissionDeny refuses the request for the agent (the developer's Deny in Brokk's layer, #2257).
const PermissionDeny = "deny"

// OwnSessionAsker answers the requests of MoltenTerm's own agent session (Brokk's, #2257) itself: handled is false
// for any other terminal, which the coffee approvals answer.
type OwnSessionAsker func(ctx context.Context, req PermissionRequest) (answer PermissionAnswer, handled bool)

var ownAskerLock sync.Mutex
var ownAsker OwnSessionAsker

// UseOwnSessionAsker sets the asker of the own session's requests (brokksession sets it at start).
func UseOwnSessionAsker(asker OwnSessionAsker) {
	ownAskerLock.Lock()
	defer ownAskerLock.Unlock()
	ownAsker = asker
}

func getOwnSessionAsker() OwnSessionAsker {
	ownAskerLock.Lock()
	defer ownAskerLock.Unlock()
	return ownAsker
}

// Approval is one decision taken while a coffee held.
type Approval struct {
	Id            string `json:"id"`
	At            int64  `json:"at"`
	WorkspaceId   string `json:"workspaceid,omitempty"`
	WorkspaceName string `json:"workspacename,omitempty"`
	TabName       string `json:"tabname,omitempty"`
	BlockId       string `json:"blockid"`
	Agent         string `json:"agent,omitempty"`
	SessionId     string `json:"sessionid,omitempty"`
	Tool          string `json:"tool"`
	Detail        string `json:"detail,omitempty"`
	Outcome       string `json:"outcome"`
	Reason        string `json:"reason,omitempty"`
	// Source: ApprovalSourceAutonomous for an agent session's own mode; empty for a coffee's.
	Source string `json:"source,omitempty"`
	// ReasonText: Reason's code for the windows (#656).
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
}

// AutoApproveSession is a terminal of a coffee's workspace where an agent runs, and whether its prompts are answered.
type AutoApproveSession struct {
	WorkspaceId string `json:"workspaceid"`
	BlockId     string `json:"blockid"`
	TabName     string `json:"tabname,omitempty"`
	Agent       string `json:"agent"`
	AgentName   string `json:"agentname"`
	Approved    bool   `json:"approved"`
	Reason      string `json:"reason,omitempty"`
	// ReasonText: Reason's code for the windows (#656).
	ReasonText *uimsg.Text `json:"reasontext,omitempty"`
}

// HasCoffee tells whether a workspace's coffee covers its agents' prompts now: it is on and its work runs, or the grace
// delay after the work has not passed. A coffee left on for hours with nothing running holds the computer awake but
// answers nothing (FR-SHELL-023 AC17): the approvals' window is the one the coffee had when it ended after its grace.
func (k *Keeper) HasCoffee(wsId string) bool {
	k.lock.Lock()
	defer k.lock.Unlock()
	rec := k.coffees[wsId]
	if wsId == "" || rec == nil {
		return false
	}
	if rec.working {
		return true
	}
	return !rec.graceStart.IsZero() && k.env.Now().Sub(rec.graceStart) < k.graceLocked()
}

func (k *Keeper) graceLocked() time.Duration {
	if k.cfg.Grace <= 0 {
		return DefaultGrace
	}
	return k.cfg.Grace
}

// RecordApproval keeps a decision, logs it and publishes.
func (k *Keeper) RecordApproval(a Approval) Approval {
	a = k.addApproval(a)
	if k.env.LogApproval != nil {
		k.env.LogApproval(a)
	}
	k.publishIfChanged()
	return a
}

func (k *Keeper) addApproval(a Approval) Approval {
	k.lock.Lock()
	defer k.lock.Unlock()
	k.nextId++
	a.Id = "p" + strconv.FormatInt(k.nextId, 10)
	if a.At == 0 {
		a.At = k.env.Now().UnixMilli()
	}
	k.approvals = append(k.approvals, a)
	if len(k.approvals) > MaxApprovals {
		k.approvals = k.approvals[len(k.approvals)-MaxApprovals:]
	}
	return a
}

// refreshSessions reads which agent sessions the coffees cover; nothing is read while no coffee is on.
func (k *Keeper) refreshSessions(ctx context.Context, wsIds []string) {
	var sessions []AutoApproveSession
	if len(wsIds) > 0 && k.env.Sessions != nil {
		sessions = k.env.Sessions(ctx, wsIds)
	}
	k.lock.Lock()
	defer k.lock.Unlock()
	kept := sessions[:0]
	for _, s := range sessions {
		if k.coffees[s.WorkspaceId] != nil {
			kept = append(kept, s)
		}
	}
	k.autoApprove = kept
}

// approvalsState fills the state's approvals (newest first) and sessions; called under the lock.
func (k *Keeper) approvalsState(state *State) {
	state.AutoApprove = []AutoApproveSession{}
	for _, s := range k.autoApprove {
		if k.coffees[s.WorkspaceId] != nil {
			state.AutoApprove = append(state.AutoApprove, s)
		}
	}
	state.Approvals = make([]Approval, 0, len(k.approvals))
	for i := len(k.approvals) - 1; i >= 0; i-- {
		state.Approvals = append(state.Approvals, k.approvals[i])
	}
}

// ReasonCodexHookUntrusted: Codex runs MoltenTerm's hook only once the developer trusted it (FR-SHELL-064-AC3).
const ReasonCodexHookUntrusted = "approved once you trust MoltenTerm's hook: type /hooks in Codex and trust molten agent permission"

// ReasonReviewSession: a review session's requests are never answered (FR-REV-004 AC3, #505 R1).
const ReasonReviewSession = "a review session is read-only: its requests always ask you"

// ReasonRestarted: the run outlived a restart of MoltenTerm and its launcher report could not be found again (#2663).
const ReasonRestarted = "MoltenTerm restarted since this agent started: restart it from MoltenTerm to get these choices back"

// SessionApproval says whether a terminal's agent gets its prompts answered while a coffee holds, and why not.
// reportLost: without a report, the run started before MoltenTerm restarted and lost it (it was not started outside the
// launcher). hookRan: the agent's hook reached wavesrv since it started, so the agent runs it (Codex runs it only once
// trusted).
func SessionApproval(agent string, remote bool, report molten.AgentIntegrationReport, hasReport bool, reportLost bool, hookRan bool) (bool, string) {
	approved, reason, _ := SessionApprovalText(agent, remote, report, hasReport, reportLost, hookRan)
	return approved, reason
}

// SessionApprovalText is SessionApproval with its reason's code for the windows (#656).
func SessionApprovalText(agent string, remote bool, report molten.AgentIntegrationReport, hasReport bool, reportLost bool, hookRan bool) (bool, string, *uimsg.Text) {
	name := molten.AgentDisplayName(agent)
	if remote {
		return false, "it runs on a remote host", uimsg.Make("keepawake.session.remote")
	}
	switch agent {
	case molten.AgentIdClaude, molten.AgentIdCodex:
	default:
		return false, "MoltenTerm cannot answer " + name + "'s prompts", uimsg.Make("keepawake.session.unsupported", "agent", name)
	}
	if !hasReport && reportLost {
		return false, ReasonRestarted, uimsg.Make("keepawake.session.restarted")
	}
	if !hasReport {
		return false, "it was started outside MoltenTerm's launcher", uimsg.Make("keepawake.session.nolauncher")
	}
	if report.HasCoffeeApproval() {
		if molten.AgentHookNeedsTrust(agent) && !hookRan {
			return false, ReasonCodexHookUntrusted, uimsg.Make("keepawake.session.codexuntrusted")
		}
		return true, "", nil
	}
	if skipped := report.CoffeeApprovalSkipped(); skipped != "" {
		return false, skipped, report.CoffeeApprovalSkippedText()
	}
	return false, "it was started before coffee approvals existed: restart it from MoltenTerm", uimsg.Make("keepawake.session.tooold")
}

// hookRuns remembers the runs whose PermissionRequest hook reached wavesrv: for Codex, the sign it runs that hook, which it
// does only once the developer trusted it. A run is a terminal and the process in it (its pid and the start that tells a
// reused pid apart), because what one run's hook did says nothing of another's: a second Codex in another terminal, or the
// same terminal after Codex restarted, has not been seen yet, and the view must not tell the developer its requests are held.
type hookRuns struct {
	lock sync.Mutex
	runs map[hookRun]bool
}

type hookRun struct {
	blockId string
	run     RunRef
}

func (h *hookRuns) mark(blockId string, run RunRef) {
	if blockId == "" || run.Pid <= 0 {
		return
	}
	h.lock.Lock()
	defer h.lock.Unlock()
	if h.runs == nil {
		h.runs = map[hookRun]bool{}
	}
	h.runs[hookRun{blockId, run}] = true
}

func (h *hookRuns) ran(blockId string, run RunRef) bool {
	h.lock.Lock()
	defer h.lock.Unlock()
	return h.runs[hookRun{blockId, run}]
}

func sortSessions(sessions []AutoApproveSession) {
	sort.Slice(sessions, func(i, j int) bool {
		a, b := sessions[i], sessions[j]
		if a.WorkspaceId != b.WorkspaceId {
			return a.WorkspaceId < b.WorkspaceId
		}
		if a.TabName != b.TabName {
			return a.TabName < b.TabName
		}
		return a.BlockId < b.BlockId
	})
}

// approvalDetail is what the log shows of a request: the command, the path, or the input itself.
func approvalDetail(req PermissionRequest) string {
	// The agent's question is the developer's own business: what it asks never goes to the log (FR-CONV-003, #3070).
	if req.ToolName == agentquestion.Tool {
		return ""
	}
	detail := ""
	for _, key := range []string{"command", "file_path", "path", "notebook_path", "url", "pattern"} {
		if s, ok := req.ToolInput[key].(string); ok && s != "" {
			detail = s
			break
		}
	}
	if detail == "" && len(req.ToolInput) > 0 {
		if data, err := json.Marshal(req.ToolInput); err == nil {
			detail = string(data)
		}
	}
	if len(detail) > maxApprovalDetail {
		detail = detail[:maxApprovalDetail] + "…"
	}
	return detail
}

// AskReason says why no automatic mode may approve a request (a coffee, the autonomous mode, Brokk's own), "" when one may:
// the deny list's reason, a write to an agent's own protections or a command of a tool nobody here knows (#3217), or the
// sandbox the request asks to leave (#3205).
func AskReason(check PermissionCheck) string {
	ask, _ := Judge(check)
	return ask
}

// Judge is AskReason, and what a window says of it first, the sandbox aside, which a card words by itself. It reads the disk:
// once a request.
func Judge(check PermissionCheck) (ask string, kept string) {
	said := judge(check)
	return said.reason(), firstOf(said.kept())
}

// branchOnce is gitBranch, asked once for each folder of a request.
func branchOnce() func(string) string {
	known := map[string]string{}
	return func(dir string) string {
		branch, ok := known[dir]
		if !ok {
			branch = gitBranch(dir)
			known[dir] = branch
		}
		return branch
	}
}

// CheckOf is a request as the rules read it, on this computer.
func CheckOf(req PermissionRequest) PermissionCheck {
	home, _ := os.UserHomeDir()
	return PermissionCheck{
		Tool: req.ToolName, Input: req.ToolInput, Provider: req.Provider, Cwd: req.Cwd, Home: home, TempDirs: tempDirs(), Branch: branchOnce(),
		ConfigDirs: append(AgentConfigDirs(os.Getenv), req.ConfigDirs...), ProtectedFiles: req.ProtectedFiles,
	}
}

// DecidePermission is the coffee approvals' rule: no answer outside a coffee; the deny list, the questions and what leaves
// the sandbox stay with the person; everything else is approved. logged is false when nothing is to be recorded (no coffee).
func DecidePermission(hasCoffee bool, check PermissionCheck) (answer PermissionAnswer, outcome string, logged bool) {
	if !hasCoffee {
		return PermissionAnswer{}, "", false
	}
	return decideCovered(AskReason(check))
}

// decideCovered is DecidePermission's answer for a request a coffee covers, given AskReason's reason for it.
func decideCovered(ask string) (answer PermissionAnswer, outcome string, logged bool) {
	if ask != "" {
		return PermissionAnswer{Reason: ask}, ApprovalAsked, true
	}
	return PermissionAnswer{Decision: PermissionAllow}, ApprovalApproved, true
}
