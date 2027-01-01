// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The conversation view of a block (FR-CONV-002): a window that shows the agent's session as a conversation leases the
// block's companion as a view like the companion's own, marked as a conversation (conversationLeasePrefix). While one
// does, the transcript's session builds the timeline (timeline.go); when the last one goes, it is freed. The window
// learns that the conversation changed from an event that carries no text (ConversationPing), and then asks for the
// turns that changed since the revision it holds. Nothing here reads a file of its own: the watcher's loop is the only
// reader, so a conversation view adds no timer to wavesrv.

// The state of a conversation answer. must match frontend/moltenterm-shell/conversation/conversation-model.ts
const (
	// ConvStatusLoading: the timeline is being built, the transcript read once from its start.
	ConvStatusLoading = "loading"
	// ConvStatusReady: Turns, Keys and Rev are the conversation.
	ConvStatusReady = "ready"
	// ConvStatusReason: there is no conversation to show and the terminal does: MessageText says why.
	ConvStatusReason = "reason"
)

const (
	conversationLeasePrefix = "conversation:"
	// A timeline that could not be built is tried again after this long.
	conversationRetry = 2 * time.Second
)

// convReplyBytes is how much of the conversation an answer holds, the newest turns first. A variable, for tests.
var convReplyBytes = 4 * 1024 * 1024

// ConversationSession is what the view says of the session it shows, never its path.
type ConversationSession struct {
	// Name: the agent's own name of the session, else Title: the first prompt; Command: the first slash command.
	Name    string `json:"name,omitempty"`
	Title   string `json:"title,omitempty"`
	Command string `json:"command,omitempty"`
	Model   string `json:"model,omitempty"`
	Effort  string `json:"effort,omitempty"`
	Format  string `json:"format,omitempty"`
	Started int64  `json:"started,omitempty"`
	// Past: the session is an earlier one of the pane, which the developer chose in the companion's history.
	Past bool `json:"past,omitempty"`
}

// ConversationView is the answer to the window: the reason there is no conversation, or the turns that changed since
// the revision it asked from. must match frontend/moltenterm-shell/conversation/conversation-model.ts
type ConversationView struct {
	BlockId string `json:"blockid"`
	Status  string `json:"status"`
	// Message: the reason, in English; MessageText: its code for the windows.
	Message     string               `json:"message,omitempty"`
	MessageText *uimsg.Text          `json:"messagetext,omitempty"`
	Rev         int64                `json:"rev"`
	Session     *ConversationSession `json:"session,omitempty"`
	// Ended: the agent no longer runs; the view shows its last session.
	Ended bool `json:"ended,omitempty"`
	// Turns: the turns that changed, with their changed items; Keys: every turn the window holds, oldest first.
	Turns []ConvTurn `json:"turns,omitempty"`
	Keys  []string   `json:"keys,omitempty"`
	// Earlier: older turns exist than the ones Keys lists.
	Earlier bool `json:"earlier,omitempty"`
	// Subagents: the sub-agents the main agent started, whole at every answer: the view draws a line for each, and their
	// state changes with no new turn.
	Subagents []ConvSubagent `json:"subagents,omitempty"`
	// Context: the share of the context window the agent says the session uses, only when it said so for this very session
	// (contextuse.go), or its own transcript says it (Codex's token_count, codexconv.go); absent otherwise, and the view then
	// shows no gauge.
	Context *ConversationContext `json:"context,omitempty"`
	// Requests: the messages that are requests MoltenTerm typed, whole at every answer (requests.go).
	Requests []ConvRequests `json:"requests,omitempty"`
}

// convSubagents lists every sub-agent the companion lists, the ones at work first: the conversation counts the same ones as
// the companion's Agents block (#3211), and the session already keeps few of those that ended (MaxSubagents).
func convSubagents(subs []SubagentInfo) []ConvSubagent {
	if len(subs) == 0 {
		return nil
	}
	out := make([]ConvSubagent, 0, len(subs))
	for _, s := range subs {
		out = append(out, ConvSubagent{
			Id: s.Id, AgentId: s.AgentId, Description: cutString(termtext.RevealHidden(termtext.Plain(oneLine(s.Description))), convTargetRunes*2),
			Kind: cutString(termtext.RevealHidden(termtext.Plain(oneLine(s.Kind))), 80), State: s.State, Background: s.Background,
			Started: s.Started, Ended: s.Ended, Since: s.Since, Waiting: s.Waiting, ParentId: s.ParentId,
		})
	}
	sort.SliceStable(out, func(i, j int) bool { return subagentRank(out[i].State) < subagentRank(out[j].State) })
	return out
}

// subagentRank orders the lines: the sub-agents at work come first.
func subagentRank(state string) int {
	if state == SubagentRunning {
		return 0
	}
	return 1
}

// ConversationPing tells a window that its conversation changed. It carries no text of the session.
type ConversationPing struct {
	BlockId string `json:"blockid"`
	Rev     int64  `json:"rev"`
}

func conversationLeaseId(viewId string) string {
	return conversationLeasePrefix + viewId
}

// Conversation leases the block's companion for a conversation view (renewing the lease it holds already) and answers
// with the turns that changed since the revision since, the whole conversation for 0.
func (m *Manager) Conversation(blockId string, viewId string, since int64) (ConversationView, error) {
	if blockId == "" || viewId == "" {
		return ConversationView{}, fmt.Errorf("no block")
	}
	if m.blockInfo != nil {
		if _, err := m.blockInfo(blockId); err != nil {
			return ConversationView{}, err
		}
	}
	id := conversationLeaseId(viewId)
	held := m.leaseHeld(blockId, id)
	w, err := m.lease(blockId, id)
	if err != nil {
		return ConversationView{}, err
	}
	if !held {
		w.poke()
	}
	return w.conversation(since), nil
}

// CloseConversation ends the lease of a conversation view; its timeline is freed with the last one.
func (m *Manager) CloseConversation(blockId string, viewId string) {
	m.Close(blockId, conversationLeaseId(viewId))
	m.Poke(blockId)
}

func (m *Manager) leaseHeld(blockId string, leaseId string) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	w := m.watchers[blockId]
	return w != nil && m.now().Before(w.leases[leaseId])
}

// conversationHeld tells whether a conversation view holds the watcher's block.
func (m *Manager) conversationHeld(w *watcher) bool {
	return m.leaseOfKindHeld(w, true)
}

// companionHeld tells whether a companion view holds the watcher's block: a lease that is not a conversation's.
func (m *Manager) companionHeld(w *watcher) bool {
	return m.leaseOfKindHeld(w, false)
}

func (m *Manager) leaseOfKindHeld(w *watcher, conversation bool) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	now := m.now()
	for id, until := range w.leases {
		if strings.HasPrefix(id, conversationLeasePrefix) == conversation && now.Before(until) {
			return true
		}
	}
	return false
}

// syncConversation makes the transcript's session build the conversation while a conversation view holds the block,
// and frees it once none does. Only the loop calls it, which reads convWanted.
func (w *watcher) syncConversation() {
	h := w.tr
	if h == nil {
		return
	}
	held := h.timelineHeld()
	if !w.convWanted.Load() {
		if held {
			h.releaseTimeline()
		}
		return
	}
	if held || w.adapter == nil || !adapterReadsConversation(w.adapter) || w.m.now().Before(w.convRetryAt) {
		return
	}
	if err := h.holdTimeline(); err != nil {
		w.convRetryAt = w.m.now().Add(conversationRetry)
	}
}

// conversationKey changes with what a conversation view shows: the watcher's state, the timeline's revision and what the
// strip of sub-agents holds. A sub-agent ends, is found quiet or starts waiting with no record in the transcript, so no
// turn changes: the session's version and the lead work's revision are the ones that move then.
//
// In the app only the loop calls it, after it wrote convWanted; a test calls it from its own goroutine while the loop runs,
// which is why convWanted is atomic (the race detector found the plain field, #3097).
func (w *watcher) conversationKey() (string, int64) {
	if !w.convWanted.Load() {
		return "", 0
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	rev, sv, own := int64(0), int64(0), "-"
	if w.session != nil {
		sv = w.session.Version
		if tl := w.session.Timeline(); tl != nil {
			rev = tl.Rev()
		}
		if c := w.session.ContextShare(); c != nil {
			own = strconv.Itoa(c.Percent)
		}
	}
	return fmt.Sprintf("%d/%d/%d/%d/%d/%s/%s", w.version, rev, sv, w.requests.rev, w.m.registry().Revision(w.blockId),
		w.m.contexts.key(w.blockId, transcriptSessionId(w.path)), own), rev
}

func (w *watcher) publishConversationIfChanged() {
	if w.m.publishConversation == nil {
		return
	}
	if w.convWanted.Load() {
		w.syncRequests()
	}
	key, rev := w.conversationKey()
	if key == w.convPublished {
		return
	}
	w.convPublished = key
	if key == "" {
		return
	}
	w.m.publishConversation(ConversationPing{BlockId: w.blockId, Rev: rev})
}

// conversation builds the answer: the reason there is no conversation, else the turns that changed.
func (w *watcher) conversation(since int64) ConversationView {
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	v := ConversationView{BlockId: w.blockId, Ended: w.ended}
	if w.status == StatusLoading && w.path == "" && !w.hasRun && w.agent == "" {
		// The watcher has not looked at the block yet.
		v.Status = ConvStatusLoading
		return v
	}
	if w.status == StatusLoading && w.path == "" && w.hasRun && w.messageText == nil && w.m.readsConversation(w.agent) {
		// The loop found the agent's run and has not yet looked for its session: "not found" is not the answer yet, and a
		// view that took it for one would put the terminal back for a moment that is over by its next question.
		v.Status = ConvStatusLoading
		return v
	}
	if w.newSession && w.path == "" && w.hasRun && !w.ended && w.agent != "" && w.m.readsConversation(w.agent) {
		// The agent's own hook reported, for this terminal and this run, a session it has not written yet (Claude Code writes
		// its transcript with the first message): the conversation is empty, and its first message may be written here (#3097).
		v.Status, v.Rev, v.Session = ConvStatusReady, w.newSessionRev, &ConversationSession{}
		return v
	}
	if text, message := w.conversationReason(); text != nil {
		v.Status, v.MessageText, v.Message = ConvStatusReason, text, message
		return v
	}
	s := w.session
	v.Session = &ConversationSession{
		Name: s.Name(), Title: s.Title(), Command: s.FirstCommand(), Model: s.Model(), Effort: s.Effort(),
		Format: s.Format, Started: s.StartedAt(), Past: w.earlier,
	}
	tl := s.Timeline()
	if tl == nil {
		v.Status = ConvStatusLoading
		return v
	}
	v.Status, v.Rev = ConvStatusReady, tl.Rev()
	var cut bool
	v.Turns, v.Keys, cut = tl.Turns(since, convReplyBytes)
	v.Earlier = cut || tl.Earlier()
	v.Requests = w.matchRequests()
	v.Subagents = convSubagents(w.m.withLeadWork(w.blockId, s.Subagents()))
	v.Context = w.m.contexts.of(w.blockId, transcriptSessionId(w.path))
	if v.Context == nil {
		v.Context = s.ContextShare()
	}
	return v
}

// conversationReason tells why the block has no conversation to show, nil when it has one. The caller holds the lock.
func (w *watcher) conversationReason() (*uimsg.Text, string) {
	switch {
	case w.agent != "" && !w.m.readsConversation(w.agent):
		return uimsg.Make("conversation.agent", "agent", molten.AgentDisplayName(w.agent)), "The conversation view is not available for this agent yet."
	case w.status == StatusRemote:
		return uimsg.Make("conversation.remote"), "The conversation view is not available for a remote terminal."
	case w.status == StatusNoAgent || (!w.hasRun && w.path == ""):
		return uimsg.Make("conversation.noagent"), "No agent runs in this terminal."
	case w.status == StatusUnsupportedAgent:
		return uimsg.Make("conversation.agent", "agent", molten.AgentDisplayName(w.agent)), "The conversation view is not available for this agent yet."
	case w.status == StatusError:
		return uimsg.Make("conversation.error"), "This terminal could not be read."
	case w.path == "" || w.session == nil:
		if w.messageText != nil {
			return w.messageText, w.message
		}
		return uimsg.Make("conversation.searching"), "MoltenTerm has not found this agent's session yet."
	case w.linkedBy == LinkGuessed:
		return uimsg.Make("conversation.guessed"), "MoltenTerm is not sure which session this terminal runs. Choose it in the companion."
	case w.status == StatusUnsupportedFormat:
		format := w.message
		if format == "" {
			format = molten.AgentDisplayName(w.agent)
		}
		return uimsg.Make("conversation.unsupported", "format", format), "This version of the agent writes a session MoltenTerm cannot read (" + format + ")."
	}
	return nil, ""
}
