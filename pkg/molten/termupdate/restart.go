// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"slices"
	"strconv"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Restart with current settings (#389, the Sessions view's bulk actions): the coding agent of a terminal is ended with
// its own exit command and started again on the same conversation in the same pane, so it reads the user's settings
// again (a new default permission mode, a new agent version, MoltenTerm's integration). It is Update terminal's
// agent path without the outdated-shell condition, with its guarantees: an agent that works or waits for an answer is
// never typed into, and nothing is ever signalled or killed.

// must match frontend/moltenterm-shell/sessions/sessions-bulk.ts
const (
	AgentRestartCommand = "moltenagentrestart"

	StatusRestarted = "restarted"
	StatusNoAgent   = "noagent"

	claudePermissionModeFlag = "--permission-mode"
)

// The modes a restart may pass to Claude Code (claude --help: --permission-mode <mode>). Auto is left out: it is
// gated by Claude Code's own settings and would fail the start where it is not available.
var restartModes = []string{ModeDefault, ModeAcceptEdits, ModePlan, ModeBypassPermissions}

// AgentRestartRequest restarts the agent of a terminal. Agent: the agent the window listed ("" for any); Mode: a
// Claude Code permission mode for the resumed run, "" to keep the user's default.
type AgentRestartRequest struct {
	BlockId string `json:"blockid"`
	Agent   string `json:"agent,omitempty"`
	Mode    string `json:"mode,omitempty"`
	// Careful: the restart is for one change of this agent (the companion's Context block, FR-LRN-009, #3041), not one the
	// developer asked for whatever it stops: it is refused while work or a conversation would be lost (careful), and what it
	// would only stop or clear is asked first.
	Careful bool `json:"careful,omitempty"`
	// Accepted: the Losses of the question the developer agreed to (StatusNeedConfirm).
	Accepted []string `json:"accepted,omitempty"`
}

var restartTextsCurrent = restartTexts{
	restart:    true,
	notice:     "MoltenTerm: restarting with the current settings",
	again:      "Restart it",
	againLower: "restart it with the current settings",
	done:       "Restarted.",
	doneStatus: StatusRestarted,
}

// RestartAgent restarts the terminal's agent on its session, or says why it did not touch the terminal.
func (u *Updater) RestartAgent(ctx context.Context, req AgentRestartRequest) Outcome {
	if !u.begin(req.BlockId) {
		r := refusedBusy()
		return Outcome{Status: StatusBusy, Message: r.Message, MessageText: r.MessageText}
	}
	defer u.end(req.BlockId)
	st, out := u.inspect(ctx, req.BlockId)
	if out != nil {
		if isNotLocal(out) {
			out.Message = "Only an agent running in a local terminal can be restarted."
			out.MessageText = uimsg.Make("termupdate.restart.notlocal")
		}
		return *out
	}
	expected := molten.AgentDisplayName(req.Agent)
	if st.adapter == nil {
		if st.busy != "" {
			r := refusedNotForeground(st.busy, expected)
			return Outcome{Status: StatusBusy, Program: st.busy, Message: r.Message, MessageText: r.MessageText}
		}
		r := refusedNoAgent(expected)
		return Outcome{Status: StatusNoAgent, Message: r.Message, MessageText: r.MessageText}
	}
	agent, name := st.agent.Agent, st.adapter.Name()
	if req.Agent != "" && req.Agent != agent {
		r := refusedNotForeground(name, expected)
		return Outcome{Status: StatusBusy, Program: name, Agent: agent, AgentName: name, Message: r.Message, MessageText: r.MessageText}
	}
	var extra []string
	if req.Mode != "" {
		if agent != molten.AgentIdClaude {
			return Outcome{Status: StatusUnavailable, Agent: agent, AgentName: name, MessageText: uimsg.Make("termupdate.restart.nomodes", "agent", name),
				Message: fmt.Sprintf("%s has no permission mode MoltenTerm can set: nothing was typed.", name)}
		}
		if !slices.Contains(restartModes, req.Mode) {
			return Outcome{Status: StatusUnavailable, Agent: agent, AgentName: name, MessageText: uimsg.Make("termupdate.input.unknownmode", "agent", name, "mode", req.Mode),
				Message: fmt.Sprintf("%s has no permission mode %q: nothing was typed.", name, req.Mode)}
		}
		extra = []string{claudePermissionModeFlag, req.Mode}
	}
	texts := restartTextsCurrent
	texts.careful, texts.accepted = req.Careful, req.Accepted
	return u.restartAgent(ctx, req.BlockId, st, texts, extra...)
}

// careful tells why a careful restart does not go on, nil when it does, with the services the agent left running, which the
// developer is asked about. Refused: an agent at work, by its state or by a call of its transcript (rest) that still waits
// for its result; a conversation MoltenTerm cannot name, since the agent's latest one may be another; a turn whose end
// nothing tells; sub-agents or commands at work, which would end with the agent.
func (u *Updater) careful(blockId string, agent string, name string, session companion.ResumeSession, rest string) ([]string, *Outcome) {
	if busy := u.agentBusy(blockId, agent, name, restartTextsCurrent); busy != nil {
		return nil, busy
	}
	if rest == companion.RestPending {
		return nil, agentBusyOutcome(molten.AgentStateWorking, agent, name, restartTextsCurrent)
	}
	rtn := &Outcome{Status: StatusAgentBusy, Agent: agent, AgentName: name}
	if !session.Sure || companion.SessionIdFromPath(agent, session.Path) == "" {
		rtn.Status = StatusUnavailable
		rtn.Message = fmt.Sprintf("MoltenTerm cannot tell which conversation %s has here, so it does not restart it: the conversation could be lost.", name)
		rtn.MessageText = uimsg.Make("termupdate.restart.unsuresession", "agent", name)
		return nil, rtn
	}
	run, found := u.env.AgentRun(blockId)
	// Without hooks of this run's own, a turn that shows nothing looks idle, and the Escape that comes before the exit would
	// stop it: only the transcript can then tell that the agent rests. One not written yet holds no turn. A Codex whose hooks
	// reported is no better known: they are trusted one by one, so they may have told nothing of a turn's start, and what
	// proves it busy (agentBusy) finds nothing while its session file is not known to be its own (#3104). That file records
	// the start and the end of each turn.
	precise := agent != molten.AgentIdCodex && hooksTellTheState(u.inputState(blockId), run, found && run.Running)
	if !precise && rest != companion.RestAtRest && rest != companion.RestNone {
		rtn.Message = fmt.Sprintf("MoltenTerm cannot tell whether %s has finished its turn, so it does not restart it: the turn would stop. Try again once it has.", name)
		rtn.MessageText = uimsg.Make("termupdate.restart.unsettled", "agent", name)
		return nil, rtn
	}
	if run.Subagents > 0 {
		count := strconv.Itoa(run.Subagents)
		rtn.Message = fmt.Sprintf("%s has sub-agents at work (%s): they would stop with it. Restart it once they end.", name, count)
		rtn.MessageText = uimsg.Make("termupdate.restart.subagents", "agent", name, "count", count)
		return nil, rtn
	}
	commands, services := 0, []string(nil)
	if u.env.LeftRunning != nil {
		commands, services = u.env.LeftRunning(blockId)
	}
	if commands > 0 {
		count := strconv.Itoa(commands)
		rtn.Message = fmt.Sprintf("%s left commands running in the background (%s): they would stop with it. Restart it once they end.", name, count)
		rtn.MessageText = uimsg.Make("termupdate.restart.commands", "agent", name, "count", count)
		return nil, rtn
	}
	return services, nil
}
