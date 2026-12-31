// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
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
	// Card: a window shows one of them, and says itself how it is answered.
	Card bool
	// Subagents: a sub-agent asked one of them.
	Subagents bool
	// Over: the last one ended because its sub-agent did.
	Over bool
}

// SetOpenRequests keeps what the gate says of a terminal's requests.
func SetOpenRequests(blockId string, requests OpenRequests) {
	defaultAgentStates.setOpenRequests(blockId, requests)
}

func (a *agentStates) setOpenRequests(blockId string, requests OpenRequests) {
	a.lock.Lock()
	defer a.lock.Unlock()
	a.work.SetAsking(blockId, requests.Subagents)
	rec := a.records[blockId]
	if rec == nil || rec.agent != molten.AgentIdClaude {
		return
	}
	if requests.Over && rec.state == molten.AgentStateWaiting {
		// The wait was for the sub-agent that ended (killed, or its lead interrupted): no hook says so.
		a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
	}
	requests.Over = false
	if rec.requests == requests {
		return
	}
	rec.requests = requests
	a.markDirtyLocked(blockId)
}

// waitsOpen: a request waits for the developer in the terminal while the hooks gave another state.
func (rec *agentRecord) waitsOpen() bool {
	return rec.running && rec.requests.Since > 0 && rec.state != molten.AgentStateWaiting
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
