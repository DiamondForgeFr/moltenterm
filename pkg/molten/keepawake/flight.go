// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"slices"
	"sync/atomic"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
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
//   - Claude Code tells the hook nothing of an answer given in the terminal: the hook runs on, and what it prints later is
//     ignored (measured on 2.1.358). The agent's later reports are what ends a request then:
//     1. the end of the very call it asked for (AgentHookSign.ToolCall), reported by the session or the sub-agent that asked:
//     a tool that ran was allowed, whatever way the developer said so (a key, the mouse, another device);
//     2. an answer a person typed in the terminal while the agent waited, confirmed by a hook of the main session, or of a
//     sub-agent that had asked, reporting afterwards (AgentRunInfo.Answered): it ends one request, the oldest. An idle that
//     only a key made (the Enter that answered a dialog) is no such sign, and neither is a hook that reports while a dialog
//     may still be open (a tool of the same turn that ended);
//     3. the main session's hook reporting a done or an error after the request ends the requests of the main session, and
//     the sub-agent that stopped its own: a turn that ended has no dialog. A sub-agent in the background goes on after the
//     main session's turn, and so does its dialog;
//     4. a sub-agent that was killed, or whose lead was interrupted, reports no stop: its files and its lead's transcript say
//     that it is over (GateEnv.SubagentOver, read by the companion), and what it asked before is over with it. Its silence
//     alone says nothing: it is silent while its dialog waits;
//     5. the run ending, another run taking the terminal, and the terminal closing end all.
//     Whatever none of these ends (files that cannot be read) is ended from the terminal by sign 2: with no dialog there, the
//     next message a person sends is the Enter that a hook confirms.
//   - A request may be over without being known to be: refused with the mouse, its asker works on. It stays in flight, but
//     its card does not come back from behind a newer one once its asker was seen at work (flightEntry.doubt), and it keeps
//     the agent's state to waiting (flight.waits) only while nothing better than another tool's end says it is over
//     (flightEntry.left). Every other one does, card or not: the agent waits for the developer.
//   - Sign 1 has no id of the call, only what it runs. A request that ended without it is remembered (flight.spent), so that
//     the end of its call, which comes later, is not read as the end of a newer request for a call that is word for word the
//     same.
//
// The rule fails safe: a sign that never comes keeps the request in flight, which only refuses a message and gives it back
// to the developer. A request shown in a window follows the opposite doubt (Gate.wentOn): it goes.

// flightMax bounds the requests followed for one terminal; more than that are followed as one that ends with the turn.
const flightMax = 64

// dialogCloses is the time given to the agent to read the hook's answer and close the dialog it drew meanwhile.
const dialogCloses = 3 * time.Second

// flightEntry is one request that may be on the agent's screen: its number, and when it came (Unix milliseconds). owner is
// the sub-agent of Claude Code that asked, "" for the main session and any other agent; call, the tool call it asked for,
// "" when it is not known.
type flightEntry struct {
	seq   int64
	at    int64
	owner string
	call  string
	// beside: it is held, or was, beside its dialog (HoldRequest.Beside).
	beside bool
	// doubt: whoever asked it was seen at work since. A tool that ran beside it says as much, so its card stays while it is
	// the only one. left: the agent is not said to wait for it any more.
	doubt bool
	left  bool
}

// flightCall is a tool call and who made it.
type flightCall struct {
	owner string
	call  string
}

// flight is what one terminal's requests that went to the agent's own prompt, or wait for the developer, leave behind.
type flight struct {
	// entries: the requests not decided yet, the oldest first.
	entries []flightEntry
	// spent: the calls of the requests that ended while the end of the call is still to be reported, if it ran.
	spent []flightCall
	// saturated: more requests than flightMax came, so some are not told apart: they end with the turn.
	saturated bool
	// lastAt: when the latest request came.
	lastAt int64
	// run: the run of the agent they came from, not known when the process could not be told.
	run RunRef
	// answered: the run's count of confirmed answers (AgentRunInfo.Answered) that the requests already used; signSeq: the
	// last of the run's signs (AgentRunInfo.HookSigns) read; endedAt: the last end of the main session's turn read.
	answered int
	signSeq  int64
	endedAt  int64
	// closingUntil: until when the dialog of a request decided beside it may still be on the screen (Unix milliseconds).
	closingUntil int64
	// keySpentAt: the answers typed up to then (Unix milliseconds) were for requests that ended.
	keySpentAt int64
}

// take ends the entry at i, which leaves the end of its call to be reported when ran.
func (f *flight) take(i int, ran bool) {
	e := f.entries[i]
	f.entries = append(f.entries[:i:i], f.entries[i+1:]...)
	if !ran || e.call == "" {
		return
	}
	f.spent = append(f.spent, flightCall{e.owner, e.call})
	if len(f.spent) > flightMax {
		f.spent = f.spent[len(f.spent)-flightMax:]
	}
}

// endOwner ends what one session, or sub-agent, asked up to a time (Unix milliseconds): its turn is over. It tells whether
// that was anything.
func (f *flight) endOwner(owner string, until int64) bool {
	had := len(f.entries)
	entries := f.entries[:0:0]
	for _, e := range f.entries {
		if e.owner != owner || e.at > until {
			entries = append(entries, e)
		}
	}
	spent := f.spent[:0:0]
	for _, c := range f.spent {
		if c.owner != owner {
			spent = append(spent, c)
		}
	}
	f.entries, f.spent = entries, spent
	if len(entries) == had {
		return false
	}
	f.keySpentAt = max(f.keySpentAt, until)
	return true
}

// doubtOwner puts in doubt what one session, or sub-agent, asked up to a time: it was seen at work since. newTurn: not by a
// tool's end, which may have run beside the dialog.
func (f *flight) doubtOwner(owner string, until int64, newTurn bool) {
	for i := range f.entries {
		if e := &f.entries[i]; e.owner == owner && e.at <= until {
			e.doubt, e.left = true, e.left || newTurn
		}
	}
}

// endCall reads the reported end of a call: it is the one of a request that already ended, or else ends the oldest request
// that asked for it. asked: it was a request's.
func (f *flight) endCall(c flightCall, at int64) (ended bool, asked bool) {
	for i, s := range f.spent {
		if s == c {
			f.spent = append(f.spent[:i:i], f.spent[i+1:]...)
			return false, true
		}
	}
	for i, e := range f.entries {
		if e.call == c.call && e.owner == c.owner && e.at <= at {
			f.take(i, false)
			return true, true
		}
	}
	return false, false
}

// readSigns ends what the reports that came since the last read end. An answer confirmed by the end of the very call that
// was asked for is that request's, and no other's.
func (f *flight) readSigns(signs []molten.AgentHookSign, answered int) {
	for _, s := range signs {
		if s.Seq <= f.signSeq {
			continue
		}
		f.signSeq = s.Seq
		ended, asked := false, false
		if s.ToolCall != "" {
			ended, asked = f.endCall(flightCall{s.Subagent, s.ToolCall}, s.At)
		}
		if s.Answered && f.answered < answered {
			f.answered++
			if !ended && len(f.entries) > 0 {
				f.take(0, true)
				ended = true
			}
		}
		if ended {
			f.keySpentAt = max(f.keySpentAt, s.At)
		}
		if s.Worked && !asked {
			f.doubtOwner(s.Subagent, s.At, s.ToolCall == "")
		}
		if s.Stopped && s.Subagent != "" {
			f.endOwner(s.Subagent, s.At)
		}
	}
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
	// keyAt: when an answer was last typed in the terminal (AgentRunInfo.AnswerKeyAt).
	keyAt int64
	hooks []molten.AgentHookSign
}

func (s flightSigns) lastSeq() int64 {
	if len(s.hooks) == 0 {
		return 0
	}
	return s.hooks[len(s.hooks)-1].Seq
}

func (g *Gate) signsOf(blockId string) flightSigns {
	if g.env.AgentRun != nil {
		info, ok := g.env.AgentRun(blockId)
		if !ok {
			return flightSigns{}
		}
		run, _ := runRefOf(info, ok)
		return flightSigns{have: true, running: info.Running, run: run, answered: info.Answered, endedAt: info.EndedAt, keyAt: info.AnswerKeyAt, hooks: info.HookSigns}
	}
	signs := flightSigns{have: true, running: true}
	if g.env.RunOf != nil {
		signs.run, _ = g.env.RunOf(blockId)
	}
	return signs
}

// BeginRequest notes a request of the terminal's agent at the hook's first call, before anything is decided, and gives it
// the number DecideRequest takes.
func (g *Gate) BeginRequest(req PermissionRequest) int64 {
	blockId := req.BlockId
	if blockId == "" {
		return 0
	}
	// What the agent did since the earlier requests is theirs, not this one's.
	g.settleFlight(blockId)
	seq := g.beginEntry(req)
	// Before its hook can report: the states tell a new request from the late report of an interrupted one by it (#3250).
	g.tellOpen(blockId)
	return seq
}

func (g *Gate) beginEntry(req PermissionRequest) int64 {
	blockId := req.BlockId
	signs := g.signsOf(blockId)
	entry := flightEntry{at: g.env.Now().UnixMilli()}
	if req.Agent == molten.AgentIdClaude {
		entry.owner, entry.call = req.AgentId, req.ToolCall
	}
	g.lock.Lock()
	defer g.lock.Unlock()
	g.flightSeq++
	entry.seq = g.flightSeq
	f := g.flights[blockId]
	if f == nil {
		f = &flight{answered: signs.answered, signSeq: signs.lastSeq(), endedAt: signs.endedAt}
		g.flights[blockId] = f
	}
	f.lastAt, f.run = entry.at, signs.run
	if len(f.entries) >= flightMax {
		f.saturated = true
		return entry.seq
	}
	f.entries = append(f.entries, entry)
	return entry.seq
}

// DecideRequest notes that an allow or a deny went back to the hook for the request numbered seq: the agent draws no
// dialog for that request, and for no other.
func (g *Gate) DecideRequest(blockId string, seq int64, decision string) {
	if seq == 0 {
		return
	}
	g.decideAway(blockId, seq, decision)
	g.tellOpen(blockId)
}

func (g *Gate) decideAway(blockId string, seq int64, decision string) {
	g.lock.Lock()
	defer g.lock.Unlock()
	if f := g.flights[blockId]; f != nil {
		f.decide(seq, decision)
		g.dropEmptyFlightLocked(blockId, f)
	}
}

func (f *flight) decide(seq int64, decision string) bool {
	for i, e := range f.entries {
		if e.seq == seq {
			f.take(i, decision == PermissionAllow)
			return true
		}
	}
	return false
}

// decideBeside is DecideRequest for a request whose dialog is on the screen, which closes a moment later. It tells whether
// the agent waits for no other request of the terminal: it goes on.
func (g *Gate) decideBeside(blockId string, seq int64, decision string) bool {
	keyAt := g.signsOf(blockId).keyAt
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil || !f.decide(seq, decision) {
		return false
	}
	f.closingUntil = g.env.Now().Add(dialogCloses).UnixMilli()
	other := slices.ContainsFunc(f.entries, func(e flightEntry) bool { return !e.beside && !e.left })
	return f.waits(keyAt) == 0 && !other && !f.saturated
}

// leaveOut notes that the agent is not said to wait for the request numbered seq any more.
func (g *Gate) leaveOut(blockId string, seq int64) {
	g.editEntry(blockId, seq, func(e *flightEntry) { e.left = true })
}

func (g *Gate) editEntry(blockId string, seq int64, edit func(e *flightEntry)) {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return
	}
	for i := range f.entries {
		if f.entries[i].seq == seq {
			edit(&f.entries[i])
		}
	}
}

// waits is when the oldest request held beside its dialog that still waits for the developer came, 0 when none does. One key
// answers one dialog: typed for the only request there is, that one is taken for answered; typed while there are two, one of
// them still waits, whichever it is.
func (f *flight) waits(keyAt int64) int64 {
	n, oldest, latest := 0, int64(0), int64(0)
	for _, e := range f.entries {
		if !e.beside || e.left {
			continue
		}
		if n++; n == 1 {
			oldest = e.at
		}
		latest = e.at
	}
	if n == 1 && keyAt >= latest && keyAt > f.keySpentAt {
		return 0
	}
	return oldest
}

// asking are the sub-agents that wait for the developer's answer, the oldest request first (#3211): those of the requests the
// agent is still said to wait for, whether a card shows them or only the terminal does. As for waits, a key typed for the
// only request there is answered it, and typed while there are several it leaves who still waits unknown: they all do.
func (f *flight) asking(keyAt int64) []string {
	var ids []string
	n, latest := 0, int64(0)
	for _, e := range f.entries {
		if e.left {
			continue
		}
		n, latest = n+1, e.at
		if e.owner != "" && !slices.Contains(ids, e.owner) {
			ids = append(ids, e.owner)
		}
	}
	if n == 1 && keyAt >= latest && keyAt > f.keySpentAt {
		return nil
	}
	return ids
}

// openOf is what the terminal's agent is told of its requests (GateEnv.Open).
func (g *Gate) openOf(blockId string, keyAt int64) attention.OpenRequests {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return attention.OpenRequests{}
	}
	open := attention.OpenRequests{InFlight: len(f.entries) > 0 || f.saturated, Since: f.waits(keyAt), Asking: f.asking(keyAt)}
	for _, e := range f.entries {
		open.Subagents = open.Subagents || e.owner != ""
		if e.owner != "" {
			continue
		}
		if open.First == 0 {
			open.First = e.at
		}
		open.Last = e.at
	}
	for _, e := range g.pending {
		open.Card = open.Card || e.view.BlockId == blockId
	}
	return open
}

// tellOpen tells the agent states which requests of the terminal may still be open there. One at a time, so that what is told
// last is what holds.
func (g *Gate) tellOpen(blockId string) {
	g.tellOpenOver(blockId, false)
}

func (g *Gate) tellOpenOver(blockId string, over bool) {
	if g.env.Open == nil {
		return
	}
	g.openLock.Lock()
	defer g.openLock.Unlock()
	open := g.openOf(blockId, g.signsOf(blockId).keyAt)
	open.Over = over && !open.InFlight
	g.env.Open(blockId, open)
}

func (g *Gate) dropEmptyFlightLocked(blockId string, f *flight) {
	if !g.mayShowLocked(f) && len(f.spent) == 0 {
		delete(g.flights, blockId)
	}
}

// mayShowLocked tells whether a dialog of the flight may be on the agent's screen.
func (g *Gate) mayShowLocked(f *flight) bool {
	return len(f.entries) > 0 || f.saturated || g.env.Now().UnixMilli() < f.closingUntil
}

// entryOf is a request in flight, false when nothing of it is any more. known is false when the terminal had more requests
// than are told apart.
func (g *Gate) entryOf(blockId string, seq int64) (entry flightEntry, inFlight bool, known bool) {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return flightEntry{}, false, true
	}
	for _, e := range f.entries {
		if e.seq == seq {
			return e, true, true
		}
	}
	return flightEntry{}, false, !f.saturated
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
	if !g.followed(blockId) {
		return
	}
	over := g.settleSigns(blockId, g.signsOf(blockId), g.subagentsOver(blockId))
	g.tellOpenOver(blockId, over)
}

// subagentsOver is when the sub-agents that asked something in the terminal surely ended, by id.
func (g *Gate) subagentsOver(blockId string) map[string]int64 {
	if g.env.SubagentOver == nil {
		return nil
	}
	over := map[string]int64{}
	for _, id := range g.askingSubagents(blockId) {
		if at := g.env.SubagentOver(blockId, id); at > 0 {
			over[id] = at
		}
	}
	return over
}

func (g *Gate) askingSubagents(blockId string) []string {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return nil
	}
	var ids []string
	for _, e := range f.entries {
		if e.owner != "" && !slices.Contains(ids, e.owner) {
			ids = append(ids, e.owner)
		}
	}
	return ids
}

// settleSigns tells whether it ended a request because its sub-agent is over.
func (g *Gate) settleSigns(blockId string, signs flightSigns, subagentsOver map[string]int64) bool {
	g.lock.Lock()
	defer g.lock.Unlock()
	f := g.flights[blockId]
	if f == nil {
		return false
	}
	if signs.have && (!signs.running || (f.run.Known() && signs.run.Known() && !SameRun(f.run, signs.run))) {
		delete(g.flights, blockId)
		return false
	}
	if !signs.have && g.env.AgentRun != nil {
		delete(g.flights, blockId)
		return false
	}
	if signs.answered < f.answered {
		// Another record of the agent counts from zero again.
		f.answered = signs.answered
	}
	f.readSigns(signs.hooks, signs.answered)
	if signs.endedAt > f.endedAt {
		f.endedAt = signs.endedAt
		f.endOwner("", signs.endedAt-1)
		if signs.endedAt > f.lastAt {
			f.saturated = false
		}
	}
	if pairs := signs.answered - f.answered; pairs > 0 {
		f.answered = signs.answered
		for ; pairs > 0 && len(f.entries) > 0; pairs-- {
			f.take(0, true)
		}
	}
	ended := false
	for id, at := range subagentsOver {
		ended = f.endOwner(id, at) || ended
	}
	g.dropEmptyFlightLocked(blockId, f)
	return ended
}

func (g *Gate) followed(blockId string) bool {
	g.lock.Lock()
	defer g.lock.Unlock()
	return g.flights[blockId] != nil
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
