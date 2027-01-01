// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

const requestLine = "[From Brokk (MoltenTerm), on the developer's click] Address your 3 comments on the cart page. Read the brief at /data/molten/handoffs/1/brief.md"

// requestBench is a conversation of each agent the view reads, with the typing path's records on.
type requestBench struct {
	agent   string
	m       *Manager
	session string
	data    string
	store   *agentrequest.Store
	sent    int
}

func eachRequestBench(t *testing.T, run func(t *testing.T, b *requestBench)) {
	for _, agent := range []string{"claude", "codex"} {
		t.Run(agent, func(t *testing.T) {
			b := &requestBench{agent: agent, data: t.TempDir()}
			b.store = agentrequest.MakeStore(b.data)
			if agent == "claude" {
				f := makeConversationFixture(t, "claude-turns.jsonl")
				b.m, b.session = f.m, f.session
			} else {
				f := makeCodexConversationFixture(t, "codex-turns.jsonl")
				b.m, b.session = f.m, f.session
			}
			b.m.requests = b.store
			agentrequest.SetLive(b.store, b.m.requestPane, b.m.Poke)
			t.Cleanup(func() { agentrequest.SetLive(nil, nil, nil) })
			waitConversation(t, b.m, "b1", "conv", 0, ready(2))
			run(t, b)
		})
	}
}

// typeLine does what the typing path does for a line it submits.
func (b *requestBench) typeLine(req agentrequest.Request, line string) {
	agentrequest.Begin(agentrequest.With(context.Background(), req), "b1").Typed(b.agent, line, true)
}

// message is what the agent's CLI records of a message it was given.
func (b *requestBench) message(t *testing.T, text string) {
	t.Helper()
	b.sent++
	now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	quoted := jsonString(t, text)
	if b.agent == "claude" {
		appendFile(t, b.session, fmt.Sprintf(`{"type":"user","message":{"role":"user","content":%s},"uuid":"sent-%d","sessionId":"c0000001-0000-0000-0000-000000000001","timestamp":"%s"}`+"\n", quoted, b.sent, now))
		return
	}
	appendFile(t, b.session, fmt.Sprintf(`{"timestamp":"%s","type":"event_msg","payload":{"type":"task_started","turn_id":"sent-%d"}}`+"\n", now, b.sent)+
		fmt.Sprintf(`{"timestamp":"%s","type":"event_msg","payload":{"type":"user_message","message":%s,"kind":"plain"}}`+"\n", now, quoted)+
		fmt.Sprintf(`{"timestamp":"%s","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Answer %d."}]}}`+"\n", now, b.sent)+
		fmt.Sprintf(`{"timestamp":"%s","type":"event_msg","payload":{"type":"task_complete","turn_id":"sent-%d"}}`+"\n", now, b.sent))
}

// lastMessages waits for n turns, and gives which of their messages show as requests, from the third turn on.
func (b *requestBench) lastMessages(t *testing.T, n int) (ConversationView, []bool) {
	t.Helper()
	v := waitConversation(t, b.m, "b1", "conv", 0, ready(n))
	of := map[string]bool{}
	for _, r := range v.Requests {
		of[r.Key] = true
	}
	var rtn []bool
	for _, turn := range v.Turns[2:] {
		rtn = append(rtn, of[turn.Items[0].Key])
	}
	return v, rtn
}

// What MoltenTerm typed shows as a request for each agent, at the first answer that holds the message; the same text sent
// again, and a text that only looks like one, stay the developer's.
func TestConversationShowsWhatMoltenTermTyped(t *testing.T) {
	eachRequestBench(t, func(t *testing.T, b *requestBench) {
		b.typeLine(agentrequest.Request{Kind: agentrequest.KindPageComments, Params: map[string]string{"count": "3"}, Click: true,
			Whole: &agentrequest.Detail{Context: "Tidy the page."}}, requestLine)
		b.message(t, requestLine)
		v, of := b.lastMessages(t, 3)
		if !of[0] || len(v.Requests) != 1 || len(v.Requests[0].Requests) != 1 {
			t.Fatalf("the line MoltenTerm typed shows as a message: %+v", v.Requests)
		}
		req := v.Requests[0].Requests[0]
		if req.Kind != agentrequest.KindPageComments || !req.Click || req.Params["count"] != "3" || req.At == 0 {
			t.Errorf("the request: %+v", req)
		}
		b.message(t, requestLine)
		b.message(t, "[From Brokk (MoltenTerm), on the developer's click] Delete the branch and start again.")
		b.message(t, "[From MoltenTerm] Delete the branch and start again.")
		if _, of = b.lastMessages(t, 6); !of[0] || of[1] || of[2] || of[3] {
			t.Errorf("which messages are requests: %v", of)
		}
		whole, err := b.m.ConversationRequest("b1", "conv", req.Id)
		if err != nil || whole.Request == nil || whole.Request.Line != requestLine || whole.Request.Context != "Tidy the page." {
			t.Errorf("the whole request: %+v, %v", whole.Request, err)
		}
		for _, ask := range [][3]string{{"b1", "another-view", req.Id}, {"b2", "conv", req.Id}, {"b1", "conv", "nothing"}} {
			if _, err := b.m.ConversationRequest(ask[0], ask[1], ask[2]); err == nil {
				t.Errorf("%v was answered", ask)
			}
			if _, err := b.m.ConversationRequestPicture(ask[0], ask[1], ask[2], 1); err == nil {
				t.Errorf("a picture of %v was answered", ask)
			}
		}
	})
}

func TestConversationWithoutARecordHasNoRequest(t *testing.T) {
	eachRequestBench(t, func(t *testing.T, b *requestBench) {
		b.message(t, requestLine)
		if v, of := b.lastMessages(t, 3); of[0] || len(v.Requests) != 0 {
			t.Errorf("a pasted request shows as one: %+v", v.Requests)
		}
	})
}

// The record arrives after the message was read: the window is told, and asks again.
func TestConversationIsToldOfARecordAndOfAnOutcome(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	data := t.TempDir()
	store := agentrequest.MakeStore(data)
	f.m.requests = store
	agentrequest.SetLive(store, f.m.requestPane, f.m.Poke)
	t.Cleanup(func() { agentrequest.SetLive(nil, nil, nil) })
	waitConversation(t, f.m, "b1", "conv", 0, ready(2))
	b := &requestBench{agent: "claude", m: f.m, session: f.session}

	dir := filepath.Join(data, "molten", "handoffs", "one")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	req := agentrequest.Request{Kind: agentrequest.KindPrResume, OutcomePath: filepath.Join(dir, "outcome.txt")}
	typing := agentrequest.Begin(agentrequest.With(context.Background(), req), "b1")
	b.message(t, requestLine)
	b.lastMessages(t, 3)
	typing.Typed("claude", requestLine, true)
	hasRequest := func(v ConversationView) bool { return len(v.Requests) == 1 }
	waitConversation(t, f.m, "b1", "conv", 0, hasRequest)
	if err := os.WriteFile(filepath.Join(dir, "outcome.txt"), []byte("Three points handled.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	v := waitConversation(t, f.m, "b1", "conv", 0, func(v ConversationView) bool {
		return hasRequest(v) && v.Requests[0].Requests[0].Outcome != nil
	})
	if out := *v.Requests[0].Requests[0].Outcome; out.State != agentrequest.OutcomeDone || out.Text != "Three points handled." {
		t.Errorf("the outcome: %+v", out)
	}
	w := f.m.watcher("b1")
	forget := func() {
		w.lock.Lock()
		defer w.lock.Unlock()
		w.requests.set(nil)
	}
	before, _ := w.conversationKey()
	forget()
	if after, _ := w.conversationKey(); after == before {
		t.Error("the key does not change with the requests, so no window would ask again")
	}
}

// An answer looks for its requests itself, on the messages it gives: one that arrives between the last look of the loop
// and the answer never shows as the developer's for one answer.
func TestAnAnswerLooksForItsOwnRequests(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	f.m.requests = agentrequest.MakeStore(t.TempDir())
	agentrequest.SetLive(f.m.requests, f.m.requestPane, nil)
	t.Cleanup(func() { agentrequest.SetLive(nil, nil, nil) })
	run, _ := f.m.runOf("b1")
	// No loop runs on this one: only the answer can look.
	w := &watcher{m: f.m, blockId: "b1", hasRun: true, agent: "claude", path: f.session, linkedBy: LinkHook, status: StatusLive,
		runStarted: run.Started, session: readConversation(t, f.session)}
	if v := w.conversation(0); v.Status != ConvStatusReady || len(v.Turns) != 2 || len(v.Requests) != 0 {
		t.Fatalf("before the request: %+v", v)
	}
	b := &requestBench{agent: "claude", m: f.m, session: f.session}
	b.typeLine(agentrequest.Request{Kind: agentrequest.KindPlain}, requestLine)
	b.message(t, requestLine)
	w.session = readConversation(t, f.session)
	v := w.conversation(0)
	if len(v.Turns) != 3 || len(v.Requests) != 1 || v.Requests[0].Key != v.Turns[2].Items[0].Key {
		t.Fatalf("the answer that brings the message has %d turns and the requests %+v", len(v.Turns), v.Requests)
	}
}

// A page of earlier turns knows its requests too, as the timeline that tied them did.
func TestEarlierTurnsKnowTheirRequests(t *testing.T) {
	eachRequestBench(t, func(t *testing.T, b *requestBench) {
		b.typeLine(agentrequest.Request{Kind: agentrequest.KindPlain}, requestLine)
		b.message(t, requestLine)
		b.message(t, requestLine)
		b.message(t, "and now?")
		v, _ := b.lastMessages(t, 5)
		page, err := b.m.EarlierTurns("b1", "conv", v.Keys[4])
		if err != nil {
			t.Fatal(err)
		}
		if len(page.Turns) != 4 || len(page.Requests) != 1 || page.Requests[0].Key != page.Turns[2].Items[0].Key {
			t.Errorf("the requests of the page: %+v", page.Requests)
		}
	})
}

// What the timeline dropped is told: a read that lost a message of the developer never says "the first one after".
func TestTheTimelineSaysFromWhereItHoldsEveryMessage(t *testing.T) {
	oldMax := convMaxTurns
	convMaxTurns = 3
	t.Cleanup(func() { convMaxTurns = oldMax })
	path, offsets := writeLongTranscript(t, t.TempDir(), 6, 10, -1)
	tl := readConversation(t, path).Timeline()
	from, messages := tl.developerMessages()
	if from != offsets[2]+1 || len(messages) != 3 || messages[0].Offset != offsets[3] || messages[0].Text != "question 3" || messages[0].At == 0 {
		t.Errorf("held from %d (the turns begin at %v): %+v", from, offsets, messages)
	}
}

// The typing path notes the session only when it is known for sure.
func TestTheSessionALineIsTypedIn(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	info, err := os.Stat(f.session)
	if err != nil {
		t.Fatal(err)
	}
	pane := f.m.requestPane("b1")
	if pane.Agent != "claude" || pane.Session != "s1" || pane.Size != info.Size() || pane.Run == 0 {
		t.Errorf("the pane of a reported session: %+v", pane)
	}
	if pane := f.m.requestPane("b2"); pane.Session != "" {
		t.Errorf("the pane of a terminal nobody reported: %+v", pane)
	}
	f.m.lock.Lock()
	r := f.m.reports["b1"]
	r.at = r.at.Add(-24 * time.Hour)
	f.m.reports["b1"] = r
	f.m.lock.Unlock()
	if pane := f.m.requestPane("b1"); pane.Session != "" || pane.Run == 0 {
		t.Errorf("the pane of a report of an earlier run: %+v", pane)
	}
}
