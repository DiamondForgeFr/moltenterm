// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"strings"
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
	if got := restOfReader(r); got != RestPending {
		t.Fatalf("a call waits for its result and the look is %q", got)
	}
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_9","content":"a.txt"}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:02.000Z"}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"One file."}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:03.000Z"}`,
	)
	r.Poll()
	if got := restOfReader(r); got != RestTurn {
		t.Fatalf("the turn has not ended and the look is %q", got)
	}
	appendRecords(t, path,
		`{"type":"system","subtype":"turn_duration","durationMs":2000,"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:04.000Z"}`,
	)
	r.Poll()
	if got := restOfReader(r); got != RestAtRest {
		t.Fatalf("the turn ended with nothing pending and the look is %q", got)
	}
}

// Claude Code ends some turns with a call that never gets its result (#3225): the agent is at its prompt all the same. A call
// made after that end still waits, even when the end is written after it.
func TestRestAfterATurnThatLeftACallWithoutAResult(t *testing.T) {
	root := t.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	path := filepath.Join(root, "-work-demo", atRestSession+".jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	call := func(id string, at string) string {
		return `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"` + id +
			`","name":"Bash","input":{"command":"ls"}}]},"sessionId":"` + atRestSession + `","timestamp":"` + at + `"}`
	}
	end := func(subtype string, at string) string {
		return `{"type":"system","subtype":"` + subtype + `","sessionId":"` + atRestSession + `","timestamp":"` + at + `"}`
	}
	for _, step := range []struct {
		name   string
		record string
		want   string
	}{
		{"a call waits", call("toolu_lost", "2026-10-04T10:05:01.000Z"), RestPending},
		{"its turn ended", end("turn_duration", "2026-10-04T10:05:04.000Z"), RestAtRest},
		{"a call of the next turn waits", call("toolu_next", "2026-10-04T10:06:00.000Z"), RestPending},
		{"the end of the turn before it is written late", end("stop_hook_summary", "2026-10-04T10:05:05.000Z"), RestPending},
		{"its own turn ended", end("stop_hook_summary", "2026-10-04T10:06:02.000Z"), RestAtRest},
	} {
		appendRecords(t, path, step.record)
		if got := restOfAdapter(adapter, path); got != step.want {
			t.Fatalf("%s: the look is %q, want %q", step.name, got, step.want)
		}
	}
}

// Nothing is claimed for a block the companion does not know.
func TestConversationRestIsUnknownForAnUnknownBlock(t *testing.T) {
	if got := ConversationRest("no-such-block"); got != RestUnknown {
		t.Fatalf("a block without a session is %q", got)
	}
}

// A session the hook reported before the agent wrote it shows no call, which is not the same as a session nobody knows.
func TestRestOfASessionNotWrittenYetIsNone(t *testing.T) {
	root := t.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	folder := filepath.Join(root, "-work-demo")
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(folder, atRestSession+".jsonl")
	if got := restOfAdapter(adapter, path); got != RestNone {
		t.Fatalf("a session not written yet is %q", got)
	}
	if got := restOfAdapter(adapter, filepath.Join(t.TempDir(), "elsewhere", atRestSession+".jsonl")); got != RestUnknown {
		t.Fatalf("a path outside the session folder is %q", got)
	}
}

// A transcript too long for one poll is read to its end: a call that waits for its result in the part one poll leaves unread
// is still a call that waits.
func TestRestReadsALongTranscriptToItsEnd(t *testing.T) {
	root := t.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	// The fixture ends on a call that waits for its result: it is closed first, so that the start of the transcript is at
	// rest and only its end tells otherwise.
	closing := []string{
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_4","content":"done"}]},"sessionId":"` + atRestSession + `","timestamp":"2026-10-04T10:02:00.000Z"}`,
		`{"type":"system","subtype":"turn_duration","durationMs":2000,"sessionId":"` + atRestSession + `","timestamp":"2026-10-04T10:02:01.000Z"}`,
	}
	short := filepath.Join(root, "-work-demo", atRestSession+".jsonl")
	copyFixture(t, "claude-session.jsonl", short)
	appendRecords(t, short, closing...)
	if got := restOfAdapter(adapter, short); got != RestAtRest {
		t.Fatalf("the start of the transcript is at rest and the look is %q", got)
	}

	path := filepath.Join(root, "-work-demo", "66666666-2222-3333-4444-555555555555.jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	appendRecords(t, path, closing...)
	padding := `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"` + strings.Repeat("x", 1000) +
		`"}]},"sessionId":"` + atRestSession + `","timestamp":"2026-10-04T10:05:00.000Z"}` + "\n"
	// More than one poll reads (readerMaxChunks chunks): a look that stops after one never reaches the call.
	lines := (2*readerMaxChunks*tailChunkMax)/len(padding) + 2000
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(strings.Repeat(padding, lines)); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	appendRecords(t, path,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_9","name":"Bash","input":{"command":"ls"}}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:01.000Z"}`,
	)
	if got := restOfAdapter(adapter, path); got != RestPending {
		t.Fatalf("a call waits at the end of a long transcript and the look is %q", got)
	}
}

// The look is read again when the transcript changed, and not when it did not: the several looks of one message read the file
// once.
func TestRestIsReadAgainOnlyWhenTheTranscriptChanged(t *testing.T) {
	root := t.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	path := filepath.Join(root, "-work-demo", atRestSession+".jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":"List the files"},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:00.000Z"}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_9","name":"Bash","input":{"command":"ls"}}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:01.000Z"}`,
	)
	if got := restOfAdapter(adapter, path); got != RestPending {
		t.Fatalf("a call waits for its result and the look is %q", got)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	key := restKey{size: info.Size(), mtime: info.ModTime().UnixNano()}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	if look, ok := cachedLook(resolved, key); !ok || look.Rest != RestPending {
		t.Fatalf("the look of an unchanged transcript is not kept: %q %v", look.Rest, ok)
	}
	// Planted: the transcript is not read while its size and time are the cached ones.
	keepLook(resolved, key, TranscriptLook{Rest: RestAtRest})
	if got := restOfAdapter(adapter, path); got != RestAtRest {
		t.Fatalf("an unchanged transcript was read again: %q", got)
	}
	keepLook(resolved, key, TranscriptLook{Rest: RestPending})
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_9","content":"a.txt"}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:02.000Z"}`,
		`{"type":"system","subtype":"turn_duration","durationMs":2000,"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:04.000Z"}`,
	)
	if got := restOfAdapter(adapter, path); got != RestAtRest {
		t.Fatalf("the transcript changed and the look is still %q", got)
	}
}

// Step 3 pages a transcript from its tail: one that is longer than tailFullReadMax is read from its last bytes, so its first turn
// is cut and holds results of calls the read never saw. The look still tells a call that waits, a turn that goes on and a
// prompt at rest from its end, whatever the start of the read.
func TestRestOfATranscriptReadFromItsTailWithAPartialFirstTurn(t *testing.T) {
	root := t.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	path := filepath.Join(root, "-work-demo", atRestSession+".jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_4","content":"done"}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:02:00.000Z"}`,
	)
	// A result whose call is before the read, then a long answer: the first records of the read are the end of a turn that
	// began before it.
	orphan := `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_before","content":"ok"}]},"sessionId":"` + atRestSession + `","timestamp":"2026-10-04T10:03:00.000Z"}` + "\n"
	answer := `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"` + strings.Repeat("x", 256*1024) +
		`"}]},"sessionId":"` + atRestSession + `","timestamp":"2026-10-04T10:03:01.000Z"}` + "\n"
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	for written := 0; written <= tailFullReadMax+tailStartBytes/2; written += len(orphan) + len(answer) {
		if _, err := f.WriteString(orphan + answer); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	appendRecords(t, path,
		`{"type":"system","subtype":"turn_duration","durationMs":2000,"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:04:00.000Z"}`,
	)
	if info, err := os.Stat(path); err != nil || info.Size() <= tailFullReadMax {
		t.Fatalf("the transcript must be longer than a full read to be read from its tail: %v", err)
	}
	if got := restOfAdapter(adapter, path); got != RestAtRest {
		t.Fatalf("a turn ended at the end of a transcript read from its tail and the look is %q", got)
	}
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":"Go on"},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:00.000Z"}`,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Looking."}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:01.000Z"}`,
	)
	if got := restOfAdapter(adapter, path); got != RestTurn {
		t.Fatalf("a turn goes on and the look is %q", got)
	}
	appendRecords(t, path,
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_tail","name":"Bash","input":{"command":"ls"}}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:02.000Z"}`,
	)
	if got := restOfAdapter(adapter, path); got != RestPending {
		t.Fatalf("a call waits for its result and the look is %q", got)
	}
	appendRecords(t, path,
		`{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_tail","content":"a.txt"}]},"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:03.000Z"}`,
		`{"type":"system","subtype":"turn_duration","durationMs":2000,"sessionId":"`+atRestSession+`","timestamp":"2026-10-04T10:05:04.000Z"}`,
	)
	if got := restOfAdapter(adapter, path); got != RestAtRest {
		t.Fatalf("the turn ended again and the look is %q", got)
	}
}
