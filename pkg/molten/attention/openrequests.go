// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"reflect"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A permission request still open in the terminal while the agent's hooks say something else (#3203): the main session works,
// or ended its turn, and a sub-agent's dialog waits for the developer. The gate (keepawake/flight.go) knows which requests
// may still be open; told here, the terminal's agent keeps waiting for as long. The state the hooks gave stays in the record
// (AgentRunInfo.HeldState), so nothing has to be restored once the request is over.

// OpenRequests is what the gate says of the requests of a terminal's Claude Code.
type OpenRequests struct {
	// InFlight: one may be on the agent's screen, so what a person types there may answer it.
	InFlight bool
	// Since: when the oldest that nothing says is over came, Unix milliseconds; 0 when there is none.
	Since int64
	// First, Last: when the oldest and the newest request of the main session in flight began, whatever is known of them, Unix
	// milliseconds; 0 when there is none.
	First int64
	Last  int64
	// Card: a window shows one of them, and says itself how it is answered.
	Card bool
	// Subagents: a sub-agent asked one of them.
	Subagents bool
	// Asking: the sub-agents that wait for the developer's answer to one of them (#3211).
	Asking []string
	// Over: the last one ended because its sub-agent did.
	Over bool
}

// SetOpenRequests keeps what the gate says of a terminal's requests.
func SetOpenRequests(blockId string, requests OpenRequests) {
	defaultAgentStates.setOpenRequests(blockId, requests)
}

func (a *agentStates) setOpenRequests(blockId string, requests OpenRequests) {
	// The file is looked at before the lock is taken.
	path := a.mainTranscriptOf(blockId)
	size := transcriptSize(path)
	a.lock.Lock()
	defer a.lock.Unlock()
	a.work.SetAsking(blockId, requests.Subagents)
	rec := a.records[blockId]
	if rec == nil || rec.agent != molten.AgentIdClaude {
		return
	}
	markRequestsLocked(rec, requests, path, size)
	rec.gated = rec.gated || requests.First > 0
	if requests.First > 0 && requests.First >= rec.answerKeyAt && !requests.Subagents {
		// A key typed before every request in flight began answers none of them: the next hook must not confirm it as one's (#3250).
		rec.answerPending, rec.answerChar = false, false
	}
	a.followRequestsLocked(rec, requests)
	if requests.Over && rec.state == molten.AgentStateWaiting {
		// The wait was for the sub-agent that ended (killed, or its lead interrupted): no hook says so.
		a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
	}
	requests.Over = false
	if reflect.DeepEqual(rec.requests, requests) {
		return
	}
	rec.requests = requests
	a.markDirtyLocked(blockId)
}

// waitsOpen: a request waits for the developer in the terminal while the hooks gave another state.
func (rec *agentRecord) waitsOpen() bool {
	return rec.running && rec.requests.Since > 0 && rec.state != molten.AgentStateWaiting
}

// askingSubagents are the sub-agents whose request waits for the developer (#3211): what the gate says for Claude Code, the
// dialogs of the pane for Codex (codexdialogs.go). Of several dialogs, a key answers one that nothing names: they all ask
// until a report says which one it was. nil when none does, or when the agent does not say who asked.
func (rec *agentRecord) askingSubagents(now int64) []string {
	if !rec.running {
		return nil
	}
	if rec.agent == molten.AgentIdClaude {
		return slices.Clone(rec.requests.Asking)
	}
	if len(rec.dialogs) == 0 || rec.dialogsUnanswered(now) <= 0 {
		return nil
	}
	var ids []string
	for _, d := range rec.dialogs {
		if d.kind == dialogSub && d.owner != "" && !slices.Contains(ids, d.owner) {
			ids = append(ids, d.owner)
		}
	}
	return ids
}

// openRequestInfo shows a pane with such a request as waiting, and says where it is answered when no window can.
func openRequestInfo(rec *agentRecord, info *molten.AgentStateInfo) {
	if !rec.running || rec.requests.Since <= 0 {
		return
	}
	if rec.waitsOpen() {
		info.State, info.Since, info.Background = molten.AgentStateWaiting, rec.requests.Since, false
		info.Message, info.MessageText, info.Settled = "", nil, nil
	}
	if !rec.requests.Card {
		info.Message, info.MessageText = "A permission request waits for your answer in the terminal", uimsg.Make("agentState.requestInTerminal")
	}
}
