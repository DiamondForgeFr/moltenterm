// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bytes"
	"io"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The turn of a request that is still in flight, interrupted (#3250). Claude Code runs no hook when the developer presses
// Escape in a dialog, or while the tool they just allowed runs: only the session's transcript says so. agentcancel.go reads it
// for a pane that shows waiting, and that state may be gone by then: the end of a tool that ran beside the dialog says
// working, Enter makes it idle. The pane then went back to idle by its silence, which is no proof, the gate kept the request
// in flight (keepawake/flight.go), and the messages of the conversation waited for ever.
//
// So where the transcript stood when the request opened is kept apart from the state, for as long as the gate says that a
// request may be on the screen, and the transcript is read from there whenever it grew. No key is asked for: the record is the
// proof, whatever refused the request. It ends the turn for the gate, the panel, the companion and the outbox alike, and no
// request of a sub-agent, which has its own ends. With no record, the request stays in flight.

// askedTurn is where an interruption of the turn that asked may be written. since, last: when its first and its latest request
// opened (Unix milliseconds). size: the transcript's when it was last read. doubtful: requests of two sessions are open at
// once, and an interruption of one says nothing of the other.
type askedTurn struct {
	path     string
	offset   int64
	since    int64
	last     int64
	size     int64
	doubtful bool
}

// askedLocked notes where the transcript stood when a request of the main session opened. An older request still in flight
// keeps its own place, which comes before.
func (a *agentStates) askedLocked(rec *agentRecord, req molten.AgentStateRequest, size int64) {
	if rec.agent != molten.AgentIdClaude || !req.Opened || req.WaitFor != "" || req.Subagent != "" || !validTranscript(req.Transcript) {
		return
	}
	// A session's first request may come before its transcript is written.
	size = max(size, 0)
	now := a.now().UnixMilli()
	if rec.asked != nil && rec.endedAt <= rec.asked.last {
		rec.asked.doubtful = rec.asked.doubtful || rec.asked.path != req.Transcript
		rec.asked.last = now
		return
	}
	rec.asked = &askedTurn{path: req.Transcript, offset: size, since: now, last: now, size: size}
}

// settleAsked ends the turns whose transcript says they were interrupted while a request of theirs was in flight.
func (a *agentStates) settleAsked() {
	for blockId, asked := range a.askedTurns() {
		size := transcriptSize(asked.path)
		if size == asked.size || size < asked.offset {
			continue
		}
		next := asked
		next.size = size
		var end, at int64
		for {
			found, upTo, date := claudeInterruptionFrom(asked.path, next.offset, asked.since)
			next.offset = upTo
			if !found {
				break
			}
			end, at = upTo, date
		}
		turnSince := at > 0 && claudeTurnAfter(asked.path, end)
		if a.askedRead(blockId, asked, next, end, at, turnSince) {
			tellAnswerListener(blockId)
		}
	}
}

func (a *agentStates) askedTurns() map[string]askedTurn {
	a.lock.Lock()
	defer a.lock.Unlock()
	rtn := map[string]askedTurn{}
	for blockId, rec := range a.records {
		if rec.asked != nil && !rec.asked.doubtful && rec.running && rec.requests.InFlight {
			rtn[blockId] = *rec.asked
		}
	}
	return rtn
}

// askedRead keeps what was read, and applies the interruption dated at (0: none). It tells whether there was one.
func (a *agentStates) askedRead(blockId string, was askedTurn, next askedTurn, end int64, at int64, turnSince bool) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || rec.asked == nil || *rec.asked != was {
		return false
	}
	*rec.asked = next
	if at == 0 {
		return false
	}
	// What a hook said since, or a turn that began since, is newer than the interruption; a sub-agent's question stands. An idle
	// the pane's silence gave since is the same rest, now proved.
	newer := rec.hookedAt > at || (rec.since > at && rec.state != molten.AgentStateIdle)
	stands := turnSince || newer || (rec.state == molten.AgentStateWaiting && rec.waitDisarmed)
	if !stands {
		a.turnInterruptedLocked(blockId, rec, next.path, end, at)
		return true
	}
	rec.endedAt = max(rec.endedAt, min(at, a.now().UnixMilli()))
	if rec.answerKeyAt <= at {
		rec.answerPending, rec.answerChar = false, false
	}
	return true
}

// lastLineReader keeps where the last whole line of what was read ends.
type lastLineReader struct {
	r    io.Reader
	read int64
	end  int64
}

func (l *lastLineReader) Read(p []byte) (int, error) {
	n, err := l.r.Read(p)
	if i := bytes.LastIndexByte(p[:n], '\n'); i >= 0 {
		l.end = l.read + int64(i) + 1
	}
	l.read += int64(n)
	return n, err
}

// claudeInterruptionFrom is claudeInterruptedAfter for a transcript read again and again as it grows: with no interruption
// found, it gives where the next read starts, after the last whole line.
func claudeInterruptionFrom(path string, offset int64, since int64) (bool, int64, int64) {
	f, size, ok := openTranscript(path, offset)
	if !ok {
		return false, offset, 0
	}
	defer f.Close()
	for offset < size {
		lines := &lastLineReader{r: io.LimitReader(f, cancelReadMax)}
		found, end, at := transcriptInterrupted(lines, since)
		if found {
			return true, offset + end, at
		}
		switch {
		case lines.end > 0:
			offset += lines.end
		case lines.read == cancelReadMax:
			// One record longer than a whole read: it is no interruption, and what is left of it reads as none.
			offset += lines.read
		default:
			return false, offset, 0
		}
		if _, err := f.Seek(offset, io.SeekStart); err != nil {
			return false, offset, 0
		}
	}
	return false, offset, 0
}
