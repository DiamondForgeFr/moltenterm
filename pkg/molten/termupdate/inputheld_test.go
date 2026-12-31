// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentcontinuity"
	"github.com/wavetermdev/waveterm/pkg/molten/attention"
)

// #3104: a real trial had a Codex shown at rest whose approval was open, and the Enter of /status approved a command. The
// states here are the real ones, over a synthetic rollout; the terminal is the fake one of the other tests.

const heldThread = "0199c0de-0000-7000-8000-000000003104"

type heldTerm struct {
	*quitTerm
	t    *testing.T
	r    *attention.StatesReplay
	path string
}

func makeHeldTerm(t *testing.T) *heldTerm {
	t.Helper()
	dir := filepath.Join(t.TempDir(), ".codex", "sessions", "2026", "12", "01")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	h := &heldTerm{quitTerm: startedCodex(t, nil, nil), t: t, r: attention.MakeStatesReplay(time.UnixMilli(1_700_000_000_000)),
		path: filepath.Join(dir, "rollout-2026-12-01T10-00-00-"+heldThread+".jsonl")}
	start := h.r.Now().UnixMilli()
	h.r.Process("b1", molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: 200, StartMs: start})
	h.write("session_meta", "")
	h.r.Rollout("b1", 200, start, h.path)
	shown := h.u.env.AgentRun
	h.u.env.AgentRun = func(blockId string) (molten.AgentRunInfo, bool) {
		run, ok := shown(blockId)
		real, _ := h.r.Run(blockId)
		run.State, run.StateByHook = real.State, real.StateByHook
		return run, ok
	}
	h.u.env.InputHeld = h.r.InputHeld
	return h
}

func (h *heldTerm) write(kind string, turn string) {
	h.t.Helper()
	h.r.Advance(100 * time.Millisecond)
	at := h.r.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	line := fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":%q,"turn_id":%q}}`, at, kind, turn)
	switch kind {
	case "session_meta":
		line = fmt.Sprintf(`{"timestamp":%q,"type":"session_meta","payload":{"id":%q,"cwd":"/tmp/demo"}}`, at, heldThread)
	case "item_completed":
		line = fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"item_completed","turn_id":%q,"item":{"type":"Plan","id":"plan-1","text":"# Demo plan"}}}`, at, turn)
	}
	f, err := os.OpenFile(h.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		h.t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteString(line + "\n"); err != nil {
		h.t.Fatal(err)
	}
}

func (h *heldTerm) report(req molten.AgentStateRequest) {
	h.t.Helper()
	h.r.Advance(100 * time.Millisecond)
	req.BlockId, req.Agent = "b1", molten.AgentIdCodex
	if err := h.r.Report(req); err != nil {
		h.t.Fatal(err)
	}
}

// wronglyAtRest: the pane shows rest while its own rollout's turn is open. An end of the pane's own thread, for a turn
// nothing knows, stands for whatever would make the shown state wrong again.
func (h *heldTerm) wronglyAtRest() {
	h.t.Helper()
	h.write("task_started", "turn-1")
	h.r.InputHeld("b1")
	h.report(molten.AgentStateRequest{State: molten.AgentStateDone, TurnEnd: true, TurnId: "turn-x", SessionId: heldThread})
	if run, _ := h.u.env.AgentRun("b1"); run.State != molten.AgentStateDone && run.State != molten.AgentStateIdle {
		h.t.Fatalf("the shown state should be a wrong rest: %q", run.State)
	}
}

var heldPaths = []struct {
	name string
	send func(h *heldTerm) (refused bool, reason string)
}{
	{"panel command", func(h *heldTerm) (bool, string) {
		out := h.ask(agentcontinuity.ActionStatus, true)
		return out.Result == InputRefused && out.Offer == OfferInterrupt, out.Reason
	}},
	{"quit", func(h *heldTerm) (bool, string) {
		out := h.ask(agentcontinuity.ActionQuit, true)
		return out.Result == InputRefused, out.Reason
	}},
	{"page comment or shared page", func(h *heldTerm) (bool, string) {
		out := h.u.TypeLine(context.Background(), "b1", "look at this page")
		return out.Result == InputRefused, out.Reason
	}},
	{"hand-off", func(h *heldTerm) (bool, string) {
		out := h.u.typeLine(context.Background(), "b1", "a hand-off", true)
		return out.Result == InputRefused, out.Reason
	}},
	{"message line", func(h *heldTerm) (bool, string) {
		out := h.u.typeTextUpTo(context.Background(), "b1", "yes", true, MaxTypedMessage)
		return out.Result == InputRefused, out.Reason
	}},
	{"own message", func(h *heldTerm) (bool, string) {
		out := h.u.typeOwnMessage(context.Background(), "b1", "yes", OwnPromptFacts{})
		return out.Result == InputRefused, out.Reason
	}},
	{"restart", func(h *heldTerm) (bool, string) {
		out := h.u.RestartAgent(context.Background(), AgentRestartRequest{BlockId: "b1", Agent: molten.AgentIdCodex})
		return out.Status == StatusAgentBusy, InputReasonWorking
	}},
	// The companion's Context block (#3041).
	{"compact", func(h *heldTerm) (bool, string) {
		out := h.ask(agentcontinuity.ActionCompact, true)
		return out.Result == InputRefused, out.Reason
	}},
	{"start over", func(h *heldTerm) (bool, string) {
		out := h.ask(agentcontinuity.ActionClear, true)
		return out.Result == InputRefused, out.Reason
	}},
	{"careful restart", func(h *heldTerm) (bool, string) {
		out := h.restartCarefully()
		return out.Status == StatusAgentBusy, InputReasonWorking
	}},
}

func TestNothingIsTypedWhileCodexsOwnTurnIsOpen(t *testing.T) {
	for _, path := range heldPaths {
		h := makeHeldTerm(t)
		h.wronglyAtRest()
		if refused, reason := path.send(h); !refused || reason != InputReasonWorking || len(h.f.input) != 0 {
			t.Errorf("%s: refused %v, reason %q, typed %q", path.name, refused, reason, h.f.input)
		}
		if info := h.u.AgentInputInfo("b1"); info.Held != molten.AgentStateWorking {
			t.Errorf("%s: held %q", path.name, info.Held)
		}
	}
	h := makeHeldTerm(t)
	h.wronglyAtRest()
	h.write("task_complete", "turn-1")
	if out := h.ask(agentcontinuity.ActionStatus, true); out.Result != InputSent {
		t.Fatalf("the turn ended: %+v", out)
	}
}

// Each path that types several keys stops at the turn, or the dialog, that begins between two of them; the state shown
// before the first key was right.
func TestTheNextKeyIsNotTypedOnceCodexIsBusy(t *testing.T) {
	for _, state := range []string{molten.AgentStateWorking, molten.AgentStateWaiting} {
		for _, path := range heldPaths {
			h := makeHeldTerm(t)
			busy := ""
			h.u.env.InputHeld = func(string) string { return busy }
			send := h.u.env.SendInput
			h.u.env.SendInput = func(blockId string, data []byte) error {
				busy = state
				return send(blockId, data)
			}
			path.send(h)
			if len(h.f.input) != 1 || strings.Contains(h.f.input[0], "\r") {
				t.Errorf("%s, %s: typed %q after the first key", path.name, state, h.f.input)
			}
		}
	}
}

// A message of the conversation's field, one that names another agent (#842) included, passes the same barrier: before its
// text, and before its Enter. The field writes to no Codex today; the day it does, this holds.
func TestAConversationMessageIsHeldToo(t *testing.T) {
	for _, text := range []string{"yes", "ask @Zoé "} {
		f := convTerm()
		out := convSend(convUpdater(f, func(env *Env) {
			env.InputHeld = func(string) string { return molten.AgentStateWaiting }
		}), text)
		if out.Result != InputRefused || typedKeys(f) != "" {
			t.Errorf("%q: %+v, typed %q", text, out, typedKeys(f))
		}
		f = convTerm()
		held := ""
		out = convSend(convUpdater(f, func(env *Env) {
			env.InputHeld = func(string) string { return held }
			send := env.SendInput
			env.SendInput = func(blockId string, data []byte) error {
				held = molten.AgentStateWaiting
				return send(blockId, data)
			}
		}), text)
		if out.Result == InputSent || typedKeys(f) != pasteStart+text+pasteEnd {
			t.Errorf("%q, a dialog that opens before Enter: %+v, typed %q", text, out, typedKeys(f))
		}
	}
}

func TestTheInterruptKeyStillStopsAHeldTurn(t *testing.T) {
	h := makeHeldTerm(t)
	h.wronglyAtRest()
	if out := h.ask(agentcontinuity.ActionInterrupt, false); out.Result != InputSent || strings.Join(h.f.input, "|") != keyEscape {
		t.Fatalf("%+v, typed %q", out, h.f.input)
	}
	h = makeHeldTerm(t)
	h.u.env.InputHeld = func(string) string { return molten.AgentStateWaiting }
	if out := h.ask(agentcontinuity.ActionInterrupt, false); out.Reason != InputReasonWaiting || len(h.f.input) != 0 {
		t.Fatalf("a dialog takes no Escape: %+v, typed %q", out, h.f.input)
	}
	// The dialog opens after the path read the run, right before the key.
	h = makeHeldTerm(t)
	asked := 0
	h.u.env.InputHeld = func(string) string {
		if asked++; asked == 1 {
			return ""
		}
		return molten.AgentStateWaiting
	}
	if out := h.ask(agentcontinuity.ActionInterrupt, false); out.Reason != InputReasonWaiting || len(h.f.input) != 0 {
		t.Fatalf("a dialog that just opened takes no Escape: %+v, typed %q", out, h.f.input)
	}
}

// What a stop, an effort key and Enter say when only the check before the key saw the agent busy.
func TestARefusedKeyKeepsItsReason(t *testing.T) {
	agent := molten.AgentProcess{Agent: molten.AgentIdCodex, Pid: 200, StartMs: 4000}
	for state, want := range map[string]string{molten.AgentStateWorking: StopBusy, molten.AgentStateWaiting: StopWaiting} {
		h := makeHeldTerm(t)
		h.u.env.InputHeld = func(string) string { return state }
		if got := h.stop(); got != want || len(h.f.input) != 0 {
			t.Errorf("stop, %s: %q, typed %q", state, got, h.f.input)
		}
		// Free as the path reads the run, busy at the key.
		asked := 0
		h.u.env.InputHeld = func(string) string {
			if asked++; asked == 1 {
				return ""
			}
			return state
		}
		out := h.u.pressEnter("b1", agent, 100, "Codex")
		if out.MessageText == nil || out.MessageText.Code != "termupdate.line.typed"+state || len(h.f.input) != 0 {
			t.Errorf("Enter, %s: %+v, typed %q", state, out, h.f.input)
		}
	}
}
