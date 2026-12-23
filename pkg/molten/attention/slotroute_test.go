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
	"github.com/wavetermdev/waveterm/pkg/molten/agentplan"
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

// testWorkspaceOf: the terminals of two workspaces, as the database would say.
func testWorkspaceOf(blockId string) string {
	return map[string]string{"block-1": "ws-1", "block-2": "ws-2", "block-3": "ws-1"}[blockId]
}

// slotCall answers a slot command with the broker given and the states and workspaces of the test.
func slotCall(ctx context.Context, broker *resources.Broker, runs func() []molten.AgentRunInfo, command string, caller localroute.Caller, data any) (any, error) {
	return handleSlotCommand(ctx, slotEnv{broker: broker, runs: runs, workspaceOf: testWorkspaceOf, wait: time.Minute}, command, caller, data)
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
		got := nameSlotHolder(tc.holder, tc.caller, runs, testWorkspaceOf)
		if got.Agent != tc.agent || got.BlockId != tc.block {
			t.Errorf("%s: agent %q block %q, want %q %q", tc.name, got.Agent, got.BlockId, tc.agent, tc.block)
		}
	}
}

// A window names the holders of its workspace exactly: the workspace is the database's for the caller's own terminal, never
// what the request says.
func TestAHeavyRunCarriesTheWorkspaceOfItsTerminal(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	held := resources.SlotRequest{Holder: resources.Holder{Pid: int32(os.Getpid()), Kind: "vitest", WorkspaceId: "ws-forged", BlockId: "block-2"}}
	if _, err := slotCall(context.Background(), broker, agentsAtWork, molten.SlotAcquireCommand, localroute.Caller{BlockId: "block-1", IsLocalTerminal: true}, held); err != nil {
		t.Fatal(err)
	}
	queued := resources.SlotRequest{Holder: resources.Holder{Pid: int32(os.Getpid()), Kind: "gotest"}}
	answer, err := slotCall(context.Background(), broker, agentsAtWork, molten.SlotAcquireCommand, localroute.Caller{BlockId: "block-2", IsLocalTerminal: true}, queued)
	if err != nil {
		t.Fatal(err)
	}
	work := broker.Heavy()
	if len(work.Holders) != 1 || work.Holders[0].WorkspaceId != "ws-1" || len(work.Queued) != 1 || work.Queued[0].WorkspaceId != "ws-2" {
		t.Errorf("each row names its terminal's workspace: %+v", work)
	}
	if st := answer.(resources.SlotStatus); len(st.Holders) != 1 || st.Holders[0].WorkspaceId != "ws-1" {
		t.Errorf("and so does an answer: %+v", st.Holders)
	}

	if got := nameSlotHolder(resources.Holder{WorkspaceId: "ws-forged"}, localroute.Caller{}, nil, testWorkspaceOf); got.WorkspaceId != "" {
		t.Errorf("a caller with no terminal of its own has no workspace: %+v", got)
	}
	if got := nameSlotHolder(resources.Holder{}, localroute.Caller{BlockId: "block-9"}, nil, testWorkspaceOf); got.WorkspaceId != "" {
		t.Errorf("a terminal the database does not know has none: %+v", got)
	}
}

func TestWhatACallerSaysOfItselfIsBounded(t *testing.T) {
	t.Parallel()
	got := nameSlotHolder(resources.Holder{Ticket: -5, Kind: strings.Repeat("k", 100), Branch: strings.Repeat("é", 300)}, localroute.Caller{}, nil, nil)
	if got.Ticket != 0 || len(got.Kind) != maxSlotKind || len(got.Branch) > maxSlotBranch || !strings.HasSuffix(got.Branch, "é") {
		t.Errorf("a ticket is a number, a kind a word, a branch a ref that never ends inside a letter: %+v", got)
	}
}

// #2772: a sub-agent's id is kept when it is an id (letters, digits, dashes and underscores) and dropped otherwise: it ends
// up in lists and words.
func TestASubagentsIdIsKeptOnlyWhenItIsAnId(t *testing.T) {
	t.Parallel()
	for _, id := range []string{"a4e95569a24e07cb3", "019e0a3c-7f2b-7a11-8e3d-1c2d3e4f5a6b", "agent_7", strings.Repeat("a", maxSlotSubagent)} {
		if got := nameSlotHolder(resources.Holder{Subagent: id}, localroute.Caller{}, nil, nil); got.Subagent != id {
			t.Errorf("%q became %q", id, got.Subagent)
		}
	}
	for _, id := range []string{"", "a b", "a;b", "$(id)", "a`b`", "é", "a\nb", strings.Repeat("a", maxSlotSubagent+1)} {
		if got := nameSlotHolder(resources.Holder{Subagent: id}, localroute.Caller{}, nil, nil); got.Subagent != "" {
			t.Errorf("%q was kept as %q", id, got.Subagent)
		}
	}
	// The rule is the plan's: the hook writes an id that agentplan.ValidSubagentId accepts, and wavesrv keeps what it accepts.
	if maxSlotSubagent != agentplan.MaxSubagentId {
		t.Errorf("the longest id is %d here, %d in agentplan", maxSlotSubagent, agentplan.MaxSubagentId)
	}
	for _, id := range []string{"a4e95569a24e07cb3", "019a0000-1111-7222-8333-444455556666", "a_b", "", "a b", "a;b", "$(x)", "é", strings.Repeat("a", 128), strings.Repeat("a", 129)} {
		if (cleanSubagentId(id) == id && id != "") != agentplan.ValidSubagentId(id) {
			t.Errorf("%q: kept %v, agentplan accepts %v", id, cleanSubagentId(id) == id, agentplan.ValidSubagentId(id))
		}
	}
}

func TestTheFirstRequestHoldsAPlaceNamedByItsAgent(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	caller := localroute.Caller{BlockId: "block-1", IsLocalTerminal: true}
	answer, err := slotCall(context.Background(), broker, agentsAtWork, molten.SlotAcquireCommand, caller,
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
		answer, err := slotCall(ctx, broker, agentsAtWork, molten.SlotAcquireCommand, caller, req)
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
	released, err := slotCall(context.Background(), broker, agentsAtWork, molten.SlotReleaseCommand, caller, resources.SlotReleaseRequest{Id: first.Id})
	if err != nil || released.(resources.SlotReleased).Released != true {
		t.Fatalf("the holder gives its place back: %+v %v", released, err)
	}
	if st := settledSlot(t, out); st.State != resources.SlotGranted || st.Id != waiting.Id {
		t.Errorf("its next ask is answered when it changed: the place is its: %+v", st)
	}
	again, _ := slotCall(context.Background(), broker, agentsAtWork, molten.SlotReleaseCommand, caller, resources.SlotReleaseRequest{Id: first.Id})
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
		answer, _ := slotCall(ctx, broker, nil, molten.SlotAcquireCommand, caller, resources.SlotRequest{Id: waiting.Id, Seen: waiting.Stamp, Holder: resources.Holder{Pid: 12}})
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
	answer, err := slotCall(context.Background(), broker, nil, molten.SlotAcquireCommand, caller,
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
	answer, err := slotCall(context.Background(), broker, nil, molten.SlotRenewCommand, caller,
		resources.SlotRequest{Id: "s1-before", Held: true, Holder: resources.Holder{Pid: 12, Kind: "vitest"}})
	if err != nil {
		t.Fatal(err)
	}
	if st := answer.(resources.SlotStatus); st.State != resources.SlotGranted || st.Id != "s1-before" || st.InUse != 2 {
		t.Errorf("the command that runs keeps its place, over the ceiling: %+v", st)
	}
	lost, _ := slotCall(context.Background(), broker, nil, molten.SlotRenewCommand, caller, resources.SlotRequest{Id: "s5-never", Holder: resources.Holder{Pid: 13}})
	if lost.(resources.SlotStatus).State != resources.SlotGone {
		t.Errorf("without the claim an unknown place is gone: %+v", lost)
	}
}

func TestAnUnknownSlotCommandIsAnError(t *testing.T) {
	t.Parallel()
	if _, err := slotCall(context.Background(), oneSlotBroker(), nil, "moltenslotnothing", localroute.Caller{}, nil); err == nil {
		t.Error("an error")
	}
	if isSlotCommand("moltenresources") || !isSlotCommand(molten.SlotAcquireCommand) || !isSlotCommand(molten.SlotRenewCommand) || !isSlotCommand(molten.SlotReleaseCommand) || !isSlotCommand(molten.SlotFreeCommand) {
		t.Error("the four slot commands, and no other")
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

// #3063 (AC-8): freeing the place of an idle command is the developer's, from a window: no terminal, so no agent, ever
// frees one, its own included.
func TestFreeingASlotIsAnsweredToWindowsOnly(t *testing.T) {
	t.Parallel()
	e := routetest.Make(t)
	link, err := localroute.MakeLink(e.Router, agentRoute)
	if err != nil {
		t.Fatal(err)
	}
	refused := append([]routetest.From{e.Terminal(), e.Electron()}, e.NonLocal()...)
	routetest.MustRefuse(t, link, refused, molten.SlotFreeCommand, map[string]any{"id": "s1-x"})

	if !agentRoute.Policy.Admits(molten.SlotFreeCommand, localroute.Caller{IsWindow: true}) {
		t.Error("a window frees a slot")
	}
	for _, caller := range []localroute.Caller{{IsLocalTerminal: true}, {IsElectron: true}, {}} {
		if agentRoute.Policy.Admits(molten.SlotFreeCommand, caller) {
			t.Errorf("%+v frees a slot", caller)
		}
	}
}

func TestFreeingASlotAnswersWhatItDid(t *testing.T) {
	t.Parallel()
	broker := oneSlotBroker()
	window := localroute.Caller{IsWindow: true}
	answer, err := slotCall(context.Background(), broker, nil, molten.SlotFreeCommand, window, resources.SlotFreeRequest{Id: "s9-nobody"})
	if err != nil {
		t.Fatal(err)
	}
	if res := answer.(resources.FreeResult); res.Freed || res.Reason != resources.FreeGone {
		t.Errorf("no such place: %+v", res)
	}
	if _, err := slotCall(context.Background(), broker, nil, molten.SlotFreeCommand, window, "not a request"); err == nil {
		t.Error("a request that is no request is an error")
	}
}
