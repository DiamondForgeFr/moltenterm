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
	return ConversationLook(blockId).Rest
}

// TranscriptLook is what one read of a transcript shows: its rest, and the times (each the record's own timestamp, Unix
// milliseconds, 0 for none) of the last records that say a dialog the agent drew has ended (#3097, the fourth round).
// DialogEndAt: the turn's end, the mark of an interruption ("No" or Escape in a dialog writes it) or the record of a command
// the prompt took. ResultEndAt: the result of a call, after which no call read in the transcript waits; it is that sign
// only while the agent does not work, since the call of a question still open is not written yet and a parallel call's
// result looks the same. Claude Code's book-keeping records (ai-title, last-prompt, mode, api-request-route...) are written
// at any time and are neither: the file's own time proves nothing.
type TranscriptLook struct {
	Rest        string
	DialogEndAt int64
	ResultEndAt int64
}

// ConversationLook is ConversationRest with the times of the records that end a dialog, from the same read.
func ConversationLook(blockId string) TranscriptLook {
	agent, path, ok := LinkedSession(blockId)
	if !ok || path == "" {
		agent, path, ok = PendingSession(blockId)
	}
	if !ok || path == "" {
		return TranscriptLook{Rest: RestUnknown}
	}
	return lookOf(agent, path)
}

// TranscriptLookOf is ConversationLook for a transcript whose adapter and path the caller holds: the packages that play a
// whole sequence against a real transcript file read it as wavesrv does (the joined tests of #3097); nothing in wavesrv
// uses it.
func TranscriptLookOf(adapter Adapter, path string) TranscriptLook {
	return lookOfAdapter(adapter, path)
}

type restKey struct {
	size  int64
	mtime int64
}

type restEntry struct {
	key  restKey
	look TranscriptLook
}

// restCache keeps the last look at each transcript by its size and modification time, so that the several looks one message
// makes (before each key) read the file once while it does not change.
var restCache = struct {
	lock    sync.Mutex
	entries map[string]restEntry
}{entries: map[string]restEntry{}}

func cachedLook(path string, key restKey) (TranscriptLook, bool) {
	restCache.lock.Lock()
	defer restCache.lock.Unlock()
	e, ok := restCache.entries[path]
	if !ok || e.key != key {
		return TranscriptLook{}, false
	}
	return e.look, true
}

func keepLook(path string, key restKey, look TranscriptLook) {
	restCache.lock.Lock()
	defer restCache.lock.Unlock()
	if len(restCache.entries) >= restCacheMax {
		restCache.entries = map[string]restEntry{}
	}
	restCache.entries[path] = restEntry{key: key, look: look}
}

func lookOf(agent string, path string) TranscriptLook {
	adapter := AdapterFor(agent)
	if adapter == nil {
		return TranscriptLook{Rest: RestUnknown}
	}
	return lookOfAdapter(adapter, path)
}

func restOfAdapter(adapter Adapter, path string) string {
	return lookOfAdapter(adapter, path).Rest
}

func lookOfAdapter(adapter Adapter, path string) TranscriptLook {
	resolved, pending, err := ValidateReportedSessionPath(adapter, path)
	if err != nil {
		return TranscriptLook{Rest: RestUnknown}
	}
	if pending {
		return TranscriptLook{Rest: RestNone}
	}
	// Taken before the read: a file that grows meanwhile has another key next time, and is read again.
	info, err := os.Stat(resolved)
	if err != nil {
		return TranscriptLook{Rest: RestUnknown}
	}
	key := restKey{size: info.Size(), mtime: info.ModTime().UnixNano()}
	if look, ok := cachedLook(resolved, key); ok {
		return look
	}
	r, err := OpenAdapterSessionReader(adapter, resolved)
	if err != nil {
		return TranscriptLook{Rest: RestUnknown}
	}
	defer r.Close()
	look := readLook(r)
	if look.Rest != RestUnknown {
		keepLook(resolved, key, look)
	}
	return look
}

// readLook reads the transcript to its end, the whole of what a poll leaves unread included. A transcript not read to its
// end shows no record that ends a dialog either.
func readLook(r *SessionReader) TranscriptLook {
	for i := 0; i < restMaxRounds; i++ {
		res := r.handle.sync(readerMaxChunks)
		if res.err != nil {
			return TranscriptLook{Rest: RestUnknown}
		}
		if !res.more {
			look := TranscriptLook{Rest: restOfReader(r)}
			look.DialogEndAt, look.ResultEndAt = r.DialogEnds()
			return look
		}
	}
	return TranscriptLook{Rest: RestUnknown}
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
