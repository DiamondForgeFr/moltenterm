// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package reviewsession

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpreview"
)

// The first prompt of the review's agent is recorded as MoltenTerm's own (FR-CONV-007, AC-5). Not parallel: the records'
// store is the process's own.
func TestTheReviewsFirstPromptIsARequest(t *testing.T) {
	store := agentrequest.MakeStore(t.TempDir())
	recorded := make(chan string, 4)
	agentrequest.SetLive(store, nil, func(blockId string) { recorded <- blockId })
	t.Cleanup(func() { agentrequest.SetLive(nil, nil, nil) })
	repo := makeTestRepo(t)
	f := makeFakeWave()
	m := MakeManager(f.env(repo, t.TempDir()))
	req := startReq(repo)
	req.Brief = true
	if _, err := m.Start(context.Background(), "", req); err != nil {
		t.Fatal(err)
	}
	blockId := <-f.typedCh
	select {
	case got := <-recorded:
		if got != blockId {
			t.Fatalf("the record is of %s, want %s", got, blockId)
		}
	case <-time.After(time.Minute):
		t.Fatal("the first prompt has no record")
	}
	now := time.Now().UnixMilli()
	first := func(text string) agentrequest.Found {
		return store.Match(agentrequest.Read{BlockId: blockId, Agent: "claude", Session: "s1", Run: now, Sure: true,
			Messages: []agentrequest.Message{{Key: "o0", At: now, Text: text}}})["o0"]
	}
	const opening = "[From Brokk (MoltenTerm), on the developer's click] "
	if got := first(opening + "Review something else"); len(got.Records) != 0 {
		t.Fatalf("another first message is a request: %+v", got)
	}
	if got := first(opening + mcpreview.BriefingPrompt(repo.head, false)); len(got.Records) != 1 || got.Records[0].Kind != agentrequest.KindReview || got.Records[0].Params["pr"] != "7" {
		t.Fatalf("the first prompt is %+v", got)
	}
	m.End(context.Background(), mcpreview.SessionKey{Repo: "Owner/Repo", Number: 7})
}

// The pull request may move while the agent's command is typed. Only the race detector tells a read of the record made
// without its lock: run it with -race.
func TestTheHeadMovesWhileTheCommandIsTyped(t *testing.T) {
	t.Parallel()
	f := makeFakeWave()
	m := MakeManager(f.env(testRepo{}, t.TempDir()))
	s := &session{rec: record{Id: "r1", Repo: "Owner/Repo", Number: 7, Agent: "claude", Command: "claude --x"}, blockId: "b1", tabId: "tab1"}
	m.addSession(s)
	started, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		for i := range 200 {
			m.moveHead(s, strings.Repeat("ab"[i%2:i%2+1], 40))
			if i == 0 {
				close(started)
			}
		}
	}()
	<-started
	m.typeCommand(s, "Review it.")
	<-done
	if blockId := <-f.typedCh; f.typed[blockId] != "claude --x" || m.recOf(s).HeadOid != strings.Repeat("b", 40) {
		t.Fatalf("%q was typed in %s", f.typed[blockId], blockId)
	}
}

func TestABriefingSaysWhetherTheDeveloperAskedForIt(t *testing.T) {
	t.Parallel()
	for _, moved := range []bool{true, false} {
		req, _ := agentrequest.From(aboutBriefing(context.Background(), record{Number: 7, Title: "x"}, moved))
		if req.Kind != agentrequest.KindBriefing || req.Click == moved || req.Params["pr"] != "7" {
			t.Errorf("moved %v: %+v", moved, req)
		}
	}
}

func TestTheLinesOfAComment(t *testing.T) {
	t.Parallel()
	for want, at := range map[string]mcpreview.Anchor{"": {}, "12": {Line: 12}, "12-30": {StartLine: 12, Line: 30}, "9": {StartLine: 9, Line: 9}} {
		if got := anchorLines(&at); got != want {
			t.Errorf("%+v: %q, want %q", at, got, want)
		}
	}
}
