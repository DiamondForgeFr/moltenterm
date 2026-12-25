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

// A cancelled request (#3101). Claude Code asks a permission (its Notification hook: waiting), and the developer
// presses Escape, or picks "No": Claude Code is back at its prompt ("Interrupted · What should Claude do instead?")
// and runs no hook at all, no Stop, no PostToolUse. Its waiting state stood until a next whole turn, and every message
// to the pane was refused meanwhile.
//
// A key alone proves nothing: Escape may only leave a text field of the dialog, or one level of it, and a digit may be
// a word of that field. What proves the end is the record Claude Code writes in the session's transcript when the user
// interrupts the turn ("[Request interrupted by user for tool use]"), written after the dialog: the transcript's size
// when the hook said waiting bounds where it may be, and its own date must not be older than the wait. While a question
// is open its call is not in the transcript yet, and book-keeping records are written at any time: neither an open call
// nor the file's growth or date says anything, so only that record counts. With no transcript (a user's own hook, a
// terminal signal), the wait stands as before.
//
// The transcript is read only after the developer typed in the waiting pane, for cancelReadWindow, once a settle
// tick, without the states' lock. Codex and Kimi keep their own ways (Kimi's Interrupt and PermissionResult hooks
// report; Codex's rollout is another format): this reads Claude Code's transcripts only.

const (
	// cancelReadWindow: how long after a key typed in a waiting pane its transcript is read for the interruption.
	// Claude Code writes it as it shows "Interrupted"; the window only bounds the reads of a wait that goes on.
	cancelReadWindow = 30 * time.Second
	// cancelReadMax bounds what is read past the wait's start; cancelLineMax, a record that can be the interruption
	// (longer lines are tool outputs, skipped).
	cancelReadMax = 4 * 1024 * 1024
	cancelLineMax = 64 * 1024
)

var (
	claudeInterruptText   = regexp.MustCompile(`^\[Request interrupted by user[^\]]*\]$`)
	claudeInterruptMarker = []byte("[Request interrupted by user")
)

// typedInWaitLocked: the developer typed in a pane whose agent waits for an answer from a hook that named its
// transcript; it is read for the request's cancellation from now for cancelReadWindow.
func (a *agentStates) typedInWaitLocked(blockId string, now time.Time) {
	rec := a.records[blockId]
	if rec == nil || !rec.running || rec.state != molten.AgentStateWaiting || rec.waitTranscript == "" {
		return
	}
	rec.cancelUntil = now.Add(cancelReadWindow).UnixMilli()
}

// waitedLocked keeps, for a main session's waiting a hook reported, where its transcript stood: the first report of
// the wait that names it (a terminal signal for the same dialog may have come first).
func (a *agentStates) waitedLocked(rec *agentRecord, req molten.AgentStateRequest, size int64) {
	if rec.state != molten.AgentStateWaiting || req.Subagent != "" || size < 0 || rec.waitTranscript != "" {
		return
	}
	rec.waitTranscript, rec.waitOffset = req.Transcript, size
}

type cancelCheck struct {
	blockId string
	path    string
	offset  int64
	since   int64
	seq     int64
}

// settleCancelled sends back to idle the Claude Code panes whose transcript says the request they wait on was
// cancelled.
func (a *agentStates) settleCancelled() {
	for _, c := range a.cancelChecks() {
		if !claudeInterruptedAfter(c.path, c.offset, c.since) {
			continue
		}
		a.cancelled(c)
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
		if now > rec.cancelUntil || !rec.running || rec.state != molten.AgentStateWaiting || rec.agent != molten.AgentIdClaude {
			rec.cancelUntil = 0
			continue
		}
		rtn = append(rtn, cancelCheck{blockId: blockId, path: rec.waitTranscript, offset: rec.waitOffset, since: rec.since, seq: rec.stateSeq})
	}
	return rtn
}

// cancelled applies a read interruption, unless the state moved meanwhile (a hook reported: it says more).
func (a *agentStates) cancelled(c cancelCheck) {
	a.lock.Lock()
	defer a.lock.Unlock()
	rec := a.records[c.blockId]
	if rec == nil || !rec.running || rec.state != molten.AgentStateWaiting || rec.stateSeq != c.seq {
		return
	}
	// The interrupted turn's sub-agents may never report their stop (#1771), as after an interrupt while working.
	a.forgetSubagentsLocked(c.blockId, rec)
	a.setStateLocked(c.blockId, rec, molten.AgentStateIdle, "")
}

// claudeInterruptedAfter tells whether a Claude Code transcript holds, past offset, the record of the user
// interrupting the turn, dated at or after since (Unix milliseconds).
func claudeInterruptedAfter(path string, offset int64, since int64) bool {
	if !validTranscript(path) || offset < 0 {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	fi, err := f.Stat()
	// A file shorter than at the wait's start is not the one the wait was read from.
	if err != nil || !fi.Mode().IsRegular() || fi.Size() < offset {
		return false
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return false
	}
	return transcriptInterrupted(io.LimitReader(f, cancelReadMax), since)
}

// transcriptInterrupted reads JSON Lines records for the interruption; a line longer than cancelLineMax is skipped.
func transcriptInterrupted(r io.Reader, since int64) bool {
	br := bufio.NewReaderSize(r, cancelLineMax)
	skipping := false
	for {
		line, err := br.ReadSlice('\n')
		if errors.Is(err, bufio.ErrBufferFull) {
			skipping = true
			continue
		}
		if !skipping && isInterruptRecord(line, since) {
			return true
		}
		skipping = false
		if err != nil {
			return false
		}
	}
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
