// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"path/filepath"
	"testing"
	"time"
)

// The fourth round of #3097 (findings-3097-4): what closes a dialog the agent drew is a record of the conversation, dated
// after its footer was seen, never the transcript file's time. Claude Code writes book-keeping records at any time, and the
// call of a question still open is not in the file.

const dialogSession = "77777777-2222-3333-4444-555555555555"

// dialogFooterAt: when the screen showed the dialog's footer, in the tests below.
var dialogFooterAt = time.Date(2026, 10, 4, 10, 10, 0, 0, time.UTC).UnixMilli()

func dialogRecord(body string, at string) string {
	stamp := ""
	if at != "" {
		stamp = `,"timestamp":"2026-10-04T` + at + `.000Z"`
	}
	return `{` + body + `,"sessionId":"` + dialogSession + `"` + stamp + `}`
}

// dialogTranscript is a transcript at rest, then a message the agent works on: it calls calls (ids, Bash), then draws a
// question whose own call it has not written.
func dialogTranscript(t *testing.T, calls ...string) (Adapter, string) {
	t.Helper()
	root := t.TempDir()
	adapter := MakeClaudeAdapter([]string{root})
	path := filepath.Join(root, "-work-demo", dialogSession+".jsonl")
	copyFixture(t, "claude-session.jsonl", path)
	appendRecords(t, path,
		dialogRecord(`"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_4","content":"done"}]}`, "10:02:00"),
		dialogRecord(`"type":"system","subtype":"turn_duration","durationMs":2000`, "10:02:01"),
		dialogRecord(`"type":"user","uuid":"u1","message":{"role":"user","content":"Check the invoice totals"}`, "10:09:00"),
		dialogRecord(`"type":"assistant","uuid":"a1","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Let me look."}]}`, "10:09:01"),
	)
	for _, id := range calls {
		appendRecords(t, path,
			dialogRecord(`"type":"assistant","uuid":"a-`+id+`","message":{"id":"msg_1","role":"assistant","content":[{"type":"tool_use","id":"`+id+`","name":"Bash","input":{"command":"ls"}}]}`, "10:09:02"),
		)
	}
	return adapter, path
}

func dialogEnded(look TranscriptLook) bool {
	return look.DialogEndAt > dialogFooterAt
}

func resultEnded(look TranscriptLook) bool {
	return look.ResultEndAt > dialogFooterAt
}

// Test 1: an open dialog, then Claude Code's book-keeping records written after the footer: no record that ends it.
func TestBookKeepingRecordsEndNoDialog(t *testing.T) {
	adapter, path := dialogTranscript(t)
	appendRecords(t, path,
		dialogRecord(`"type":"ai-title","aiTitle":"Invoice totals"`, "10:10:05"),
		dialogRecord(`"type":"last-prompt","lastPrompt":"Check the invoice totals"`, "10:10:06"),
		dialogRecord(`"type":"mode","mode":"default"`, "10:10:07"),
		dialogRecord(`"type":"api-request-route","route":"default"`, "10:10:08"),
		dialogRecord(`"type":"custom-title","customTitle":"Invoices"`, "10:10:09"),
	)
	look := lookOfAdapter(adapter, path)
	if look.Rest != RestTurn || dialogEnded(look) || resultEnded(look) {
		t.Fatalf("book-keeping after the footer: %+v", look)
	}
}

// Test 2: the result of a parallel call, written while the dialog is open. With another call of the message still open it
// is no sign at all; alone, it is only the sign that needs the agent to rest (ResultEndAt), never the one that ends a dialog
// by itself.
func TestAParallelCallsResultIsNoDialogEnd(t *testing.T) {
	adapter, path := dialogTranscript(t, "toolu_a", "toolu_b")
	appendRecords(t, path,
		dialogRecord(`"type":"user","uuid":"r-a","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_a","content":"a.txt"}]}`, "10:10:05"),
	)
	look := lookOfAdapter(adapter, path)
	if look.Rest != RestPending || dialogEnded(look) || resultEnded(look) {
		t.Fatalf("one of two parallel calls answered: %+v", look)
	}

	adapter, path = dialogTranscript(t, "toolu_a")
	appendRecords(t, path,
		dialogRecord(`"type":"user","uuid":"r-a","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_a","content":"a.txt"}]}`, "10:10:05"),
	)
	look = lookOfAdapter(adapter, path)
	if look.Rest != RestTurn || dialogEnded(look) || !resultEnded(look) {
		t.Fatalf("the only parallel call answered: %+v", look)
	}

	// A result whose call the read never saw tells nothing of the calls made with it.
	adapter, path = dialogTranscript(t)
	appendRecords(t, path,
		dialogRecord(`"type":"user","uuid":"r-x","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_unseen","content":"a.txt"}]}`, "10:10:05"),
	)
	if look = lookOfAdapter(adapter, path); resultEnded(look) || dialogEnded(look) {
		t.Fatalf("a result whose call was not read: %+v", look)
	}
}

// Test 3: "No" or Escape in the question: Claude Code writes the refused call, its result and the interruption, after the
// footer. The interruption ends the dialog; so does a command's record (/model), and the turn's end.
func TestTheInterruptionACommandOrTheTurnsEndEndsADialog(t *testing.T) {
	question := dialogRecord(`"type":"assistant","uuid":"a-q","message":{"id":"msg_1","role":"assistant","content":[{"type":"tool_use","id":"toolu_q","name":"AskUserQuestion","input":{"questions":[]}}]}`, "10:09:03")
	refused := dialogRecord(`"type":"user","uuid":"r-q","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_q","is_error":true,"content":"The user doesn't want to proceed with this tool use."}]}`, "10:10:05")
	for _, tc := range []struct {
		name    string
		records []string
	}{
		{"no", []string{question, refused,
			dialogRecord(`"type":"user","uuid":"i-q","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}`, "10:10:05")}},
		{"escape", []string{question, refused,
			dialogRecord(`"type":"user","uuid":"i-q","message":{"role":"user","content":"[Request interrupted by user]"}`, "10:10:06")}},
		{"the refusal and the interruption in one record", []string{question,
			dialogRecord(`"type":"user","uuid":"r-q","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_q","is_error":true,"content":"Rejected."},{"type":"text","text":"[Request interrupted by user for tool use]"}]}`, "10:10:05")}},
		{"a command's record", []string{
			dialogRecord(`"type":"system","subtype":"local_command","uuid":"c1","content":"<local-command-stdout>Kept model as Default</local-command-stdout>"`, "10:10:05")}},
		{"the turn's end", []string{
			dialogRecord(`"type":"system","subtype":"turn_duration","durationMs":2000`, "10:10:05")}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			adapter, path := dialogTranscript(t)
			appendRecords(t, path, tc.records...)
			look := lookOfAdapter(adapter, path)
			if !dialogEnded(look) || (look.Rest != RestAtRest && look.Rest != RestTurn) {
				t.Fatalf("%s: %+v", tc.name, look)
			}
		})
	}
	// A meta record of the CLI's is not the developer's: it ends nothing.
	adapter, path := dialogTranscript(t)
	appendRecords(t, path,
		dialogRecord(`"type":"user","uuid":"m1","isMeta":true,"message":{"role":"user","content":"<command-name>/model</command-name>"}`, "10:10:05"),
	)
	if look := lookOfAdapter(adapter, path); dialogEnded(look) {
		t.Fatalf("a meta record: %+v", look)
	}
}

// Test 4: records dated before the footer and written after it, or not dated at all, prove nothing.
func TestARecordDatedBeforeTheFooterEndsNoDialog(t *testing.T) {
	adapter, path := dialogTranscript(t, "toolu_a")
	appendRecords(t, path,
		dialogRecord(`"type":"user","uuid":"r-a","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_a","content":"a.txt"}]}`, "10:09:30"),
		dialogRecord(`"type":"user","uuid":"i-1","message":{"role":"user","content":"[Request interrupted by user]"}`, "10:09:31"),
		dialogRecord(`"type":"system","subtype":"local_command","uuid":"c1","content":"<local-command-stdout>ok</local-command-stdout>"`, ""),
	)
	look := lookOfAdapter(adapter, path)
	if dialogEnded(look) || resultEnded(look) {
		t.Fatalf("records dated before the footer: %+v", look)
	}
	if look.DialogEndAt == 0 || look.ResultEndAt == 0 {
		t.Fatalf("the records were not read: %+v", look)
	}
}
