// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func sentRecord(second int, rest string) string {
	return fmt.Sprintf(`{"uuid":"u%d","sessionId":"s","timestamp":"2026-12-01T10:00:%02d.000Z",%s}`, second, second, rest) + "\n"
}

// Only what the developer sent counts, once, at the time they sent it.
func TestSentMessages(t *testing.T) {
	user := func(content string) string {
		return `"type":"user","message":{"role":"user","content":` + content + `}`
	}
	queue := func(op string, content string) string {
		return `"type":"queue-operation","operation":"` + op + `"` + content
	}
	text := sentRecord(1, user(`"before"`)) +
		sentRecord(2, queue("enqueue", `,"content":"waits since before"`)) +
		sentRecord(10, user(`"do it\n\nnow"`)) +
		sentRecord(11, user(`[{"type":"text","text":"[Image #5] look"},{"type":"image","source":{}}]`)) +
		sentRecord(12, user(`[{"type":"tool_result","tool_use_id":"x","content":"do it"}]`)) +
		sentRecord(13, `"isMeta":true,`+user(`"meta"`)) +
		sentRecord(14, `"isSidechain":true,`+user(`"a sub-agent's"`)) +
		sentRecord(15, `"isCompactSummary":true,`+user(`"a summary"`)) +
		sentRecord(16, user(`"<command-name>/clear</command-name>"`)) +
		sentRecord(17, user(`[{"type":"text","text":"[Request interrupted by user]"}]`)) +
		sentRecord(18, user(`"<task-notification>\n<task-id>a</task-id>\n</task-notification>"`)) +
		sentRecord(19, queue("dequeue", "")) +
		sentRecord(20, user(`"waits since before"`)) +
		sentRecord(21, queue("enqueue", `,"content":"and a test"`)) +
		sentRecord(22, queue("remove", "")) +
		sentRecord(23, `"type":"attachment","attachment":{"type":"queued_command","prompt":"and a test"}`) +
		sentRecord(24, user(`"last"`)) +
		`{"type":"user","timesta`
	path := filepath.Join(t.TempDir(), "s.jsonl")
	since := parseTime("2026-12-01T10:00:10.000Z")
	want := []string{"do it\n\nnow", "[Image #5] look", "and a test", "last"}
	for _, c := range []struct {
		name   string
		before string
		first  int64
	}{
		{"read whole", "", sentTailFirst},
		{"read from its end", strings.Repeat(sentRecord(0, `"type":"assistant","message":{"role":"assistant","content":"a long answer"}`), 200), 64},
	} {
		if err := os.WriteFile(path, []byte(c.before+text), 0600); err != nil {
			t.Fatal(err)
		}
		sent, ok := (&sentCursor{}).read(path, since, c.first, sentTailMost)
		var got []string
		for _, m := range sent {
			if m.At < since {
				t.Errorf("%s: %q is older", c.name, m.Text)
			}
			got = append(got, m.Text)
		}
		if !ok || !slices.Equal(got, want) {
			t.Errorf("%s: %q, want %q", c.name, got, want)
		}
	}
	if _, ok := (&sentCursor{}).read(path+"x", since, sentTailFirst, sentTailMost); ok {
		t.Errorf("a transcript that is not there was read")
	}
}

// A transcript that grew is read from where the last reading ended, and tells the same as one read whole.
func TestSentMessagesGoOn(t *testing.T) {
	user := func(second int, text string) string {
		return sentRecord(second, `"type":"user","message":{"role":"user","content":"`+text+`"}`)
	}
	path := filepath.Join(t.TempDir(), "s.jsonl")
	at := func(second int) int64 { return parseTime(fmt.Sprintf("2026-12-01T10:00:%02d.000Z", second)) }
	c, file := &sentCursor{}, ""
	expect := func(name string, since int64, from int64, want ...string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(file), 0600); err != nil {
			t.Fatal(err)
		}
		if c.file != nil && c.offset != from {
			t.Errorf("%s: it goes on from %d, want %d", name, c.offset, from)
		}
		read := func(c *sentCursor) (texts []string) {
			sent, ok := c.read(path, since, 64, sentTailMost)
			if !ok {
				t.Errorf("%s: not read", name)
			}
			for _, m := range sent {
				texts = append(texts, m.Text)
			}
			return texts
		}
		if got, whole := read(c), read(&sentCursor{}); !slices.Equal(got, want) || !slices.Equal(whole, want) {
			t.Errorf("%s: %q, read whole %q, want %q", name, got, whole, want)
		}
	}
	file = user(1, "before") + user(10, "one")
	expect("first", at(5), 0, "one")
	before := int64(len(file))
	file += sentRecord(11, `"type":"queue-operation","operation":"enqueue","content":"two"`) + sentRecord(12, `"type":"queue-operation","operation":"dequeue"`)
	expect("waits in the queue", at(5), before, "one", "two")
	before = int64(len(file))
	file += user(13, "two") + strings.TrimSuffix(user(14, "three"), "\n")
	expect("taken from it, and a line with no end yet", at(5), before, "one", "two", "three")
	before += int64(len(user(13, "two")))
	file += "\n"
	expect("the line ended", at(5), before, "one", "two", "three")
	before = int64(len(file))
	file += user(15, "four")[:40]
	expect("half a line", at(12), before, "three")
	expect("the same from before", at(5), before, "one", "two", "three")
	expect("older", at(0), before, "before", "one", "two", "three")
	file = user(20, "another")
	before = c.offset
	expect("a shorter transcript", at(5), before, "another")
}
