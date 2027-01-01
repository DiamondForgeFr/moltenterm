// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"slices"
	"strings"
	"sync"
)

// What the developer sent, as the agent recorded it (#3197): the proof that a message left the prompt, whoever pressed Enter, and
// what the agent made of it. Only the end of the transcript is read: as much of it as goes back to the time asked about.

const (
	sentTailFirst = 256 * 1024
	// sentTailMost bounds the read: a message with images holds them in its record. What is older is not looked for.
	sentTailMost = 64 * 1024 * 1024
	// sentKeptMost, sentBlocksMost: the messages kept of a transcript, and the transcripts.
	sentKeptMost   = 500
	sentBlocksMost = 32
)

var sentUserMarker, sentQueueMarker = []byte(`"user"`), []byte(`"queue-operation"`)

// SentMessage is a message of the developer. Text is to the letter, its images as the agent names them ("[Image #N]"). At is when
// Enter was pressed: a message that waited in the CLI's queue is recorded again once it is taken, and counts for its first record,
// or an older one would be taken for the same words written since.
type SentMessage struct {
	At   int64
	Text string
}

// ConversationSent gives the messages the developer sent since a time (Unix milliseconds) in the session of the agent running in
// a block, in their order. false: the transcript cannot be read.
func ConversationSent(blockId string, since int64) ([]SentMessage, bool) {
	m := defaultManager
	if m == nil {
		return nil, false
	}
	path, err := m.imageTranscript(blockId)
	if err != nil {
		return nil, false
	}
	if path == "" {
		return nil, true
	}
	return sentCursorOf(blockId).read(path, since, sentTailFirst, sentTailMost)
}

// sentCursor is how far a terminal's transcript was read. A message in doubt asks again and again, while its terminal waits: only
// what the agent wrote since the last time is read then.
type sentCursor struct {
	lock sync.Mutex
	path string
	file os.FileInfo
	// since: sent holds every message from then on, as the lines before offset tell them. taken: see sentIn.
	since  int64
	offset int64
	taken  bool
	sent   []SentMessage
}

var sentCursors struct {
	lock sync.Mutex
	of   map[string]*sentCursor
}

func sentCursorOf(blockId string) *sentCursor {
	sentCursors.lock.Lock()
	defer sentCursors.lock.Unlock()
	c := sentCursors.of[blockId]
	if c == nil {
		if sentCursors.of == nil || len(sentCursors.of) >= sentBlocksMost {
			sentCursors.of = map[string]*sentCursor{}
		}
		c = &sentCursor{}
		sentCursors.of[blockId] = c
	}
	return c
}

func (c *sentCursor) read(path string, since int64, first int64, most int64) ([]SentMessage, bool) {
	c.lock.Lock()
	defer c.lock.Unlock()
	f, err := os.Open(path)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, false
	}
	goesOn := c.file != nil && c.path == path && os.SameFile(c.file, info) && info.Size() >= c.offset && since >= c.since && info.Size()-c.offset <= most
	var lines []byte
	if goesOn {
		lines, err = readRange(f, c.offset, info.Size())
	} else {
		c.path, c.since, c.taken, c.sent = path, since, false, nil
		c.offset, lines, err = sentTail(f, info.Size(), since, first, most)
	}
	if err != nil {
		c.file = nil
		return nil, false
	}
	c.file = info
	// The last line may still be on its way: what it says now counts, and it is read again.
	whole := bytes.LastIndexByte(lines, '\n') + 1
	sent, taken := sentIn(splitLines(lines[:whole]), c.since, c.taken)
	c.sent, c.taken, c.offset = append(c.sent, sent...), taken, c.offset+int64(whole)
	if len(c.sent) > sentKeptMost {
		c.since, c.sent = since, sentFrom(c.sent, since)
	}
	last, _ := sentIn([][]byte{lines[whole:]}, since, c.taken)
	return append(sentFrom(c.sent, since), last...), true
}

func sentFrom(sent []SentMessage, since int64) []SentMessage {
	return slices.DeleteFunc(slices.Clone(sent), func(m SentMessage) bool { return m.At < since })
}

func readRange(f *os.File, from int64, to int64) ([]byte, error) {
	data := make([]byte, to-from)
	_, err := io.ReadFull(io.NewSectionReader(f, from, to-from), data)
	return data, err
}

// sentTail reads the end of the transcript, as much of it as goes back to since, from the start of a line on.
func sentTail(f *os.File, end int64, since int64, first int64, most int64) (from int64, lines []byte, err error) {
	for size := first; ; size *= 4 {
		size = min(size, most)
		from = max(0, end-size)
		if lines, err = readRange(f, from, end); err != nil {
			return 0, nil, err
		}
		if from > 0 {
			// The first line may be the end of one.
			cut := bytes.IndexByte(lines, '\n') + 1
			if cut == 0 {
				cut = len(lines)
			}
			from, lines = from+int64(cut), lines[cut:]
		}
		if from == 0 || size >= most || startsBefore(splitLines(lines), since) {
			return from, lines, nil
		}
	}
}

// startsBefore: the first dated record is older than since, so that no later one is missing.
func startsBefore(lines [][]byte, since int64) bool {
	for _, line := range lines {
		var rec struct {
			Timestamp string `json:"timestamp"`
		}
		if json.Unmarshal(line, &rec) != nil {
			continue
		}
		if at := parseTime(rec.Timestamp); at > 0 {
			return at < since
		}
	}
	return false
}

// sentIn: taken, before the lines and after them: the next message comes from the CLI's queue.
func sentIn(lines [][]byte, since int64, taken bool) (rtn []SentMessage, still bool) {
	for _, line := range lines {
		if !bytes.Contains(line, sentUserMarker) && !bytes.Contains(line, sentQueueMarker) {
			continue
		}
		var rec map[string]any
		if json.Unmarshal(line, &rec) != nil {
			continue
		}
		if str(rec, "type") == "queue-operation" && str(rec, "operation") != "enqueue" {
			taken = str(rec, "operation") == "dequeue"
			continue
		}
		text, ok := claudeSentText(rec)
		if !ok {
			continue
		}
		if str(rec, "type") == "user" && taken {
			taken = false
			continue
		}
		if at := parseTime(str(rec, "timestamp")); at >= since && at > 0 {
			rtn = append(rtn, SentMessage{At: at, Text: text})
		}
	}
	return rtn, taken
}

// claudeSentText is the text a record says the developer sent; false for any other record: a tool's result, what the CLI adds
// for the agent, a command, an interruption, a background agent's end.
func claudeSentText(rec map[string]any) (string, bool) {
	if boolean(rec, "isSidechain") || boolean(rec, "isMeta") || boolean(rec, "isCompactSummary") {
		return "", false
	}
	text := ""
	switch str(rec, "type") {
	case "user":
		msg := obj(rec, "message")
		for _, item := range arr(msg, "content") {
			if str(asObj(item), "type") == "tool_result" {
				return "", false
			}
		}
		text = claudePromptText(msg)
	case "queue-operation":
		text = str(rec, "content")
	}
	if strings.TrimSpace(text) == "" || isCommandRecord(text) || claudeInterruptRegex.MatchString(strings.TrimSpace(text)) {
		return "", false
	}
	if _, only := taskNotifications(text); only {
		return "", false
	}
	return WithoutPasteTags(text), true
}
