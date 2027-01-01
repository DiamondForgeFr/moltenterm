// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The end of a menu that the agent's output does not tell (#3221). Claude Code redraws only the cells that changed, so the
// footer of its prompt may never come whole again after a menu, and its hooks say nothing of one: every message was then
// refused for good. A window reads the rendered screen, where the prompt is whole, and says that it is back.
//
// Its word ends a menu only when it is about now, and when the keys agree:
//   - a key that closes was typed since the menu opened, and since the last footer of a menu was drawn (two levels left by one
//     Escape draw the first one's footer again, and stay open);
//   - nothing was printed or typed in the terminal since the window asked for the mark it gives back, and the run is the same.
//     The window reads the screen after it has the mark, once the terminal drew all it was given (live-proof.ts);
//   - the agent rests: while it works or waits, a question or a permission may be on its screen.
//
// A question and a permission that the gate holds are refused on their own, whatever is said here.

// must match frontend/moltenterm-shell/conversation/composer/composer-wire.ts
const ConversationPromptCommand = "moltenconvprompt"

// PromptSeen is a window's word that it reads the agent's prompt on the rendered screen. Mark: the one it was given before it
// read the screen, "" to ask for it.
type PromptSeen struct {
	BlockId string `json:"blockid"`
	Mark    string `json:"mark,omitempty"`
}

// PromptSeenAnswer: open tells that a menu still counts as open; mark is what the window gives back after it read the screen
// again, "" when nothing it says would end the menu now.
type PromptSeenAnswer struct {
	Open bool   `json:"open,omitempty"`
	Mark string `json:"mark,omitempty"`
}

// moveLocked counts what was printed and typed in a terminal: two events of one millisecond are told apart.
func (w *inputWatch) moveLocked(blockId string) {
	w.moves[blockId]++
}

func (m *menuTrack) leftByKey() bool {
	return (!m.isOpen || m.closed) && m.closedMove > m.textMove
}

func (w *inputWatch) promptSeen(blockId string, mark string) PromptSeenAnswer {
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		return PromptSeenAnswer{}
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	m := &w.paneLocked(blockId, run).menu
	m.hooked(run)
	if !m.isOpen && !m.text {
		return PromptSeenAnswer{}
	}
	if !m.leftByKey() || run.State == molten.AgentStateWaiting || run.State == molten.AgentStateWorking {
		return PromptSeenAnswer{Open: true}
	}
	now := fmt.Sprintf("%d:%d:%d", run.Started, run.Pid, w.moves[blockId])
	if mark != now {
		return PromptSeenAnswer{Open: true, Mark: now}
	}
	m.isOpen, m.text = false, false
	return PromptSeenAnswer{}
}
