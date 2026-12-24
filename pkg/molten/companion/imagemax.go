// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"os"
)

// The highest "[Image #N]" a session has had (FR-CONV-003, #3070, AC-7). The conversation view pastes an image's path and
// waits for the agent to draw a placeholder; one is new only when its number is above every number the session already used,
// and the transcript is where those are written (the imagePasteIds of each message of the developer).

const (
	// imageMaxScanBytes: a transcript longer than this is not read for it; the answer is then "not known", which makes the
	// message wait rather than guess.
	imageMaxScanBytes = 512 * 1024 * 1024
)

var imagePasteIdsMarker = []byte(`"imagePasteIds"`)

// ConversationImageMax is the highest placeholder number the transcript of the agent running in a block holds, and whether it
// could be told: a transcript that is not Claude Code's, not known for certain, too long or unreadable is not. A transcript
// the agent has not written yet holds none.
func ConversationImageMax(blockId string) (int, bool) {
	agent, path, ok := LinkedSession(blockId)
	if !ok || path == "" {
		return 0, false
	}
	adapter, isClaude := AdapterFor(agent).(*ClaudeAdapter)
	if !isClaude {
		return 0, false
	}
	resolved, pending, err := ValidateReportedSessionPath(adapter, path)
	if err != nil {
		return 0, false
	}
	if pending {
		return 0, true
	}
	return claudeImageMax(resolved)
}

func claudeImageMax(path string) (int, bool) {
	info, err := os.Stat(path)
	if err != nil || info.Size() > imageMaxScanBytes {
		return 0, false
	}
	highest := 0
	err = scanTranscript(path, func(line []byte) bool {
		if !containsAny(line, [][]byte{imagePasteIdsMarker}) {
			return true
		}
		var rec map[string]any
		if json.Unmarshal(line, &rec) != nil || str(rec, "type") != "user" || boolean(rec, "isSidechain") {
			return true
		}
		for _, n := range claudePasteIds(rec) {
			highest = max(highest, n)
		}
		return true
	})
	return highest, err == nil
}
