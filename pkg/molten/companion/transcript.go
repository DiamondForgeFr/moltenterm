// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"errors"
	"sync"
	"sync/atomic"
)

// One transcript, one reader (#2841). The companion of a pane, the workspace task checkpoint and Brokk's session each
// followed the same transcript with a follower and a session of their own: every appended byte was read and parsed two
// or three times, and a transcript was read from its start by each of them. They take it from the hub now: one
// follower (the offset) and one parsed session per transcript, and a handle for each of them. Whichever of them looks
// first reads what was appended; the others find it read, and an unchanged transcript costs each look a stat.
//
// The session keeps no diff (MakeLeanSession) until a companion holds the transcript: it is read again from the start
// into a session that keeps them, built beside the one the others read, so they never see a half-read session. Once the
// last companion lets go, the diffs are freed.
//
// The same goes for the conversation (timeline.go) while a conversation view holds the transcript: the session is read
// again from the start into one that builds the timeline, and the timeline is freed with the last view.

var errTranscriptClosed = errors.New("the transcript reader is closed")

type transcriptHub struct {
	lock  sync.Mutex
	byKey map[string]*transcript
	// retired: what the transcripts that nobody follows any more read.
	retired ReadStats
}

func makeTranscriptHub() *transcriptHub {
	return &transcriptHub{byKey: map[string]*transcript{}}
}

// sharedTranscripts is wavesrv's hub: the companion, the checkpoint and Brokk's reader take their transcripts from it.
var sharedTranscripts = makeTranscriptHub()

// transcript is one followed transcript: its follower, and the session its lines were parsed into.
type transcript struct {
	hub     *transcriptHub
	key     string
	path    string
	adapter Adapter

	// Guarded by the hub's lock: the handles, those that read the diffs and those that read the conversation.
	refs     int
	fullRefs int
	tlRefs   int

	// lock guards what follows, and the session while a handle reads or changes it.
	lock     sync.Mutex
	follower *follower
	session  *Session
	// full: the session keeps the diffs of the files changed (a companion holds the transcript).
	full bool
	// timeline: the session builds the conversation (a conversation view holds the transcript).
	timeline bool
	// gen counts the sessions the transcript had: it changes when the file was replaced or truncated, and when the
	// session was read again from the start.
	gen int64
	// spent: what the followers this one replaced read.
	spent ReadStats
}

func newTranscriptSession(adapter Adapter, path string, full bool) *Session {
	return newConversationSession(adapter, path, full, false)
}

func newConversationSession(adapter Adapter, path string, full bool, timeline bool) *Session {
	s := MakeLeanSession()
	if full {
		s = MakeSession()
	}
	if timeline {
		s.keepTimeline()
	}
	initSession(adapter, path, s)
	return s
}

// parseTranscriptLine reads the line the follower just gave: the offset of the record in the file is the key of what
// the conversation shows of it.
func parseTranscriptLine(adapter Adapter, s *Session, f *follower, line []byte) {
	s.SetRecordOffset(f.lineAt)
	parseRecordLine(adapter, s, line)
}

// transcriptHandle is one reader's hold on a transcript.
type transcriptHandle struct {
	t      *transcript
	full   bool
	closed atomic.Bool
	// timeline: this handle holds the conversation too; guarded by the hub's lock.
	timeline bool
	// seen: the generation of the session this reader last looked at; only its own goroutine reads and writes it.
	seen int64
}

// syncResult is what a look at the transcript found.
type syncResult struct {
	// more: bytes remain unread.
	more bool
	// replaced: the session is another one since this handle last looked: the file was replaced or truncated, or the
	// session was read again from the start.
	replaced bool
	err      error
}

// acquire gives a handle on the transcript at path, which the caller resolved and checked against the adapter's session
// folder. full: the reader shows the diffs. fresh: the reader needs the session read again from the start, whatever
// the others already read (the plan limits were forgotten and must be read again).
func (h *transcriptHub) acquire(adapter Adapter, path string, full bool, fresh bool) (*transcriptHandle, error) {
	key := adapter.Id() + "\x00" + path
	h.lock.Lock()
	t := h.byKey[key]
	created := false
	if t == nil {
		f, err := openFollower(path)
		if err != nil {
			h.lock.Unlock()
			return nil, err
		}
		t = &transcript{hub: h, key: key, path: path, adapter: adapter, follower: f, full: full, session: newTranscriptSession(adapter, path, full)}
		h.byKey[key] = t
		created = true
	}
	t.refs++
	if full {
		t.fullRefs++
	}
	h.lock.Unlock()
	handle := &transcriptHandle{t: t, full: full}
	if !created {
		if err := t.rebuild(full, fresh); err != nil {
			handle.release()
			return nil, err
		}
	}
	handle.seen = t.generation()
	return handle, nil
}

func (t *transcript) generation() int64 {
	t.lock.Lock()
	defer t.lock.Unlock()
	return t.gen
}

// rebuild reads the transcript again from its start into a new session, beside the one the other readers use, and
// swaps it in whole. It does so only when force is set, or when full is asked and the session keeps no diff yet.
func (t *transcript) rebuild(full bool, force bool) error {
	return t.rebuildAs(full, false, force)
}

// rebuildAs is rebuild for a reader that needs the conversation too (timeline), which it does like the diffs: only
// when the session does not build it yet.
func (t *transcript) rebuildAs(full bool, timeline bool, force bool) error {
	t.lock.Lock()
	full = full || t.full
	timeline = timeline || t.timeline
	if !force && t.full == full && t.timeline == timeline {
		t.lock.Unlock()
		return nil
	}
	t.lock.Unlock()
	f, err := openFollower(t.path)
	if err != nil {
		return err
	}
	s := newConversationSession(t.adapter, t.path, full, timeline)
	for {
		reset, more, err := f.poll(func(line []byte) { parseTranscriptLine(t.adapter, s, f, line) })
		if err != nil {
			f.close()
			return err
		}
		if reset {
			s = newConversationSession(t.adapter, t.path, full, timeline)
			continue
		}
		if !more {
			break
		}
	}
	t.lock.Lock()
	defer t.lock.Unlock()
	if !force && t.full == full && t.timeline == timeline {
		// Another reader did it while this one read.
		f.close()
		return nil
	}
	t.spent = t.spent.add(t.follower.stats)
	t.follower.close()
	t.follower, t.session, t.full, t.timeline = f, s, full, timeline
	t.gen++
	return nil
}

// syncChunk reads what was appended, at most one chunk (tailChunkMax), into the session. more: bytes remain.
func (t *transcript) syncChunk() (more bool, gen int64, err error) {
	t.lock.Lock()
	defer t.lock.Unlock()
	f := t.follower
	reset, more, err := f.poll(func(line []byte) { parseTranscriptLine(t.adapter, t.session, f, line) })
	if err != nil {
		return false, t.gen, err
	}
	if reset {
		// The file was replaced or truncated: what was read before no longer holds, and the next look reads it again.
		t.session = newConversationSession(t.adapter, t.path, t.full, t.timeline)
		t.gen++
	}
	return more, t.gen, nil
}

// readStats is everything the transcript's followers asked of the file system.
func (t *transcript) readStats() ReadStats {
	t.lock.Lock()
	defer t.lock.Unlock()
	return t.spent.add(t.follower.stats)
}

// sync reads what was appended to the transcript, at most chunks chunks: one reader's look. The lock is held per chunk,
// so what reads the session waits at most one chunk's parsing.
func (h *transcriptHandle) sync(chunks int) syncResult {
	if h.closed.Load() {
		return syncResult{err: errTranscriptClosed}
	}
	var res syncResult
	var gen int64
	for i := 0; i < chunks; i++ {
		more, g, err := h.t.syncChunk()
		if err != nil {
			res.err = err
			return res
		}
		res.more, gen = more, g
		if !more {
			break
		}
	}
	if gen != h.seen {
		res.replaced = true
		h.seen = gen
	}
	return res
}

// lockSession holds the transcript's lock and gives its session, which the caller may read or change until it calls
// the returned function: the other readers parse into the same session.
func (h *transcriptHandle) lockSession() (*Session, func()) {
	h.t.lock.Lock()
	return h.t.session, h.t.lock.Unlock
}

// holdTimeline makes the transcript's session build the conversation until this handle lets go of it: a session read
// before is read again from the start, so the timeline holds its past. Without a hold, a session builds none.
func (h *transcriptHandle) holdTimeline() error {
	hub := h.t.hub
	hub.lock.Lock()
	if h.closed.Load() {
		hub.lock.Unlock()
		return errTranscriptClosed
	}
	if h.timeline {
		hub.lock.Unlock()
		return nil
	}
	h.timeline = true
	h.t.tlRefs++
	hub.lock.Unlock()
	if err := h.t.rebuildAs(h.full, true, false); err != nil {
		h.releaseTimeline()
		return err
	}
	return nil
}

// timelineHeld tells whether this handle holds the conversation.
func (h *transcriptHandle) timelineHeld() bool {
	hub := h.t.hub
	hub.lock.Lock()
	defer hub.lock.Unlock()
	return h.timeline
}

// releaseTimeline lets go of the conversation; the last hold frees it.
func (h *transcriptHandle) releaseTimeline() {
	hub := h.t.hub
	hub.lock.Lock()
	defer hub.lock.Unlock()
	h.letGoTimelineLocked()
}

// letGoTimelineLocked: the hub's lock is held.
func (h *transcriptHandle) letGoTimelineLocked() {
	if !h.timeline {
		return
	}
	h.timeline = false
	t := h.t
	t.tlRefs--
	if t.tlRefs > 0 {
		return
	}
	t.lock.Lock()
	defer t.lock.Unlock()
	if t.timeline {
		t.session.dropTimeline()
		t.timeline = false
	}
}

// release lets go of the transcript; the last handle closes it. Once no companion holds it, its diffs are freed.
func (h *transcriptHandle) release() {
	if !h.closed.CompareAndSwap(false, true) {
		return
	}
	t := h.t
	hub := t.hub
	hub.lock.Lock()
	t.refs--
	if h.full {
		t.fullRefs--
	}
	h.letGoTimelineLocked()
	if t.refs > 0 {
		if h.full && t.fullRefs == 0 {
			t.lock.Lock()
			if t.full {
				t.session.dropDiffs()
				t.full = false
			}
			t.lock.Unlock()
		}
		hub.lock.Unlock()
		return
	}
	delete(hub.byKey, t.key)
	hub.lock.Unlock()
	t.lock.Lock()
	stats := t.spent.add(t.follower.stats)
	t.follower.close()
	t.lock.Unlock()
	hub.lock.Lock()
	hub.retired = hub.retired.add(stats)
	hub.lock.Unlock()
}

// peek is the transcript of a path, nil when nobody follows it (tests).
func (h *transcriptHub) peek(adapter Adapter, path string) *transcript {
	h.lock.Lock()
	defer h.lock.Unlock()
	return h.byKey[adapter.Id()+"\x00"+path]
}

// TranscriptStats is what wavesrv's transcript readers did: the transcripts followed now, the handles on them, and
// what they asked of the file system since wavesrv started, those no one follows any more included.
type TranscriptStats struct {
	Transcripts int
	Handles     int
	ReadStats
}

func (h *transcriptHub) stats() TranscriptStats {
	h.lock.Lock()
	list := make([]*transcript, 0, len(h.byKey))
	rtn := TranscriptStats{Transcripts: len(h.byKey), ReadStats: h.retired}
	for _, t := range h.byKey {
		rtn.Handles += t.refs
		list = append(list, t)
	}
	h.lock.Unlock()
	for _, t := range list {
		rtn.ReadStats = rtn.ReadStats.add(t.readStats())
	}
	return rtn
}

// SharedTranscriptStats reads wavesrv's transcript counters (stats, reads, bytes and opens of the followers).
func SharedTranscriptStats() TranscriptStats {
	return sharedTranscripts.stats()
}
