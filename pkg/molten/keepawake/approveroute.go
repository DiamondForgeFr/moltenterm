// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"log"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentquestion"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// wavesrv's side of the coffee approvals (FR-SHELL-063): the route's keepawakepermission answer, the sessions the
// coffee bud lists, and the log.

const (
	branchTimeout = time.Second
	tabCacheTtl   = 30 * time.Second
)

// The folders whose content is scratch: a recursive deletion there is approved.
func tempDirs() []string {
	dirs := []string{"/tmp", "/private/tmp", "/var/folders", "/private/var/folders"}
	if t := os.TempDir(); t != "" {
		dirs = append(dirs, t)
	}
	return dirs
}

// gitBranch is the branch checked out in dir, "" when unknown.
func gitBranch(dir string) string {
	if dir == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), branchTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", dir, "symbolic-ref", "--short", "-q", "HEAD").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// permission answers a terminal's PermissionRequest hook. The answer goes out at once, unless the companion holds the
// request for the developer (gate.go); naming the tab and writing the log follow off that path. In this order: Brokk's
// own session asks in his layer; a coffee, then a session the developer set to approve its own requests, approve what the
// rules let them, never what the deny list keeps for the developer, what asks to leave the agent's sandbox (sandbox.go),
// what writes an agent's own protections (protection.go) nor a command of a tool nobody here knows (commandtools.go); what is
// left is held for the developer, when a window shows the terminal or when the agent's dialog stays there while its hook waits
// (the answer then says so, and the hook awaits it: Gate.Open, Gate.Wait), and otherwise asked in the agent's own prompt. What
// the rules keep, the unknown tool aside, is allowed in two steps (gateconfirm.go). Everything but Brokk's own session's wait
// is done within the store's time, however long the hook may be willing to wait.
func (s *service) permission(ctx context.Context, req PermissionRequest) PermissionAnswer {
	if req.BlockId == "" || req.ToolName == "" || s.gate == nil {
		return s.answerPermission(ctx, req)
	}
	// The request is on the agent's screen from here unless an allow or a deny goes back (flight.go): an answer that
	// only says it is held, or that says nothing, leaves the agent's own prompt to draw it.
	req.Flight = s.gate.BeginRequest(req)
	answer := s.answerPermission(ctx, req)
	if answer.Wait == "" && answer.Decision != "" {
		s.gate.DecideRequest(req.BlockId, req.Flight, answer.Decision)
	}
	return answer
}

func (s *service) answerPermission(ctx context.Context, req PermissionRequest) PermissionAnswer {
	if req.BlockId == "" || req.ToolName == "" {
		return PermissionAnswer{}
	}
	if req.Arrived.IsZero() {
		req.Arrived = s.clock()
	}
	storeCtx, cancel := context.WithTimeout(ctx, storeTimeout)
	defer cancel()
	info, found := s.locateBlock(storeCtx, req.BlockId)
	// A review session reads untrusted PR content: its requests always go to the developer (#505 R1), even when a
	// hook of the developer's own settings asks.
	if !found || info.Remote || info.Review {
		return PermissionAnswer{}
	}
	// The hook ran, so the agent runs it: Codex only does once the developer trusted it. Only for the run that is in the
	// terminal and only for its own hook: the hook of another run, or of one it started, tells nothing of this one.
	s.noteHookRun(req)
	req.Provider = s.providerOf(req)
	s.noteProtections(&req)
	// Brokk's own session asks the developer in his layer, and is never approved by a coffee (#2257).
	if asker := getOwnSessionAsker(); asker != nil {
		ownCtx, cancelOwn := context.WithTimeout(ctx, permissionTimeout(req))
		answer, handled := asker(ownCtx, req)
		cancelOwn()
		if handled {
			return answer
		}
	}
	// A terminal with his marker is never answered here, whatever its asker said or whether there is one: a session he left
	// or retired still asks, and a coffee must not approve what his layer would have asked (#3108). The agent's own prompt
	// asks.
	if info.Own {
		return PermissionAnswer{}
	}
	coffee := s.keeper.HasCoffee(info.WorkspaceId)
	judged := coffee || s.gate != nil && s.autonomous(req)
	// What a window asks twice is read with no mode too. A tool nobody here knows is only kept from a mode: without one it is a
	// request like any other, with nothing to say of it.
	said := judge(CheckOf(req))
	if !judged {
		said.tool = ""
	}
	ask, deny := said.reason(), said.deny
	dialogOnly := deny != "" && !holdsDenied(req)
	// The developer's alone, but a window may answer it: no mode does.
	kept := ask != "" && !dialogOnly
	if kept {
		req.Kept = said.kept()
	}
	if dialogOnly && s.gate != nil {
		note := deny
		if req.ToolName == agentquestion.Tool {
			// The agent's question is the deny list's, for the terminal, unless a conversation view shows the terminal
			// (gateroute.go): then it is held for that view to answer, or left to the terminal for the reason it cannot be.
			held, unread, handled := s.questionOf(req)
			if handled {
				return held
			}
			if unread {
				note = reasonQuestionUnread
			}
		}
		s.gate.NoteTerminalOnly(req, note)
	}
	var answer PermissionAnswer
	if coffee {
		answer, outcome, _ := decideCovered(ask)
		s.recordApproval(info, req, answer, outcome, "")
		if !kept || s.gate == nil {
			return answer
		}
		req.Coffee = true
		if held := s.holdKept(req, deny); held.Wait != "" {
			return held
		}
		return answer
	}
	if s.gate == nil || dialogOnly {
		return answer
	}
	if judged && !kept && s.autonomous(req) {
		answer = PermissionAnswer{Decision: PermissionAllow}
		s.gate.NoteApproved(req.BlockId, req.SessionId)
		s.recordApproval(info, req, answer, ApprovalApproved, ApprovalSourceAutonomous)
		return answer
	}
	return s.holdKept(req, deny)
}

// holdKept holds a request, and tells the windows of one the deny list keeps (deny) that could not be: the agent's own dialog
// asks it.
func (s *service) holdKept(req PermissionRequest, deny string) PermissionAnswer {
	held := s.hold(req)
	if held.Wait == "" && deny != "" {
		s.gate.NoteTerminalOnly(req, deny)
	}
	return held
}

// noteProtections adds to what the hook said of its environment what MoltenTerm knows: the run's own folder and settings files,
// the folders of the agent accounts, and the ones the developer set (#3217).
func (s *service) noteProtections(req *PermissionRequest) {
	dirs := append([]string{}, req.ConfigDirs...)
	if s.integration != nil {
		if report, ok := s.integration(req.BlockId); ok {
			more, files := reportedProtections(report)
			dirs, req.ProtectedFiles = append(dirs, more...), files
		}
	}
	if s.configDirs != nil {
		dirs = append(dirs, s.configDirs()...)
	}
	req.ConfigDirs = dirs
}

func settingsConfigDirs(settings wconfig.SettingsType) []string {
	var dirs []string
	for _, account := range settings.AgentAccounts {
		if account.Folder != "" {
			dirs = append(dirs, account.Folder)
		}
	}
	for _, roots := range settings.AgentSessionRoots {
		dirs = append(dirs, roots...)
	}
	return dirs
}

// recordApproval logs a decision and shows it in the state, off the path of the answer.
func (s *service) recordApproval(info BlockInfo, req PermissionRequest, answer PermissionAnswer, outcome string, source string) {
	approval := Approval{
		At: time.Now().UnixMilli(), WorkspaceId: info.WorkspaceId, BlockId: req.BlockId, Agent: req.Agent,
		SessionId: req.SessionId, Tool: req.ToolName, Detail: approvalDetail(req), Outcome: outcome, Reason: answer.Reason,
		ReasonText: DenyReasonText(answer.Reason), Source: source,
	}
	run := s.runApproval
	if run == nil {
		run = func(fn func()) { goSafe("molten:keepawake:approval", fn) }
	}
	namesOf := s.namesOf
	if namesOf == nil {
		namesOf = s.locateNames
	}
	run(func() {
		ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
		defer cancel()
		var tabName string
		_, approval.WorkspaceName, tabName = namesOf(ctx, req.BlockId)
		// The approvals log is English, read as a file; no window shows an approval's tab.
		approval.TabName = wconfig.ViewNameText(tabName)
		s.keeper.RecordApproval(approval)
	})
}

func (s *service) logApproval(a Approval) {
	if s.approvalLog == nil {
		return
	}
	if err := s.approvalLog.append(a); err != nil {
		log.Printf("molten: coffee approvals log: %v\n", err)
	}
}

func (s *service) tabName(ctx context.Context, blockId string) string {
	now := time.Now()
	if name, _, known := s.tabs.get(blockId, now); known {
		return name
	}
	_, _, name := s.locateNames(ctx, blockId)
	s.tabs.put(blockId, name, true, now.Add(tabCacheTtl))
	return name
}

// sessions lists the running agents of the coffees' workspaces, each with whether its prompts are answered.
func (s *service) sessions(ctx context.Context, wsIds []string) []AutoApproveSession {
	want := map[string]bool{}
	for _, id := range wsIds {
		want[id] = true
	}
	var rtn []AutoApproveSession
	for _, run := range attention.AgentRuns() {
		if !run.Running {
			continue
		}
		info, found := s.locateBlock(ctx, run.BlockId)
		if !found || !want[info.WorkspaceId] {
			continue
		}
		report, hasReport := s.integration(run.BlockId)
		approved, reason, text := SessionApprovalText(run.Agent, info.Remote, report, hasReport, s.lostReport(run.BlockId, hasReport), s.hookRan(run.BlockId))
		if info.Review {
			approved, reason, text = false, ReasonReviewSession, uimsg.Make("keepawake.session.review")
		}
		rtn = append(rtn, AutoApproveSession{
			WorkspaceId: info.WorkspaceId, BlockId: run.BlockId, TabName: s.tabName(ctx, run.BlockId), Agent: run.Agent,
			AgentName: molten.AgentLabel(run.FirstName, run.Agent), Approved: approved, Reason: reason, ReasonText: text,
		})
	}
	sortSessions(rtn)
	return rtn
}
