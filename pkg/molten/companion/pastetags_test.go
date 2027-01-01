// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func pastedBlock(id string, text string) string {
	return "\n\n<pasted_content id=\"" + id + "\">\n" + text + "\n</pasted_content id=\"" + id + "\">\n"
}

func TestWithoutPasteTags(t *testing.T) {
	open, closing := `<pasted_content id="8cef">`, `</pasted_content id="8cef">`
	for _, c := range []struct{ name, text, want string }{
		{"no tag", "a <b>text</b>\n", "a <b>text</b>\n"},
		{"as recorded", pastedBlock("8cef", "Été, l'œuf d’hier 👩‍💻\n\n  - une ligne  avec deux espaces\n    une tabulation"),
			"Été, l'œuf d’hier 👩‍💻\n\n  - une ligne  avec deux espaces\n    une tabulation"},
		{"blank lines of its own", pastedBlock("8cef", "\n\na\n\n"), "\n\na\n\n"},
		{"words on both sides", "before" + pastedBlock("8cef", "a\nb") + "after", "before\na\nb\nafter"},
		{"two blocks and words between", "one" + pastedBlock("8cef", "a\nb") + "two" + pastedBlock("91aa", "c\nd") + "three", "one\na\nb\ntwo\nc\nd\nthree"},
		{"words on both sides, as recorded",
			"Answer only ok. Typed before \n\n<pasted_content id=\"4026\">\npasted one\npasted two\npasted three\npasted four\n</pasted_content id=\"4026\">\n\n typed after",
			"Answer only ok. Typed before \npasted one\npasted two\npasted three\npasted four\n typed after"},
		{"an empty line of the developer's after", "one" + pastedBlock("8cef", "a\nb") + "\n\ntwo", "one\na\nb\n\ntwo"},
		{"an empty line of the developer's before", "one\n" + pastedBlock("8cef", "a\nb") + "\ntwo", "one\n\na\nb\ntwo"},
		{"two blocks, one empty line between", strings.TrimSuffix(pastedBlock("8cef", "a\nb"), "\n") + pastedBlock("91aa", "c\nd"), "a\nb\nc\nd"},
		{"two blocks, an empty line of the developer's between", pastedBlock("8cef", "a\nb") + "\n" + pastedBlock("91aa", "c\nd"), "a\nb\n\nc\nd"},
		{"two blocks of one id", pastedBlock("8cef", "a\nb") + pastedBlock("8cef", "c\nd"), "a\nb\nc\nd"},
		{"no closing tag", "a\n" + open + "\nb", "a\n" + open + "\nb"},
		{"no opening tag", "a\n" + closing + "\nb", "a\n" + closing + "\nb"},
		{"another id", open + "\na\n</pasted_content id=\"91aa\">", open + "\na\n</pasted_content id=\"91aa\">"},
		{"closed first", closing + "\na\n" + open, closing + "\na\n" + open},
		{"in a line", "the tag " + open + "\na\n" + closing, "the tag " + open + "\na\n" + closing},
		{"closed in a line", open + "\na\n" + closing + " too", open + "\na\n" + closing + " too"},
		{"the developer's own tags inside", pastedBlock("8cef", "x\n<pasted_content id=\"1\">\ny\n</pasted_content id=\"1\">\nz"),
			"x\n<pasted_content id=\"1\">\ny\n</pasted_content id=\"1\">\nz"},
		{"a tag alone, then a block", open[:len(open)-2] + "x\">\na" + pastedBlock("8cef", "b"), open[:len(open)-2] + "x\">\na\nb"},
	} {
		if got := WithoutPasteTags(c.text); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// Every reader of a developer's message gives the words as they were written: the bubble, the line that waits for the agent, the
// topics, the session's title, and the messages that prove a send.
func TestPastedMessageIsReadAsWritten(t *testing.T) {
	const at = "2026-10-05T10:00:00.000Z"
	written := "Check the cart\n\n  - its total\n    its tax"
	queued := "Then the invoice\nand its date"
	recorded := pastedBlock("8cef", written)
	user := func(content any) map[string]any {
		return map[string]any{"type": "user", "uuid": "u1", "sessionId": "s1", "timestamp": at, "cwd": "/work/shop", "message": map[string]any{"role": "user", "content": content}}
	}
	for name, rec := range map[string]map[string]any{
		"a text":   user(recorded),
		"in parts": user([]any{map[string]any{"type": "text", "text": recorded}}),
		"untagged": user(written),
	} {
		var lines []string
		for _, r := range []map[string]any{rec,
			{"type": "queue-operation", "operation": "enqueue", "timestamp": at, "sessionId": "s1", "content": pastedBlock("8cef", queued)}} {
			line, err := json.Marshal(r)
			if err != nil {
				t.Fatal(err)
			}
			lines = append(lines, string(line))
		}
		path := filepath.Join(t.TempDir(), "s1.jsonl")
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0600); err != nil {
			t.Fatal(err)
		}

		sent, ok := (&sentCursor{}).read(path, 1, sentTailFirst, sentTailMost)
		if !ok || len(sent) != 2 || strings.TrimSpace(sent[0].Text) != written || sent[1].Text != queued {
			t.Errorf("%s: sent %+v", name, sent)
		}
		if head := claudeHead(path); head.prompt != titleOf(written) {
			t.Errorf("%s: the title is %q", name, head.prompt)
		}

		s := MakeSession()
		s.keepTimeline()
		adapter := &ClaudeAdapter{}
		for _, line := range lines {
			var r map[string]any
			if err := json.Unmarshal([]byte(line), &r); err != nil {
				t.Fatal(err)
			}
			adapter.Parse(r, s)
		}
		shown := map[string]string{}
		for _, turn := range s.Timeline().turns {
			for _, item := range turn.items {
				shown[item.Kind] = item.Text
			}
		}
		if shown[ConvUser] != written || shown[ConvQueued] != queued {
			t.Errorf("%s: the conversation shows %q", name, shown)
		}
		for _, p := range s.prompts {
			if strings.Contains(p.Text, "pasted_content") {
				t.Errorf("%s: a topic is %q", name, p.Text)
			}
		}
		if len(s.prompts) == 0 {
			t.Errorf("%s: no topic", name)
		}
	}
}

// A pasted end of a background agent is a text the developer shows, and no end.
func TestPastedNotificationIsAMessage(t *testing.T) {
	note := "<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>"
	rec := map[string]any{"type": "user", "message": map[string]any{"content": note}}
	if _, ok := claudeSentText(rec); ok {
		t.Error("the CLI's own notification is taken for a message")
	}
	rec["message"] = map[string]any{"content": pastedBlock("8cef", note)}
	if text, ok := claudeSentText(rec); !ok || text != note {
		t.Errorf("the pasted one is %q, %v", text, ok)
	}
}
