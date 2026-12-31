// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"reflect"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
)

// #3104: at the first message of a session Codex finds a title in a hidden turn, in a thread of its own that has no rollout,
// and runs notify when that turn ends. The orders are the ones a real trial recorded; the ids are invented.

const (
	codexOwnThread   = "0199c0de-0000-7000-8000-000000003104"
	codexTitleThread = "0199c0de-0000-7000-8000-00000000aaaa"
)

func codexTitleEnd() molten.AgentStateRequest {
	req := codexDone("title-turn")
	req.SessionId, req.SessionUnknown = codexTitleThread, true
	return req
}

func codexOwnEnd(turn string) molten.AgentStateRequest {
	req := codexDone(turn)
	req.SessionId = codexOwnThread
	return req
}

// codexReceive reports as ReportAgentState does; it tells whether the report was read.
func codexReceive(t *testing.T, h *agentHarness, req molten.AgentStateRequest) bool {
	t.Helper()
	req.BlockId, req.Agent = "b1", molten.AgentIdCodex
	applied, err := h.states.receive(req)
	if err != nil {
		t.Fatal(err)
	}
	return applied
}

// wantUntouched: a report leaves the whole run as it was.
func wantUntouched(t *testing.T, h *agentHarness, req molten.AgentStateRequest) {
	t.Helper()
	before, _ := h.states.runOf("b1")
	dialogs := len(h.states.records["b1"].dialogs)
	if codexReceive(t, h, req) {
		t.Fatal("a foreign turn's end was read")
	}
	after, _ := h.states.runOf("b1")
	if !reflect.DeepEqual(after, before) || len(h.states.records["b1"].dialogs) != dialogs {
		t.Fatalf("a foreign turn's end changed the run:\n%+v\n%+v", before, after)
	}
}

func TestCodexTitleEndWhileTheApprovalIsOpen(t *testing.T) {
	h, r := codexPane(t)
	codexTurnStarted(t, h, r, "turn-1")
	wait := codexMainWait()
	wait.TurnId = "turn-1"
	codexReceive(t, h, wait)
	wantCodexState(t, h, molten.AgentStateWaiting, "the approval waits")
	h.clock = h.clock.Add(700 * time.Millisecond)
	wantUntouched(t, h, codexTitleEnd())
	settleFor(h, 5*time.Second)
	wantCodexState(t, h, molten.AgentStateWaiting, "the title's end leaves the approval open")
	if got := h.states.inputHeld("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("held %q", got)
	}
	h.key("y")
	codexTurnEnded(h, r, "turn-1")
	codexReceive(t, h, codexOwnEnd("turn-1"))
	wantRest(t, h, "the pane's own end ends it")
	if got := h.states.inputHeld("b1"); got != "" {
		t.Fatalf("held %q at rest", got)
	}
}

func TestCodexTitleEndBeforeTheApproval(t *testing.T) {
	h, r := codexPane(t)
	codexTurnStarted(t, h, r, "turn-1")
	wantUntouched(t, h, codexTitleEnd())
	wantCodexState(t, h, molten.AgentStateWorking, "the pane's turn still runs")
	h.clock = h.clock.Add(700 * time.Millisecond)
	wait := codexMainWait()
	wait.TurnId = "turn-1"
	codexReceive(t, h, wait)
	settleFor(h, 5*time.Second)
	wantCodexState(t, h, molten.AgentStateWaiting, "the approval waits")
}

func TestCodexFirstMessageWorksUntilItsOwnEnd(t *testing.T) {
	h, r := codexPane(t)
	h.clock = h.clock.Add(5 * time.Second)
	// Neither the start nor the title's end waited for a tick.
	r.write(codexEvent(h.clock, "task_started", "turn-1"))
	h.clock = h.clock.Add(time.Second)
	// Only the open turn proves this one foreign, and only the report itself reads it.
	title := codexTitleEnd()
	title.SessionUnknown = false
	if codexReceive(t, h, title) || codexReceive(t, h, codexTitleEnd()) {
		t.Fatal("the title's end was read")
	}
	settleFor(h, 20*time.Second)
	wantCodexState(t, h, molten.AgentStateWorking, "at work until its own end")
	r.write(codexEvent(h.clock, "task_complete", "turn-1"))
	if !codexReceive(t, h, codexOwnEnd("turn-1")) {
		t.Fatal("the pane's own end was not read")
	}
	wantRest(t, h, "its own end")
	// A title found after the pane's turn ended is no news either: it would be a second notification.
	wantUntouched(t, h, codexTitleEnd())
}

// What proves a report foreign, and what must still end a turn.
func TestCodexWhichTurnEndsAreForeign(t *testing.T) {
	end := func(turn string, thread string, unknown bool) molten.AgentStateRequest {
		req := codexDone(turn)
		req.SessionId, req.SessionUnknown = thread, unknown
		return req
	}
	const newThread = "0199c0de-0000-7000-8000-00000000bbbb"
	for _, tc := range []struct {
		name    string
		open    bool
		req     molten.AgentStateRequest
		foreign bool
	}{
		{"another thread and an unknown turn, own turn open", true, end("x", newThread, false), true},
		{"no thread and an unknown turn, own turn open", true, end("x", "", false), true},
		{"no thread and no turn, own turn open", true, end("", "", false), false},
		{"own turn, whatever the thread", true, end("turn-1", newThread, true), false},
		{"own thread, its start not read yet", true, end("turn-2", codexOwnThread, false), false},
		{"own thread, its transcript not found", true, end("turn-2", codexOwnThread, true), false},
		{"a new session of the process, whose rollout is not followed yet", false, end("x", newThread, false), false},
		{"a thread with no transcript, own turn ended", false, end("x", newThread, true), true},
		{"no thread, own turn ended", false, end("x", "", false), false},
	} {
		h, r := codexPane(t)
		codexTurnStarted(t, h, r, "turn-1")
		if !tc.open {
			codexTurnEnded(h, r, "turn-1")
		}
		if got := !codexReceive(t, h, tc.req); got != tc.foreign {
			t.Errorf("%s: foreign %v", tc.name, got)
		}
		if !tc.foreign && !atRest(h.states.records["b1"].state) && tc.req.TurnId != "" {
			t.Errorf("%s: the pane did not come to rest: %q", tc.name, h.states.records["b1"].state)
		}
	}
}

// With no rollout, the session the hooks reported tells; with neither, a turn's end counts as before, and so does any other
// agent's.
func TestCodexTurnEndWithNoRollout(t *testing.T) {
	own := localroute.Caller{IsLocalTerminal: true, BlockId: "b1"}
	pane := func(session string) *agentHarness {
		h := makeAgentHarness()
		h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
		req := molten.AgentStateRequest{BlockId: "b1", Agent: molten.AgentIdCodex, State: molten.AgentStateWorking, SessionId: session}
		codexReceive(t, h, req)
		h.states.noteSession(own, req)
		return h
	}
	h := pane(codexOwnThread)
	wantUntouched(t, h, codexTitleEnd())
	mine := codexOwnEnd("turn-1")
	mine.SessionUnknown = true
	if !codexReceive(t, h, mine) {
		t.Fatal("the reported session's end was not read, its transcript found or not")
	}
	wantRest(t, h, "the reported session's end")
	h = pane("")
	if !codexReceive(t, h, codexTitleEnd()) {
		t.Fatal("nothing tells the pane's session: its turn's end counts")
	}
	wantRest(t, h, "as before")

	h = makeAgentHarness()
	req := molten.AgentStateRequest{BlockId: "b1", Agent: molten.AgentIdKimi, State: molten.AgentStateWorking, SessionId: "s-1"}
	if _, err := h.states.receive(req); err != nil {
		t.Fatal(err)
	}
	h.states.noteSession(own, req)
	req.State, req.SessionId, req.SessionUnknown = molten.AgentStateDone, "s-2", true
	if applied, _ := h.states.receive(req); !applied {
		t.Fatal("another agent's end is never foreign")
	}
}

// The whole way of a report: the foreign end tells no checkpoint listener, and no turn end renames the pane's session.
func TestCodexForeignEndReachesNothingElse(t *testing.T) {
	h, r := codexPane(t)
	was := defaultAgentStates
	defaultAgentStates = h.states
	ended := make(chan string, 4)
	SetTurnEndListener(func(blockId string, agent string) { ended <- agent })
	t.Cleanup(func() {
		SetTurnEndListener(nil)
		defaultAgentStates = was
	})
	codexTurnStarted(t, h, r, "turn-1")
	own := localroute.Caller{IsLocalTerminal: true, BlockId: "b1"}
	h.states.noteSession(own, molten.AgentStateRequest{BlockId: "b1", Agent: molten.AgentIdCodex, SessionId: codexOwnThread})
	title := codexTitleEnd()
	title.BlockId, title.Agent = "b1", molten.AgentIdCodex
	if applied, err := ReportAgentState(context.Background(), title); applied || err != nil {
		t.Fatalf("applied %v, %v", applied, err)
	}
	h.states.noteSession(own, title)
	if run, _ := h.states.runOf("b1"); run.SessionId != codexOwnThread {
		t.Fatalf("the title's thread became the pane's session: %q", run.SessionId)
	}
	mine := codexOwnEnd("turn-1")
	mine.BlockId, mine.Agent = "b1", molten.AgentIdCodex
	if applied, err := ReportAgentState(context.Background(), mine); !applied || err != nil {
		t.Fatalf("applied %v, %v", applied, err)
	}
	// turnEnded tells the listener from a goroutine: a first call by the title's end would have made two. The wait is only
	// the time a wrong second call has to show; a right run passes however slow the machine is.
	<-ended
	select {
	case <-ended:
		t.Fatal("the title's end told the listener too")
	case <-time.After(50 * time.Millisecond):
	}
}

// The barrier of what MoltenTerm types reads the rollout itself: a wrong rest shown does not open it.
func TestCodexInputIsHeldWhateverTheStateShows(t *testing.T) {
	h, r := codexPane(t)
	if got := h.states.inputHeld("b1"); got != "" {
		t.Fatalf("held %q at rest", got)
	}
	h.clock = h.clock.Add(5 * time.Second)
	r.write(codexEvent(h.clock, "task_started", "turn-1"))
	if got := h.states.inputHeld("b1"); got != molten.AgentStateWorking {
		t.Fatalf("a turn no tick has read yet: held %q", got)
	}
	h.settle(time.Second)
	codexReceive(t, h, codexOwnEnd("turn-unknown"))
	wantRest(t, h, "a wrong rest")
	if got := h.states.inputHeld("b1"); got != molten.AgentStateWorking {
		t.Fatalf("the rollout's turn is open: held %q", got)
	}
	codexTurnEnded(h, r, "turn-1")
	if got := h.states.inputHeld("b1"); got != "" {
		t.Fatalf("held %q after the turn", got)
	}
	// A dialog with no rollout to read.
	h = makeAgentHarness()
	h.states.processAgent("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: codexTestPid, StartMs: h.clock.UnixMilli()}, true)
	codexReceive(t, h, codexSubWait("sub-1"))
	h.states.records["b1"].state = molten.AgentStateIdle
	if got := h.states.inputHeld("b1"); got != molten.AgentStateWaiting {
		t.Fatalf("a dialog is listed: held %q", got)
	}
	if got := h.states.inputHeld("none"); got != "" {
		t.Fatalf("no agent: held %q", got)
	}
}
