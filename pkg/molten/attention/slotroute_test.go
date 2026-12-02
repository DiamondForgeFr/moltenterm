// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
)

// #2767: the heavy-work slots from a terminal. The broker is pkg/molten/resources' (tested there); here a request learns
// whose it is, and the route lets in local terminals only.

const slotDeadline = time.Minute

func settledSlot[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(slotDeadline):
		t.Fatal("nobody answered")
		var zero T
		return zero
	}
}

func oneSlotBroker() *resources.Broker {
	return resources.MakeBroker(resources.BrokerConfig{
		Limits: func(float64) resources.BrokerLimits {
			return resources.BrokerLimits{Max: 1, Ceiling: 1, Threads: 3, Open: true}
		},
	})
}

func agentsAtWork() []molten.AgentRunInfo {
	return []molten.AgentRunInfo{
		{BlockId: "block-1", Agent: "claude", Running: true, Pid: 200, FirstName: "Hilda"},
		{BlockId: "block-2", Agent: "codex", Running: true, Pid: 300, FirstName: "Sven"},
		{BlockId: "block-3", Agent: "claude", Running: false, Pid: 400, FirstName: "Olaf"},
	}
}

func TestAHeavyRunIsNamedByTheAgentThatRunsIt(t *testing.T) {
	t.Parallel()
	runs := agentsAtWork()
	for _, tc := range []struct {
		name   string
		holder resources.Holder
		caller localroute.Caller
		agent  string
		block  string
	}{
		{"the agent found among the parents", resources.Holder{AgentPid: 300, BlockId: "block-1"}, localroute.Caller{BlockId: "block-1"}, "Sven", "block-1"},
		{"the terminal's agent when the parents show none", resources.Holder{}, localroute.Caller{BlockId: "block-2"}, "Sven", "block-2"},
		{"an agent whose process ended is nobody", resources.Holder{AgentPid: 400}, localroute.Caller{BlockId: "block-3"}, "", "block-3"},
		{"a terminal without an agent", resources.Holder{}, localroute.Caller{BlockId: "block-9"}, "", "block-9"},
		{"a name nobody gave", resources.Holder{Agent: "Mallory", BlockId: "block-2"}, localroute.Caller{BlockId: "block-1"}, "Hilda", "block-1"},
		{"a terminal the caller's token does not name", resources.Holder{BlockId: "block-2"}, localroute.Caller{}, "", ""},
	} {
		got := nameSlotHolder(tc.holder, tc.caller, runs)
		if got.Agent != tc.agent || got.BlockId != tc.block {
			t.Errorf("%s: agent %q block %q, want %q %q", tc.name, got.Agent, got.BlockId, tc.agent, tc.block)
		}
	}
}

func TestWhatACallerSaysOfItselfIsBounded(t *testing.T) {
	t.Parallel()
	got := nameSlotHolder(resources.Holder{Ticket: -5, Kind: strings.Repeat("k", 100), Branch: strings.Repeat("é", 300)}, localroute.Caller{}, nil)
	if got.Ticket != 0 || len(got.Kind) != maxSlotKind || len(got.Branch) > maxSlotBranch || !strings.HasSuffix(got.Branch, "é") {
		t.Errorf("a ticket is a number, a kind a word, a branch a ref that never ends inside a letter: %+v", got)
	}
}

func TestTheFirstRequestHoldsAPlaceNamedByItsAgent(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	caller := localroute.Caller{BlockId: "block-1", IsLocalTerminal: true}
	answer, err := handleSlotCommand(context.Background(), broker, agentsAtWork, time.Minute, molten.SlotAcquireCommand, caller,
		resources.SlotRequest{Holder: resources.Holder{Pid: int32(os.Getpid()), AgentPid: 200, Ticket: 2758, Kind: "vitest"}})
	if err != nil {
		t.Fatal(err)
	}
	st, ok := answer.(resources.SlotStatus)
	if !ok || st.State != resources.SlotGranted || st.Id == "" || st.Threads != 3 {
		t.Fatalf("the place: %+v", answer)
	}
	if rows := broker.Heavy().Holders; len(rows) != 1 || rows[0].Agent != "Hilda" || rows[0].Ticket != 2758 || rows[0].Kind != "vitest" {
		t.Errorf("the place is Hilda's, for #2758: %+v", rows)
	}
}

func TestARequestThatWaitsAsksAgainAndGetsThePlaceWhenItIsFreed(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	caller := localroute.Caller{BlockId: "block-2", IsLocalTerminal: true}
	ask := func(ctx context.Context, req resources.SlotRequest) resources.SlotStatus {
		answer, err := handleSlotCommand(ctx, broker, agentsAtWork, time.Minute, molten.SlotAcquireCommand, caller, req)
		if err != nil {
			t.Error(err)
		}
		return answer.(resources.SlotStatus)
	}
	first := ask(context.Background(), resources.SlotRequest{Holder: resources.Holder{Pid: 11, Kind: "tests"}})
	waiting := ask(context.Background(), resources.SlotRequest{Holder: resources.Holder{Pid: 12, Kind: "vitest", AgentPid: 300}})
	if first.State != resources.SlotGranted || waiting.State != resources.SlotWaiting || waiting.Position != 1 {
		t.Fatalf("one place: %+v %+v", first, waiting)
	}
	if len(waiting.Holders) != 1 || waiting.Holders[0].Kind != "tests" {
		t.Errorf("the waiting answer says who holds it: %+v", waiting.Holders)
	}

	out := make(chan resources.SlotStatus, 1)
	go func() {
		out <- ask(context.Background(), resources.SlotRequest{Id: waiting.Id, Seen: waiting.Stamp, Holder: resources.Holder{Pid: 12, Kind: "vitest", AgentPid: 300}})
	}()
	released, err := handleSlotCommand(context.Background(), broker, agentsAtWork, time.Minute, molten.SlotReleaseCommand, caller, resources.SlotReleaseRequest{Id: first.Id})
	if err != nil || released.(resources.SlotReleased).Released != true {
		t.Fatalf("the holder gives its place back: %+v %v", released, err)
	}
	if st := settledSlot(t, out); st.State != resources.SlotGranted || st.Id != waiting.Id {
		t.Errorf("its next ask is answered when it changed: the place is its: %+v", st)
	}
	again, _ := handleSlotCommand(context.Background(), broker, agentsAtWork, time.Minute, molten.SlotReleaseCommand, caller, resources.SlotReleaseRequest{Id: first.Id})
	if again.(resources.SlotReleased).Released {
		t.Error("a place is given back once")
	}
}

func TestAnAskThatNothingChangesEndsWhenItsWaitEnds(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	caller := localroute.Caller{IsLocalTerminal: true}
	broker.Enter(resources.SlotRequest{Holder: resources.Holder{Pid: 11}})
	waiting := broker.Enter(resources.SlotRequest{Holder: resources.Holder{Pid: 12}})
	ctx, cancel := context.WithCancel(context.Background())
	out := make(chan resources.SlotStatus, 1)
	go func() {
		answer, _ := handleSlotCommand(ctx, broker, nil, time.Minute, molten.SlotAcquireCommand, caller, resources.SlotRequest{Id: waiting.Id, Seen: waiting.Stamp, Holder: resources.Holder{Pid: 12}})
		out <- answer.(resources.SlotStatus)
	}()
	cancel()
	if st := settledSlot(t, out); st.State != resources.SlotWaiting || st.Stamp != waiting.Stamp {
		t.Errorf("the caller left: the answer is where it stood: %+v", st)
	}
}

func TestAPlaceThatWasLostIsAskedForAnew(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	caller := localroute.Caller{IsLocalTerminal: true}
	answer, err := handleSlotCommand(context.Background(), broker, nil, time.Minute, molten.SlotAcquireCommand, caller,
		resources.SlotRequest{Id: "s9-lost", Seen: "waiting:1", Holder: resources.Holder{Pid: 12, Kind: "vitest"}})
	if err != nil {
		t.Fatal(err)
	}
	if st := answer.(resources.SlotStatus); st.State != resources.SlotGranted || st.Id == "" || st.Id == "s9-lost" {
		t.Errorf("wavesrv started again: the request is made again, and the answer names the new place: %+v", st)
	}
}

func TestAHolderThatRenewsAfterARestartGetsItsPlaceBack(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	caller := localroute.Caller{IsLocalTerminal: true}
	broker.Enter(resources.SlotRequest{Holder: resources.Holder{Pid: 11}})
	answer, err := handleSlotCommand(context.Background(), broker, nil, time.Minute, molten.SlotRenewCommand, caller,
		resources.SlotRequest{Id: "s1-before", Held: true, Holder: resources.Holder{Pid: 12, Kind: "vitest"}})
	if err != nil {
		t.Fatal(err)
	}
	if st := answer.(resources.SlotStatus); st.State != resources.SlotGranted || st.Id != "s1-before" || st.InUse != 2 {
		t.Errorf("the command that runs keeps its place, over the ceiling: %+v", st)
	}
	lost, _ := handleSlotCommand(context.Background(), broker, nil, time.Minute, molten.SlotRenewCommand, caller, resources.SlotRequest{Id: "s5-never", Holder: resources.Holder{Pid: 13}})
	if lost.(resources.SlotStatus).State != resources.SlotGone {
		t.Errorf("without the claim an unknown place is gone: %+v", lost)
	}
}

func TestAnUnknownSlotCommandIsAnError(t *testing.T) {
	t.Parallel()
	if _, err := handleSlotCommand(context.Background(), oneSlotBroker(), nil, time.Minute, "moltenslotnothing", localroute.Caller{}, nil); err == nil {
		t.Error("an error")
	}
	if isSlotCommand("moltenresources") || !isSlotCommand(molten.SlotAcquireCommand) || !isSlotCommand(molten.SlotRenewCommand) || !isSlotCommand(molten.SlotReleaseCommand) {
		t.Error("the three slot commands, and no other")
	}
}

// A place is held by a process of this computer: a terminal's wsh asks, the windows and a remote host do not.
func TestTheSlotCommandsAreAnsweredToLocalTerminalsOnly(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, agentRoute)
	if err != nil {
		t.Fatal(err)
	}
	refused := append([]routetest.From{e.Window(), e.Electron()}, e.NonLocal()...)
	for _, command := range []string{molten.SlotAcquireCommand, molten.SlotRenewCommand, molten.SlotReleaseCommand} {
		routetest.MustRefuse(t, link, refused, command, map[string]any{"id": "s1-x"})
	}

	answer, errStr := routetest.Ask(t, link, e.Terminal(), molten.SlotReleaseCommand, resources.SlotReleaseRequest{Id: "s1-never-held"})
	if errStr != "" {
		t.Fatalf("a local terminal gives a place back: %s", errStr)
	}
	var released resources.SlotReleased
	if err := utilfn.ReUnmarshal(&released, answer); err != nil || released.Released {
		t.Errorf("nothing was held under that id: %+v %v", answer, err)
	}
}
