// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"testing"
)

const atRestSession = "11111111-2222-3333-4444-555555555555"

func appendRecords(t *testing.T, path string, lines ...string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	for _, line := range lines {
		if _, err := f.WriteString(line + "\n"); err != nil {
			t.Fatal(err)
		}
	}
}

// FR-CONV-003 (#3070): a run without hooks is written to only when its transcript shows it at its prompt: no call waits for
// its result (a permission question is one), and its turn ended.
func TestReaderAtRestNeedsNoPendingCallAndAClosedTurn(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "-work-demo", atRestSession+".jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	r, err := OpenAdapterSessionReader(MakeClaudeAdapter([]string{root}), path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":"List the files"},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:00.000Z"}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_9","name":"Bash","input":{"command":"ls"}}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:01.000Z"}`,
	)
	r.Poll()
	if readerAtRest(r) {
		t.Fatal("a call waits for its result and the agent is at rest")
	}
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_9","content":"a.txt"}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:02.000Z"}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"One file."}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:03.000Z"}`,
	)
	r.Poll()
	if readerAtRest(r) {
		t.Fatal("the turn has not ended and the agent is at rest")
	}
	appendRecords(t, path,
		`{"type":"system","subtype":"turn_duration","durationMs":2000,"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:04.000Z"}`,
	)
	r.Poll()
	if !readerAtRest(r) {
		t.Fatal("the turn ended with nothing pending and the agent is not at rest")
	}
}

// Nothing is claimed for a block the companion does not know.
func TestConversationAtRestIsFalseForAnUnknownBlock(t *testing.T) {
	if ConversationAtRest("no-such-block") {
		t.Fatal("a block without a session is at rest")
	}
}
