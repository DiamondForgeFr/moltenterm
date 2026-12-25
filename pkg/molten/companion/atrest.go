// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"sync"
)

// What a transcript shows of the agent running in a block, for the conversation view's message (FR-CONV-003, #3070).
const (
	// RestAtRest: the last turn ended and no call waits for its result.
	RestAtRest = "atrest"
	// RestPending: a call waits for its result (a permission question is one).
	RestPending = "pending"
	// RestTurn: no call waits, but the last turn's end is not recorded (an agent that writes none looks like this when it
	// rests, so only a run without hooks takes it for work).
	RestTurn = "turn"
	// RestUnanswered: the last turn holds the developer's message and nothing the agent wrote for it yet. It is the look of a
	// turn the agent has just begun, and of one stopped before it wrote anything, after which Claude Code puts the message
	// back in its prompt (#3097). A reader that does not tell it apart takes it as RestTurn.
	RestUnanswered = "unanswered"
	// RestNone: the transcript is the pane's for certain and the agent has not written it yet (Claude Code runs
	// SessionStart before it writes the first record): it shows no call.
	RestNone = "none"
	// RestUnknown: the transcript is not known for certain (a guessed link counts for nothing, LinkedSession), cannot be
	// read, or is too long to be read to its end here.
	RestUnknown = "unknown"

	// restMaxRounds bounds the reads of one look: a transcript read from its tail may need more than one poll to reach its
	// end, and one that needs more than this is not looked at.
	restMaxRounds = 6
	// restCacheMax bounds the transcripts whose last look is kept.
	restCacheMax = 64
)

// ConversationRest tells what the transcript of the agent running in a block shows: it is the only sign, for a run whose
// hooks report no states, that the agent is not in the middle of something, and a veto for a run whose hooks do (a call
// that waits for its result is a dialog that may be open). The answer is read to the end of the transcript, never from a
// part of it.
//
// A session the agent's own hook reported for this run and that it has not written yet (a new session, #3097) is looked at
// too: it shows RestNone until its first record.
func ConversationRest(blockId string) string {
	agent, path, ok := LinkedSession(blockId)
	if !ok || path == "" {
		agent, path, ok = PendingSession(blockId)
	}
	if !ok || path == "" {
		return RestUnknown
	}
	return restOf(agent, path)
}

// ConversationWritten tells when the transcript ConversationRest reads was last written (its file's time, Unix milliseconds),
// 0 when it is not known for certain or not written yet. The conversation view reads with it whether what the transcript
// shows came after a dialog the screen showed (#3097).
func ConversationWritten(blockId string) int64 {
	agent, path, ok := LinkedSession(blockId)
	if !ok || path == "" {
		agent, path, ok = PendingSession(blockId)
	}
	if !ok || path == "" {
		return 0
	}
	adapter := AdapterFor(agent)
	if adapter == nil {
		return 0
	}
	resolved, pending, err := ValidateReportedSessionPath(adapter, path)
	if err != nil || pending {
		return 0
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return 0
	}
	return info.ModTime().UnixMilli()
}

type restKey struct {
	size  int64
	mtime int64
}

type restEntry struct {
	key  restKey
	rest string
}

// restCache keeps the last look at each transcript by its size and modification time, so that the several looks one message
// makes (before each key) read the file once while it does not change.
var restCache = struct {
	lock    sync.Mutex
	entries map[string]restEntry
}{entries: map[string]restEntry{}}

func cachedRest(path string, key restKey) (string, bool) {
	restCache.lock.Lock()
	defer restCache.lock.Unlock()
	e, ok := restCache.entries[path]
	if !ok || e.key != key {
		return "", false
	}
	return e.rest, true
}

func keepRest(path string, key restKey, rest string) {
	restCache.lock.Lock()
	defer restCache.lock.Unlock()
	if len(restCache.entries) >= restCacheMax {
		restCache.entries = map[string]restEntry{}
	}
	restCache.entries[path] = restEntry{key: key, rest: rest}
}

func restOf(agent string, path string) string {
	adapter := AdapterFor(agent)
	if adapter == nil {
		return RestUnknown
	}
	return restOfAdapter(adapter, path)
}

func restOfAdapter(adapter Adapter, path string) string {
	resolved, pending, err := ValidateReportedSessionPath(adapter, path)
	if err != nil {
		return RestUnknown
	}
	if pending {
		return RestNone
	}
	// Taken before the read: a file that grows meanwhile has another key next time, and is read again.
	info, err := os.Stat(resolved)
	if err != nil {
		return RestUnknown
	}
	key := restKey{size: info.Size(), mtime: info.ModTime().UnixNano()}
	if rest, ok := cachedRest(resolved, key); ok {
		return rest
	}
	r, err := OpenAdapterSessionReader(adapter, resolved)
	if err != nil {
		return RestUnknown
	}
	defer r.Close()
	rest := readRest(r)
	if rest != RestUnknown {
		keepRest(resolved, key, rest)
	}
	return rest
}

// readRest reads the transcript to its end, the whole of what a poll leaves unread included.
func readRest(r *SessionReader) string {
	for i := 0; i < restMaxRounds; i++ {
		res := r.handle.sync(readerMaxChunks)
		if res.err != nil {
			return RestUnknown
		}
		if !res.more {
			return restOfReader(r)
		}
	}
	return RestUnknown
}

func restOfReader(r *SessionReader) string {
	switch {
	case r.PendingCalls() > 0:
		return RestPending
	case r.TurnOpen() && r.TurnUnanswered():
		return RestUnanswered
	case r.TurnOpen():
		return RestTurn
	}
	return RestAtRest
}
