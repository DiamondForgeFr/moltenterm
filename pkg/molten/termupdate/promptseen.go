// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"log"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The end of a menu that the agent's output does not tell (#3221). Claude Code redraws only the cells that changed, so the
// footer of its prompt may never come whole again after a menu, and its hooks say nothing of one: every message was then
// refused for good. A window reads the rendered screen, where the prompt is whole, and says that it is back.
//
// Its word ends a menu only when it is about now, and when the keys agree:
//   - a person typed a key since the menu opened. Any key: a letter or a digit chooses in some menus, and closes them. Where a
//     footer of a menu was drawn after that key, the agent drew something else since: a menu may draw its footer once more
//     while the key that closes it is on its way;
//   - no key was typed and no footer of a menu drawn since the window asked for the mark it gives back, and the run is the same.
//     The window reads the screen after it has the mark, once the terminal drew all it was given (live-proof.ts). What else is
//     printed meanwhile opens no menu, and may never stop: the counts of background agents, the line of a turn;
//   - the agent does not wait: a question or a permission is then on its screen. It may work: its prompt stands there whole all
//     the same, and a dialog that came after the mark is known as for any message it queues (its hook, its footer, the gate).
//
// Background agents leave the run's state alone: it is the main session's (AgentRunInfo.State).
//
// A question and a permission that the gate holds are refused on their own, whatever is said here.

// must match frontend/moltenterm-shell/conversation/composer/composer-wire.ts
const ConversationPromptCommand = "moltenconvprompt"

// echoWaitMs: a text that does not show in the agent's prompt after this time is not in it.
const echoWaitMs = 3000

// What the last word came to, for the log: codes only.
const (
	menuWordNoKey = "nokey"
	menuWordWaits = "waits"
	menuWordMoved = "moved"
	menuWordEcho  = "echo"
	menuWordEnds  = "ends"
)

// PromptSeen is a window's word that it reads the agent's prompt on the rendered screen. Mark: the one it was given before it
// read the screen, "" to ask for it. Empty: the prompt it read holds nothing.
type PromptSeen struct {
	BlockId string `json:"blockid"`
	Mark    string `json:"mark,omitempty"`
	Empty   bool   `json:"empty,omitempty"`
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

// actLocked counts what may open or change a menu: a key, or a footer of one.
func (w *inputWatch) actLocked(blockId string) {
	w.acts[blockId]++
}

func (m *menuTrack) leftByKey(now int64) bool {
	since := m.shownMove
	if m.isOpen {
		since = m.openMove
	}
	return m.keyMove > since && (m.keyMove > m.textMove || m.drawnMove > m.textMove || now-m.textAt >= echoWaitMs)
}

// key notes a key of a person's. Before the menu was left, one letter chooses in it; any other text may be for the prompt.
func (m *menuTrack) key(data []byte, closes bool, move int64, now int64) {
	writes := writesText(data)
	m.inPrompt = writes && (len(data) != 1 || m.endMove > max(m.textMove, m.openMove))
	m.keyMove, m.keyAt = move, now
	if writes || closes {
		m.endMove = move
	}
}

// echoed: the last key of a person's had the time to show on the screen, so a prompt read as empty holds nothing of it. What
// was printed since says so of a key that closes or chooses, but not of a text: it may be the end of the menu being drawn. Nor
// where the agent may put a text back in its prompt: an earlier message chosen in a list, or the one of a turn that was stopped.
func (m *menuTrack) echoed(now int64, working bool) bool {
	return now-m.keyAt >= echoWaitMs || !m.inPrompt && !m.rewinds && !working && m.drawnMove > m.keyMove
}

// said notes what a word came to, and logs it when it changed, or ended a menu: a window asks again every few seconds.
func (m *menuTrack) said(blockId string, verdict string) {
	if m.word == verdict && verdict != menuWordEnds {
		return
	}
	m.word = verdict
	log.Printf("molten: the prompt seen in block %s: %s\n", blockId, verdict)
}

func (w *inputWatch) promptSeen(word PromptSeen) PromptSeenAnswer {
	run, ok := w.runOf(word.BlockId)
	if !ok || !run.Running {
		return PromptSeenAnswer{}
	}
	answer, emptied := w.promptSeenLocked(run, word)
	if emptied != nil {
		emptied(false)
	}
	return answer
}

// seenEmpty: the watch took the keys typed in the menu for a draft; the prompt on the screen holds nothing.
func (p *paneInput) seenEmpty() {
	p.known, p.draft, p.foreign, p.holds = true, false, false, false
	p.counted, p.chars, p.lines = true, 0, false
	p.restored, p.restoredForeign, p.imageDoubt = false, false, 0
	p.line = lineTracker{}
}

// promptSeenLocked also returns the owner to tell that the prompt is empty.
func (w *inputWatch) promptSeenLocked(run molten.AgentRunInfo, word PromptSeen) (PromptSeenAnswer, func(bool)) {
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(word.BlockId, run)
	m := &p.menu
	m.hooked(run)
	if !m.isOpen && !m.text {
		return PromptSeenAnswer{}, nil
	}
	at := w.now().UnixMilli()
	if run.State == molten.AgentStateWaiting {
		m.said(word.BlockId, menuWordWaits)
		return PromptSeenAnswer{Open: true}, nil
	}
	if !m.leftByKey(at) {
		m.said(word.BlockId, menuWordNoKey)
		return PromptSeenAnswer{Open: true}, nil
	}
	mark := fmt.Sprintf("%d:%d:%d", run.Started, run.Pid, w.acts[word.BlockId])
	if word.Mark != mark {
		if word.Mark != "" {
			m.said(word.BlockId, menuWordMoved)
		}
		return PromptSeenAnswer{Open: true, Mark: mark}, nil
	}
	// An empty prompt that may only not show its text yet is read again: the menu stays open until then.
	if word.Empty && !m.echoed(at, run.State == molten.AgentStateWorking) {
		m.said(word.BlockId, menuWordEcho)
		return PromptSeenAnswer{Open: true, Mark: mark}, nil
	}
	m.said(word.BlockId, menuWordEnds)
	m.isOpen, m.text = false, false
	if !word.Empty {
		return PromptSeenAnswer{}, nil
	}
	p.seenEmpty()
	return PromptSeenAnswer{}, w.ownWatch[word.BlockId]
}
