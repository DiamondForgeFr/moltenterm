// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"encoding/json"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
)

// The route lets in MoltenTerm's windows only: a program in a terminal, Electron main or a remote host would otherwise
// make the developer's gh read a forge and spend the developer's subscription on an explanation.
func TestOnlyTheWindowsMayAsk(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	f := makeFixture(t)
	link, err := localroute.MakeLink(e.Router, f.svc.route())
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]any{"dir": f.dir, "repo": testRepo, "number": 7, "lang": "en", "explain": true, "auto": true}
	routetest.MustRefuse(t, link, e.NonWindows(), GetCommand, data)
	f.svc.waitIdle()
	if f.agent.count() != 0 || len(f.gh.calls()) != 0 {
		t.Fatalf("a refused caller ran something: %d runs, %d calls of gh", f.agent.count(), len(f.gh.calls()))
	}

	answer, errStr := routetest.Ask(t, link, e.Window(), GetCommand, data)
	if errStr != "" {
		t.Fatalf("the window: %s", errStr)
	}
	got, ok := answer.(map[string]any)
	if !ok {
		t.Fatalf("the answer: %#v", answer)
	}
	if got["state"] != StateWriting {
		t.Errorf("the window's ask: %v", got)
	}
	f.svc.waitIdle()
	if f.agent.count() != 1 {
		t.Errorf("the window's ask ran the agent %d times", f.agent.count())
	}
}

// The window's data is lowercase JSON, as the contract says, and the answer carries only the contract's words.
func TestTheRouteSpeaksLowercaseJson(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	f := makeFixture(t)
	link, err := localroute.MakeLink(e.Router, f.svc.route())
	if err != nil {
		t.Fatal(err)
	}
	data := map[string]any{"dir": f.dir, "repo": testRepo, "number": 7, "lang": "en", "headoid": headOf(7), "tickets": []int{41}, "explain": true}
	routetest.Ask(t, link, e.Window(), GetCommand, data)
	f.svc.waitIdle()
	answer, errStr := routetest.Ask(t, link, e.Window(), GetCommand, map[string]any{"dir": f.dir, "repo": testRepo, "number": 7, "lang": "en", "headoid": headOf(7)})
	if errStr != "" {
		t.Fatal(errStr)
	}
	raw, err := json.Marshal(answer)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got["state"] != StateReady || got["lang"] != "en" || got["title"] == "" || got["goal"] == "" || got["done"] == "" {
		t.Errorf("the answer: %s", raw)
	}
	tech, ok := got["tech"].(map[string]any)
	if !ok || tech["cause"] == "" || tech["fix"] == "" {
		t.Errorf("the technical part: %s", raw)
	}
	if _, has := got["stale"]; has {
		t.Errorf("a text that is up to date says it is stale: %s", raw)
	}
	for key := range got {
		for _, r := range key {
			if r >= 'A' && r <= 'Z' || r == '_' {
				t.Errorf("a key that is not lowercase: %q", key)
			}
		}
	}
	if Event != "molten:prexplain" || RouteId != "molten:prexplain" || GetCommand != "moltenprexplainget" {
		t.Errorf("the names the window's client uses changed: %s, %s, %s", Event, RouteId, GetCommand)
	}
}

func TestAnUnknownCommandIsAnError(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	f := makeFixture(t)
	link, err := localroute.MakeLink(e.Router, f.svc.route())
	if err != nil {
		t.Fatal(err)
	}
	if _, errStr := routetest.Ask(t, link, e.Window(), "moltenprexplainclear", map[string]any{}); errStr == "" {
		t.Errorf("an unknown command was answered")
	}
}
