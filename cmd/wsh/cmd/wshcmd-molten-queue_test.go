// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/scheduler"
)

// #2986 (FR-MC-055): `molten queue`, on a fake MoltenTerm that answers each command. It reads and explains the one order and
// works a list out; it has no verb that writes the priorities.

func TestMoltenQueueListPrintsTheOrderWithWhyAndWhen(t *testing.T) {
	t.Parallel()
	snap := scheduler.Snapshot{
		Priorities: scheduler.Priorities{Version: scheduler.FileVersion, Entries: []scheduler.Entry{{Kind: scheduler.KindProject, Dir: "/x/alpha"}}},
		Room:       scheduler.Room{Slots: scheduler.RoomPlaces{Max: 2, InUse: 1}, Agents: scheduler.RoomAgents{Working: 4, Max: 6}},
		Running:    []scheduler.RunningRow{{Id: "s1", Kind: "moltenci", Ticket: 5, Dir: "/x/beta", Agent: "Hilda"}, {Id: "s9", Kind: "gotest", Small: true}},
		Waiting: []scheduler.Row{
			{Id: "s2", Kind: "gotest", Dir: "/x/beta", Position: 1, Developer: true, By: scheduler.ByRest, Class: 1, EtaMs: 0},
			{Id: "q1", Kind: scheduler.KindAgent, Ticket: 2, Dir: "/x/alpha", Position: 2, By: scheduler.KindProject, Class: 0, ClassLabel: "project alpha",
				EtaMs: 600000, Wait: "finishing"},
			{Id: "q3", Kind: scheduler.KindAgent, Ticket: 9, Dir: "/x/gamma", Position: 3, By: scheduler.ByRest, Class: 1, EtaMs: -1, Wait: "after", WaitingFor: 4},
		},
		Yours: []scheduler.Row{{Id: "q4", Kind: scheduler.KindAgent, Ticket: 11, Dir: "/x/alpha", Tries: 3, Error: "no workspace"}},
	}
	fake := &fakeQueueAsk{answer: snap}
	var out bytes.Buffer
	if err := runMoltenScheduleList(fake.ask, scheduler.ListRequest{Dir: "/x/alpha"}, false, &out); err != nil {
		t.Fatal(err)
	}
	if fake.commands[0] != scheduler.ListCommand || fake.requests[0].(scheduler.ListRequest).Dir != "/x/alpha" {
		t.Fatalf("asked %v %v", fake.commands, fake.requests)
	}
	want := []string{
		"Queue: 3 waiting, 2 running. 1 priority is set.",
		"Heavy work: 1 of 2 places in use. Agents: 4 of 6 at work, 0 may start now.",
		"running s1 moltenci #5 [beta] (Hilda)",
		"running s9 gotest (a terminal, a small run beside the places)",
		"1. s2 gotest [beta]: the developer's own run, ahead of everything, starts at the next look",
		"2. q1 agent launch #2 [alpha]: priority 1 (project alpha), expected in about 10 min; a heavy run that finishes work waits for a place first",
		"3. q3 agent launch #9 [gamma]: in the rest, start unknown; waiting for #4 to be merged",
		"waits for the developer: q4 agent launch #11 [alpha] failed to start 3 times: no workspace",
	}
	if got := strings.Split(strings.TrimSpace(out.String()), "\n"); !slices.Equal(got, want) {
		t.Fatalf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	out.Reset()
	if err := runMoltenScheduleList(fake.ask, scheduler.ListRequest{}, true, &out); err != nil {
		t.Fatal(err)
	}
	var back scheduler.Snapshot
	if err := json.Unmarshal(out.Bytes(), &back); err != nil || len(back.Waiting) != 3 || back.Waiting[1].ClassLabel != "project alpha" || back.Waiting[2].WaitingFor != 4 {
		t.Fatalf("json %q: %v", out.String(), err)
	}
}

func TestMoltenQueueListWithNoPriorityAndNothingWaitingSaysSo(t *testing.T) {
	t.Parallel()
	fake := &fakeQueueAsk{answer: scheduler.Snapshot{}}
	var out bytes.Buffer
	if err := runMoltenScheduleList(fake.ask, scheduler.ListRequest{}, false, &out); err != nil {
		t.Fatal(err)
	}
	if first := strings.Split(out.String(), "\n")[0]; first != "Queue: 0 waiting, 0 running. No priorities are set: the order is the one MoltenTerm had before them." {
		t.Fatalf("first line %q", first)
	}
}

func TestMoltenQueuePrioritiesNamesEachEntryInOrder(t *testing.T) {
	t.Parallel()
	prio := scheduler.Priorities{Version: scheduler.FileVersion, Entries: []scheduler.Entry{
		{Kind: scheduler.KindProject, Dir: "/x/alpha", Share: 30},
		{Kind: scheduler.KindTicket, Dir: "/x/alpha", Ticket: 7},
		{Kind: scheduler.KindMilestone, Dir: "/x/beta", Milestone: "1.2.0"},
	}}
	fake := &fakeQueueAsk{answer: prio}
	var out bytes.Buffer
	if err := runMoltenSchedulePriorities(fake.ask, false, &out); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"3 priorities, in order; the rest (what none names) comes last:",
		"1. project alpha (30 % of the starts)",
		"2. ticket #7 of alpha",
		"3. milestone 1.2.0 of beta",
	}
	if got := strings.Split(strings.TrimSpace(out.String()), "\n"); !slices.Equal(got, want) {
		t.Fatalf("got\n%s", out.String())
	}
	if fake.commands[0] != scheduler.PrioritiesCommand {
		t.Fatalf("asked %v", fake.commands)
	}

	one := &fakeQueueAsk{answer: scheduler.Priorities{Version: scheduler.FileVersion, Entries: prio.Entries[:1]}}
	out.Reset()
	if err := runMoltenSchedulePriorities(one.ask, false, &out); err != nil || !strings.HasPrefix(out.String(), "1 priority, in order;") {
		t.Fatalf("one entry: %q %v", out.String(), err)
	}
	none := &fakeQueueAsk{answer: scheduler.Priorities{Version: scheduler.FileVersion}}
	out.Reset()
	if err := runMoltenSchedulePriorities(none.ask, false, &out); err != nil || !strings.HasPrefix(out.String(), "No priorities are set") {
		t.Fatalf("no entry: %q %v", out.String(), err)
	}
	out.Reset()
	if err := runMoltenSchedulePriorities(fake.ask, true, &out); err != nil {
		t.Fatal(err)
	}
	var back scheduler.Priorities
	if err := json.Unmarshal(out.Bytes(), &back); err != nil || len(back.Entries) != 3 || back.Entries[0].Share != 30 {
		t.Fatalf("json %q: %v", out.String(), err)
	}
}

func TestMoltenQueueExplainReadsATicketOrAnId(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	for arg, want := range map[string]scheduler.ExplainRequest{
		"#2986":       {Ticket: 2986},
		"2986":        {Ticket: 2986},
		"q0123456789": {Id: "q0123456789"},
		"s7":          {Id: "s7"},
	} {
		got, err := moltenScheduleExplainRequest(arg, "")
		if err != nil || got != want {
			t.Errorf("%q: %+v %v, want %+v", arg, got, err, want)
		}
	}
	got, err := moltenScheduleExplainRequest("#7", project)
	if err != nil || got.Ticket != 7 || got.Dir != project {
		t.Errorf("a project is named by its folder: %+v %v", got, err)
	}
	if _, err := moltenScheduleExplainRequest("  ", ""); err == nil {
		t.Error("nothing was named")
	}

	fake := &fakeQueueAsk{answer: scheduler.Explanation{Id: "q1", Words: []string{"It is third.", "Priority 1 names it."}}}
	var out bytes.Buffer
	if err := runMoltenScheduleExplain(fake.ask, scheduler.ExplainRequest{Ticket: 7}, false, &out); err != nil {
		t.Fatal(err)
	}
	if out.String() != "It is third.\nPriority 1 names it.\n" || fake.commands[0] != scheduler.ExplainCommand {
		t.Fatalf("explained %q after %v", out.String(), fake.commands)
	}
}

func TestMoltenQueueProposeAndDraftShowTheEffectAndWriteNothing(t *testing.T) {
	t.Parallel()
	proposal := scheduler.Proposal{
		Priorities: scheduler.Priorities{Version: scheduler.FileVersion, Entries: []scheduler.Entry{{Kind: scheduler.KindProject, Dir: "/x/beta"}}},
		Moves:      []scheduler.Move{{Id: "q2", Kind: scheduler.KindAgent, Dir: "/x/beta", Ticket: 3, From: 4, To: 1, ClassLabel: "project beta"}},
	}
	fake := &fakeQueueAsk{answer: proposal}
	var out bytes.Buffer
	if err := runMoltenSchedulePropose(fake.ask, proposal.Priorities, false, false, &out); err != nil {
		t.Fatal(err)
	}
	if fake.commands[0] != scheduler.ProposeCommand || len(fake.requests[0].(scheduler.ProposeRequest).Priorities.Entries) != 1 {
		t.Fatalf("asked %v %v", fake.commands, fake.requests)
	}
	if fake.requests[0].(scheduler.ProposeRequest).Show {
		t.Fatal("a quiet proposal was put before the developer")
	}
	want := []string{
		"Proposal: 1 priority, 1 task would move. Nothing was written; the developer confirms it in the Agents panel.",
		"1 priority, in order; the rest (what none names) comes last:",
		"1. project beta",
		"q2 agent launch #3 [beta]: place 4 to 1 (project beta)",
	}
	if got := strings.Split(strings.TrimSpace(out.String()), "\n"); !slices.Equal(got, want) {
		t.Fatalf("got\n%s", out.String())
	}

	out.Reset()
	if err := runMoltenScheduleDraft(fake.ask, false, &out); err != nil {
		t.Fatal(err)
	}
	if fake.commands[1] != scheduler.DraftCommand || !strings.HasPrefix(out.String(), "Draft: 1 priority, 1 task would move.") {
		t.Fatalf("draft %q after %v", out.String(), fake.commands)
	}
	out.Reset()
	if err := runMoltenScheduleDraft(fake.ask, true, &out); err != nil {
		t.Fatal(err)
	}
	var back scheduler.Proposal
	if err := json.Unmarshal(out.Bytes(), &back); err != nil || len(back.Moves) != 1 || back.Moves[0].To != 1 {
		t.Fatalf("json %q: %v", out.String(), err)
	}
}

func TestMoltenQueuePrintsNothingWhenMoltenTermCannotAnswer(t *testing.T) {
	t.Parallel()
	fake := &fakeQueueAsk{err: errors.New("the priorities changed since they were read")}
	var out bytes.Buffer
	if err := runMoltenScheduleList(fake.ask, scheduler.ListRequest{}, false, &out); err == nil || out.Len() != 0 {
		t.Errorf("list: %v %q", err, out.String())
	}
	if err := runMoltenScheduleExplain(fake.ask, scheduler.ExplainRequest{Ticket: 1}, false, &out); err == nil || out.Len() != 0 {
		t.Errorf("explain: %v %q", err, out.String())
	}
	if err := runMoltenScheduleDraft(fake.ask, true, &out); err == nil || out.Len() != 0 {
		t.Errorf("draft: %v %q", err, out.String())
	}
}

func TestMoltenQueueReadsTheProposedPrioritiesFromAFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	good := filepath.Join(dir, "priorities.json")
	os.WriteFile(good, []byte(`{"version":1,"entries":[{"kind":"project","dir":"/x/alpha","share":40}]}`), 0600)
	prio, err := readMoltenSchedulePriorities(good)
	if err != nil || len(prio.Entries) != 1 || prio.Entries[0].Share != 40 || prio.Entries[0].Dir != "/x/alpha" {
		t.Fatalf("priorities %+v %v", prio, err)
	}
	if _, err := readMoltenSchedulePriorities(""); err == nil {
		t.Error("no --file was accepted")
	}
	if _, err := readMoltenSchedulePriorities(filepath.Join(dir, "none.json")); err == nil {
		t.Error("a missing file was accepted")
	}
	bad := filepath.Join(dir, "bad.json")
	os.WriteFile(bad, []byte("not json"), 0600)
	if _, err := readMoltenSchedulePriorities(bad); err == nil || !strings.Contains(err.Error(), "not a priorities' JSON") {
		t.Errorf("a file that is no JSON: %v", err)
	}
	big := filepath.Join(dir, "big.json")
	os.WriteFile(big, bytes.Repeat([]byte(" "), moltenSchedulePrioritiesMaxBytes+1), 0600)
	if _, err := readMoltenSchedulePriorities(big); err == nil {
		t.Error("a file over the limit was accepted")
	}
}

// The priorities and the placing of a task are the developer's, from the window: a terminal has no verb that writes them,
// the two commands that name them only say so, and a flag nobody knows is refused. One test: cobra sorts the verbs on its
// first look, which two parallel tests would race on.
func TestMoltenQueueHasNoVerbThatWritesThePriorities(t *testing.T) {
	t.Parallel()
	var names []string
	for _, c := range moltenScheduleCmd.Commands() {
		names = append(names, c.Name())
	}
	slices.Sort(names)
	if want := []string{"draft", "explain", "list", "pin", "priorities", "propose", "set"}; !slices.Equal(names, want) {
		t.Fatalf("verbs = %v, want %v", names, want)
	}
	if err := moltenScheduleSetRun(nil, []string{"--file", "x.json"}); err == nil || err.Error() != scheduler.SetRefusal {
		t.Errorf("set: %v", err)
	}
	if err := moltenSchedulePinRun(nil, []string{"q1"}); err == nil || err.Error() != scheduler.PinRefusal {
		t.Errorf("pin: %v", err)
	}
	for _, c := range []string{"set", "pin"} {
		sub, _, err := moltenScheduleCmd.Find([]string{c})
		if err != nil || sub.PreRunE != nil || sub.PersistentPreRunE != nil {
			t.Errorf("%s asks MoltenTerm for nothing: it only says whose it is (%v)", c, err)
		}
	}
	for _, c := range []struct{ name, flag string }{{"list", "--priorities"}, {"priorities", "--set"}, {"explain", "--pin"}, {"propose", "--save"}, {"draft", "--apply"}} {
		sub, _, err := moltenScheduleCmd.Find([]string{c.name})
		if err != nil {
			t.Fatal(err)
		}
		if err := sub.ParseFlags([]string{c.flag}); err == nil {
			t.Errorf("%s accepted %s", c.name, c.flag)
		}
	}
}

func TestMoltenQueueWordsWhatATaskWaitsFor(t *testing.T) {
	t.Parallel()
	for code, want := range map[string]string{
		"":           "",
		"loaded":     "this computer is loaded",
		"memory":     "this computer is short of memory",
		"agentlimit": "the agents at work fill this computer's places",
		"after":      "waiting for #7 to be merged",
		"ticket":     "its ticket is not known yet to be an open issue of the project's repository",
		"retry":      "its last start failed, tried again later",
		"finishing":  "a heavy run that finishes work waits for a place first",
		"other":      "other",
	} {
		if got := moltenScheduleWait(scheduler.Row{Wait: code, WaitingFor: 7}); got != want {
			t.Errorf("%q: %q, want %q", code, got, want)
		}
	}
	for ms, want := range map[int64]string{-1: "start unknown", 0: "starts at the next look", 1: "expected in about 1 min", 60000: "expected in about 1 min", 60001: "expected in about 2 min"} {
		if got := moltenScheduleEta(ms); got != want {
			t.Errorf("%d ms: %q, want %q", ms, got, want)
		}
	}
}
