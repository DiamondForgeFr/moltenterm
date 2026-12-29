// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// #2767: the words a waiting wrapper prints, the shape of what it and wavesrv say to each other, and what the slots read of
// the computer.

func TestAHeavyRunIsNamedInPlainWords(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		run  HeavyRun
		want string
	}{
		{HeavyRun{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}, "Hilda #2758 vitest"},
		{HeavyRun{Agent: "Sven", Ticket: 2761, Kind: "gotest"}, "Sven #2761 go test"},
		{HeavyRun{Agent: "Ingrid", Kind: "buildfrontend"}, "Ingrid frontend build"},
		{HeavyRun{Ticket: 12, Kind: "moltenci"}, "#12 local CI"},
		{HeavyRun{Kind: "npmrun"}, "npm script"},
		{HeavyRun{Agent: "Olaf", Kind: "e2e"}, "Olaf browser tests"},
		{HeavyRun{Agent: "Hilda", Subagent: "a4e95569a24e07cb3", Ticket: 2758, Kind: "vitest"}, "Hilda sub-agent a4e95569 #2758 vitest"},
		{HeavyRun{Agent: "Hilda", Subagent: "a4e9", Kind: "gotest"}, "Hilda sub-agent a4e9 go test"},
		{HeavyRun{Subagent: "a4e9", Kind: "tests"}, "sub-agent a4e9 tests"},
		{HeavyRun{Kind: "tests"}, "tests"},
		{HeavyRun{}, "a heavy run"},
	} {
		if got := RunWords(tc.run); got != tc.want {
			t.Errorf("%+v: %q, want %q", tc.run, got, tc.want)
		}
	}
}

func TestTheWaitingLineSaysWhoHoldsThePlacesAndWhereYouStand(t *testing.T) {
	t.Parallel()
	holders := []HeavyRun{{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}, {Agent: "Sven", Ticket: 2761, Kind: "gotest"}}
	for _, tc := range []struct {
		st   SlotStatus
		want string
	}{
		{SlotStatus{State: SlotWaiting, Position: 1, InUse: 2, Ceiling: 2, Open: true, Holders: holders},
			"waiting for a heavy-work slot: 2 of 2 in use (Hilda #2758 vitest, Sven #2761 go test), you are next"},
		{SlotStatus{State: SlotWaiting, Position: 3, InUse: 2, Ceiling: 2, Open: true, Holders: holders},
			"waiting for a heavy-work slot: 2 of 2 in use (Hilda #2758 vitest, Sven #2761 go test), 2 ahead of you"},
		{SlotStatus{State: SlotWaiting, Position: 1, InUse: 0, Ceiling: 2, Open: false, Reason: ReasonMachineBusy},
			"waiting for a heavy-work slot: this computer is busy, so no heavy run starts beside another until it calms down, you are next"},
		{SlotStatus{State: SlotWaiting, Position: 2, InUse: 1, Ceiling: 1, Open: false, Holders: holders[:1]},
			"waiting for a heavy-work slot: this computer is busy, so no heavy run starts beside another until it calms down (Hilda #2758 vitest), 1 ahead of you"},
	} {
		if got := WaitLine(tc.st); got != tc.want {
			t.Errorf("\n%s\nwant\n%s", got, tc.want)
		}
	}
}

func TestTheBusyLineSaysWhyNothingStarted(t *testing.T) {
	t.Parallel()
	holders := []HeavyRun{{Agent: "Hilda", Ticket: 2758, Kind: "vitest"}}
	if got := BusyLine(SlotStatus{State: SlotBusy, InUse: 1, Ceiling: 1, Open: true, Holders: holders}); got != "no heavy-work slot is free: 1 of 1 in use (Hilda #2758 vitest)" {
		t.Errorf("full: %s", got)
	}
	if got := BusyLine(SlotStatus{State: SlotBusy, Open: false}); got != "no heavy-work slot now: this computer is busy, so no heavy run starts beside another until it calms down" {
		t.Errorf("closed: %s", got)
	}
}

func TestTheWordsOfTheSlotsNameNoSystem(t *testing.T) {
	t.Parallel()
	holders := []HeavyRun{{Agent: "Hilda", Ticket: 2758, Kind: "vitest", Branch: "feature/2758-x", Id: "s1-a"}}
	st := SlotStatus{State: SlotWaiting, Position: 2, InUse: 1, Ceiling: 1, Open: true, Holders: holders}
	text := WaitLine(st) + "\n" + BusyLine(st) + "\n" + strings.Join(SlotLines(Slots{Max: 2, Ceiling: 1, InUse: 1, Threads: 3, Open: true, Holders: holders, Queued: []HeavyRun{{Agent: "Sven", Position: 1}}, Outside: []HeavyRun{{Kind: "build"}}}), "\n")
	for _, name := range []string{"macOS", "Mac ", "Linux", "Windows", "Finder", "Darwin"} {
		if strings.Contains(text, name) {
			t.Errorf("a line names a system %q:\n%s", name, text)
		}
	}
}

func TestTheSlotLinesAreOneFactALine(t *testing.T) {
	t.Parallel()
	s := Slots{
		Max: 2, Ceiling: 2, InUse: 1, Threads: 3, Open: true,
		Holders: []HeavyRun{{Id: "s1-a", Agent: "Hilda", Ticket: 2758, Kind: "vitest", Branch: "feature/2758-x"}},
		Queued:  []HeavyRun{{Agent: "Sven", Ticket: 2761, Kind: "gotest", Position: 1}},
		Outside: []HeavyRun{{Agent: "Ingrid", Kind: "build"}},
	}
	got := SlotLines(s)
	want := []string{
		"places: 2, ceiling 2 now, 1 in use, 3 threads each, open",
		"holds: Hilda #2758 vitest [s1-a] on feature/2758-x",
		"waits: Sven #2761 go test, place 1",
		"outside the queue: Ingrid build",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	idle := SlotLines(Slots{Max: 1, Ceiling: 1, Threads: 2, Open: false, Reason: ReasonMachineBusy})
	if len(idle) != 2 || !strings.Contains(idle[0], "closed (machinebusy)") || !strings.Contains(idle[1], "no heavy command") {
		t.Errorf("nothing held: %v", idle)
	}
}

// The wire is JSON with lowercase names and no underscore (rules.md), and an embedded Holder is flat.
func TestTheRequestAndTheAnswerAreFlatLowercaseJson(t *testing.T) {
	t.Parallel()
	req := SlotRequest{
		Holder: Holder{Pid: 400, PidStartMs: 5000, BlockId: "b", WorkspaceId: "ws-1", AgentPid: 200, Agent: "Hilda", Ticket: 2758, Branch: "feature/2758-x", Kind: "vitest"},
		Id:     "s1-a", Seen: "waiting:2", NoWait: true, Held: true, Detached: true, Nested: "s0-z", NestedPid: 300, NestedStartMs: 4000,
	}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pid", "pidstart", "blockid", "workspaceid", "agentpid", "agent", "ticket", "branch", "kind", "id", "seen", "nowait", "held", "detached", "nested", "nestedpid", "nestedstart"} {
		if _, ok := fields[name]; !ok {
			t.Errorf("the request has %q, flat: %s", name, raw)
		}
	}
	for name := range fields {
		if name != strings.ToLower(name) || strings.Contains(name, "_") {
			t.Errorf("a field name is lowercase with no underscore: %q", name)
		}
	}
	var back SlotRequest
	if err := json.Unmarshal(raw, &back); err != nil || back != req {
		t.Errorf("the request survives the wire: %+v %v", back, err)
	}

	st := SlotStatus{Id: "s1-a", State: SlotWaiting, Position: 2, Stamp: slotStamp(SlotWaiting, 2), InUse: 1, Ceiling: 2, Max: 2, Open: true, Holders: []HeavyRun{}}
	raw, err = json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	fields = map[string]any{}
	_ = json.Unmarshal(raw, &fields)
	for name := range fields {
		if name != strings.ToLower(name) || strings.Contains(name, "_") {
			t.Errorf("a field name of the answer is lowercase with no underscore: %q", name)
		}
	}
	if holders, ok := fields["holders"].([]any); !ok || holders == nil {
		t.Errorf("a list of the answer is never null: %s", raw)
	}
}

func TestTheSlotsReadOneLookAtTheComputerAtMostEveryAge(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	limits := c.reader.limitsOf(time.Second)
	first := limits(6)
	if first.Max != 2 || first.Ceiling != 2 || first.Threads != 3 || !first.Open || first.Reason != "" {
		t.Fatalf("this computer, its busy cores being the places' own: 2 places of 3 threads, open: %+v", first)
	}
	reads := c.count("cores")
	if got := limits(6); got != first || c.count("cores") != reads {
		t.Errorf("a second ask within the age reads nothing: %+v, %d reads of %d", got, c.count("cores"), reads)
	}
	c.advance(time.Second)
	limits(6)
	if c.count("cores") == reads {
		t.Error("an ask after the age looks again")
	}
}

func TestTheCoresThePlacesUseAreNotOutsideWork(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	if got := c.reader.limitsOf(0)(0); got.Ceiling != 1 {
		t.Errorf("71%% of the cores busy with nothing of ours: the outside work takes the heavy cores, one place stays: %+v", got)
	}
	if got := c.reader.limitsOf(0)(6); got.Ceiling != 2 {
		t.Errorf("the same busy cores are the places' own work, so both places stay: %+v", got)
	}
}

func TestTheBudgetNamesTheHoldersAndSendsHeavyCommandsThroughASlot(t *testing.T) {
	t.Parallel()
	idle := Budget(Inputs{Machine: machineOf(10, 64)})
	if !strings.Contains(idle.Advice, "Run them through `molten slot run -- <command>`, which waits for its turn and sets the width.") || strings.Contains(idle.Advice, "Places in use") {
		t.Errorf("a session is told where to run heavy commands, and nothing of places nobody holds: %s", idle.Advice)
	}
	busy := Budget(Inputs{
		Machine: machineOf(10, 64),
		Heavy: HeavyWork{
			Holders: []HeavyRun{{Id: "s1-a", Agent: "Hilda", Ticket: 2758, Kind: "vitest"}},
			Queued:  []HeavyRun{{Agent: "Sven", Ticket: 2761, Kind: "gotest", Position: 1}},
		},
	})
	if !strings.Contains(busy.Advice, "Places in use now: 1 of 2, 1 waiting.") {
		t.Errorf("who is ahead of a heavy command is in the advice: %s", busy.Advice)
	}
	lines := strings.Join(Lines(busy), "\n")
	for _, want := range []string{"heavy commands: 1 waiting, 0 outside the queue\nholds: Hilda #2758 vitest [s1-a]\nwaits: Sven #2761 go test, place 1\nagents:"} {
		if !strings.Contains(lines, want) {
			t.Errorf("`molten resources` names the holders and the queue right after their count:\n%s", lines)
		}
	}
}

func TestTheDefaultReaderListsTheBrokersHolders(t *testing.T) {
	t.Parallel()
	c, _ := developersComputer()
	b := MakeBroker(BrokerConfig{})
	c.reader.UseHeavy(b.Heavy)
	st := b.Enter(request("Hilda", 101, 2758, "vitest"))
	view := c.reader.View(nil, Settings{})
	if view.Slots.InUse != 1 || len(view.Slots.Holders) != 1 || view.Slots.Holders[0].Id != st.Id || view.Slots.Holders[0].Agent != "Hilda" {
		t.Errorf("molten resources lists the holders: %+v", view.Slots)
	}
}
