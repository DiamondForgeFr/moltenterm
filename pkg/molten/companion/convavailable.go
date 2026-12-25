// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// Whether a terminal can show its agent's conversation in its own place (FR-CONV-001): the answer the window reads to
// decide what its header's switch offers and whether Conversation may cover the terminal. It is asked when the block's
// agent changes, never on a timer, and it reads nothing of the session: it tells which transcript is the block's (the
// companion's own rules, LinkedSession) and that the file is one MoltenTerm may read, with no follower, no lease and no
// timeline. A format this version cannot read is only known once records are read, which the conversation view
// reports itself.

// The causes of an answer. must match frontend/moltenterm-shell/conversation/look-model.ts
const (
	// ConvAvailable: the terminal's session is linked and readable.
	ConvAvailable = "available"
	// ConvNoAgent: no agent runs in the terminal (a run that ended included).
	ConvNoAgent = "noagent"
	// ConvAgentUnread: an agent whose session this version does not show as a conversation.
	ConvAgentUnread = "agent"
	// ConvRemote: the terminal is on another computer, where its agent's session lives.
	ConvRemote = "remote"
	// ConvSearching: MoltenTerm has not linked the agent's session yet.
	ConvSearching = "searching"
	// ConvGuessed: more than one session could be the terminal's, and MoltenTerm will not choose.
	ConvGuessed = "guessed"
	// ConvGone: the session is linked and its file is no longer readable.
	ConvGone = "gone"
)

// ConversationAvailability is the answer to the window.
type ConversationAvailability struct {
	BlockId string `json:"blockid"`
	// Status: one of the causes above; ConvAvailable is the only one that may show a conversation.
	Status string `json:"status"`
	// Message: why there is no conversation, in English; MessageText: its code for the windows.
	Message     string      `json:"message,omitempty"`
	MessageText *uimsg.Text `json:"messagetext,omitempty"`
	// Choose: the companion's "Choose the session" is the way out (the session is not linked, or not certain).
	Choose bool `json:"choose,omitempty"`
}

// readsConversation tells whether the conversation view reads the sessions of an agent: its adapter says it (adapter.go,
// ConversationReader), so an agent is added with an adapter, and no list of names changes.
func (m *Manager) readsConversation(agent string) bool {
	if agent == "" {
		return false
	}
	if m == nil || m.adapterFor == nil {
		return AgentReadsConversation(agent)
	}
	return adapterReadsConversation(m.adapterFor(agent))
}

func unavailable(blockId string, status string, text *uimsg.Text, message string, choose bool) ConversationAvailability {
	return ConversationAvailability{BlockId: blockId, Status: status, MessageText: text, Message: message, Choose: choose}
}

// ConversationAvailable tells whether blockId can show its agent's conversation, and why not when it cannot.
func (m *Manager) ConversationAvailable(blockId string) (ConversationAvailability, error) {
	if blockId == "" {
		return ConversationAvailability{}, fmt.Errorf("no block")
	}
	var info blockInfo
	if m.blockInfo != nil {
		var err error
		if info, err = m.blockInfo(blockId); err != nil {
			return ConversationAvailability{}, err
		}
	}
	var run molten.AgentRunInfo
	ran := false
	if m.runOf != nil {
		run, ran = m.runOf(blockId)
	}
	switch {
	case !ran || !run.Running:
		return unavailable(blockId, ConvNoAgent, uimsg.Make("conversation.noagent"), "No agent runs in this terminal.", false), nil
	case !m.readsConversation(run.Agent):
		return unavailable(blockId, ConvAgentUnread, uimsg.Make("conversation.agent", "agent", molten.AgentDisplayName(run.Agent)), "The conversation view is not available for this agent yet.", false), nil
	case info.remote:
		return unavailable(blockId, ConvRemote, uimsg.Make("conversation.remote"), "The conversation view is not available for a remote terminal.", false), nil
	}
	adapter := m.adapterFor(run.Agent)
	if adapter == nil {
		return unavailable(blockId, ConvAgentUnread, uimsg.Make("conversation.agent", "agent", molten.AgentDisplayName(run.Agent)), "The conversation view is not available for this agent yet.", false), nil
	}
	if w := m.watcher(blockId); w != nil {
		if by, _ := w.linkKind(); by == LinkGuessed {
			return m.guessedAnswer(blockId), nil
		}
	}
	_, path, linked := m.LinkedSession(blockId)
	if !linked {
		if _, pending, ok := m.PendingSession(blockId); ok {
			// A new session this terminal's own hook reported for this run, which the agent writes with its first message
			// (#3097): the view opens empty and takes that message. Its path passes the same checks it did when reported.
			if _, _, err := ValidateReportedSessionPath(adapter, pending); err == nil {
				return ConversationAvailability{BlockId: blockId, Status: ConvAvailable}, nil
			}
		}
		if m.ambiguousSession(blockId, run) {
			return m.guessedAnswer(blockId), nil
		}
		return unavailable(blockId, ConvSearching, uimsg.Make("conversation.searching"), "MoltenTerm has not found this agent's session yet.", true), nil
	}
	if _, err := ValidateSessionPath(adapter, path); err != nil {
		return unavailable(blockId, ConvGone, uimsg.Make("companion.transcriptgone"), "The session transcript is no longer readable.", true), nil
	}
	return ConversationAvailability{BlockId: blockId, Status: ConvAvailable}, nil
}

func (m *Manager) guessedAnswer(blockId string) ConversationAvailability {
	return unavailable(blockId, ConvGuessed, uimsg.Make("conversation.guessed"), "MoltenTerm is not sure which session this terminal runs. Choose it in the companion.", true)
}

// ambiguousSession tells whether discovery found sessions that could be the block's and could not tell which: the
// terminal is then not linked by a guess either (a conversation is never shown on one).
func (m *Manager) ambiguousSession(blockId string, run molten.AgentRunInfo) bool {
	_, ambiguous := m.discoverCandidate(blockId, run)
	return ambiguous
}
