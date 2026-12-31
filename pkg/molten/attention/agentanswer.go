// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// A permission request of Claude Code held for the developer while its dialog is in the terminal (#3203): the two ways it
// is answered say so in the agent's record.

// noteAnswerKeyLocked keeps when a key that may answer a dialog was last typed in the terminal. The gate gives up a request
// it holds on that key (keepawake/gate.go): the dialog on the screen has the keyboard, and whatever the key did, the
// developer is answering there. It counts in a working state too, which a parallel tool's report makes of an agent whose
// dialog is still open. Claude Code only: no other agent's request is held beside its dialog.
func (a *agentStates) noteAnswerKeyLocked(blockId string, now time.Time, data []byte) {
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.agent != molten.AgentIdClaude || !(answersByKey(data) || isAnswerCharacter(data)) {
		return
	}
	rec.answerKeyAt = now.UnixMilli()
	if rec.state == molten.AgentStateWaiting || rec.state == molten.AgentStateWorking {
		a.markDirtyLocked(blockId)
	}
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
	if rec == nil || !rec.running || rec.agent != molten.AgentIdClaude || rec.state != molten.AgentStateWaiting {
		return
	}
	byHook := rec.byHook
	a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
	// The answer went back to the main session's own hook, so the state is as sure as the wait was.
	rec.byHook = byHook
	rec.answerPending, rec.answerChar, rec.waitText = false, false, false
}
