// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// Where each message stands, whatever part of the transcript is read at once: whole, or line by line as it is written.
func TestSentMessagesInTheQueue(t *testing.T) {
	user := func(text string) string { return `"type":"user","message":{"role":"user","content":"` + text + `"}` }
	queue := func(op string, text string) string {
		if text != "" {
			text = `,"content":"` + text + `"`
		}
		return `"type":"queue-operation","operation":"` + op + `"` + text
	}
	read := func(text string) string {
		return `"type":"attachment","attachment":{"type":"queued_command","prompt":"` + text + `"}`
	}
	readBlocks := func(text string) string {
		return `"type":"attachment","attachment":{"type":"queued_command","prompt":[{"type":"text","text":"` + text +
			`"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}],"imagePasteIds":[5]}`
	}
	const note = `<task-notification>\n<task-id>a</task-id>\n</task-notification>`
	for _, c := range []struct {
		name    string
		records []string
		want    []string
	}{
		{"read at once", []string{user("one")}, []string{"one:"}},
		{"waits", []string{user("one"), queue("enqueue", "two")}, []string{"one:", "two:held"}},
		{"read after the turn", []string{queue("enqueue", "two"), queue("dequeue", ""), user("two")}, []string{"two:taken"}},
		{"left the queue, not read yet", []string{queue("enqueue", "two"), queue("dequeue", "")}, []string{"two:left"}},
		{"read between two steps", []string{queue("enqueue", "two"), queue("remove", ""), read("two")}, []string{"two:taken"}},
		{"taken out of the queue", []string{queue("enqueue", "two"), queue("remove", "")}, []string{"two:left"}},
		{"taken out, then written again", []string{queue("enqueue", "two"), queue("remove", ""), user("two")}, []string{"two:left", "two:"}},
		{"back in the prompt", []string{queue("enqueue", "two"), queue("popAll", "two")}, []string{"two:back"}},
		{"back, then sent again", []string{queue("enqueue", "two"), queue("popAll", ""), queue("enqueue", "two")}, []string{"two:back", "two:held"}},
		{"two, one read", []string{queue("enqueue", "two"), queue("enqueue", "three"), queue("dequeue", ""), user("two")}, []string{"two:taken", "three:held"}},
		{"two that go as one", []string{queue("enqueue", "two"), queue("enqueue", "three"), queue("dequeue", ""), queue("dequeue", ""), user(`two\nthree`)},
			[]string{"two:taken", "three:taken"}},
		{"a background agent ended first", []string{queue("enqueue", note), queue("enqueue", "two"), queue("dequeue", ""), user(note)}, []string{"two:held"}},
		{"a background agent ended after, and is read first", []string{queue("enqueue", "two"), queue("enqueue", note), queue("dequeue", ""), user(note)}, []string{"two:held"}},
		{"a background agent's end, read in the turn", []string{queue("enqueue", "two"), queue("enqueue", note), queue("remove", note), read(note)}, []string{"two:held"}},
		{"with an image", []string{queue("enqueue", "[Image #5] two"), queue("remove", ""), read("[Image #5] two")}, []string{"[Image #5] two:taken"}},
		{"with an image, read as blocks", []string{queue("enqueue", "[Image #5] two"), queue("remove", ""), readBlocks("[Image #5] two")}, []string{"[Image #5] two:taken"}},
		{"with an image that one record names", []string{queue("enqueue", "[Image #5] two"), queue("remove", ""), readBlocks("two")}, []string{"[Image #5] two:taken"}},
		{"with an image, and no words in the queue", []string{queue("enqueue", ""), queue("remove", ""), readBlocks("[Image #5] two")}, []string{"[Image #5] two:taken"}},
		{"with an image, read after the turn", []string{queue("enqueue", "[Image #5] two"), queue("dequeue", ""), user("[Image #5] two")}, []string{"[Image #5] two:taken"}},
		{"a message after a background agent's end", []string{queue("enqueue", note), queue("dequeue", ""), user(note), user("two")}, []string{"two:"}},
	} {
		path := filepath.Join(t.TempDir(), "s.jsonl")
		grown, file := &sentCursor{}, ""
		var got, whole []string
		shown := func(c *sentCursor) (rtn []string) {
			sent, ok := c.read(path, 1, sentTailFirst, sentTailMost)
			if !ok {
				t.Fatalf("%s: not read", c.path)
			}
			for _, m := range sent {
				rtn = append(rtn, m.Text+":"+m.Queue)
			}
			return rtn
		}
		for i, record := range c.records {
			line := sentRecord(i+1, record)
			// The line comes in two parts.
			for _, part := range []string{strings.TrimSuffix(line, "\n"), "\n"} {
				file += part
				if err := os.WriteFile(path, []byte(file), 0600); err != nil {
					t.Fatal(err)
				}
				got, whole = shown(grown), shown(&sentCursor{})
				if !slices.Equal(got, whole) {
					t.Errorf("%s: %q as it grows, %q whole", c.name, got, whole)
				}
			}
		}
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// What is forgotten of a long transcript is never what the queue holds.
func TestSentLogTrim(t *testing.T) {
	l := sentLog{sent: []SentMessage{{At: 1, Text: "a"}, {At: 2, Text: "b", Queue: QueueHeld}, {At: 3, Text: "c"}, {At: 9, Text: "d"}}, waiting: []int{notMessage, 1}, popped: notMessage}
	l.trim(9)
	if len(l.sent) != 3 || l.sent[l.waiting[1]].Text != "b" {
		t.Errorf("the message that waits was forgotten: %+v", l)
	}
	l.waiting = nil
	l.trim(9)
	if len(l.sent) != 1 || l.sent[0].Text != "d" {
		t.Errorf("kept %+v", l.sent)
	}
}
