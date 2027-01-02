// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import "testing"

// #3250: an interruption dated ahead, and then the next message: the dialog it ended did not end after that message.
func TestADialogEndsNoLaterThanTheNextRecord(t *testing.T) {
	adapter, path := dialogTranscript(t, "toolu_a")
	appendRecords(t, path,
		dialogRecord(`"type":"user","uuid":"r-a","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_a","is_error":true,"content":"rejected"}]}`, "10:20:00"),
		dialogRecord(`"type":"user","uuid":"i-a","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}`, "10:20:00"),
	)
	if look := lookOfAdapter(adapter, path); !dialogEnded(look) || !resultEnded(look) {
		t.Fatalf("the interruption ends the dialog: %+v", look)
	}
	appendRecords(t, path,
		dialogRecord(`"type":"user","uuid":"u2","message":{"role":"user","content":"Now the receipts"}`, "10:09:30"),
	)
	if look := lookOfAdapter(adapter, path); look.Rest == RestUnknown || dialogEnded(look) || resultEnded(look) {
		t.Fatalf("a dialog drawn after the next message: %+v", look)
	}
}
