// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package keepawake

import (
	"context"
	"encoding/base64"
	"fmt"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agenthook"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/subagentwork"
)

// #3203: the gate with the real agent states behind it. The run the gate reads is never written by hand here: the hooks'
// reports and the keys go through attention.StatesReplay.

type statesGate struct {
	*gateService
	r *attention.StatesReplay
}

func claudeStartMark() []byte {
	return fmt.Appendf(nil, "\x1b]16162;C;{\"cmd64\":\"%s\"}\x07", base64.StdEncoding.EncodeToString([]byte("claude")))
}

func makeStatesGate(t *testing.T) *statesGate {
	g := &statesGate{gateService: makeBesideService(t)}
	g.r = attention.MakeStatesReplay(g.clock())
	g.s.agentRun = g.r.Run
	g.s.gate.env.AgentRun = g.r.Run
	g.s.gate.env.Resumed = g.r.AnsweredInWindow
	g.s.gate.env.Open = g.r.SetOpenRequests
	g.s.gate.env.SubagentOver = g.r.SubagentOverAt
	g.r.Output("block-1", claudeStartMark())
	g.r.Process("block-1", molten.AgentProcess{Agent: molten.AgentIdClaude, Pid: gateAgentPid, StartMs: gateAgentStart})
	g.report(molten.AgentStateRequest{State: molten.AgentStateWorking})
	g.r.Session("block-1", gateSession)
	if run, ok := g.r.Run("block-1"); !ok || !run.Running || run.Pid != gateAgentPid {
		t.Fatalf("the run is %+v", run)
	}
	return g
}

func (g *statesGate) pass(d time.Duration) {
	g.advance(d)
	g.r.Advance(d)
}

func (g *statesGate) report(req molten.AgentStateRequest) {
	g.t.Helper()
	g.pass(100 * time.Millisecond)
	req.BlockId, req.Agent = "block-1", molten.AgentIdClaude
	if err := g.r.Report(req); err != nil {
		g.t.Fatal(err)
	}
	g.s.gate.SettleBlock("block-1")
}

func (g *statesGate) key(data string) {
	g.pass(100 * time.Millisecond)
	g.r.Input("block-1", []byte(data))
	g.s.gate.SettleBlock("block-1")
}

func callOf(command string) string {
	return agenthook.ToolCallKey("Bash", map[string]any{"command": command})
}

// asks is a request of the session, or of one of its sub-agents, whose dialog is drawn while its hook waits.
func (g *statesGate) asks(subagent string, command string) (<-chan PermissionAnswer, GateRequest) {
	g.t.Helper()
	g.pass(100 * time.Millisecond)
	req := besideRequest(command)
	req.AgentId, req.ToolCall = subagent, callOf(command)
	out, shown := g.heldUnseen(context.Background(), req)
	g.report(molten.AgentStateRequest{State: molten.AgentStateWaiting, Opened: true, WaitFor: subagent})
	if again := g.only(); again.Id != shown.Id {
		g.t.Fatalf("saying the agent waits changed the card: %+v", again)
	}
	return out, shown
}

// ran reports the end of a call.
func (g *statesGate) ran(subagent string, command string) {
	g.t.Helper()
	g.report(molten.AgentStateRequest{State: molten.AgentStateWorking, Subagent: subagent, ToolCall: callOf(command)})
}

func (g *statesGate) mustBeInFlight(want bool, when string) {
	g.t.Helper()
	g.pass(2 * dialogCloses)
	if got := g.inFlight(); got != want {
		g.t.Fatalf("%s: in flight %v, want %v", when, got, want)
	}
}

func (g *statesGate) mustShow(id string, when string) {
	g.t.Helper()
	if left := g.only(); left.Id != id || left.State != RequestHeld {
		g.t.Fatalf("%s: shown %+v", when, left)
	}
}

const answerInTerminal = "agentState.requestInTerminal"

// mustSay checks the state MoltenTerm reads and shows of the agent, and the words beside it ("" for none of the request's).
func (g *statesGate) mustSay(state string, key string, when string) {
	g.t.Helper()
	run, _ := g.r.Run("block-1")
	shown := g.r.Shown("block-1")
	said := ""
	if shown.MessageText != nil {
		said = shown.MessageText.Code
	}
	if run.State != state || shown.State != state || said != key {
		g.t.Fatalf("%s: the run says %s, the windows show %s %q, want %s %q", when, run.State, shown.State, said, state, key)
	}
}

func (g *statesGate) mustShowNone(when string) {
	g.t.Helper()
	if left := requestsOf(g.s.gate, "block-1"); len(left) != 0 {
		g.t.Fatalf("%s: shown %+v", when, left)
	}
}

// over says what the companion read of a sub-agent that ended with no stop.
func (g *statesGate) over(ids ...string) {
	at := map[string]int64{}
	for _, id := range ids {
		at[id] = g.clock().UnixMilli()
	}
	g.r.SubagentsOver("block-1", at)
	g.s.gate.Settle()
}

func (g *statesGate) mainTurns(n int) {
	g.t.Helper()
	for range n {
		g.pass(5 * time.Second)
		g.report(molten.AgentStateRequest{State: molten.AgentStateWorking})
		g.pass(5 * time.Second)
		g.report(molten.AgentStateRequest{State: molten.AgentStateDone})
	}
}

// Point A of the second review: a sub-agent its lead killed reports no stop.
func TestStatesAKilledSubagentsRequestIsOver(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	out, shown := g.asks("a-1", "go test ./a")
	g.mainTurns(3)
	g.mustShow(shown.Id, "nothing says the sub-agent ended")
	g.mustBeInFlight(true, "nothing says the sub-agent ended")
	g.over("a-1")
	g.mustBeOver(out, shown.Id)
	g.mustBeInFlight(false, "the sub-agent was killed")
	g.mustSay(molten.AgentStateDone, "", "the sub-agent was killed")

	// Its lead resumed it: what it asks now is after that end.
	_, again := g.asks("a-1", "go test ./b")
	g.s.gate.Settle()
	g.mustShow(again.Id, "resumed since")
	g.mustBeInFlight(true, "resumed since")
}

// Point A: one Escape interrupts the main turn and the two sub-agents it waited for. No hook says so.
func TestStatesAnEscapeThatEndsTwoSubagents(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	outA, a := g.asks("a-1", "go test ./a")
	outB, b := g.asks("a-2", "go test ./b")
	g.key("\x1b")
	g.mustBeOver(outA, a.Id)
	g.mustBeOver(outB, b.Id)
	g.mustBeInFlight(true, "nothing says that both ended")
	g.mustSay(molten.AgentStateWaiting, answerInTerminal, "nothing says that both ended")
	g.over("a-1", "a-2")
	g.mustBeInFlight(false, "both ended")
	g.mustSay(molten.AgentStateIdle, "", "both ended")
}

// Point A: when no file says anything, what a person sends in the terminal ends the dead requests, one by one.
func TestStatesTheTerminalAlwaysEndsADeadRequest(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	g.asks("a-1", "go test ./a")
	g.asks("a-2", "go test ./b")
	g.report(molten.AgentStateRequest{State: molten.AgentStateDone})
	for range 2 {
		g.mustBeInFlight(true, "a dead request is left")
		g.key("\r")
		g.report(molten.AgentStateRequest{State: molten.AgentStateWorking})
		g.report(molten.AgentStateRequest{State: molten.AgentStateDone})
	}
	g.mustBeInFlight(false, "the terminal took two messages")
}

// Point B: the key that answers a dialog takes the card of the next one with it. The agent keeps waiting, and says where.
func TestStatesTheAgentWaitsForTheRequestAKeyHid(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	outA, a := g.asks("", "go test ./a")
	outB, b := g.asks("a-1", "rm -r build")
	g.key("1")
	g.mustBeOver(outA, a.Id)
	g.mustBeOver(outB, b.Id)
	g.mustSay(molten.AgentStateWaiting, answerInTerminal, "the first was allowed")
	g.ran("", "go test ./a")
	g.mustSay(molten.AgentStateWaiting, answerInTerminal, "the first ran")
	told := g.r.Notices()
	g.pass(5 * time.Second)
	g.report(molten.AgentStateRequest{State: molten.AgentStateDone})
	g.mustSay(molten.AgentStateWaiting, answerInTerminal, "the main turn is over")
	if g.r.Notices() != told {
		t.Fatal("the developer was told that the agent is done")
	}
	g.pass(8 * time.Hour)
	g.s.gate.Settle()
	g.mustSay(molten.AgentStateWaiting, answerInTerminal, "eight hours later")
	g.mustBeInFlight(true, "eight hours later")
	g.key("1")
	g.mustSay(molten.AgentStateDone, "", "its own key")
	g.ran("a-1", "rm -r build")
	g.mustBeInFlight(false, "it ran")
}

// Point B: with one request, the key typed for it is its answer, and a tool that ran beside its dialog is not.
func TestStatesOneRequestWaitsUntilItsKey(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	_, shown := g.asks("", "go test ./a")
	g.ran("", "ls")
	g.mustShow(shown.Id, "a tool ran beside it")
	g.mustSay(molten.AgentStateWaiting, "", "a tool ran beside it")
	g.key("1")
	g.mustShowNone("answered")
	g.mustSay(molten.AgentStateWorking, "", "answered")
	g.mustBeInFlight(true, "until the call ends")

	g = makeStatesGate(t)
	_, shown = g.asks("", "go test ./a")
	g.click(shown.Id, GateTerminal)
	g.mustSay(molten.AgentStateWaiting, answerInTerminal, "left to the terminal")
}

// Point C: a request refused with the mouse, then a newer one of the same session answered from a window.
func TestStatesAnOlderRequestInDoubtStaysOut(t *testing.T) {
	t.Parallel()
	for _, doubtFirst := range []bool{true, false} {
		g := makeStatesGate(t)
		outA, a := g.asks("", "rm -r build")
		working := molten.AgentStateRequest{State: molten.AgentStateWorking}
		if doubtFirst {
			g.report(working)
			g.mustSay(molten.AgentStateWorking, "", "the agent works on")
		}
		outB, b := g.asks("", "ls")
		if !doubtFirst {
			g.report(working)
		}
		g.mustShow(b.Id, "the newer asks")
		if got := recvAnswer(t, outA); got.Decision != "" {
			t.Fatalf("the older's hook got %+v", got)
		}
		g.click(b.Id, GateAllow)
		if got := recvAnswer(t, outB); got.Decision != PermissionAllow {
			t.Fatalf("the newer's hook got %+v", got)
		}
		g.mustShowNone("the newer was answered")
		g.mustSay(molten.AgentStateWorking, "", "the newer runs")
		g.mustBeInFlight(true, "the older may still be open")
		g.ran("", "ls")
		g.mustShowNone("the newer ran")
		if got := g.click(a.Id, GateAllow); got != GateGone {
			t.Fatalf("the older was answered: %s", got)
		}
	}
}

func TestStatesASubagentThatAsksTwiceLeavesNoStaleCard(t *testing.T) {
	t.Parallel()
	for _, reported := range []bool{true, false} {
		g := makeStatesGate(t)
		outA, a := g.asks("a-1", "go test ./a")
		g.key("\r")
		g.mustBeOver(outA, a.Id)
		if reported {
			g.ran("a-1", "go test ./a")
			g.mustBeInFlight(false, "once the sub-agent went on")
		}
		outB, b := g.asks("a-1", "rm -r build")
		g.key("\x1b")
		g.mustBeOver(outB, b.Id)
		g.mustBeInFlight(true, "a refusal nothing confirmed")
		g.report(molten.AgentStateRequest{State: molten.AgentStateDone, Subagent: "a-1"})
		g.mustBeInFlight(false, "once the sub-agent stopped")
	}
}

// #3211: the windows are told which sub-agents wait for the developer, whoever shows the request, until it is answered, its
// call ran or the sub-agent ended.
func TestStatesTheWindowsKnowWhichSubagentsAsk(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	wantAsking := func(when string, want ...string) {
		t.Helper()
		if got := g.r.Shown("block-1").Asking; !slices.Equal(got, want) {
			t.Fatalf("%s: %v ask, want %v", when, got, want)
		}
	}
	outMain, main := g.asks("", "go vet ./...")
	wantAsking("the main session asks")
	g.click(main.Id, GateAllow)
	recvAnswer(t, outMain)
	g.ran("", "go vet ./...")

	out, shown := g.asks("a-1", "go test ./a")
	wantAsking("a sub-agent asks", "a-1")
	g.click(shown.Id, GateAllow)
	recvAnswer(t, out)
	wantAsking("answered in the window")
	g.ran("a-1", "go test ./a")

	g.asks("a-1", "go test ./b")
	g.key("\r")
	wantAsking("answered in the terminal")
	g.ran("a-1", "go test ./b")

	g.asks("a-1", "go test ./c")
	g.asks("a-2", "go test ./d")
	wantAsking("two ask", "a-1", "a-2")
	g.key("\r")
	wantAsking("one key for two requests says nothing of whose it was", "a-1", "a-2")
	g.ran("a-1", "go test ./c")
	wantAsking("the first one's call ran", "a-2")
	g.over("a-2")
	wantAsking("the second one ended")
}

// Two dialogs come one after the other, whose order is not known: the key ends both cards, and the conversation waits for
// both calls.
func TestStatesAKeyEndsEveryCardOfTwoParallelRequests(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	outA, a := g.asks("", "go test ./a")
	outB, b := g.asks("a-1", "go test ./b")
	if got := g.click(a.Id, GateAllow); got != GateGone {
		t.Fatalf("the request behind was answered: %s", got)
	}
	g.key("\r")
	g.mustBeOver(outA, a.Id)
	g.mustBeOver(outB, b.Id)
	g.mustBeInFlight(true, "after one key")
	g.ran("a-1", "go test ./b")
	g.mustBeInFlight(true, "the session's own dialog is open")
	g.key("\r")
	g.ran("", "go test ./a")
	g.mustBeInFlight(false, "once both ran")
}

// The mouse, or another device: no key is typed, and the end of the very call says it was allowed.
func TestStatesTheEndOfTheCallEndsItsRequestWithNoKey(t *testing.T) {
	t.Parallel()
	for _, subagent := range []string{"", "a-1"} {
		g := makeStatesGate(t)
		out, shown := g.asks(subagent, "go test ./...")
		g.ran(subagent, "ls")
		g.mustShow(shown.Id, "another tool ended")
		g.ran("a-2", "go test ./...")
		g.mustShow(shown.Id, "another sub-agent's same call ended")
		g.mustBeInFlight(true, "while the dialog is open")
		g.ran(subagent, "go test ./...")
		g.mustBeOver(out, shown.Id)
		g.mustBeInFlight(false, "once the call ran")
	}
}

// Two calls that are word for word the same: the end of the first, allowed from a window, is not the second's.
func TestStatesTheEndOfAnAnsweredCallIsNotTheNextOnes(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	outA, a := g.asks("", "make")
	if got := g.click(a.Id, GateAllow); got != GateAnswered {
		t.Fatalf("answer %s", got)
	}
	recvAnswer(t, outA)
	outB, b := g.asks("", "make")
	g.ran("", "make")
	g.mustShow(b.Id, "the first's end")
	g.mustBeInFlight(true, "the second's dialog is open")
	g.ran("", "make")
	g.mustBeOver(outB, b.Id)
	g.mustBeInFlight(false, "both ran")
}

// A refused call never ends: its refusal leaves nothing to take for the next one's end.
func TestStatesARefusedCallLeavesNothingBehind(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	outA, a := g.asks("", "make")
	g.click(a.Id, GateDeny)
	recvAnswer(t, outA)
	outB, b := g.asks("", "make")
	g.ran("", "make")
	g.mustBeOver(outB, b.Id)
}

// Point 7 of the review: a sub-agent in the background goes on after the main session's turn, and so does its dialog.
func TestStatesTheMainTurnsEndLeavesASubagentsDialog(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	outMain, main := g.asks("", "go vet ./...")
	outSub, sub := g.asks("a-1", "go test ./...")
	// Past gateMovedSlackMs: the main session's rest counts from there.
	g.pass(5 * time.Second)
	g.report(molten.AgentStateRequest{State: molten.AgentStateDone})
	g.mustShow(sub.Id, "the main session's turn ended")
	g.mustSay(molten.AgentStateWaiting, "", "the main session's turn ended")
	if a := recvAnswer(t, outMain); a.Decision != "" {
		t.Fatalf("the main session's hook got %+v", a)
	}
	if got := g.click(main.Id, GateAllow); got != GateGone {
		t.Fatalf("the ended turn's request was answered: %s", got)
	}
	g.mustBeInFlight(true, "the sub-agent's dialog is open")
	if got := g.click(sub.Id, GateAllow); got != GateAnswered {
		t.Fatalf("answer %s", got)
	}
	if a := recvAnswer(t, outSub); a.Decision != PermissionAllow {
		t.Fatalf("the sub-agent's hook got %+v", a)
	}
	g.mustBeInFlight(false, "once it was answered")
}

func TestStatesEveryKeyThatMayAnswerEndsTheCard(t *testing.T) {
	t.Parallel()
	for _, key := range []string{
		"\r", "\x1b", "1", "3", "y", "n", "\x03", "\x1b[Z", "\x1b[13u", "\x1b[27u", "\x1b[13;1:1u", "\x1b[57414u", "\x1b[9;2u",
		"\x1b[27;2;9~", "\x1b[27;1;13~", "\x1b[13;5u", "\x1b[99;5u", "\x1b[49u", "\x1b[27;129u",
	} {
		g := makeStatesGate(t)
		out, shown := g.asks("", "rm build.log")
		g.key(key)
		if left := requestsOf(g.s.gate, "block-1"); len(left) != 0 {
			t.Errorf("key %q left the card", key)
			continue
		}
		g.mustBeOver(out, shown.Id)
	}
	g := makeStatesGate(t)
	_, shown := g.asks("", "rm build.log")
	for _, key := range []string{"\x1b[A", "\x1b[B", "\t", "x", "\x1b[I", "\x1b[?1;2c", "\x1b[13;1:3u", "\x1b[27;1:3u", "\x1b[120u"} {
		g.key(key)
		g.mustShow(shown.Id, fmt.Sprintf("key %q", key))
	}
}

// Enter in its longer form is an Enter for the conversation too: the hook that follows confirms the answer.
func TestStatesTheLongFormOfEnterIsConfirmed(t *testing.T) {
	t.Parallel()
	for _, key := range []string{"\x1b[13u", "\x1b[27u", "\x1b[27;1;13~"} {
		g := makeStatesGate(t)
		g.asks("", "rm build.log")
		g.key(key)
		g.mustBeInFlight(true, "before any hook")
		g.report(molten.AgentStateRequest{State: molten.AgentStateWorking})
		g.mustBeInFlight(false, "after "+fmt.Sprintf("%q", key))
	}
}

// Point 8 of the review: the reminder of a dialog that a window has just closed was already on its way.
func TestStatesALateReminderTellsNothing(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	reminder := molten.AgentStateRequest{State: molten.AgentStateWaiting, Reminder: true}
	out, shown := g.asks("", "go test ./...")
	told := g.r.Notices()
	if told != 1 {
		t.Fatalf("the developer was told %d times", told)
	}
	g.pass(6 * time.Second)
	g.click(shown.Id, GateAllow)
	recvAnswer(t, out)
	g.report(reminder)
	if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWorking || g.r.Notices() != told {
		t.Fatalf("state %s, told %d times", run.State, g.r.Notices())
	}
	g.pass(time.Minute)
	g.report(reminder)
	if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWaiting || g.r.Notices() != told+1 {
		t.Fatalf("a later dialog: state %s, told %d times", run.State, g.r.Notices())
	}
}

// Point 9 of the review: the older of two requests has its card back once the newer is answered from a window.
func TestStatesTheOlderRequestComesBack(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	outA, a := g.asks("", "go test ./a")
	outB, b := g.asks("a-1", "go test ./b")
	g.click(b.Id, GateAllow)
	recvAnswer(t, outB)
	g.mustShow(a.Id, "the newer was answered")
	if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWaiting {
		t.Fatalf("the agent still waits on the older: %s", run.State)
	}
	if got := g.click(a.Id, GateAllow); got != GateAnswered {
		t.Fatalf("answer %s", got)
	}
	if got := recvAnswer(t, outA); got.Decision != PermissionAllow {
		t.Fatalf("the hook got %+v", got)
	}
	if run, _ := g.r.Run("block-1"); run.State != molten.AgentStateWorking {
		t.Fatalf("state %s", run.State)
	}
}

// Point 3 of the review: turning the autonomous mode on is a click on the request too.
func TestStatesAModeAllowsNoRequestTheTerminalAnswered(t *testing.T) {
	t.Parallel()
	g := makeStatesGate(t)
	out, _ := g.asks("", "rm build.log")
	g.r.Input("block-1", []byte("\x1b"))
	if got := g.autonomous(gateSession, ModeAlways, ""); got.Status != ModeSet || got.Autonomy.Approved != 0 {
		t.Fatalf("mode %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the refused request's hook got %+v", a)
	}

	g = makeStatesGate(t)
	out, _ = g.asks("", "ls")
	if got := g.autonomous(gateSession, ModeAlways, ""); got.Status != ModeSet || got.Autonomy.Approved != 1 {
		t.Fatalf("mode %+v", got)
	}
	if a := recvAnswer(t, out); a.Decision != PermissionAllow {
		t.Fatalf("the held request's hook got %+v", a)
	}
}

func TestAModeAllowsNoRequestOfAnotherRun(t *testing.T) {
	t.Parallel()
	f := makeGateFixture(t)
	g := f.gate()
	f.setRun("block-1", testRun)
	out, shown := f.holdAsync(g, holdRequest("block-1", "rm build.log"), time.Minute)
	other := RunRef{Pid: testRun.Pid + 1, StartMs: testRun.StartMs + 1}
	if got := g.SetMode(GateModeRequest{Run: other, BlockId: "block-1", SessionId: shown.SessionId, Mode: ModeAlways}); got.Status != ModeSet || got.Autonomy.Approved != 0 {
		t.Fatalf("mode %+v", got)
	}
	g.Answer(GateAnswer{Id: shown.Id, BlockId: "block-1", Decision: GateTerminal})
	g.ForgetBlock("block-1")
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook got %+v", a)
	}
}

// Point 2 of the review: a session, or a sub-agent, that refuses instead of asking.
func TestAModeThatAsksNobodyIsNotHeldUnseen(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	req := besideRequest("ls")
	req.PermissionMode = "dontAsk"
	if a := g.answerNow(req); a.Wait != "" || a.Decision != "" || a.Waiting {
		t.Fatalf("held %+v", a)
	}
}

// The service wavesrv runs, with the real agent states: a key typed in the terminal reaches the gate by itself, and a
// window's answer the states.
func TestTheServiceFollowsTheTerminalsAnswers(t *testing.T) {
	const block = "gate-wiring-block"
	s := makeService(Hooks{})
	t.Cleanup(func() {
		attention.SetAnswerListener(nil)
		s.gate.ForgetBlock(block)
		subagentwork.Default.Discard(block)
	})
	if s.gateWait != maxGateWait || maxGateWait < besideBudget {
		t.Fatalf("a hook may wait %v", s.gateWait)
	}
	if reflect.ValueOf(s.gate.env.Resumed).Pointer() != reflect.ValueOf(attention.AnsweredInWindow).Pointer() {
		t.Fatal("a window's answer does not reach the agent states")
	}
	attention.ScanTerminalOutput(block, claudeStartMark())
	if run, ok := attention.AgentRun(block); !ok || !run.Running {
		t.Fatalf("the run is %+v", run)
	}
	req := besideRequest("ls")
	req.BlockId = block
	req.Flight = s.gate.BeginRequest(req)
	if id := s.gate.Open(HoldRequest{Req: req, Hold: time.Hour, Beside: true}); id == "" || len(requestsOf(s.gate, block)) != 1 {
		t.Fatalf("not held: %q", id)
	}
	if run, _ := attention.AgentRun(block); run.State != molten.AgentStateWaiting {
		t.Fatalf("the open request does not reach the agent states: %+v", run)
	}
	subagentwork.Default.SetOver(block, map[string]int64{"a-1": 7})
	if at := s.gate.env.SubagentOver(block, "a-1"); at != 7 {
		t.Fatalf("a sub-agent's end does not reach the gate: %d", at)
	}
	attention.TerminalInput(block, []byte("\x1b"))
	if left := requestsOf(s.gate, block); len(left) != 0 {
		t.Fatalf("still shown: %+v", left)
	}
}

// A wait whose request never ends is bounded by the route, whatever the gate does.
func TestTheHooksWaitIsBounded(t *testing.T) {
	t.Parallel()
	g := makeBesideService(t)
	g.s.gateWait = time.Millisecond
	first := g.answerNow(besideRequest("ls"))
	out := make(chan PermissionAnswer, 1)
	go func() {
		answer, _ := (&routeLink{s: g.s}).handle(context.Background(), PermissionWaitCommand, localroute.Caller{BlockId: "block-1"},
			PermissionWait{BlockId: "block-1", Id: first.Wait})
		out <- answer.(PermissionAnswer)
	}()
	if a := recvAnswer(t, out); a.Decision != "" {
		t.Fatalf("the hook got %+v", a)
	}
}
