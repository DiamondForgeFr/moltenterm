// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The share of its context window a session uses (FR-CONV-003, AC-10, #3070). Claude Code gives it in the input of its status
// line (context_window.used_percentage), which the status line relay hands over with the session's id. It is shown only for the
// session the conversation view follows, and only as the agent gave it: a block that never reported it, or whose last report was
// of another session or had none, shows no gauge. For Claude Code nothing is computed from the transcript. Codex gives no status
// line: its transcript carries the tokens of the last request and the window (token_count), which codexconv.go turns into the
// share with the formula of Codex's own screen, and the view takes it from the session when no status line gave one (#3071).

// ConversationContext is what the view shows of the context window: whole percent used, 0 to 100.
type ConversationContext struct {
	Percent int `json:"percent"`
}

type contextUse struct {
	session string
	percent int
}

// contextStore keeps each block's last report. Its own lock: the watchers read it while they hold theirs.
type contextStore struct {
	lock    sync.Mutex
	byBlock map[string]contextUse
}

// note keeps what a status line report said of its block and tells whether it changed what the view shows. A report with no
// share, or with no session, takes the block's value away.
func (s *contextStore) note(blockId string, session string, percent *int) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	old, had := s.byBlock[blockId]
	if percent == nil || session == "" {
		delete(s.byBlock, blockId)
		return had
	}
	if s.byBlock == nil {
		s.byBlock = map[string]contextUse{}
	}
	next := contextUse{session: session, percent: *percent}
	s.byBlock[blockId] = next
	return !had || old != next
}

func (s *contextStore) forget(blockId string) {
	s.lock.Lock()
	defer s.lock.Unlock()
	delete(s.byBlock, blockId)
}

// of is the share for the session a view follows: only a report of that very session counts.
func (s *contextStore) of(blockId string, session string) *ConversationContext {
	if session == "" {
		return nil
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	use, ok := s.byBlock[blockId]
	if !ok || use.session != session {
		return nil
	}
	return &ConversationContext{Percent: use.percent}
}

// transcriptSessionId is the id Claude Code names a session by: its transcript's file name.
func transcriptSessionId(path string) string {
	if path == "" {
		return ""
	}
	base := filepath.Base(path)
	if !strings.HasSuffix(base, ".jsonl") {
		return ""
	}
	return strings.TrimSuffix(base, ".jsonl")
}

// contextKey is what the conversation's key holds of the share, so that a change of it reaches the window.
func (s *contextStore) key(blockId string, session string) string {
	if c := s.of(blockId, session); c != nil {
		return strconv.Itoa(c.Percent)
	}
	return "-"
}

// noteContext keeps what the relay read of the context window and, when the view's gauge changes, makes the conversation view
// ask again.
func (m *Manager) noteContext(req molten.AgentStatusLineRequest) {
	if !m.contexts.note(req.BlockId, req.SessionId, req.ContextPercent) {
		return
	}
	w := m.watcher(req.BlockId)
	if w == nil {
		return
	}
	w.lock.Lock()
	w.version++
	w.lock.Unlock()
	w.poke()
}
