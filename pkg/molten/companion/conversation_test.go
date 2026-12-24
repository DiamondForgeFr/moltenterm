// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A bound for the waits of these tests: it only ends a failing run, whatever the load of the machine.
const conversationWait = time.Minute

type conversationFixture struct {
	m       *Manager
	env     *fakeEnv
	session string
	path    string
	pings   chan ConversationPing
	// extra: the records the test appended.
	extra int
}

func copyConversationFixture(t *testing.T, name string, dst string) {
	t.Helper()
	copyFixture(t, filepath.Join("conversation", name), dst)
}

// makeConversationFixture is a Claude Code in the block b1 whose hook reported the session s1.jsonl, a copy of the
// fixture. The companions are closed, and their loops waited for, before the temporary folders go.
func makeConversationFixture(t *testing.T, fixture string) *conversationFixture {
	t.Helper()
	root := t.TempDir()
	cwd := t.TempDir()
	dir := filepath.Join(root, ClaudeSlug(cwd))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	session := filepath.Join(dir, "s1.jsonl")
	copyConversationFixture(t, fixture, session)
	env := &fakeEnv{
		runs:  map[string]molten.AgentRunInfo{"b1": {BlockId: "b1", Agent: "claude", Started: time.Now().Add(-time.Second).UnixMilli(), Running: true}},
		cwds:  map[string]string{"b1": cwd},
		views: map[string]CompanionView{},
	}
	f := &conversationFixture{m: makeTestManager(env, root), env: env, session: session, path: canonicalPath(session), pings: make(chan ConversationPing, 1024)}
	f.m.publishConversation = func(p ConversationPing) {
		select {
		case f.pings <- p:
		default:
		}
	}
	t.Cleanup(func() {
		for _, id := range f.m.OpenBlocks() {
			f.m.ForgetBlock(id)
		}
		f.m.running.Wait()
	})
	if err := f.m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "claude", Path: session}); err != nil {
		t.Fatal(err)
	}
	return f
}

// waitConversation asks again (which also renews the lease) until the answer is what the test waits for.
func waitConversation(t *testing.T, m *Manager, blockId string, viewId string, since int64, ok func(ConversationView) bool) ConversationView {
	t.Helper()
	deadline := time.Now().Add(conversationWait)
	var last ConversationView
	for time.Now().Before(deadline) {
		v, err := m.Conversation(blockId, viewId, since)
		if err != nil {
			t.Fatal(err)
		}
		if ok(v) {
			return v
		}
		last = v
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("the conversation of %s never matched; last: %+v", blockId, last)
	return last
}

func ready(turns int) func(ConversationView) bool {
	return func(v ConversationView) bool { return v.Status == ConvStatusReady && len(v.Keys) == turns }
}

func (f *conversationFixture) waitPing(t *testing.T, ok func(ConversationPing) bool) ConversationPing {
	t.Helper()
	timeout := time.After(conversationWait)
	for {
		select {
		case p := <-f.pings:
			if ok(p) {
				return p
			}
		case <-timeout:
			t.Fatal("the ping never came")
		}
	}
}

// timelineBuilt tells whether the transcript's session builds the conversation, and whether the transcript is followed.
func timelineBuilt(m *Manager, path string) (built bool, followed bool) {
	tr := m.transcripts.peek(MakeClaudeAdapter(nil), path)
	if tr == nil {
		return false, false
	}
	tr.lock.Lock()
	defer tr.lock.Unlock()
	return tr.timeline && tr.session.Timeline() != nil, true
}

func waitTimeline(t *testing.T, m *Manager, path string, wantBuilt bool, wantFollowed bool) {
	t.Helper()
	deadline := time.Now().Add(conversationWait)
	for time.Now().Before(deadline) {
		if built, followed := timelineBuilt(m, path); built == wantBuilt && followed == wantFollowed {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	built, followed := timelineBuilt(m, path)
	t.Fatalf("the timeline is built %v and the transcript followed %v, want %v and %v", built, followed, wantBuilt, wantFollowed)
}

func TestConversationFollowsSession(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	m := f.m
	// A companion view is open too: the transcript is followed whether or not the conversation is.
	if _, err := m.Open("b1", "companion"); err != nil {
		t.Fatal(err)
	}
	waitTimeline(t, m, f.path, false, true)

	v := waitConversation(t, m, "b1", "conv", 0, ready(2))
	if v.Rev == 0 || len(v.Turns) != 2 || v.Session == nil || v.Session.Title == "" || v.Earlier {
		t.Fatalf("the first look: %+v", v)
	}
	if strings.Join(shape(v.Turns), "|") == "" || v.Turns[0].Items[0].Kind != ConvUser {
		t.Errorf("turns: %+v", v.Turns)
	}
	waitTimeline(t, m, f.path, true, true)

	// The event says that something changed and nothing of what: no text, no path.
	ping := f.waitPing(t, func(p ConversationPing) bool { return p.Rev >= v.Rev })
	raw, err := json.Marshal(ping)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	if len(fields) != 2 || fields["blockid"] != "b1" || fields["rev"] == nil {
		t.Errorf("a ping holds the block and the revision only: %s", raw)
	}

	appendFile(t, f.session, `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"The notes are gone."}]},"uuid":"a8","sessionId":"c0000001-0000-0000-0000-000000000001","timestamp":"2026-12-01T10:01:05.000Z"}`+"\n")
	f.waitPing(t, func(p ConversationPing) bool { return p.Rev > v.Rev })
	delta := waitConversation(t, m, "b1", "conv", v.Rev, func(d ConversationView) bool { return len(d.Turns) > 0 })
	if len(delta.Turns) != 1 || len(delta.Turns[0].Items) != 1 || delta.Turns[0].Items[0].Text != "The notes are gone." || len(delta.Keys) != 2 || delta.Rev <= v.Rev {
		t.Errorf("a delta holds the changed turn, with its changed item: %+v", delta)
	}
	if again, _ := m.Conversation("b1", "conv", delta.Rev); len(again.Turns) != 0 || again.Rev != delta.Rev {
		t.Errorf("nothing changed since: %+v", again)
	}

	// The last conversation view goes: the timeline is freed, the companion goes on.
	m.CloseConversation("b1", "conv")
	waitTimeline(t, m, f.path, false, true)
	m.Close("b1", "companion")
	waitTimeline(t, m, f.path, false, false)
}

func TestConversationTimelineStaysWhileAViewHoldsIt(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	m := f.m
	waitConversation(t, m, "b1", "one", 0, ready(2))
	waitConversation(t, m, "b1", "two", 0, ready(2))
	waitTimeline(t, m, f.path, true, true)
	m.CloseConversation("b1", "one")
	// The other view's own look: the timeline is still there for it.
	if v, err := m.Conversation("b1", "two", 0); err != nil || v.Status != ConvStatusReady || len(v.Turns) != 2 {
		t.Errorf("the second view: %+v %v", v, err)
	}
	if built, _ := timelineBuilt(m, f.path); !built {
		t.Error("a view that is left holds the timeline")
	}
	m.CloseConversation("b1", "two")
	waitTimeline(t, m, f.path, false, false)
}

// viewPublished tells whether the companion's view of a block was published, the event any local terminal may follow.
func (f *conversationFixture) viewPublished(blockId string) (CompanionView, bool) {
	f.env.lock.Lock()
	defer f.env.lock.Unlock()
	v, found := f.env.views[blockId]
	return v, found
}

func (f *conversationFixture) waitViewPublished(t *testing.T, blockId string) CompanionView {
	t.Helper()
	deadline := time.Now().Add(conversationWait)
	for time.Now().Before(deadline) {
		if v, found := f.viewPublished(blockId); found {
			return v
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("the companion's view of %s was never published", blockId)
	return CompanionView{}
}

// appendRecords adds count assistant records to the session and waits for the conversation's ping after each: the loop
// looked at the block (and at what it publishes) once more every time.
func (f *conversationFixture) appendRecords(t *testing.T, rev *int64, count int) {
	t.Helper()
	for i := 0; i < count; i++ {
		f.extra++
		appendFile(t, f.session, fmt.Sprintf(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"another line"}]},"uuid":"extra-%d","sessionId":"c0000001-0000-0000-0000-000000000001","timestamp":"2026-12-01T10:02:00.000Z"}`+"\n", f.extra))
		before := *rev
		*rev = f.waitPing(t, func(p ConversationPing) bool { return p.Rev > before }).Rev
	}
}

// A conversation view alone holds the block: the companion's view, which carries the session's path, is published to no
// one, and any local terminal may follow that event. A companion that opens is told at once, the one that closes leaves
// the block quiet again, and the next one is told again.
func TestConversationAloneKeepsTheCompanionViewToItself(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	m := f.m
	v := waitConversation(t, m, "b1", "conv", 0, ready(2))
	rev := v.Rev
	// The loop looks at the block twice more: its first look would have published the view.
	f.appendRecords(t, &rev, 2)
	if _, found := f.viewPublished("b1"); found {
		t.Fatal("a conversation view alone makes the companion's view public")
	}

	if _, err := m.Open("b1", "companion"); err != nil {
		t.Fatal(err)
	}
	if shown := f.waitViewPublished(t, "b1"); shown.Session == nil || shown.Agent != "claude" {
		t.Errorf("a companion that opens later is told at once: %+v", shown)
	}

	m.Close("b1", "companion")
	f.appendRecords(t, &rev, 2)
	f.env.lock.Lock()
	delete(f.env.views, "b1")
	f.env.lock.Unlock()
	f.appendRecords(t, &rev, 2)
	if _, found := f.viewPublished("b1"); found {
		t.Error("a companion that closed leaves the block quiet again")
	}

	if _, err := m.Open("b1", "companion-2"); err != nil {
		t.Fatal(err)
	}
	f.waitViewPublished(t, "b1")
	m.Close("b1", "companion-2")
}

func TestConversationReasons(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	m := f.m
	f.env.lock.Lock()
	f.env.runs["b-codex"] = molten.AgentRunInfo{BlockId: "b-codex", Agent: "codex", Running: true}
	f.env.runs["b-remote"] = molten.AgentRunInfo{BlockId: "b-remote", Agent: "claude", Running: true}
	f.env.runs["b-new"] = molten.AgentRunInfo{BlockId: "b-new", Agent: "claude", Started: time.Now().UnixMilli(), Running: true}
	f.env.cwds["b-none"], f.env.cwds["b-codex"], f.env.cwds["b-remote"], f.env.cwds["b-new"] = t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	f.env.lock.Unlock()
	base := m.blockInfo
	m.blockInfo = func(blockId string) (blockInfo, error) {
		info, err := base(blockId)
		info.remote = blockId == "b-remote"
		return info, err
	}
	tests := map[string]string{
		"b-none":   "conversation.noagent",
		"b-codex":  "conversation.agent",
		"b-remote": "conversation.remote",
	}
	for block, code := range tests {
		v := waitConversation(t, m, block, "conv", 0, func(v ConversationView) bool { return v.Status != ConvStatusLoading })
		if v.Status != ConvStatusReason || v.MessageText == nil || v.MessageText.Code != code || v.Message == "" || len(v.Turns) != 0 || len(v.Keys) != 0 {
			t.Errorf("%s: %+v", block, v)
		}
	}
	// A new agent that wrote no session yet: the terminal, with the reason the companion gives.
	v := waitConversation(t, m, "b-new", "conv", 0, func(v ConversationView) bool { return v.Status != ConvStatusLoading })
	if v.Status != ConvStatusReason || v.MessageText == nil || !strings.HasPrefix(v.MessageText.Code, "conversation.") && !strings.HasPrefix(v.MessageText.Code, "companion.") {
		t.Errorf("b-new: %+v", v)
	}
	if _, err := m.Conversation("", "conv", 0); err == nil {
		t.Error("a conversation needs a block")
	}
}

func TestConversationReasonOfAnUnreadableSession(t *testing.T) {
	session := MakeSession()
	tests := []struct {
		name string
		w    *watcher
		code string
	}{
		{"guessed", &watcher{hasRun: true, agent: "claude", path: "p", session: session, linkedBy: LinkGuessed, status: StatusLive}, "conversation.guessed"},
		{"unsupported format", &watcher{hasRun: true, agent: "claude", path: "p", session: session, linkedBy: LinkHook, status: StatusUnsupportedFormat, message: "Claude Code 9.9"}, "conversation.unsupported"},
		{"no session yet", &watcher{hasRun: true, agent: "claude", status: StatusSearching}, "conversation.searching"},
		{"error", &watcher{hasRun: true, agent: "claude", status: StatusError}, "conversation.error"},
		{"unsupported agent", &watcher{hasRun: true, agent: "gemini", status: StatusUnsupportedAgent}, "conversation.agent"},
	}
	for _, tt := range tests {
		text, message := tt.w.conversationReason()
		if text == nil || text.Code != tt.code || message == "" {
			t.Errorf("%s: %+v %q", tt.name, text, message)
		}
	}
	w := &watcher{hasRun: true, agent: "claude", path: "p", session: session, linkedBy: LinkHook, status: StatusUnsupportedFormat, message: "Claude Code 9.9"}
	if text, _ := w.conversationReason(); text.Vars["format"] != "Claude Code 9.9" {
		t.Errorf("the unsupported format says which: %+v", text)
	}
	w.status = StatusLive
	if text, _ := w.conversationReason(); text != nil {
		t.Errorf("a readable session has a conversation: %+v", text)
	}
}

// A session not found is only an answer once the loop looked for it: a view that is told "searching" before that puts the
// terminal back for a moment that is over by its next question.
func TestConversationIsLoadingBeforeTheFirstSearchForTheSession(t *testing.T) {
	before := &watcher{hasRun: true, agent: "claude", status: StatusLoading}
	if v := before.conversation(0); v.Status != ConvStatusLoading || v.MessageText != nil {
		t.Errorf("before the first search the answer is loading: %+v", v)
	}
	searched := &watcher{hasRun: true, agent: "claude", status: StatusSearching}
	if v := searched.conversation(0); v.Status != ConvStatusReason || v.MessageText == nil || v.MessageText.Code != "conversation.searching" {
		t.Errorf("after it the session is not found: %+v", v)
	}
	waiting := &watcher{hasRun: true, agent: "claude", status: StatusSearching, messageText: uimsg.Make("companion.newsession"), message: "A new session started."}
	if v := waiting.conversation(0); v.Status != ConvStatusReason || v.MessageText.Code != "companion.newsession" {
		t.Errorf("a session the agent has not written yet keeps its own words: %+v", v)
	}
	other := &watcher{hasRun: true, agent: "codex", status: StatusLoading}
	if v := other.conversation(0); v.Status != ConvStatusReason || v.MessageText.Code != "conversation.agent" {
		t.Errorf("an agent whose session is not read has its reason at once: %+v", v)
	}
}

// A new run of the agent in a terminal starts from "loading", not from the answer of the run before it: a view that asks
// while the loop has not searched for the new run's session yet is not told that it was not found. The loop reads the
// terminal's folder between the run being known and the search, and that is where the test asks.
func TestANewRunDoesNotInheritTheStatusOfTheRunBefore(t *testing.T) {
	root := t.TempDir()
	env := &fakeEnv{
		runs:  map[string]molten.AgentRunInfo{"b1": {BlockId: "b1", Agent: "claude", Started: 1000, Running: true}},
		cwds:  map[string]string{"b1": t.TempDir()},
		views: map[string]CompanionView{},
	}
	m := makeTestManager(env, root)
	w := makeWatcher(m, "b1")
	var asked []ConversationView
	base := m.blockInfo
	m.blockInfo = func(blockId string) (blockInfo, error) {
		asked = append(asked, w.conversation(0))
		return base(blockId)
	}

	w.step()
	if v := w.conversation(0); v.Status != ConvStatusReason || v.MessageText == nil || v.MessageText.Code != "conversation.searching" {
		t.Fatalf("a run whose folder holds no session is searched for: %+v", v)
	}

	env.lock.Lock()
	env.runs["b1"] = molten.AgentRunInfo{BlockId: "b1", Agent: "claude", Started: 2000, Running: true}
	env.lock.Unlock()
	asked = nil
	w.step()
	if len(asked) == 0 {
		t.Fatal("the loop reads the terminal for a new run")
	}
	if v := asked[0]; v.Status != ConvStatusLoading || v.MessageText != nil {
		t.Errorf("the new run has not been searched for yet: %+v", v)
	}
	if v := w.conversation(0); v.Status != ConvStatusReason || v.MessageText == nil || v.MessageText.Code != "conversation.searching" {
		t.Errorf("once it was searched for, the answer is the search's: %+v", v)
	}
}

func TestTranscriptTimelineLevel(t *testing.T) {
	hub := makeTranscriptHub()
	a := MakeClaudeAdapter([]string{"/nowhere"})
	path := filepath.Join(t.TempDir(), "s.jsonl")
	copyConversationFixture(t, "claude-turns.jsonl", path)
	full, err := hub.acquire(a, path, true, false)
	if err != nil {
		t.Fatal(err)
	}
	lean, err := hub.acquire(a, path, false, false)
	if err != nil {
		t.Fatal(err)
	}
	timeline := func() *Timeline {
		s, unlock := full.lockSession()
		defer unlock()
		return s.Timeline()
	}
	if timeline() != nil {
		t.Fatal("a transcript read by the companion alone builds no conversation")
	}
	if err := full.holdTimeline(); err != nil {
		t.Fatal(err)
	}
	if err := lean.holdTimeline(); err != nil {
		t.Fatal(err)
	}
	if tl := timeline(); tl == nil || tl.Len() != 2 {
		t.Fatalf("a transcript read before is read again, so that the conversation has its past: %+v", tl)
	}
	full.releaseTimeline()
	if timeline() == nil {
		t.Error("a reader that holds the conversation keeps it")
	}
	lean.releaseTimeline()
	if timeline() != nil {
		t.Error("the last hold frees it")
	}

	// A file replaced in place: the session read again builds the conversation as long as it is held.
	if err := full.holdTimeline(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"type":"user","message":{"role":"user","content":"a new start"},"uuid":"n1","sessionId":"s"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(conversationWait)
	for time.Now().Before(deadline) {
		if res := full.sync(4); res.err != nil {
			t.Fatal(res.err)
		}
		if tl := timeline(); tl != nil && tl.Len() == 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if tl := timeline(); tl == nil || tl.Len() != 1 || tl.turns[0].items[0].Text != "a new start" {
		t.Errorf("after the file was replaced: %+v", tl)
	}
	full.release()
	lean.release()
	if hub.peek(a, path) != nil {
		t.Error("nobody follows the transcript any more")
	}
}
