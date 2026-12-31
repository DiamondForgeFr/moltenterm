// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bytes"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// A permission request of Claude Code held for the developer while its dialog is in the terminal (#3203). Claude Code
// 2.1.358 does not end the hook that waits when the terminal answers (measured), so what is noted here is all that tells
// the gate (keepawake/flight.go): the keys that may answer, and the later reports of the agent's own hooks.

const (
	// maxHookSigns: the gate reads them as they come, so the oldest of many were read long ago.
	maxHookSigns = 64
	// maxWaiters bounds the sub-agents followed as having asked something.
	maxWaiters = 64
	// reminderLate: the notification of a permission dialog comes some six seconds after the dialog opened. One that comes
	// sooner than this after a window answered is of a dialog that was open before the answer.
	reminderLate = 5 * time.Second
)

var answerListener atomic.Pointer[func(blockId string)]

// SetAnswerListener is called, with none of the states' locks held, each time something that may end a permission request
// of a terminal's Claude Code was noted.
func SetAnswerListener(fn func(blockId string)) {
	if fn == nil {
		answerListener.Store(nil)
		return
	}
	answerListener.Store(&fn)
}

func tellAnswerListener(blockId string) {
	if fn := answerListener.Load(); fn != nil {
		(*fn)(blockId)
	}
}

// inputTold and receiveTold are input and receive, then tell the listener.
func (a *agentStates) inputTold(blockId string, data []byte) {
	a.input(blockId, data)
	if mayAnswer(data) && a.claudeRuns(blockId) {
		tellAnswerListener(blockId)
	}
}

func (a *agentStates) receiveTold(req molten.AgentStateRequest) (bool, error) {
	applied, err := a.receive(req)
	if applied && a.claudeRuns(req.BlockId) {
		tellAnswerListener(req.BlockId)
	}
	return applied, err
}

// noteAnswerKeyLocked keeps when a key that may answer a dialog was last typed in the terminal. The gate gives up the
// requests it holds on that key: the dialog on the screen has the keyboard, and whatever the key did, the developer is
// answering there. It counts in any state: a parallel tool's report makes a working state of an agent whose dialog is still
// open, and the Enter that answered a first dialog an idle one. Claude Code only: no other agent's request is held beside
// its dialog.
func (a *agentStates) noteAnswerKeyLocked(blockId string, now time.Time, data []byte) {
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.agent != molten.AgentIdClaude || !mayAnswer(data) {
		return
	}
	rec.answerKeyAt = now.UnixMilli()
}

func (a *agentStates) claudeRuns(blockId string) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	return rec != nil && rec.running && rec.agent == molten.AgentIdClaude
}

// mayAnswer: a key that may answer or close a dialog, wider than what surely does (typedInWaitLocked).
func mayAnswer(data []byte) bool {
	if answersByKey(data) || isAnswerCharacter(data) || isInterruptKey(data) || bytes.Equal(data, shiftTabKey) {
		return true
	}
	k, ok := readExtendedKey(data)
	if !ok {
		return false
	}
	switch k.code {
	case keyEnter, keyKeypadEnter, keyEscape:
		return true
	case keyTab:
		return k.has(modShift)
	case 'c':
		return k.has(modCtrl)
	}
	return k.mods&^modShift == 0 && k.code < 0x80 && isAnswerCharacter([]byte{byte(k.code)})
}

// noteSignLocked keeps a report that may end a request, for the gate to read with the rest of the run.
func (a *agentStates) noteSignLocked(rec *agentRecord, sign molten.AgentHookSign) {
	if rec.agent != molten.AgentIdClaude || (sign.ToolCall == "" && !sign.Stopped && !sign.Answered && !sign.Worked) {
		return
	}
	a.signSeq++
	sign.Seq, sign.At = a.signSeq, a.now().UnixMilli()
	from := max(len(rec.signs)+1-maxHookSigns, 0)
	signs := make([]molten.AgentHookSign, 0, len(rec.signs)-from+1)
	rec.signs = append(append(signs, rec.signs[from:]...), sign)
}

// waiterLocked notes the sub-agent whose question the pane shows: its own next report confirms the answer typed for it.
func waiterLocked(rec *agentRecord, req molten.AgentStateRequest) {
	if rec.agent != molten.AgentIdClaude || req.State != molten.AgentStateWaiting || req.WaitFor == "" || len(rec.waiters) >= maxWaiters {
		return
	}
	if rec.waiters == nil {
		rec.waiters = map[string]bool{}
	}
	rec.waiters[req.WaitFor] = true
}

// noteSubagentHookLocked reads a sub-agent's own report as noteHookLocked reads the main session's: it confirms an answer
// typed in the terminal when that sub-agent had asked something, and it may end the very call a request was about.
func (a *agentStates) noteSubagentHookLocked(rec *agentRecord, req molten.AgentStateRequest) {
	stopped := req.State != molten.AgentStateWorking && req.State != molten.AgentStateWaiting
	sign := molten.AgentHookSign{Subagent: req.Subagent, ToolCall: req.ToolCall, Stopped: stopped, Worked: req.State == molten.AgentStateWorking}
	if rec.waiters[req.Subagent] && rec.answerPending && req.State != molten.AgentStateWaiting {
		rec.answerPending, rec.answerChar = false, false
		rec.answerCount++
		sign.Answered = true
	}
	if stopped {
		delete(rec.waiters, req.Subagent)
	}
	a.noteSignLocked(rec, sign)
}

// AnsweredInWindow says the developer answered, in one of MoltenTerm's windows, the last request a terminal's Claude Code
// waited on: it goes on with its turn, whose next hook may only come when a long command ends.
func AnsweredInWindow(blockId string) {
	defaultAgentStates.answeredInWindow(blockId)
}

func (a *agentStates) answeredInWindow(blockId string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.agent != molten.AgentIdClaude {
		return
	}
	rec.windowAnsweredAt = a.now().UnixMilli()
	if rec.state != molten.AgentStateWaiting {
		return
	}
	byHook := rec.byHook
	a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
	// The answer went back to the main session's own hook, so the state is as sure as the wait was.
	rec.byHook = byHook
	rec.answerPending, rec.answerChar, rec.waitText = false, false, false
}

// lateReminderLocked tells whether a waiting report is the notification of the dialog a window has just answered, already
// on its way when the developer clicked: it would put the agent back to waiting, and tell the developer again.
func (a *agentStates) lateReminderLocked(rec *agentRecord, req molten.AgentStateRequest) bool {
	return req.Reminder && rec.windowAnsweredAt > 0 && rec.state != molten.AgentStateWaiting &&
		a.now().UnixMilli()-rec.windowAnsweredAt < reminderLate.Milliseconds()
}
