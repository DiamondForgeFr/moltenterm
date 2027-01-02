// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bytes"
	"io"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The turn of a request that is still in flight, interrupted (#3250). Claude Code runs no hook when the developer presses
// Escape in a dialog, or while the tool they just allowed runs: only the session's transcript says so. agentcancel.go reads it
// for a pane that shows waiting, and that state may be gone by then: the end of a tool that ran beside the dialog says
// working, Enter makes it idle. The pane then went back to idle by its silence, which is no proof, the gate kept the request
// in flight (keepawake/flight.go), and the messages of the conversation waited for ever.
//
// So the transcript is read apart from the state, whenever it grew, for as long as the gate says that a request of the main
// session may be on the screen, and for cancelReadWindow after an interrupt key. The record is the proof, whatever refused the
// request. It ends the turn for the gate, the panel, the companion and the outbox alike, and no request of a sub-agent, which
// has its own ends. With no record, the request stays in flight.
//
// The hooks of the interrupted turn are processes of their own, and the developer's run beside them: one may report after the
// interruption was written, or after it was read (the real trial of #3250 had one 23 ms late). So the order of the reports
// says nothing. What the gate began to follow, or a hook that is not the end of a tool, is a newer turn; the end of a tool and
// the wait of a request that began before the interruption are the old turn's, however late.

// askedTurn is the transcript followed for an interruption dated since (Unix milliseconds) at the earliest. offset: where the
// next read starts, -1 before the first. size: the transcript's when it was last read. until: read until then, request or not.
// named: a request's own hook named path. doubtful: requests of two sessions are open at once, and an interruption of one says
// nothing of the other.
type askedTurn struct {
	path     string
	offset   int64
	since    int64
	size     int64
	until    int64
	named    bool
	doubtful bool
}

func (a *agentStates) followTurnLocked(rec *agentRecord, since int64) *askedTurn {
	if rec.asked == nil {
		rec.asked = &askedTurn{path: rec.mainTranscript, offset: -1, size: -1, since: since}
	}
	return rec.asked
}

// nameTranscriptLocked keeps the transcript the main session's reports name. What is followed already goes to it, unless a
// request's own hook named another.
func nameTranscriptLocked(rec *agentRecord, path string) {
	rec.mainTranscript = path
	if rec.asked != nil && !rec.asked.named && rec.asked.path != path {
		rec.asked.path, rec.asked.offset, rec.asked.size = path, -1, -1
	}
}

// followInterruptLocked: an interrupt key was typed, so an interruption may be written from now on.
func (a *agentStates) followInterruptLocked(blockId string, now time.Time, data []byte) {
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.agent != molten.AgentIdClaude || !isInterruptKey(data) {
		return
	}
	a.followTurnLocked(rec, now.UnixMilli()).until = now.Add(cancelReadWindow).UnixMilli()
}

// followRequestsLocked follows the turn whose requests the gate says are in flight, and lets it go with the last of them.
func (a *agentStates) followRequestsLocked(rec *agentRecord, requests OpenRequests) {
	if requests.First > 0 {
		a.followTurnLocked(rec, requests.First)
		return
	}
	if rec.asked != nil && rec.asked.until < a.now().UnixMilli() {
		rec.asked = nil
	}
}

// askedLocked reads the transcript the hook of a main session's request names, surer than the one an earlier report named.
func (a *agentStates) askedLocked(rec *agentRecord, req molten.AgentStateRequest) {
	if rec.asked == nil || !req.Opened || req.WaitFor != "" || req.Subagent != "" || !validTranscript(req.Transcript) {
		return
	}
	if rec.asked.path == req.Transcript {
		rec.asked.named = true
		return
	}
	if rec.asked.named && rec.requests.First < rec.requests.Last {
		rec.asked.doubtful = true
		return
	}
	rec.asked.path, rec.asked.offset, rec.asked.size, rec.asked.named = req.Transcript, -1, -1, true
}

// endOfToolOnly: the report says that a call ended, and nothing of what the agent does next.
func endOfToolOnly(req molten.AgentStateRequest) bool {
	return req.State == molten.AgentStateWorking && req.ToolCall != "" && req.Subagent == ""
}

// namelessWork: the report of a hook the developer set by hand (`molten agent state working`, agentdocs/agent-states.md), the
// same for a prompt and for the end of a tool. It proves no turn newer than the last Enter typed in the terminal.
func namelessWork(req molten.AgentStateRequest) bool {
	return req.State == molten.AgentStateWorking && req.Agent == molten.AgentIdClaude && !req.Start && req.Subagent == "" && req.WaitFor == "" &&
		req.ToolCall == "" && req.BackgroundTask == "" && req.Transcript == "" && req.SessionId == "" && req.TurnId == ""
}

// deadRequestLocked tells whether a wait is that of a request the developer already interrupted, whose hook reports late: the
// gate follows every request from before its hook can report, and knows none that began since.
func deadRequestLocked(rec *agentRecord, req molten.AgentStateRequest) bool {
	return req.State == molten.AgentStateWaiting && req.Opened && req.WaitFor == "" && req.Subagent == "" && rec.gated &&
		rec.state == molten.AgentStateIdle && rec.interruptedAt > 0 && rec.cancelledPath == req.Transcript && rec.requests.Last < rec.interruptedAt
}

// settleAsked ends the turns whose transcript says they were interrupted.
func (a *agentStates) settleAsked() {
	for blockId, f := range a.followedTurns() {
		asked := f.askedTurn
		size := transcriptSize(asked.path)
		if size >= 0 && size < max(asked.size, f.from) {
			a.transcriptCut(blockId, asked.path)
			continue
		}
		if size < 0 || size == asked.size {
			continue
		}
		next := asked
		next.size = size
		if next.offset < 0 {
			next.offset = max(size-cancelReadMax, 0)
		}
		next.offset = max(next.offset, f.from)
		var end, date int64
		for {
			found, upTo, dated := claudeInterruptionFrom(asked.path, next.offset, max(asked.since, f.after))
			next.offset = upTo
			if !found {
				break
			}
			end, date = upTo, dated
		}
		turnSince := date > 0 && claudeTurnAfter(asked.path, end)
		if a.askedRead(blockId, asked, next, end, date, turnSince) {
			tellAnswerListener(blockId)
		}
	}
}

// followedTurn is a turn to read, and where and since when its transcript counts (readFromLocked).
type followedTurn struct {
	askedTurn
	from  int64
	after int64
}

func (a *agentStates) followedTurns() map[string]followedTurn {
	a.lock.Lock()
	defer a.lock.Unlock()
	now := a.now().UnixMilli()
	rtn := map[string]followedTurn{}
	for blockId, rec := range a.records {
		if rec.asked == nil || rec.asked.doubtful || rec.asked.path == "" || !rec.running {
			continue
		}
		if rec.requests.First > 0 || now <= rec.asked.until {
			from, after := readFromLocked(rec, rec.asked.path)
			rtn[blockId] = followedTurn{askedTurn: *rec.asked, from: from, after: after}
		}
	}
	return rtn
}

// askedRead keeps what was read, and applies the interruption dated date (0: none). It tells whether one ended anything.
func (a *agentStates) askedRead(blockId string, was askedTurn, next askedTurn, end int64, date int64, turnSince bool) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil || rec.asked == nil || *rec.asked != was {
		return false
	}
	*rec.asked = next
	if date == 0 {
		return false
	}
	at, known := a.interruptionReadLocked(rec, next.path, end, date)
	if !known {
		return false
	}
	rec.asked.until = 0
	if rec.requests.Last < at {
		rec.asked = nil
	}
	// A turn that only its output told (#2871) began after the interruption too. A sub-agent's question stands.
	drawn := rec.state == molten.AgentStateWorking && rec.fromActivity && rec.since > at
	newer := turnSince || drawn || rec.turnHookAt > at || rec.requests.Last >= at
	if !newer && (rec.state != molten.AgentStateWaiting || !rec.waitDisarmed) {
		a.turnInterruptedLocked(blockId, rec, next.path, end, at)
		return true
	}
	rec.endedAt = max(rec.endedAt, at)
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
