// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package web

import (
	"context"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/baseds"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

var electronCaller = localroute.Caller{Source: wshutil.ElectronRoute, IsElectron: true}

// putTestConn stands for registerConn: the socket of stableId is st, as HandleWsInternal leaves it.
func putTestConn(t *testing.T, stableId string, connId string, st *wsConnState) {
	t.Helper()
	GlobalLock.Lock()
	defer GlobalLock.Unlock()
	RouteToConnMap[stableId] = &StableConnInfo{ConnId: connId, LinkId: baseds.NoLinkId, State: st}
	t.Cleanup(func() {
		GlobalLock.Lock()
		defer GlobalLock.Unlock()
		if info := RouteToConnMap[stableId]; info != nil && info.ConnId == connId {
			delete(RouteToConnMap, stableId)
		}
	})
}

func endView(t *testing.T, caller localroute.Caller, tabId string) (ViewEndingAnswer, error) {
	t.Helper()
	rtn, err := handleViewEnd(context.Background(), ViewEndingCommand, caller, map[string]any{"tabid": tabId})
	if err != nil {
		return ViewEndingAnswer{}, err
	}
	return rtn.(ViewEndingAnswer), nil
}

// readEndLog runs ReadLoop on a socket with st, drops the peer's TCP connection without a close frame (what a closed
// renderer does: 1006, "unexpected EOF") and returns the log.
func readEndLog(t *testing.T, st *wsConnState) string {
	t.Helper()
	output := captureLog(t)
	server, client, _ := makeTestWsConnections(t)
	done := startReadLoop(t, server, make(chan baseds.RpcInputChType, 1), st)
	if err := client.NetConn().Close(); err != nil {
		t.Fatalf("drop the peer: %v", err)
	}
	waitDone(t, done, "ReadLoop after the peer dropped")
	return output.String()
}

// #2900: a view Electron main ends (evicted from the cache, its tab or window closed, a superseded switch) drops its
// socket without a close frame. Main says so first, and the end is logged as a close.
func TestEndedViewDropIsLoggedAsClose(t *testing.T) {
	st := makeWsConnState()
	putTestConn(t, "tab:test", "conn-1", st)
	answer, err := endView(t, electronCaller, "test")
	if err != nil || !answer.Marked {
		t.Fatalf("Electron main could not mark the view's socket: %v %+v", err, answer)
	}
	logs := readEndLog(t, st)
	if strings.Contains(logs, "ReadPump error") {
		t.Fatalf("the end of a view main closed was logged as an error: %s", logs)
	}
	if !strings.Contains(logs, "ReadPump closed (tab:test) after its view was ended") || !strings.Contains(logs, "1006") {
		t.Fatalf("missing the close log of an ended view: %s", logs)
	}
}

// #2900: a socket that drops while its view lives (main ended another view, or none) is still a fault.
func TestLiveViewDropStaysAnError(t *testing.T) {
	st := makeWsConnState()
	putTestConn(t, "tab:test", "conn-1", st)
	putTestConn(t, "tab:other", "conn-2", makeWsConnState())
	if _, err := endView(t, electronCaller, "other"); err != nil {
		t.Fatalf("end the other view: %v", err)
	}
	logs := readEndLog(t, st)
	if !strings.Contains(logs, "ReadPump error (tab:test)") || strings.Contains(logs, "after its view was ended") {
		t.Fatalf("a drop on a live view lost its error log: %s", logs)
	}
}

// #2900: the mark is the socket's, not the tab's: the next view of the same tab gets a socket of its own, unmarked.
func TestNextViewOfTheTabIsNotMarked(t *testing.T) {
	ended := makeWsConnState()
	putTestConn(t, "tab:test", "conn-1", ended)
	if _, err := endView(t, electronCaller, "test"); err != nil {
		t.Fatalf("end the view: %v", err)
	}
	next := makeWsConnState()
	putTestConn(t, "tab:test", "conn-2", next)
	if !ended.viewEnded.Load() || next.viewEnded.Load() {
		t.Fatalf("the mark did not stay on the ended view's socket (ended %v, next %v)", ended.viewEnded.Load(), next.viewEnded.Load())
	}
	if logs := readEndLog(t, next); !strings.Contains(logs, "ReadPump error (tab:test)") {
		t.Fatalf("the next view's drop lost its error log: %s", logs)
	}
}

// #2900: a view with no socket (the hot spare, a view between reconnects) has nothing to mark.
func TestEndingAViewWithoutSocketMarksNothing(t *testing.T) {
	answer, err := endView(t, electronCaller, "nosocket")
	if err != nil || answer.Marked {
		t.Fatalf("a view without a socket was marked: %v %+v", err, answer)
	}
}

// #2900: only Electron main ends views; a window or a terminal cannot hide another tab's faults.
func TestOnlyElectronMainEndsAView(t *testing.T) {
	st := makeWsConnState()
	putTestConn(t, "tab:test", "conn-1", st)
	for name, caller := range map[string]localroute.Caller{
		"window":   {Source: wshutil.MakeTabRouteId("win"), IsWindow: true, TabId: "win"},
		"terminal": {Source: "proc:b", IsLocalTerminal: true, BlockId: "b"},
		"unknown":  {},
	} {
		if _, err := endView(t, caller, "test"); err == nil {
			t.Fatalf("%s ended a tab view", name)
		}
	}
	if st.viewEnded.Load() {
		t.Fatal("a refused caller marked the socket")
	}
	if _, err := endView(t, electronCaller, ""); err == nil {
		t.Fatal("a request without a tab was answered")
	}
	if _, err := handleViewEnd(context.Background(), "other", electronCaller, map[string]any{"tabid": "test"}); err == nil {
		t.Fatal("an unknown command was answered")
	}
}

// The route lets the windows reach the handler (which refuses them) and keeps every remote caller out.
func TestViewEndRoutePolicy(t *testing.T) {
	route := viewEndRoute()
	if route.Id != ViewEndRouteId {
		t.Fatalf("route id %q", route.Id)
	}
	if !route.Policy.Admits(ViewEndingCommand, electronCaller) {
		t.Fatal("the policy refuses Electron main")
	}
	if route.Policy.Admits(ViewEndingCommand, localroute.Caller{}) {
		t.Fatal("the policy admits an unverified caller")
	}
}
