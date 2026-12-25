// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bytes"
	"encoding/json"
	"io"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Codex's turns, read from its rollout (#3104). Until the developer trusts its hooks in /hooks, a Codex pane reports
// nothing of its turns: its waiting state comes from the terminal's own signal, its working state from the pane's output
// (agentactivity.go). The real trial (codex-cli 0.167.0) showed both wrong: "Waiting for you" after a permission refused
// with Escape, which runs no hook and sends no signal, until the next message; "Idle" for the first seconds of a turn,
// before its output was long enough to count. Codex writes as they happen, in the rollout, the records of its turns:
// event_msg task_started (turn_id) as a turn begins, task_complete or turn_aborted (turn_id) as it ends, an Escape at a
// permission included.
//
// Those records are the sign for a pane whose hooks do not report; a pane whose hooks report keeps their word, and the
// rollout is not read for it. The rollout is the pane's own only by proof: the files the run's process holds open
// (companion/processlink.go names it, for this process and its start), never a guess from the folder, so two Codex in one
// folder never read each other's file. A new process, or a record that is not Codex's, drops it.
//
//   - Working starts on a turn that has no end, when the pane was at rest before the turn began: a rest dated after its
//     start (an old turn of a resumed session, a done Codex's notify sent before the end was written) stands. It ends on
//     that turn's end, and on nothing else: quiet output and an interrupt key do not end it.
//   - A wait ends on the end of its own turn (the turn open when the wait began), dated at or after the wait: the dialog
//     cannot stay open once its turn is over. A turn that runs is no proof that nothing waits: a turn's records never take
//     a pane from waiting to working, and nothing in the rollout says a dialog is open.
//   - A working state the output guessed ends on the end of a turn dated at or after the guess.
//
// The rollout is read once a settle tick, off the states' lock: opened without blocking, a regular file only, at most
// rolloutReadMax past where the previous read ended, records longer than rolloutLineMax skipped. What a read could not
// see (the file shrank, or grew past the bound) is forgotten, and a working state it started is left to the output.

const (
	rolloutReadMax   = 4 * 1024 * 1024
	rolloutLineMax   = 64 * 1024
	rolloutTurnsKept = 8
	rolloutTurnIdMax = 200
)

var (
	rolloutEventMarker = []byte(`"event_msg"`)
	rolloutTaskMarker  = []byte(`"task_`)
	rolloutTurnMarker  = []byte(`"turn_`)
)

// rolloutTurn is one turn the rollout told of: its id and the dates (Unix milliseconds) of its start and its end, 0 while
// not read.
type rolloutTurn struct {
	id         string
	start, end int64
}

// rolloutFollow is the rollout of one run, read up to offset, and the latest turns it told of, oldest first.
type rolloutFollow struct {
	path     string
	pid      int32
	pidStart int64
	offset   int64
	turns    []rolloutTurn
}

func (f *rolloutFollow) turn(id string) *rolloutTurn {
	for i := len(f.turns) - 1; i >= 0; i-- {
		if f.turns[i].id == id {
			return &f.turns[i]
		}
	}
	return nil
}

func (f *rolloutFollow) latest() *rolloutTurn {
	if len(f.turns) == 0 {
		return nil
	}
	return &f.turns[len(f.turns)-1]
}

// turnAt is the turn open at a moment: the latest one whose start was read and came at or before it.
func (f *rolloutFollow) turnAt(at int64) *rolloutTurn {
	for i := len(f.turns) - 1; i >= 0; i-- {
		if t := &f.turns[i]; t.start != 0 && t.start <= at {
			return t
		}
	}
	return nil
}

func (f *rolloutFollow) note(ev rolloutEvent) {
	t := f.turn(ev.id)
	if t == nil {
		f.turns = append(f.turns, rolloutTurn{id: ev.id})
		if len(f.turns) > rolloutTurnsKept {
			f.turns = f.turns[len(f.turns)-rolloutTurnsKept:]
		}
		t = f.latest()
	}
	switch {
	case ev.end && t.end == 0:
		t.end = ev.at
	case !ev.end && t.start == 0:
		t.start = ev.at
	}
}

// rolloutEvent is a turn's start or end, as a record of the rollout gives it.
type rolloutEvent struct {
	id  string
	at  int64
	end bool
}

// rolloutChunk is what a read gave: the turns' records, where the next read starts, and reset when what the read could
// not see may hold some (the file shrank, or grew past the bound).
type rolloutChunk struct {
	ok     bool
	reset  bool
	next   int64
	events []rolloutEvent
}

// readRollout reads the complete records of a rollout from offset on.
func readRollout(path string, offset int64) rolloutChunk {
	if !validTranscript(path) || offset < 0 {
		return rolloutChunk{}
	}
	f, err := openNoBlock(path)
	if err != nil {
		return rolloutChunk{}
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return rolloutChunk{}
	}
	c := rolloutChunk{ok: true}
	size := fi.Size()
	if size < offset {
		offset, c.reset = 0, true
	}
	start := offset
	if size-start > rolloutReadMax {
		start, c.reset = size-rolloutReadMax, true
	}
	if start == size {
		c.next = start
		return c
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return rolloutChunk{}
	}
	data, err := io.ReadAll(io.LimitReader(f, size-start))
	if err != nil {
		return rolloutChunk{}
	}
	if start != offset {
		// A read that starts past where the previous one ended starts in the middle of a record.
		cut := bytes.IndexByte(data, '\n')
		if cut < 0 {
			c.next = size
			return c
		}
		data, start = data[cut+1:], start+int64(cut+1)
	}
	end := bytes.LastIndexByte(data, '\n') + 1
	if end == 0 {
		// A record being written; one longer than the whole read is skipped.
		c.next = start
		if int64(len(data)) >= rolloutReadMax {
			c.next = size
		}
		return c
	}
	for rest := data[:end]; len(rest) > 0; {
		cut := bytes.IndexByte(rest, '\n')
		line := rest[:cut]
		rest = rest[cut+1:]
		if ev, ok := rolloutTurnEvent(line); ok {
			c.events = append(c.events, ev)
		}
	}
	c.next = start + int64(end)
	return c
}

// rolloutTurnEvent reads a turn's start or end from a record: {"timestamp", "type": "event_msg", "payload": {"type":
// "task_started" | "turn_started" | "task_complete" | "turn_complete" | "turn_aborted", "turn_id"}}. A record without its
// turn's id or its date tells nothing.
func rolloutTurnEvent(line []byte) (rolloutEvent, bool) {
	if len(line) > rolloutLineMax || !bytes.Contains(line, rolloutEventMarker) || !(bytes.Contains(line, rolloutTaskMarker) || bytes.Contains(line, rolloutTurnMarker)) {
		return rolloutEvent{}, false
	}
	var rec struct {
		Timestamp string `json:"timestamp"`
		Type      string `json:"type"`
		Payload   struct {
			Type   string `json:"type"`
			TurnId string `json:"turn_id"`
		} `json:"payload"`
	}
	if json.Unmarshal(line, &rec) != nil || rec.Type != "event_msg" {
		return rolloutEvent{}, false
	}
	var end bool
	switch rec.Payload.Type {
	case "task_started", "turn_started":
	case "task_complete", "turn_complete", "turn_aborted":
		end = true
	default:
		return rolloutEvent{}, false
	}
	id := strings.TrimSpace(rec.Payload.TurnId)
	if id == "" || len(id) > rolloutTurnIdMax {
		return rolloutEvent{}, false
	}
	at, err := time.Parse(time.RFC3339Nano, rec.Timestamp)
	if err != nil || at.UnixMilli() <= 0 {
		return rolloutEvent{}, false
	}
	return rolloutEvent{id: id, at: at.UnixMilli(), end: end}, true
}

// setRollout: the run's process holds this rollout open, the proof that it is the pane's own.
func (a *agentStates) setRollout(blockId string, agent string, pid int32, pidStart int64, path string) {
	if agent != molten.AgentIdCodex || pid <= 0 || !validTranscript(path) {
		return
	}
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.agent != agent || rec.pid != pid || rec.pidStart != pidStart {
		return
	}
	if f := rec.rollout; f != nil && f.path == path && f.pid == pid && f.pidStart == pidStart {
		return
	}
	a.dropRolloutLocked(rec)
	rec.rollout = &rolloutFollow{path: path, pid: pid, pidStart: pidStart}
}

// dropRolloutLocked forgets what a rollout said; a working state one of its turns started is left to the output.
func (a *agentStates) dropRolloutLocked(rec *agentRecord) {
	rec.rollout = nil
	leaveRolloutWorkLocked(rec)
}

func leaveRolloutWorkLocked(rec *agentRecord) {
	if rec.fromRollout && rec.state == molten.AgentStateWorking {
		rec.fromActivity = true
	}
	rec.fromRollout, rec.rolloutTurn = false, ""
}

type rolloutRead struct {
	blockId string
	follow  *rolloutFollow
	path    string
	offset  int64
}

// settleRollouts reads the rollouts of the Codex panes whose hooks do not report, and applies their turns.
func (a *agentStates) settleRollouts() {
	for _, r := range a.rolloutReads() {
		a.applyRollout(r, readRollout(r.path, r.offset))
	}
}

func (a *agentStates) rolloutReads() []rolloutRead {
	a.lock.Lock()
	defer a.lock.Unlock()
	var rtn []rolloutRead
	for blockId, rec := range a.records {
		f := rec.rollout
		if f == nil {
			continue
		}
		if !rec.running || rec.agent != molten.AgentIdCodex || rec.pid != f.pid || rec.pidStart != f.pidStart {
			a.dropRolloutLocked(rec)
			continue
		}
		if a.rolloutHookedLocked(blockId, rec) {
			continue
		}
		rtn = append(rtn, rolloutRead{blockId: blockId, follow: f, path: f.path, offset: f.offset})
	}
	return rtn
}

// rolloutHookedLocked: the pane's hooks report this agent's states, and keep the last word.
func (a *agentStates) rolloutHookedLocked(blockId string, rec *agentRecord) bool {
	p := a.panes[blockId]
	return p != nil && p.hookedAgent == rec.agent
}

// applyRollout applies a read, unless the rollout it was read from is no longer the pane's or another read moved it.
func (a *agentStates) applyRollout(r rolloutRead, c rolloutChunk) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[r.blockId]
	if rec == nil || rec.rollout != r.follow || r.follow.offset != r.offset || !c.ok {
		return
	}
	f := r.follow
	f.offset = c.next
	if c.reset {
		f.turns = nil
		leaveRolloutWorkLocked(rec)
	}
	for _, ev := range c.events {
		f.note(ev)
	}
	if a.rolloutHookedLocked(r.blockId, rec) {
		return
	}
	a.rolloutStateLocked(r.blockId, rec, f)
}

// rolloutStateLocked sets the state the rollout's turns give, by the rules at the top of this file.
func (a *agentStates) rolloutStateLocked(blockId string, rec *agentRecord, f *rolloutFollow) {
	switch rec.state {
	case molten.AgentStateWorking:
		ended := false
		switch {
		case rec.fromRollout:
			t := f.turn(rec.rolloutTurn)
			ended = t != nil && t.end != 0
		case rec.fromActivity:
			t := f.latest()
			ended = t != nil && t.end != 0 && t.end >= rec.since
		}
		if ended {
			a.rolloutRestLocked(blockId, rec)
		}
	case molten.AgentStateWaiting:
		if t := f.turnAt(rec.since); t != nil && t.end != 0 && t.end >= rec.since {
			a.rolloutRestLocked(blockId, rec)
		}
	}
	if rec.state != molten.AgentStateIdle && rec.state != molten.AgentStateDone {
		return
	}
	// A rest newer than the turn's start knows more than the start does: Codex's notify said done before the end record
	// was written, Enter answered a dialog, or the turn is an old one of a resumed session (the run's first state is
	// never older than the run).
	t := f.latest()
	if t == nil || t.start == 0 || t.end != 0 || t.start < rec.since {
		return
	}
	a.setStateLocked(blockId, rec, molten.AgentStateWorking, "")
	rec.fromRollout, rec.rolloutTurn = true, t.id
	if p := a.panes[blockId]; p != nil {
		p.chunks = 0
	}
}

// rolloutRestLocked: the turn the state stood for is over. The dialog of a wait closed with it, so the key typed in it
// answers nothing more; the rest is the rollout's, not a hook's.
func (a *agentStates) rolloutRestLocked(blockId string, rec *agentRecord) {
	a.forgetSubagentsLocked(blockId, rec)
	a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
	rec.answerPending, rec.answerChar, rec.waitText = false, false, false
	if p := a.panes[blockId]; p != nil {
		p.chunks = 0
	}
}

// SetAgentRollout tells the states the rollout a block's Codex run holds open (companion/processlink.go): the proof that
// its turns are this pane's.
func SetAgentRollout(blockId string, agent string, pid int32, pidStart int64, path string) {
	defaultAgentStates.setRollout(blockId, agent, pid, pidStart, path)
}
