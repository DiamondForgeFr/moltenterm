// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/agentquestion"
)

// FR-CONV-003 (#3070): Brokk's talk window and the conversation view's field answer a question through one package. An
// answer is as long as the talk takes a message, so a question one of them accepts the other accepts.
func TestAnAnswerIsAsLongAsAMessageOfTheTalk(t *testing.T) {
	t.Parallel()
	if agentquestion.MaxAnswer != MaxTextLength {
		t.Fatalf("an answer takes %d characters, a message of the talk %d", agentquestion.MaxAnswer, MaxTextLength)
	}
}
