// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The dialogs a Codex pane is known to show (#3104), and the one property they hold: no rest is ever published while a
// known dialog is not proved closed.
//
// Two kinds are known. A sub-agent's dialog: a waiting report that names it (WaitFor), which the developer answers in the
// terminal (the view's card answers before any such report, and then the hook reports nothing). The plan's dialog:
// "Implement this plan?", which Codex draws after a turn of this run that completed a plan (codexrollout.go, rule 7),
// known from the rollout, from the turn's done, or from the terminal's own notification as it opens.
//
// The property is one check, where a state is set (setStateLocked): a rest asked for while a dialog is open is the wait
// again. So every path that would rest (a turn's end, a done, an error, an Enter's answered idle, quiet output, a cancel)
// shows the dialog instead, and only what proves a dialog closed takes it off the record first:
//   - Enter or a lone Escape typed in the terminal closes one dialog, the oldest: the wait stays while another is open;
//   - the sub-agent's own stop (it asks nothing more) closes its dialog;
//   - a turn of the main session that begins after the dialog opened closes them all (the terminal took a prompt);
//   - the plan's dialog closes when the pane works again (the next turn, Enter on the plan), and a turn_aborted of the
//     plan's turn ends it;
//   - the process's end, or another run, drops the record.
//
// What is no proof: a late report of the sub-agent (a PostToolUse of an earlier tool), the main turn's end or its done,
// a report of the plan's own turn. A main session's rest report while a dialog is open is dropped whole, so it notifies
// nothing either. Codex tells nothing that ties a report to the answered call, so a dialog closed another way (a number
// key, if one answers without Enter) stays shown until one of those proofs: the safe side, since nothing is typed into a
// waiting pane.

const maxSubWaits = 16

// dialogOpen tells whether a known dialog of the pane is open, not proved closed.
func dialogOpen(rec *agentRecord) bool {
	return rec != nil && rec.running && (rec.planWait != "" || len(rec.subWaits) > 0)
}

// openSubWaitLocked keeps a sub-agent's dialog open: its waiting report came.
func (a *agentStates) openSubWaitLocked(rec *agentRecord, id string, message string) {
	if !dialogOpen(rec) {
		rec.dialogAt = a.now().UnixMilli()
	}
	rec.dialogMessage = message
	if slices.Contains(rec.subWaits, id) || len(rec.subWaits) >= maxSubWaits {
		return
	}
	rec.subWaits = append(rec.subWaits, id)
}

// openPlanWaitLocked keeps the plan's dialog of that turn open.
func (a *agentStates) openPlanWaitLocked(rec *agentRecord, t *rolloutTurn) {
	if !dialogOpen(rec) {
		rec.dialogAt = a.now().UnixMilli()
	}
	t.planShown = true
	rec.planWait = t.id
	rec.dialogMessage = rolloutPlanMessage
}

// planDialogLocked: a wait that opens while the latest turn of this run holds a plan not given its dialog yet is that
// dialog (Codex's plan-mode-prompt notification comes as it draws it, often before the turn's done).
func (a *agentStates) planDialogLocked(blockId string, rec *agentRecord) {
	f := rec.rollout
	if f == nil || rec.state != molten.AgentStateWaiting || rec.planWait != "" {
		return
	}
	t := f.latestBegun()
	if t == nil || !t.plan || t.planShown || (t.end != 0 && t.planEnd == 0) || t.start < runStart(rec, f) {
		return
	}
	a.openPlanWaitLocked(rec, t)
	a.setStateLocked(blockId, rec, molten.AgentStateWaiting, rolloutPlanMessage)
}

// dialogKeyLocked: Enter or a lone Escape typed while the pane shows a known dialog closes the oldest. False when it shows
// none.
func (a *agentStates) dialogKeyLocked(blockId string, rec *agentRecord, enter bool) bool {
	if rec.state != molten.AgentStateWaiting || !dialogOpen(rec) {
		return false
	}
	if len(rec.subWaits) > 0 {
		rec.subWaits = rec.subWaits[1:]
		if !dialogOpen(rec) {
			a.dialogsClosedLocked(blockId, rec)
		}
		return true
	}
	rec.planWait = ""
	if enter {
		// Enter most often accepts the plan, whose turn starts a moment later: the pane works from the key on, never at
		// rest in between; a working of no turn, it is the output's to end when the answer was to stay in Plan mode.
		a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
		rec.fromRollout = true
		return true
	}
	a.dialogsClosedLocked(blockId, rec)
	return true
}

// subagentStoppedLocked: a sub-agent that stopped asks nothing more, so its dialog is closed.
func (a *agentStates) subagentStoppedLocked(blockId string, rec *agentRecord, id string, state string) {
	if state == molten.AgentStateWorking || state == molten.AgentStateWaiting || !slices.Contains(rec.subWaits, id) {
		return
	}
	rec.subWaits = slices.DeleteFunc(rec.subWaits, func(s string) bool { return s == id })
	if rec.state == molten.AgentStateWaiting && !dialogOpen(rec) {
		a.dialogsClosedLocked(blockId, rec)
	}
}

// dialogsClosedLocked: the last known dialog closed: the main turn goes on if it is open, else the answered idle.
func (a *agentStates) dialogsClosedLocked(blockId string, rec *agentRecord) {
	if rec.rollout != nil {
		if t := rec.rollout.open(); t != nil {
			a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
			rec.fromRollout, rec.rolloutTurn, rec.rolloutTurnAt = true, t.id, 0
			return
		}
	}
	if a.setStateLocked(blockId, rec, molten.AgentStateIdle, "") {
		rec.answered = true
	}
}

// closeDialogsLocked: the main session began a turn after the dialogs opened, so the terminal took a prompt: none is open.
func closeDialogsLocked(rec *agentRecord) {
	rec.subWaits, rec.planWait = nil, ""
}

// dialogReportDropped tells whether a main session's report says nothing while a known dialog is open: a rest (the main
// turn's done or error, the plan turn's own done), or a working or a wait of the plan's own turn, or of no turn.
func dialogReportDropped(rec *agentRecord, req molten.AgentStateRequest) bool {
	if !dialogOpen(rec) || req.Subagent != "" || req.Start || req.WaitFor != "" {
		return false
	}
	if atRest(req.State) {
		return true
	}
	return rec.planWait != "" && (req.TurnId == "" || req.TurnId == rec.planWait)
}
