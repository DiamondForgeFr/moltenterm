// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"encoding/json"
	"strings"
)

// What the developer sent, as the agent recorded it (#3197): the proof that a message left the prompt, whoever pressed Enter, and
// what the agent made of it. Only the end of the transcript is read: as much of it as goes back to the time asked about.

const (
	sentTailFirst = 256 * 1024
	// sentTailMost bounds the read: a message with images holds them in its record. What is older is not looked for.
	sentTailMost = 64 * 1024 * 1024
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
	return sentSince(path, since, sentTailFirst, sentTailMost)
}

func sentSince(path string, since int64, first int64, most int64) ([]SentMessage, bool) {
	for size := first; ; size *= 4 {
		size = min(size, most)
		tail, err := readFileTail(path, size)
		if err != nil {
			return nil, false
		}
		lines := splitLines(tail)
		whole := int64(len(tail)) < size
		if !whole {
			// The first line may be the end of one.
			lines = lines[1:]
		}
		if whole || size >= most || (len(lines) > 0 && startsBefore(lines, since)) {
			return sentIn(lines, since), true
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

func sentIn(lines [][]byte, since int64) (rtn []SentMessage) {
	// taken: the next message comes from the CLI's queue.
	taken := false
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
	return rtn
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
	return text, true
}
