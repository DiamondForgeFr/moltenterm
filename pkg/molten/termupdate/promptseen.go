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
//   - a person typed a key since the menu opened, and since the last footer of a menu was drawn (two levels left by one Escape
//     draw the first one's footer again, and stay open). Any key: a letter or a digit chooses in some menus, and closes them;
//   - nothing was printed or typed in the terminal since the window asked for the mark it gives back, and the run is the same.
//     The window reads the screen after it has the mark, once the terminal drew all it was given (live-proof.ts);
//   - the agent rests: while it works or waits, a question or a permission may be on its screen. Background agents leave it at
//     rest: the run's state is the main session's own (AgentRunInfo.State).
//
// The list of earlier messages that two fast Escapes may have opened is only supposed (#3253): the first Escape may have closed
// something else, and no key ever follows then. While no footer of a menu was drawn since, the word ends it without a key, once
// the list had the time to be drawn (echoWaitMs): the other conditions hold, and a list that opened stands in the prompt's place.
// Once its footer was drawn, the list is a menu like any other.
//
// Otherwise the window asks again, so a menu left during a turn ends by itself once the turn is over. The agent's hook may have
// ended it by then, and the keys typed in the menu still count as a person's draft: the word then tells of the prompt alone.
//
// A question and a permission that the gate holds are refused on their own, whatever is said here.

// must match frontend/moltenterm-shell/conversation/composer/composer-wire.ts
const ConversationPromptCommand = "moltenconvprompt"

// echoWaitMs: a text that does not show in the agent's prompt after this time is not in it, and a list not drawn did not open.
const echoWaitMs = 3000

// What the last word came to, for the log: codes only.
const (
	menuWordBusy  = "busy"
	menuWordNoKey = "nokey"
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
	// List: the word is about the list of background agents instead (agentlist.go).
	List *AgentListWord `json:"list,omitempty"`
}

// PromptSeenAnswer: open tells that a menu still counts as open, or that what its keys left in the prompt is not known; mark is what the window gives back after it read the screen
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
	return m.keyMove > m.textMove && (!m.isOpen || m.keyMove > m.openMove)
}

// onlySupposed: two fast Escapes may have opened the list of earlier messages, and no footer of a menu was drawn since.
func (m *menuTrack) onlySupposed() bool {
	return m.isOpen && m.supposedAt > 0 && m.openMove > m.textMove
}

// key notes a key of a person's. Before the menu was left, one letter chooses in it; any other text may be for the prompt. A
// footer drawn after the key that left it changes nothing: it may have been on its way.
func (m *menuTrack) key(data []byte, closes bool, move int64, now int64) {
	writes := writesText(data)
	m.inPrompt = writes && (len(data) != 1 || m.endMove > m.openMove)
	m.keyMove, m.keyAt = move, now
	if writes || closes {
		m.endMove = move
	}
}

// echoed: the last key of a person's had the time to show on the screen, so a prompt read as empty holds nothing of it. What
// was printed since says so of a key that closes or chooses, but not of a text: it may be the end of the menu being drawn. Nor
// where the agent puts an earlier message, chosen in its list, back in the prompt.
func (m *menuTrack) echoed(now int64) bool {
	return now-m.keyAt >= echoWaitMs || !m.inPrompt && !m.rewinds && m.drawnMove > m.keyMove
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
	answer, empty, emptied := w.promptSeenLocked(run, word)
	if emptied != nil {
		emptied(false)
	}
	if empty && w.onSeenEmpty != nil {
		w.onSeenEmpty(word.BlockId)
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

// promptSeenLocked also tells whether the word was that the prompt is empty, and returns the owner to tell so.
func (w *inputWatch) promptSeenLocked(run molten.AgentRunInfo, word PromptSeen) (answer PromptSeenAnswer, empty bool, emptied func(bool)) {
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(word.BlockId, run)
	m := &p.menu
	m.hooked(run)
	ended := !m.isOpen && !m.text
	if ended && !(m.unread && p.draft && p.foreign) {
		return PromptSeenAnswer{}, false, nil
	}
	if run.State == molten.AgentStateWaiting || run.State == molten.AgentStateWorking {
		m.said(word.BlockId, menuWordBusy)
		return PromptSeenAnswer{Open: true}, false, nil
	}
	supposed := !ended && !m.leftByKey()
	if supposed && !m.onlySupposed() {
		m.said(word.BlockId, menuWordNoKey)
		return PromptSeenAnswer{Open: true}, false, nil
	}
	now := fmt.Sprintf("%d:%d:%d", run.Started, run.Pid, w.moves[word.BlockId])
	if word.Mark != now {
		if word.Mark != "" {
			m.said(word.BlockId, menuWordMoved)
		}
		return PromptSeenAnswer{Open: true, Mark: now}, false, nil
	}
	// An empty prompt that may only not show its text yet is read again, and so is one over which the list may still be drawn:
	// the menu stays open until then.
	at := w.now().UnixMilli()
	if supposed && at-m.supposedAt < echoWaitMs || word.Empty && !m.echoed(at) {
		m.said(word.BlockId, menuWordEcho)
		return PromptSeenAnswer{Open: true, Mark: now}, false, nil
	}
	m.said(word.BlockId, menuWordEnds)
	m.isOpen, m.text, m.unread = false, false, false
	if !word.Empty {
		return PromptSeenAnswer{}, false, nil
	}
	p.seenEmpty()
	return PromptSeenAnswer{}, true, w.ownWatch[word.BlockId]
}
