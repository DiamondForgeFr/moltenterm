// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"sync/atomic"
)

// A permission request in flight (FR-CONV-003, #3070): the agent runs its PermissionRequest hook before it draws its
// dialog, so a request that reached wavesrv and was not decided there may be on the agent's screen, whatever the gate did
// with it. The conversation view types a message into the agent's terminal and presses Enter only while none is in flight,
// so an Enter can never land on a "Yes" that appeared between the paste and the key.
//
//   - A request is in flight from the hook's first call (permission, before any other check), not from the moment the gate
//     holds it: a request the gate never held (no window, no budget, the deny list) is on the agent's screen all the same.
//   - Each request is its own entry. Only a decision that went back to the hook (an allow or a deny: the agent draws no
//     dialog for it) ends that very request, by the number it was given at the hook's first call. Every other way out hands
//     the request to the agent's own prompt, and leaves the gate exactly when its dialog appears (the deadline passed,
//     "Answer in the terminal", a newer request, the deny list, no budget), so the request stays in flight after it left
//     the gate.
//   - The hook gives no id of the tool call, so a request in flight cannot be matched with the call that ends it. Two
//     requests are therefore two dialogs, ended one at a time and the oldest first:
//     1. a person's answer typed in the terminal while the agent waited, confirmed by the main session's own hook
//     reporting afterwards (AgentRunInfo.Answered), ends one request. An idle that only a key made (the Enter that
//     answered a dialog) is no such sign, and neither is a hook that reports while a dialog may still be open (a tool
//     of the same turn that ended);
//     2. the main session's hook reporting a done or an error after the request ends every request before it: a turn that
//     ended has no dialog;
//     3. the run ending, another run taking the terminal, and the terminal closing end all.
//
// The rule fails safe: a sign that never comes keeps the request in flight, which only refuses a message and gives it back
// to the developer.

// flightMax bounds the requests followed for one terminal; more than that are followed as one that ends with the turn.
const flightMax = 64

// flightEntry is one request that may be on the agent's screen: its number, and when it came (Unix milliseconds).
type flightEntry struct {
	seq int64
	at  int64
}

// flight is what one terminal's requests that went to the agent's own prompt, or wait for the developer, leave behind.
type flight struct {
	// entries: the requests not decided yet, the oldest first.
	entries []flightEntry
	// saturated: more requests than flightMax came, so some are not told apart: they end with the turn.
	saturated bool
	// lastAt: when the latest request came.
	lastAt int64
	// run: the run of the agent they came from, not known when the process could not be told.
	run RunRef
	// answered: the run's count of confirmed answers (AgentRunInfo.Answered) that the requests already used.
	answered int
}

// flightDecision is the latest request of a terminal that an allow or a deny went back for: when it began and when it was
// decided (Unix milliseconds), and the run it came from.
type flightDecision struct {
	began   int64
	decided int64
	run     RunRef
}

var activeGate atomic.Pointer[Gate]

// RequestDecided tells when the latest request of the terminal's agent that an allow or a deny went back for began and was
// decided (Gate.RequestDecided); zeros when the gate does not run.
func RequestDecided(blockId string) (began int64, decided int64) {
	g := activeGate.Load()
	if g == nil {
		return 0, 0
	}
	return g.RequestDecided(blockId)
}

// RequestInFlight tells whether a permission request of the terminal's agent may be on its screen now. False when the gate
// does not run: no request is followed then (RequestsFollowed), and the caller decides what that allows.
func RequestInFlight(blockId string) bool {
	g := activeGate.Load()
	return g != nil && g.RequestInFlight(blockId)
}

// RequestsFollowed tells whether the gate runs, so that a request of an agent is seen at all: a caller that must be sure
// no request is on the screen (a message typed while the agent works) does nothing without it.
func RequestsFollowed() bool {
	return activeGate.Load() != nil
}

var activeService atomic.Pointer[service]

// PermissionHookRan tells whether the permission hook of the run now in the terminal reached wavesrv: for an agent that runs
// it only once the developer trusted it (molten.AgentHookNeedsTrust), the sign that it runs. False when the service does not
// run or the run cannot be told from another.
func PermissionHookRan(blockId string) bool {
	s := activeService.Load()
	return s != nil && s.hookRan(blockId)
}

// flightSigns is what the gate reads of a terminal's agent to end its requests.
type flightSigns struct {
	// have: the agent is known; running: it still runs.
	have     bool
	running  bool
	run      RunRef
	answered int
	endedAt  int64
}

func (g *Gate) signsOf(blockId string) flightSigns {
	if g.env.AgentRun != nil {
		info, ok := g.env.AgentRun(blockId)
		if !ok {
			return flightSigns{}
		}
		run, _ := runRefOf(info, ok)
		return flightSigns{have: true, running: info.Running, run: run, answered: info.Answered, endedAt: info.EndedAt}
	}
	signs := flightSigns{have: true, running: true}
	if g.env.RunOf != nil {
		signs.run, _ = g.env.RunOf(blockId)
	}
	return signs
}

// BeginRequest notes a request of the terminal's agent at the hook's first call, before anything is decided, and gives it
// the number DecideRequest takes.
func (g *Gate) BeginRequest(blockId string) int64 {
	if blockId == "" {
		return 0
	}
	// What the agent did since the earlier requests is theirs, not this one's.
	g.settleFlight(blockId)
	signs := g.signsOf(blockId)
	at := g.env.Now().UnixMilli()
	g.lock.Lock()
	defer g.lock.Unlock()
	g.flightSeq++
	seq := g.flightSeq
	f := g.flights[blockId]
	if f == nil {
		f = &flight{answered: signs.answered}
		g.flights[blockId] = f
	}
	f.lastAt, f.run = at, signs.run
	if len(f.entries) >= flightMax {
		f.saturated = true
		return seq
	}
	f.entries = append(f.entries, flightEntry{seq: seq, at: at})
	return seq
}

// DecideRequest notes that an allow or a deny went back to the hook for the request numbered seq: the agent draws no
// dialog for that request, and for no other.
func (g *Gate) DecideRequest(blockId string, seq int64) {
	if seq == 0 {
		return
	}
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return
	}
	for i, e := range f.entries {
		if e.seq != seq {
			continue
		}
		f.entries = append(f.entries[:i:i], f.entries[i+1:]...)
		g.decided[blockId] = flightDecision{began: e.at, decided: g.env.Now().UnixMilli(), run: f.run}
		break
	}
	g.dropEmptyFlightLocked(blockId, f)
}

// RequestDecided tells when the latest request of the terminal's agent that an allow or a deny went back for began and was
// decided: zeros when none was, or when it came from a run that no longer holds the terminal. Only the decision of the
// request itself counts, by its number: a request that left the gate any other way is still on the agent's screen.
func (g *Gate) RequestDecided(blockId string) (began int64, decided int64) {
	signs := g.signsOf(blockId)
	g.lock.Lock()
	defer g.lock.Unlock()
	d, ok := g.decided[blockId]
	if !ok {
		return 0, 0
	}
	if !signs.have || !signs.running || (d.run.Known() && signs.run.Known() && !SameRun(d.run, signs.run)) {
		return 0, 0
	}
	return d.began, d.decided
}

func (g *Gate) dropEmptyFlightLocked(blockId string, f *flight) {
	if len(f.entries) == 0 && !f.saturated {
		delete(g.flights, blockId)
	}
}

// RequestInFlight tells whether a request of the terminal's agent may be on its screen: one began and was not decided, and
// nothing seen since ended it.
func (g *Gate) RequestInFlight(blockId string) bool {
	g.settleFlight(blockId)
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	return f != nil && (len(f.entries) > 0 || f.saturated)
}

// settleFlight ends the terminal's requests that what the agent did since ends (see the top of this file).
func (g *Gate) settleFlight(blockId string) {
	g.lock.Lock()
	_, followed := g.flights[blockId]
	g.lock.Unlock()
	if !followed {
		return
	}
	signs := g.signsOf(blockId)
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return
	}
	if signs.have && (!signs.running || (f.run.Known() && signs.run.Known() && !SameRun(f.run, signs.run))) {
		delete(g.flights, blockId)
		return
	}
	if !signs.have && g.env.AgentRun != nil {
		delete(g.flights, blockId)
		return
	}
	if signs.endedAt > 0 {
		kept := f.entries[:0:0]
		for _, e := range f.entries {
			if e.at >= signs.endedAt {
				kept = append(kept, e)
			}
		}
		f.entries = kept
		if signs.endedAt > f.lastAt {
			f.saturated = false
		}
	}
	if signs.answered < f.answered {
		// Another record of the agent counts from zero again.
		f.answered = signs.answered
	}
	if pairs := signs.answered - f.answered; pairs > 0 {
		f.answered = signs.answered
		f.entries = f.entries[min(pairs, len(f.entries)):]
	}
	g.dropEmptyFlightLocked(blockId, f)
}

// settleFlights runs with every agent state: the requests the agents went on after end, so that no terminal keeps one
// because nobody asked.
func (g *Gate) settleFlights() {
	g.lock.Lock()
	blocks := make([]string, 0, len(g.flights))
	for id := range g.flights {
		blocks = append(blocks, id)
	}
	g.lock.Unlock()
	for _, id := range blocks {
		g.settleFlight(id)
	}
}
