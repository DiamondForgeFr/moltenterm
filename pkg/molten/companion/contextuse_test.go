// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3070, AC-10: the context gauge of the conversation view is what Claude Code's status line said of this very session, or
// nothing.

func percentOf(n int) *int { return &n }

func TestTheContextOfASessionIsTheOneItsOwnReportGave(t *testing.T) {
	var s contextStore
	if s.of("b1", "s1") != nil {
		t.Fatal("nothing was reported")
	}
	if !s.note("b1", "s1", percentOf(31)) {
		t.Fatal("a first report is a change")
	}
	if c := s.of("b1", "s1"); c == nil || c.Percent != 31 {
		t.Fatalf("got %+v", c)
	}
	if s.note("b1", "s1", percentOf(31)) {
		t.Error("the same report changes nothing")
	}
	if !s.note("b1", "s1", percentOf(32)) {
		t.Error("a new share is a change")
	}
	if s.of("b1", "s2") != nil {
		t.Error("a report of another session is not this session's gauge")
	}
	if s.of("b2", "s1") != nil {
		t.Error("a report of another terminal is not this terminal's gauge")
	}
	if s.of("b1", "") != nil {
		t.Error("a view that follows no session shows no gauge")
	}
	if !s.note("b1", "s1", nil) || s.of("b1", "s1") != nil {
		t.Error("a report without a share takes the gauge away")
	}
	if s.note("b1", "s1", nil) {
		t.Error("nothing to take away twice")
	}
	s.note("b1", "", percentOf(40))
	if s.of("b1", "") != nil || s.of("b1", "s1") != nil {
		t.Error("a report with no session names nothing")
	}
}

func TestTheContextOfAClosedBlockIsForgotten(t *testing.T) {
	var s contextStore
	s.note("b1", "s1", percentOf(31))
	s.forget("b1")
	if s.of("b1", "s1") != nil {
		t.Fatal("kept after the block closed")
	}
}

func TestTheSessionIdIsTheTranscriptsName(t *testing.T) {
	for path, want := range map[string]string{
		"/root/-work/s1.jsonl":    "s1",
		"/root/-work/s1.json":     "",
		"/root/-work/s1.jsonl.gz": "",
		"":                        "",
		"/root/-work/.jsonl":      "",
	} {
		if got := transcriptSessionId(path); got != want {
			t.Errorf("%q: got %q, want %q", path, got, want)
		}
	}
}

func TestTheConversationViewShowsTheContextOfItsSessionOnly(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	m := f.m
	v := waitConversation(t, m, "b1", "conv", 0, ready(2))
	if v.Context != nil {
		t.Fatalf("a gauge before the agent said anything: %+v", v.Context)
	}

	if _, err := m.HandleStatusLine(molten.AgentStatusLineRequest{BlockId: "b1", SessionId: "s1", ContextPercent: percentOf(27)}); err != nil {
		t.Fatal(err)
	}
	v = waitConversation(t, m, "b1", "conv", v.Rev, func(v ConversationView) bool { return v.Context != nil })
	if v.Context.Percent != 27 {
		t.Fatalf("got %+v", v.Context)
	}

	// The report of a session this view does not follow (the agent started another one) is not its gauge.
	if _, err := m.HandleStatusLine(molten.AgentStatusLineRequest{BlockId: "b1", SessionId: "s-other", ContextPercent: percentOf(90)}); err != nil {
		t.Fatal(err)
	}
	v = waitConversation(t, m, "b1", "conv", v.Rev, func(v ConversationView) bool { return v.Context == nil })

	// What the agent does not say is no gauge, never the last number.
	if _, err := m.HandleStatusLine(molten.AgentStatusLineRequest{BlockId: "b1", SessionId: "s1", ContextPercent: percentOf(50)}); err != nil {
		t.Fatal(err)
	}
	waitConversation(t, m, "b1", "conv", v.Rev, func(v ConversationView) bool { return v.Context != nil && v.Context.Percent == 50 })
	if _, err := m.HandleStatusLine(molten.AgentStatusLineRequest{BlockId: "b1", SessionId: "s1"}); err != nil {
		t.Fatal(err)
	}
	waitConversation(t, m, "b1", "conv", v.Rev, func(v ConversationView) bool { return v.Context == nil })
}

// The view's key moves with the gauge, so the window is told when only the gauge changed.
func TestAChangedContextMakesTheViewAskAgain(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	m := f.m
	waitConversation(t, m, "b1", "conv", 0, ready(2))
	w := m.watcher("b1")
	if w == nil {
		t.Fatal("no watcher")
	}
	before, _ := w.conversationKey()
	if _, err := m.HandleStatusLine(molten.AgentStatusLineRequest{BlockId: "b1", SessionId: "s1", ContextPercent: percentOf(12)}); err != nil {
		t.Fatal(err)
	}
	after, _ := w.conversationKey()
	if before == after {
		t.Fatalf("the key did not move: %q", after)
	}
	m.ForgetBlock("b1")
	if m.contexts.of("b1", "s1") != nil {
		t.Fatal("kept after the block closed")
	}
}
