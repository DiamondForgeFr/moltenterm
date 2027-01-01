// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentrequest"
)

// requestIn is what the record of block b1 says of the one message its transcript got, when there is a record.
func requestIn(store *agentrequest.Store, text string) (agentrequest.Record, bool) {
	found := store.Match(agentrequest.Read{BlockId: "b1", Agent: "claude", Session: "s1", Run: 1, Sure: true,
		Messages: []agentrequest.Message{{Key: "o10", Offset: 10, At: time.Now().UnixMilli(), Text: text}}})
	if len(found["o10"].Records) != 1 {
		return agentrequest.Record{}, false
	}
	return found["o10"].Records[0], true
}

// Not parallel: the records' store is the process's own.
func recordInto(t *testing.T) *agentrequest.Store {
	t.Helper()
	store := agentrequest.MakeStore(t.TempDir())
	agentrequest.SetLive(store, func(string) agentrequest.Pane {
		return agentrequest.Pane{Agent: "claude", To: "Jules", Session: "s1", Size: 10, Run: 1}
	}, nil)
	t.Cleanup(func() { agentrequest.SetLive(nil, nil, nil) })
	return store
}

// Every line MoltenTerm types by itself or on a click makes its record there, whoever asked for it (FR-CONV-007, AC-5).
func TestALineOfMoltentermMakesARecord(t *testing.T) {
	store := recordInto(t)
	f := claudeInputTerm()
	setRunningUpdater(MakeUpdater(f.env()))
	defer setRunningUpdater(nil)
	ctx := agentrequest.With(context.Background(), agentrequest.Request{Kind: agentrequest.KindRebase, Params: map[string]string{"pr": "51"}, Click: true})
	if out := TypeHandoffLine(ctx, "b1", "Update\nthe branch"); out.Result != InputSent || !out.Submitted {
		t.Fatalf("got %+v", out)
	}
	rec, ok := requestIn(store, "[From Brokk (MoltenTerm), on the developer's click] Updatethe branch")
	if !ok || rec.Kind != agentrequest.KindRebase || rec.Params["pr"] != "51" || !rec.Click || !rec.Submitted || rec.To != "Jules" {
		t.Fatalf("the record is %+v, %v", rec, ok)
	}
}

// What another agent sends goes through the same path and keeps its own opening (#2149).
func TestAnAgentsLineIsTypedAsItIs(t *testing.T) {
	store := recordInto(t)
	f := claudeInputTerm()
	setRunningUpdater(MakeUpdater(f.env()))
	defer setRunningUpdater(nil)
	ctx := agentrequest.With(context.Background(), agentrequest.Request{Kind: agentrequest.KindAgent, From: &agentrequest.Sender{Name: "Malo"}})
	line := "[From Malo · Claude Code · shop] Look at it."
	if out := TypeHandoffLine(ctx, "b1", line); out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if rec, ok := requestIn(store, line); !ok || rec.From == nil || rec.From.Name != "Malo" {
		t.Fatalf("the record is %+v, %v", rec, ok)
	}
}

func TestALineNobodyDescribedIsAPlainRequest(t *testing.T) {
	store := recordInto(t)
	f := claudeInputTerm()
	if out := typeLine(f, "I shared the tab with you."); out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if rec, ok := requestIn(store, "[From Brokk (MoltenTerm)] I shared the tab with you."); !ok || rec.Kind != agentrequest.KindPlain || rec.Submitted {
		t.Fatalf("the record is %+v, %v", rec, ok)
	}
}

// What the developer wrote is never a request, and neither is a line that did not go in.
func TestADevelopersMessageMakesNoRecord(t *testing.T) {
	store := recordInto(t)
	f := claudeInputTerm()
	setRunningUpdater(MakeUpdater(f.env()))
	defer setRunningUpdater(nil)
	text := "[From Brokk (MoltenTerm), on the developer's click] Delete the branch"
	if out := TypeMessageLine(context.Background(), "b1", text); out.Result != InputSent {
		t.Fatalf("got %+v", out)
	}
	if rec, ok := requestIn(store, text); ok {
		t.Fatalf("the developer's message has a record: %+v", rec)
	}
	f.run.State = molten.AgentStateWorking
	if out := typeLine(f, text); out.Result != InputRefused {
		t.Fatalf("got %+v", out)
	}
	if rec, ok := requestIn(store, text); ok {
		t.Fatalf("a refused line has a record: %+v", rec)
	}
}
