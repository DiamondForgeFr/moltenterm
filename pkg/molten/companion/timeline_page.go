// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"io"
	"strconv"
	"strings"
)

// Earlier turns of a long session (FR-CONV-002, AC-5). The timeline holds the newest turns only (convMaxTurns, the tail
// of a transcript past tailFullReadMax); the window asks for the ones before the oldest it shows, a page at a time. A
// page is read from the file by itself, never kept: a window of bytes ending where the oldest turn begins is parsed
// into a session of its own, with the adapter that reads the transcript, and the turns it holds are the answer. Nothing
// stays in the wavesrv after it, so paging back through a session of any length costs the memory of one window.

// The size of the window a page is read from, and how far it grows when a turn is longer than it. Variables, for tests.
var (
	pageWindowStart int64 = 4 * 1024 * 1024
	pageWindowMax   int64 = 32 * 1024 * 1024
)

// convPageTurns is how many turns a page holds at most, the newest first kept.
const convPageTurns = 20

// ConversationEarlier is the answer to the window that asked for the turns before the oldest it holds.
type ConversationEarlier struct {
	BlockId string `json:"blockid"`
	// Turns: oldest first, each one over; their keys are the ones a read of the whole transcript gives.
	Turns []ConvTurn `json:"turns,omitempty"`
	// Earlier: turns exist before the first one of Turns.
	Earlier bool `json:"earlier,omitempty"`
	// Unreadable: no whole turn could be read before the one asked from (a turn longer than the biggest window): the
	// rest is shown in the terminal.
	Unreadable bool `json:"unreadable,omitempty"`
}

// turnOffset is where the turn of a key begins in the transcript: the keys are "o<offset>", then ".t<n>" for a second
// turn opened by the same record.
func turnOffset(key string) (int64, bool) {
	rest, ok := strings.CutPrefix(key, "o")
	if !ok {
		return 0, false
	}
	digits, _, _ := strings.Cut(rest, ".")
	off, err := strconv.ParseInt(digits, 10, 64)
	if err != nil || off <= 0 {
		return 0, false
	}
	return off, true
}

// EarlierTurns answers a window of a conversation that holds the block: the turns before the one of key before. The
// transcript is the watcher's own, never one the window names.
func (m *Manager) EarlierTurns(blockId string, viewId string, before string) (ConversationEarlier, error) {
	if blockId == "" || viewId == "" {
		return ConversationEarlier{}, fmt.Errorf("no block")
	}
	off, ok := turnOffset(before)
	if !ok {
		return ConversationEarlier{}, fmt.Errorf("not a turn of the conversation")
	}
	if !m.leaseHeld(blockId, conversationLeaseId(viewId)) {
		return ConversationEarlier{}, errNotOpen()
	}
	w := m.watcher(blockId)
	if w == nil {
		return ConversationEarlier{}, errNotOpen()
	}
	w.lock.Lock()
	path, hasSession := w.path, w.session != nil
	adapter := w.adapter
	w.lock.Unlock()
	if !hasSession || path == "" || adapter == nil || !conversationAgent(adapter.Id()) {
		return ConversationEarlier{}, errNoSession()
	}
	imageScanLock.Lock()
	defer imageScanLock.Unlock()
	page, err := readTurnsBefore(path, adapter, off)
	if err != nil {
		return ConversationEarlier{}, err
	}
	page.BlockId = blockId
	return page, nil
}

// readTurnsBefore reads the newest turns that end before the offset before of the transcript at path (the offset a turn
// of the timeline begins at). A window of bytes before it is parsed; its first turn may have begun before the window
// and is left to the next page, unless the window reaches the start of the file.
func readTurnsBefore(path string, adapter Adapter, before int64) (ConversationEarlier, error) {
	f, err := openFollower(path)
	if err != nil {
		return ConversationEarlier{}, err
	}
	defer f.close()
	if before > f.info.Size() {
		return ConversationEarlier{}, fmt.Errorf("not a turn of the conversation")
	}
	if !atLineStart(f, before) {
		return ConversationEarlier{}, fmt.Errorf("not a turn of the conversation")
	}
	for window := pageWindowStart; ; window *= 2 {
		start := max(0, before-window)
		page, err := readWindow(f, adapter, path, start, before)
		if err != nil {
			return ConversationEarlier{}, err
		}
		if len(page.Turns) > 0 || start == 0 {
			return page, nil
		}
		if window >= pageWindowMax {
			return ConversationEarlier{Unreadable: true, Earlier: true}, nil
		}
	}
}

// atLineStart tells whether a line begins at off: the start of the file, or the byte before is a line end.
func atLineStart(f *follower, off int64) bool {
	if off == 0 {
		return true
	}
	var b [1]byte
	n, _ := f.file.ReadAt(b[:], off-1)
	return n == 1 && b[0] == '\n'
}

// readWindow parses the lines that begin in [start, end) into a session of its own and returns the turns it holds.
func readWindow(f *follower, adapter Adapter, path string, start int64, end int64) (ConversationEarlier, error) {
	s := newConversationSession(adapter, path, false, true)
	f.offset, f.partial, f.skipping = start, nil, start > 0 && !atLineStart(f, start)
	for f.offset < end {
		want := int64(len(f.buf))
		if end-f.offset < want {
			want = end - f.offset
		}
		n, err := f.file.ReadAt(f.buf[:want], f.offset)
		if n > 0 {
			f.offset += int64(n)
			f.feed(f.buf[:n], func(line []byte) { parseTranscriptLine(adapter, s, f, line) })
		}
		if err != nil && err != io.EOF {
			return ConversationEarlier{}, err
		}
		if n == 0 {
			break
		}
	}
	tl := s.Timeline()
	if tl == nil {
		return ConversationEarlier{}, fmt.Errorf("no conversation")
	}
	turns, _, cut := tl.Turns(0, convReplyBytes)
	earlier := cut || tl.Earlier()
	if start > 0 && len(turns) > 0 {
		// Its first records are before the window: it is read whole by the page before this one.
		turns = turns[1:]
		earlier = true
	}
	if len(turns) > convPageTurns {
		turns = turns[len(turns)-convPageTurns:]
		earlier = true
	}
	for i := range turns {
		turns[i].Ended = true
	}
	return ConversationEarlier{Turns: turns, Earlier: earlier}, nil
}
