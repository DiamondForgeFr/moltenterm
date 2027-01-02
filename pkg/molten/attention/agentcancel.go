// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// A cancelled request (#3101). Claude Code asks a permission (`molten agent permission`, then its Notification hook
// seconds later: waiting), and the developer presses Escape, or picks "No": Claude Code is back at its prompt
// ("Interrupted · What should Claude do instead?") and runs no hook at all, no Stop, no PostToolUse. Its waiting state
// stood until a next whole turn, and every message to the pane was refused meanwhile.
//
// A key alone proves nothing: Escape may only leave a text field of the dialog, or one level of it, and a digit may be
// a word of that field. What proves the end is the record Claude Code writes in the session's transcript when the user
// interrupts the turn ("[Request interrupted by user for tool use]"), written after the dialog and dated after the
// wait's start. Where the transcript stood when the wait started bounds where it may be; when the first report of the
// wait named no transcript, the record's date is the bound, over the end of the file. While a question is open its call
// is not in the transcript yet, and book-keeping records are written at any time: neither an open call nor the file's
// growth or date says anything, so only that record counts.
//
// Every report of a wait says whose it is (agenthook.WaitOf): the main session's names its transcript, a sub-agent's
// question names the sub-agent. A sub-agent's question, or a report naming another transcript, may be a second dialog
// the interruption does not close: the wait is then never ended this way. A wait whose reports name no transcript at all
// (a user's own hook, a terminal signal) stands as before.
//
// The transcript is read only after the developer typed in the waiting pane, for cancelReadWindow, once a settle tick,
// without the states' lock; a key typed before the transcript is named is kept and counts from then. Claude Code's
// Notification for the request comes seconds after it, maybe after the cancellation: a main session's wait reported
// after a cancellation is that late one, unless the transcript holds a turn written since the interruption.
//
// This file reads for a pane that shows waiting; a request still in flight whose pane shows something else is read for in
// agentaskedturn.go (#3250).
//
// Codex and Kimi keep their own ways (Kimi's Interrupt and PermissionResult hooks report; Codex's rollout is another
// format): this reads Claude Code's transcripts only.

const (
	// cancelReadWindow: how long after a key typed in a waiting pane its transcript is read for the interruption.
	// Claude Code writes it as it shows "Interrupted"; the window only bounds the reads of a wait that goes on.
	cancelReadWindow = 30 * time.Second
	// cancelReadMax bounds what is read past the wait's start; cancelLineMax, a record that can be the interruption
	// (longer lines are tool outputs, skipped).
	cancelReadMax = 4 * 1024 * 1024
	cancelLineMax = 64 * 1024
	// lateWaitWindow: how long after a cancellation a Notification (or the terminal's signal) may be the request's
	// late one. Claude Code sends it some seconds after the dialog opened; a request cancelled at once is read within
	// a second or two.
	lateWaitWindow = 15 * time.Second
)

var (
	claudeInterruptText   = regexp.MustCompile(`^\[Request interrupted by user[^\]]*\]$`)
	claudeInterruptMarker = []byte("[Request interrupted by user")
)

// isCancelKey: a key typed alone that may cancel a dialog (Escape, Ctrl-C, the digit of "No").
func isCancelKey(data []byte) bool {
	return isInterruptKey(data) || (len(data) == 1 && data[0] >= '0' && data[0] <= '9')
}

// armCancelReadLocked: the developer typed in a pane whose agent waits for an answer; its transcript is read for the
// request's cancellation from now for cancelReadWindow, or from when a report names it. A key that may cancel a dialog
// is noted whatever the state: the dialog may be open before any report of its wait came.
func (a *agentStates) armCancelReadLocked(blockId string, now time.Time, data []byte) {
	rec := a.records[blockId]
	if rec == nil || !rec.running {
		return
	}
	if isCancelKey(data) {
		rec.cancelKeyAt = now.UnixMilli()
	}
	if rec.state != molten.AgentStateWaiting || rec.waitDisarmed {
		return
	}
	if rec.waitTranscript == "" {
		rec.waitTyped = now.UnixMilli()
		return
	}
	rec.cancelUntil = now.Add(cancelReadWindow).UnixMilli()
}

func disarmCancelLocked(rec *agentRecord) {
	rec.waitDisarmed, rec.cancelUntil, rec.waitTyped = true, 0, 0
}

// waitEntry is what a waiting report found: whether it started the wait, and when the working stretch its hooks
// reported before it began (0: none).
type waitEntry struct {
	entered   bool
	turnSince int64
}

// waitedLocked notes whose wait a report of the waiting state is. A report that opens the dialog (Opened) and starts
// the wait has the transcript's size then as where an interruption may be written from, and the wait's start as its
// earliest date. Any other first report may come seconds after the dialog opened (a Notification where no
// PermissionRequest hook runs: a review session, hooks set by hand), maybe after it was cancelled: the read then goes
// back over the end of the file, from the start of the turn the wait came out of, and a cancel key typed since that
// start arms it at once.
func (a *agentStates) waitedLocked(rec *agentRecord, req molten.AgentStateRequest, size int64, e waitEntry) {
	if rec.state != molten.AgentStateWaiting || req.Subagent != "" {
		return
	}
	// keyedBefore: a cancel key came before this first report, so the interruption may be written already.
	keyedBefore := false
	if e.entered {
		rec.waitSince = rec.since
		if !req.Opened && e.turnSince != 0 && rec.cancelKeyAt >= e.turnSince {
			rec.waitSince, rec.waitTyped, rec.waitBack, keyedBefore = e.turnSince, rec.cancelKeyAt, true, true
		}
	}
	if req.WaitFor != "" {
		disarmCancelLocked(rec)
		return
	}
	if size < 0 || rec.waitDisarmed {
		return
	}
	if rec.waitTranscript != "" {
		if req.Transcript != rec.waitTranscript {
			disarmCancelLocked(rec)
		}
		return
	}
	rec.waitTranscript = req.Transcript
	rec.waitOffset = size
	if !e.entered || keyedBefore {
		rec.waitOffset = max(size-cancelReadMax, 0)
	}
	if rec.waitTyped != 0 {
		rec.cancelUntil = a.now().Add(cancelReadWindow).UnixMilli()
	}
}

// lateRead is what lateWait read: whether it looked (checked), the cancellation it read against (path, end, at), and
// whether the report is the late one.
type lateRead struct {
	checked bool
	late    bool
	path    string
	end     int64
	at      int64
}

// matches: the record still holds the cancellation the read was made against.
func (l lateRead) matches(rec *agentRecord) bool {
	if rec == nil {
		return l.path == "" && l.end == 0 && l.at == 0
	}
	return rec.cancelledPath == l.path && rec.cancelledEnd == l.end && rec.cancelledAt == l.at
}

// lateWait tells whether a main session's wait report is Claude Code's late Notification for a request already
// cancelled: it comes within lateWaitWindow of the cancellation, for the same session, and the transcript holds no
// turn since the interruption. A report of the hook that opens a dialog (Opened) is a new request, never late: a turn
// may start by itself after the cancellation (#2871, with no hook) and ask, with nothing in the transcript yet.
// The end of a tool of the interrupted turn is late too, however long after (#3250): only a turn since makes it another's.
func (a *agentStates) lateWait(req molten.AgentStateRequest) lateRead {
	waits := req.State == molten.AgentStateWaiting && req.Subagent == "" && req.WaitFor == "" && !req.Opened
	nameless := namelessWork(req)
	if !nameless && ((!waits && !endOfToolOnly(req)) || !validTranscript(req.Transcript)) {
		return lateRead{}
	}
	l := a.cancelledAt(req.BlockId)
	if l.path == "" || (!nameless && l.path != req.Transcript) || (waits && a.now().UnixMilli()-l.at > lateWaitWindow.Milliseconds()) {
		return l
	}
	l.late = !claudeTurnAfter(l.path, l.end)
	return l
}

func (a *agentStates) cancelledAt(blockId string) lateRead {
	a.lock.Lock()
	defer a.lock.Unlock()
	l := lateRead{checked: true}
	if rec := a.records[blockId]; rec != nil {
		l.path, l.end, l.at = rec.cancelledPath, rec.cancelledEnd, rec.cancelledAt
	}
	return l
}

type cancelCheck struct {
	blockId string
	path    string
	offset  int64
	since   int64
	seq     int64
	back    bool
}

// settleCancelled sends back to idle the Claude Code panes whose transcript says the request they wait on was
// cancelled.
func (a *agentStates) settleCancelled() {
	for _, c := range a.cancelChecks() {
		found, end, at := claudeInterruptedAfter(c.path, c.offset, c.since)
		if !found {
			continue
		}
		// A read from before the wait's first report may find an older request's interruption, with a turn started
		// since (#2871, by itself) that now asks.
		if c.back && claudeTurnAfter(c.path, end) {
			continue
		}
		if a.cancelled(c, end, at) {
			tellAnswerListener(c.blockId)
		}
	}
}

func (a *agentStates) cancelChecks() []cancelCheck {
	now := a.now().UnixMilli()
	a.lock.Lock()
	defer a.lock.Unlock()
	var rtn []cancelCheck
	for blockId, rec := range a.records {
		if rec.cancelUntil == 0 {
			continue
		}
		if now > rec.cancelUntil || !rec.running || rec.state != molten.AgentStateWaiting || rec.agent != molten.AgentIdClaude || rec.waitDisarmed {
			rec.cancelUntil = 0
			continue
		}
		since := rec.since
		if rec.waitSince != 0 {
			since = rec.waitSince
		}
		from, after := readFromLocked(rec, rec.waitTranscript)
		rtn = append(rtn, cancelCheck{blockId: blockId, path: rec.waitTranscript, offset: max(rec.waitOffset, from), since: max(since, after), seq: rec.stateSeq, back: rec.waitBack})
	}
	return rtn
}

// cancelled applies a read interruption, unless the wait moved meanwhile: a hook reported a state, or a report of
// another dialog came (a sub-agent's question, another transcript).
func (a *agentStates) cancelled(c cancelCheck, end int64, date int64) bool {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[c.blockId]
	if rec == nil || !rec.running || rec.state != molten.AgentStateWaiting || rec.stateSeq != c.seq || rec.waitDisarmed || rec.waitTranscript != c.path {
		return false
	}
	at, known := a.interruptionReadLocked(rec, c.path, end, date)
	if !known {
		return false
	}
	if rec.requests.Last >= at {
		// The wait is that of a request that began since.
		rec.endedAt = max(rec.endedAt, at)
		spendAnswerLocked(rec, at)
		return true
	}
	a.turnInterruptedLocked(c.blockId, rec, c.path, end, at)
	return true
}

// turnInterruptedLocked ends the main session's turn, which its transcript says was interrupted at interruptedAt (interruptionReadLocked).
func (a *agentStates) turnInterruptedLocked(blockId string, rec *agentRecord, path string, end int64, interruptedAt int64) {
	// The interrupted turn's sub-agents may never report their stop (#1771), as after an interrupt while working.
	a.forgetSubagentsLocked(blockId, rec)
	a.setStateLocked(blockId, rec, molten.AgentStateIdle, "")
	now := a.now().UnixMilli()
	rec.cancelledPath, rec.cancelledEnd, rec.cancelledAt, rec.interruptedAt = path, end, now, interruptedAt
	// The interrupted stretch is over, and so are the keys typed in it: a later wait never reads back to this
	// interruption, already applied.
	rec.hookTurnAt, rec.cancelKeyAt = 0, 0
	// The interruption ends the turn as a Stop hook would (#3097): the requests the gate followed end with it
	// (keepawake/flight.go), and so does the dialog the screen showed (termupdate); the key that cancelled answers nothing,
	// and the rest is the transcript's proof, as good as a hook's.
	rec.answerPending, rec.answerChar, rec.waitText = false, false, false
	rec.byHook, rec.answered = true, false
	// The turn ended when the interruption was written, not when it was read: a request that began between the two is the
	// next turn's, and stays in flight (point 4 of the fourth review of #3102; interruptplace.go).
	rec.endedAt = max(rec.endedAt, interruptedAt)
}

// openTranscript opens a regular transcript file at offset. It opens without blocking (openNoBlock) and checks the file
// it opened, so a FIFO or a device put in a transcript's place, even between a check and the open, never blocks the
// settle ticker.
func openTranscript(path string, offset int64) (*os.File, int64, bool) {
	if !validTranscript(path) || offset < 0 {
		return nil, 0, false
	}
	f, err := openNoBlock(path)
	if err != nil {
		return nil, 0, false
	}
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() || fi.Size() < offset {
		f.Close()
		return nil, 0, false
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		f.Close()
		return nil, 0, false
	}
	return f, fi.Size(), true
}

// claudeInterruptedAfter tells whether a Claude Code transcript holds, past offset, the record of the user
// interrupting the turn, dated at or after since (Unix milliseconds), where that record's line ends, and the record's
// own date.
func claudeInterruptedAfter(path string, offset int64, since int64) (bool, int64, int64) {
	// A file shorter than at the wait's start is not the one the wait was read from.
	f, _, ok := openTranscript(path, offset)
	if !ok {
		return false, 0, 0
	}
	defer f.Close()
	found, read, at := transcriptInterrupted(io.LimitReader(f, cancelReadMax), since)
	return found, offset + read, at
}

// transcriptLines calls fn with each JSON Lines record of r, and with nil for a line longer than cancelLineMax, until
// fn returns true; it gives what it read up to the end of that line.
func transcriptLines(r io.Reader, fn func(line []byte) bool) (bool, int64) {
	br := bufio.NewReaderSize(r, cancelLineMax)
	skipping := false
	var read int64
	for {
		line, err := br.ReadSlice('\n')
		read += int64(len(line))
		if errors.Is(err, bufio.ErrBufferFull) {
			if !skipping && fn(nil) {
				return true, read
			}
			skipping = true
			continue
		}
		if !skipping && len(line) > 0 && fn(line) {
			return true, read
		}
		skipping = false
		if err != nil {
			return false, read
		}
	}
}

// transcriptInterrupted reads JSON Lines records for the interruption; a line longer than cancelLineMax is skipped.
func transcriptInterrupted(r io.Reader, since int64) (bool, int64, int64) {
	var at int64
	found, end := transcriptLines(r, func(line []byte) bool {
		if line == nil || !isInterruptRecord(line, since) {
			return false
		}
		at = recordDate(line)
		return true
	})
	return found, end, at
}

// recordDate: a transcript record's own date (Unix milliseconds), 0 when it has none.
func recordDate(line []byte) int64 {
	var rec claudeTranscriptRecord
	if json.Unmarshal(line, &rec) != nil {
		return 0
	}
	at, err := time.Parse(time.RFC3339Nano, rec.Timestamp)
	if err != nil {
		return 0
	}
	return at.UnixMilli()
}

// claudeTurnAfter tells whether the transcript holds a turn's record (the user's or the assistant's) past end: a turn
// that started since the interruption. What cannot be read counts as one, so a wait is never dropped on a doubt.
func claudeTurnAfter(path string, end int64) bool {
	f, size, ok := openTranscript(path, end)
	if !ok {
		return true
	}
	defer f.Close()
	if size-end > cancelReadMax {
		return true
	}
	found, _ := transcriptLines(f, func(line []byte) bool {
		if line == nil {
			return true
		}
		var rec claudeTranscriptRecord
		if json.Unmarshal(line, &rec) != nil {
			return false
		}
		return !rec.IsSidechain && (rec.Type == "user" || rec.Type == "assistant")
	})
	return found
}

type claudeTranscriptRecord struct {
	Type        string `json:"type"`
	IsSidechain bool   `json:"isSidechain"`
	Timestamp   string `json:"timestamp"`
	Message     struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

func isInterruptRecord(line []byte, since int64) bool {
	if !bytes.Contains(line, claudeInterruptMarker) {
		return false
	}
	var rec claudeTranscriptRecord
	if json.Unmarshal(line, &rec) != nil || rec.Type != "user" || rec.IsSidechain || rec.Message.Role != "user" {
		return false
	}
	at, err := time.Parse(time.RFC3339Nano, rec.Timestamp)
	if err != nil || at.UnixMilli() < since {
		return false
	}
	var text string
	if json.Unmarshal(rec.Message.Content, &text) == nil {
		return claudeInterruptText.MatchString(strings.TrimSpace(text))
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(rec.Message.Content, &parts) != nil {
		return false
	}
	for _, p := range parts {
		if p.Type == "text" && claudeInterruptText.MatchString(strings.TrimSpace(p.Text)) {
			return true
		}
	}
	return false
}
