// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The keyboard in Claude Code's list of background agents, under its prompt (#3212). A letter acts on an agent there, x stops one
// and Enter opens one, so a message waits. Up brings the keyboard back: one row up, and from the first row to the prompt. Escape is
// never pressed: it stops the agent's turn, or rewinds the conversation.
//
// Each Up needs its own reading of the rendered screen, which a window alone can make. Up in the prompt brings back an earlier message, so a
// reading counts only when no key was typed since the window got the mark it gives back, and for a moment. What is drawn meanwhile
// does not count: the list shows the time of each agent, every second.

const (
	// listReadFor: how long a reading of the list is good for. listEcho: how long the agent has to show what an Up did.
	listReadFor = 2 * time.Second
	listEcho    = 3 * time.Second
	// listRowsMost: a list with more rows is no reading of a screen.
	listRowsMost = 1000
)

// AgentListWord is what a window read: the row the keyboard is on, 0 for the first, and how many the list has. Left: the keyboard is
// in the prompt, the last thing of the screen.
type AgentListWord struct {
	Row  int  `json:"row,omitempty"`
	Rows int  `json:"rows,omitempty"`
	Left bool `json:"left,omitempty"`
}

// AgentListRead is that word as the watch keeps it until the next key.
type AgentListRead struct {
	Row  int
	Rows int
	At   int64
}

// listUps: the Ups MoltenTerm pressed since a person last typed there (typed), the row of the last one, and when.
type listUps struct {
	typed int64
	count int
	row   int
	at    int64
}

// agentListSeen keeps a window's word, when no key came since its mark was given. Open: the keyboard counts as in the list.
func (w *inputWatch) agentListSeen(word PromptSeen) (answer PromptSeenAnswer, kept bool) {
	run, ok := w.runOf(word.BlockId)
	if !ok || !run.Running || run.Agent != molten.AgentIdClaude {
		return PromptSeenAnswer{}, false
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	k := w.typed[word.BlockId]
	mark := fmt.Sprintf("list:%d:%d:%d", run.Started, run.Pid, k.keys)
	if kept = word.Mark == mark && k.reads(*word.List, w.now().UnixMilli()); kept {
		w.typed[word.BlockId] = k
	}
	return PromptSeenAnswer{Open: k.inAgentList(), Mark: mark}, kept
}

func (k *heardKeys) reads(word AgentListWord, now int64) bool {
	if word.Left {
		if k.upped {
			k.Answered, k.upped = now, false
		}
		k.Listed, k.Arrow, k.Seen = 0, false, AgentListRead{}
		return true
	}
	if word.Row < 0 || word.Row >= word.Rows || word.Rows > listRowsMost {
		return false
	}
	k.Listed, k.Arrow = max(now, k.Typed), true
	k.Seen = AgentListRead{Row: word.Row, Rows: word.Rows, At: now}
	return true
}

// agentListRead: a window's word was kept. It wakes the outbox when there is something to do about it.
func (u *Updater) agentListRead(blockId string) {
	if !u.promptKeys(blockId).inAgentList() || u.mayLeaveList(blockId) {
		u.drafts.wakesBox(blockId)
	}
}

// mayLeaveList: the list was just read, nobody uses it, and the last Up did what it had to. One Up for each row and one more: a
// list that still has the keyboard then is not what MoltenTerm takes it for.
func (u *Updater) mayLeaveList(blockId string) bool {
	keys, now := u.promptKeys(blockId), u.env.Now().UnixMilli()
	if keys.Seen.At == 0 || now-keys.Seen.At > listReadFor.Milliseconds() || now-keys.Typed < lateQuiet.Milliseconds() {
		return false
	}
	ups := u.listUpsOf(blockId, keys.Typed)
	if ups.count > keys.Seen.Rows {
		return false
	}
	return ups.count == 0 || keys.Seen.Row < ups.row || now-ups.at >= listEcho.Milliseconds()
}

func (u *Updater) listUpsOf(blockId string, typed int64) (ups listUps) {
	u.drafts.with(blockId, func(p *draftPane) {
		if p.ups.typed != typed {
			p.ups = listUps{typed: typed}
		}
		ups = p.ups
	})
	return ups
}

// leavesAgentList presses one Up, where the keyboard is in the list for sure and nothing else holds the screen.
func (u *Updater) leavesAgentList(blockId string) {
	if !u.mayLeaveList(blockId) || !u.begin(blockId) {
		return
	}
	defer u.end(blockId)
	ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
	defer cancel()
	st, out := u.inspect(ctx, blockId)
	if out != nil || st.adapter == nil || st.agent.Agent != molten.AgentIdClaude {
		return
	}
	row := 0
	before := func() bool {
		row = u.promptKeys(blockId).Seen.Row
		return u.promptHeld(blockId, st) == InputReasonAgentList && u.mayLeaveList(blockId)
	}
	sent, err := u.sendCheckedSteps(ctx, blockId, st.agent, st.shell.Pid, []string{keyUp}, sendOptions{own: true, before: before})
	if !sent && err == nil {
		return
	}
	at := u.env.Now().UnixMilli()
	u.drafts.with(blockId, func(p *draftPane) { p.ups.count, p.ups.row, p.ups.at = p.ups.count+1, row, at })
}
