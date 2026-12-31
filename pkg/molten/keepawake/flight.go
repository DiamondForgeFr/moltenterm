// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"sync/atomic"
	"time"
)

// A permission request in flight (FR-CONV-003, #3070): one whose dialog may be on the agent's screen, whatever the gate did
// with it. The conversation view types a message into the agent's terminal and presses Enter only while none is in flight,
// so an Enter can never land on a "Yes" that appeared between the paste and the key. The dialog may be drawn once the
// PermissionRequest hook gave no decision, or already while the hook waits, which Claude Code 2.1.358 does in every
// permission mode (#3203): so a request counts from the hook's first call, and a held one is as much on the screen as one
// that was handed back.
//
//   - A request is in flight from the hook's first call (permission, before any other check), not from the moment the gate
//     holds it: a request the gate never held (no window, no budget, the deny list) is on the agent's screen all the same.
//   - Each request is its own entry. Only a decision that went back to the hook (an allow or a deny: the agent draws no
//     dialog for it, or closes the one it drew) ends that very request, by the number it was given at the hook's first call.
//     Every other way out leaves the request to the agent's own prompt (the deadline passed, "Answer in the terminal", a
//     newer request, the deny list, no budget), so the request stays in flight after it left the gate.
//   - A decision on a request held beside its dialog closes that dialog only once the agent read what the hook printed: the
//     terminal counts as having one for dialogCloses more. A request a coffee or an autonomous session answers at the hook's
//     first call is only ever allowed, so an Enter on what is left of its dialog says what was already said.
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

// dialogCloses is the time given to the agent to read the hook's answer and close the dialog it drew meanwhile.
const dialogCloses = 3 * time.Second

// flightEntry is one request that may be on the agent's screen: its number, and when it came (Unix milliseconds). frontAt:
// since when it is the oldest, and so the dialog on the screen, when others came before it; what was typed earlier answered
// those.
type flightEntry struct {
	seq     int64
	at      int64
	frontAt int64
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
	// closingUntil: until when the dialog of a request decided beside it may still be on the screen (Unix milliseconds).
	closingUntil int64
}

// keep sets the entries left, and notes when another one came to the front.
func (f *flight) keep(entries []flightEntry, now int64) {
	if len(entries) > 0 && len(f.entries) > 0 && entries[0].seq != f.entries[0].seq {
		entries[0].frontAt = now
	}
	f.entries = entries
}

var activeGate atomic.Pointer[Gate]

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
	if f := g.flights[blockId]; f != nil {
		g.decideLocked(f, seq)
		g.dropEmptyFlightLocked(blockId, f)
	}
}

func (g *Gate) decideLocked(f *flight, seq int64) bool {
	for i, e := range f.entries {
		if e.seq == seq {
			f.keep(append(f.entries[:i:i], f.entries[i+1:]...), g.env.Now().UnixMilli())
			return true
		}
	}
	return false
}

// decideBeside is DecideRequest for a request whose dialog is on the screen, which closes a moment later. It tells whether
// the terminal has no other request left: the agent goes on.
func (g *Gate) decideBeside(blockId string, seq int64) bool {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil || !g.decideLocked(f, seq) {
		return false
	}
	f.closingUntil = g.env.Now().Add(dialogCloses).UnixMilli()
	return len(f.entries) == 0 && !f.saturated
}

func (g *Gate) dropEmptyFlightLocked(blockId string, f *flight) {
	if !g.mayShowLocked(f) {
		delete(g.flights, blockId)
	}
}

// mayShowLocked tells whether a dialog of the flight may be on the agent's screen.
func (g *Gate) mayShowLocked(f *flight) bool {
	return len(f.entries) > 0 || f.saturated || g.env.Now().UnixMilli() < f.closingUntil
}

// frontOf tells of a request in flight whether it is the oldest, so the dialog on the screen, and since when; since is 0
// when nothing of it is in flight any more. known is false when the terminal had more requests than are told apart.
func (g *Gate) frontOf(blockId string, seq int64) (since int64, front bool, known bool) {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return 0, false, true
	}
	for i, e := range f.entries {
		if e.seq == seq {
			return max(e.at, e.frontAt), i == 0, true
		}
	}
	return 0, false, !f.saturated
}

// RequestInFlight tells whether a request of the terminal's agent may be on its screen: one began and was not decided, and
// nothing seen since ended it.
func (g *Gate) RequestInFlight(blockId string) bool {
	g.settleFlight(blockId)
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	return f != nil && g.mayShowLocked(f)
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
	now := g.env.Now().UnixMilli()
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
		f.keep(kept, now)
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
		f.keep(f.entries[min(pairs, len(f.entries)):], now)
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
