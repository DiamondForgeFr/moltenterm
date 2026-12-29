// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package filegive

import (
	"context"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/termupdate"
)

func giveData() map[string]any {
	return map[string]any{
		"panelblockid": panelBlock,
		"agentblockid": agentBlock,
		"instruction":  "Read them",
		"paths":        []string{"/a/b"},
		"agent":        "claude",
		"started":      agentStarted,
		"sessionid":    agentSession,
	}
}

func checkData() map[string]any {
	return map[string]any{
		"panelblockid":  panelBlock,
		"paths":         []string{"/a/b"},
		"agentblockids": []string{agentBlock},
	}
}

// Giving files types into a terminal: only a window asks, from its dialog. An agent's terminal, Electron main, a remote
// host and a source forged on any link are refused, and nothing is typed for them.
func TestOnlyAWindowCanGiveFiles(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, route(w.giver()))
	if err != nil {
		t.Fatal(err)
	}
	routetest.MustRefuse(t, link, e.NonWindows(), GiveCommand, giveData())
	routetest.MustRefuse(t, link, e.NonWindows(), CheckCommand, checkData())
	if len(w.typedCalls()) != 0 {
		t.Fatal("a caller that is not a window typed")
	}
	data, errStr := routetest.Ask(t, link, e.Window(), CheckCommand, checkData())
	if errStr != "" || data == nil {
		t.Fatalf("a window's check: %v %q", data, errStr)
	}
	if len(w.typedCalls()) != 0 {
		t.Fatal("a check typed")
	}
	if _, errStr := routetest.Ask(t, link, e.Window(), GiveCommand, giveData()); errStr != "" {
		t.Fatalf("a window's give: %q", errStr)
	}
	calls := w.typedCalls()
	if len(calls) != 1 || calls[0].Message != "Read them\nFiles:\n/a/b" {
		t.Fatalf("typed %+v", calls)
	}
}

func TestPolicyAdmitsTheWindowAlone(t *testing.T) {
	t.Parallel()
	policy := route(makeWorld().giver()).Policy
	for _, command := range []string{CheckCommand, GiveCommand} {
		if !policy.Admits(command, localroute.Caller{IsWindow: true}) {
			t.Errorf("%s: a window asks", command)
		}
		for name, caller := range map[string]localroute.Caller{
			"electron":       {IsElectron: true},
			"local terminal": {IsLocalTerminal: true},
			"remote host":    {},
		} {
			if policy.Admits(command, caller) {
				t.Errorf("%s: %s must not ask", command, name)
			}
		}
	}
}

// windowCaller is the window of the tab the world's panel and agent are in, as the router proves it.
var windowCaller = localroute.Caller{IsWindow: true, TabId: panelTab}

func TestHandleRefusesWhatItDoesNotKnow(t *testing.T) {
	t.Parallel()
	g := makeWorld().giver()
	if _, err := handle(context.Background(), g, windowCaller, "other", nil); err == nil {
		t.Error("an unknown command is refused")
	}
	if _, err := handle(context.Background(), g, windowCaller, GiveCommand, map[string]any{"instruction": "x", "paths": []string{"/a"}}); err == nil {
		t.Error("a give with no panel and no agent is refused")
	}
	if _, err := handle(context.Background(), g, windowCaller, CheckCommand, map[string]any{"paths": []string{"/a"}}); err == nil {
		t.Error("a check with no panel is refused")
	}
	for _, caller := range []localroute.Caller{{}, {IsWindow: true}, {IsElectron: true, TabId: panelTab}} {
		if _, err := handle(context.Background(), g, caller, CheckCommand, checkData()); err == nil {
			t.Errorf("%+v: a caller with no tab of its own is refused", caller)
		}
	}
}

// A window gives the files of its own tab to the agents of that tab. A panel or an agent of another tab is no one's
// to type into from this window, however the request names it: the request never says which tab it comes from, the
// router does (#2899, review of slice 5).
func TestAWindowGivesOnlyInItsOwnTab(t *testing.T) {
	t.Parallel()
	other := localroute.Caller{IsWindow: true, TabId: "tab-elsewhere"}

	w := makeWorld()
	rtn, err := handle(context.Background(), w.giver(), other, GiveCommand, giveData())
	if err != nil {
		t.Fatal(err)
	}
	if res := rtn.(GiveResult); res.Result != ResultRefused || res.Code != AgentOtherTab || len(w.typedCalls()) != 0 {
		t.Fatalf("a window of another tab gave: %+v, typed %+v", res, w.typedCalls())
	}

	data := checkData()
	data["callertab"] = panelTab
	data["tab"] = panelTab
	rtn, err = handle(context.Background(), w.giver(), other, CheckCommand, data)
	if err != nil {
		t.Fatal(err)
	}
	check := rtn.(CheckResult)
	if len(check.Agents) != 1 || check.Agents[0].Status != AgentOtherTab || check.Agents[0].Agent != "" {
		t.Fatalf("a window of another tab was offered an agent: %+v", check.Agents)
	}

	rtn, err = handle(context.Background(), w.giver(), windowCaller, CheckCommand, checkData())
	if err != nil {
		t.Fatal(err)
	}
	if check = rtn.(CheckResult); check.Agents[0].Status != AgentReady {
		t.Fatalf("the window of the tab is not offered its agent: %+v", check.Agents)
	}
}

func TestAnAnswerOfTheRouteIsAGiveResult(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	rtn, err := handle(context.Background(), w.giver(), windowCaller, GiveCommand, giveData())
	if err != nil {
		t.Fatal(err)
	}
	res, ok := rtn.(GiveResult)
	if !ok || res.Result != termupdate.InputSent {
		t.Fatalf("%T %+v", rtn, rtn)
	}
}
