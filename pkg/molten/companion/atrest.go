// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

// ConversationAtRest tells whether the transcript of the agent running in a block shows it at its prompt: its last turn
// ended and no call waits for its result (a permission question is a pending call). The conversation view's message reads
// it for a run whose hooks report no states (FR-CONV-003, #3070): without hooks, the transcript is the only sign that the
// agent is not in the middle of something. False whenever the transcript is not known for certain (a guessed link counts
// for nothing, LinkedSession), cannot be read, or shows anything open.
func ConversationAtRest(blockId string) bool {
	agent, path, ok := LinkedSession(blockId)
	if !ok || path == "" {
		return false
	}
	r, err := OpenSessionReader(agent, path)
	if err != nil {
		return false
	}
	defer r.Close()
	if _, err := r.Poll(); err != nil {
		return false
	}
	return readerAtRest(r)
}

func readerAtRest(r *SessionReader) bool {
	return r.PendingCalls() == 0 && !r.TurnOpen()
}
