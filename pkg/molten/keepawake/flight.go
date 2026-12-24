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
//   - Only a decision that went back to the hook (an allow or a deny: the agent draws no dialog for it) ends a request at
//     once. Every other way out hands the request to the agent's own prompt, and leaves the gate exactly when its dialog
//     appears (the deadline passed, "Answer in the terminal", a newer request, the deny list, no budget), so the request
//     stays in flight after it left the gate.
//   - It ends when the agent's state shows it went on after the request (it was answered in the terminal, or the agent
//     ended, or another run took its place), as the gate's own requests do (GateEnv.Moved), and with the terminal.
//
// The rule fails safe: a state that never comes keeps the request in flight, which only refuses a message and gives it back
// to the developer.

// flightMax bounds the requests counted for one terminal, so that a program that asks over and over costs no memory.
const flightMax = 1 << 16

// flight is what one terminal's requests that went to the agent's own prompt, or wait for the developer, leave behind.
type flight struct {
	// open: the requests not decided yet.
	open int
	// at: when the latest of them came, Unix milliseconds.
	at int64
	// run: the run of the agent it came from, not known when the process could not be told.
	run RunRef
}

var activeGate atomic.Pointer[Gate]

// RequestInFlight tells whether a permission request of the terminal's agent may be on its screen now. False when the gate
// does not run: no request is followed then, and the caller's own checks on the agent's state decide.
func RequestInFlight(blockId string) bool {
	g := activeGate.Load()
	return g != nil && g.RequestInFlight(blockId)
}

// BeginRequest notes a request of the terminal's agent at the hook's first call, before anything is decided.
func (g *Gate) BeginRequest(blockId string) {
	if blockId == "" {
		return
	}
	var run RunRef
	if g.env.RunOf != nil {
		run, _ = g.env.RunOf(blockId)
	}
	at := g.env.Now().UnixMilli()
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		f = &flight{}
		g.flights[blockId] = f
	}
	if f.open < flightMax {
		f.open++
	}
	f.at, f.run = at, run
}

// DecideRequest notes that an allow or a deny went back to the hook: the agent draws no dialog for that request.
func (g *Gate) DecideRequest(blockId string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return
	}
	f.open--
	if f.open <= 0 {
		delete(g.flights, blockId)
	}
}

// RequestInFlight tells whether a request of the terminal's agent may be on its screen: it began and was not decided, and
// the agent has not been seen going on since.
func (g *Gate) RequestInFlight(blockId string) bool {
	g.settleFlight(blockId)
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	return f != nil && f.open > 0
}

// settleFlight ends the terminal's requests when its agent went on after the latest one, ended, or is another run.
func (g *Gate) settleFlight(blockId string) {
	g.lock.Lock()
	f := g.flights[blockId]
	if f == nil {
		g.lock.Unlock()
		return
	}
	at, run := f.at, f.run
	g.lock.Unlock()
	if !g.flightEnded(blockId, at, run) {
		return
	}
	g.lock.Lock()
	defer g.lock.Unlock()
	// A request that came meanwhile is not the one the agent was seen going on after.
	if cur := g.flights[blockId]; cur != nil && cur.at == at {
		delete(g.flights, blockId)
	}
}

func (g *Gate) flightEnded(blockId string, at int64, run RunRef) bool {
	if g.env.Moved != nil && g.env.Moved(blockId, at) {
		return true
	}
	if g.env.RunOf == nil || !run.Known() {
		return false
	}
	now, ok := g.env.RunOf(blockId)
	return ok && !SameRun(run, now)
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
