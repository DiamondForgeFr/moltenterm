// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// Which requests an interruption read in the transcript comes after (#3250). A message is typed once no request is in flight,
// so an interruption must never end a request that began after it. Its place in the file says so first: what was in the
// transcript when a request began is older than it, whatever its date. Its date says so next, since Claude Code may write the
// record a moment late. A date ahead of wavesrv's clock says nothing, so what waits goes on waiting. And a record is read once.

const maxRequestMarks = 128

// requestMark is where the main session's transcript ended when a request of it began. size: -1 when it is not known.
type requestMark struct {
	at   int64
	path string
	size int64
}

// readInterruption is the last interruption read in a transcript: where it ends (0 once the file was replaced or cut), and
// its own date.
type readInterruption struct {
	path string
	end  int64
	date int64
}

func (a *agentStates) mainTranscriptOf(blockId string) string {
	a.lock.Lock()
	defer a.lock.Unlock()
	if rec := a.records[blockId]; rec != nil {
		return rec.mainTranscript
	}
	return ""
}

// markRequestsLocked keeps the mark of a request that began, and forgets those older than every request in flight.
func markRequestsLocked(rec *agentRecord, requests OpenRequests, path string, size int64) {
	rec.marks = slices.DeleteFunc(rec.marks, func(m requestMark) bool { return requests.First == 0 || m.at < requests.First })
	n := len(rec.marks)
	if requests.Last == 0 || (n > 0 && rec.marks[n-1].at >= requests.Last) {
		return
	}
	rec.marks = append(rec.marks, requestMark{at: requests.Last, path: path, size: size})
	if len(rec.marks) > maxRequestMarks {
		// The date of the forgotten one goes to the next: more is kept waiting, never less.
		rec.marks[1].at = rec.marks[0].at
		rec.marks = slices.Delete(rec.marks, 0, 1)
	}
}

// interruptionReadLocked notes that the interruption was read, never to be read again, and gives when it ended the turn: what
// began at that time or later is newer. known is false when nothing tells it from what waits now.
func (a *agentStates) interruptionReadLocked(rec *agentRecord, path string, end int64, date int64) (at int64, known bool) {
	rec.interruption = readInterruption{path: path, end: end, date: date}
	now := a.now().UnixMilli()
	if date > now && (rec.requests.First > 0 || rec.state == molten.AgentStateWaiting) {
		return 0, false
	}
	at = min(date, now)
	for _, m := range rec.marks {
		if m.path == path && m.size >= end {
			at = min(at, m.at)
		}
	}
	return at, true
}

// spendAnswerLocked forgets the key typed for a request that the interruption at ended, in a pane that a newer turn holds. The
// gate takes each answer a hook confirms for its oldest request (keepawake/flight.go), so the next hook would end the newer
// turn's with it. Only a key typed since the newest request began may answer that one.
func spendAnswerLocked(rec *agentRecord, at int64) {
	if rec.requests.Last >= at && rec.answerKeyAt > rec.requests.Last {
		return
	}
	rec.answerPending, rec.answerChar = false, false
}

// readFromLocked is where a read of the transcript may start, and the earliest date that counts: past the last interruption
// read, or after its date in a file that no longer holds it.
func readFromLocked(rec *agentRecord, path string) (from int64, since int64) {
	r := rec.interruption
	switch {
	case r.path == "" || r.path != path:
		return 0, 0
	case r.end == 0:
		return 0, r.date + 1
	}
	return r.end, 0
}

// transcriptCut: the transcript is shorter than what was read of it, so no place in it is known any more.
func (a *agentStates) transcriptCut(blockId string, path string) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[blockId]
	if rec == nil {
		return
	}
	if rec.interruption.path == path {
		rec.interruption.end = 0
	}
	for i := range rec.marks {
		if rec.marks[i].path == path {
			rec.marks[i].size = -1
		}
	}
	if rec.asked != nil && rec.asked.path == path {
		rec.asked.offset, rec.asked.size = -1, -1
	}
}
