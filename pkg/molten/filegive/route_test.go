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

func TestHandleRefusesWhatItDoesNotKnow(t *testing.T) {
	t.Parallel()
	g := makeWorld().giver()
	if _, err := handle(context.Background(), g, "other", nil); err == nil {
		t.Error("an unknown command is refused")
	}
	if _, err := handle(context.Background(), g, GiveCommand, map[string]any{"instruction": "x", "paths": []string{"/a"}}); err == nil {
		t.Error("a give with no panel and no agent is refused")
	}
	if _, err := handle(context.Background(), g, CheckCommand, map[string]any{"paths": []string{"/a"}}); err == nil {
		t.Error("a check with no panel is refused")
	}
}

func TestAnAnswerOfTheRouteIsAGiveResult(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	rtn, err := handle(context.Background(), w.giver(), GiveCommand, giveData())
	if err != nil {
		t.Fatal(err)
	}
	res, ok := rtn.(GiveResult)
	if !ok || res.Result != termupdate.InputSent {
		t.Fatalf("%T %+v", rtn, rtn)
	}
}
