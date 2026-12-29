// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute/routetest"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

func routeOf(t *testing.T) (*routetest.Env, *localroute.Link, *bench) {
	t.Helper()
	e := routetest.Make(t)
	b := makeBench(t, 1)
	link, err := localroute.MakeLink(e.Router, b.sched.Route())
	if err != nil {
		t.Fatal(err)
	}
	return e, link, b
}

func answerOf[T any](t *testing.T, data any) T {
	t.Helper()
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	var rtn T
	if err := json.Unmarshal(raw, &rtn); err != nil {
		t.Fatalf("the answer %s is not what was promised: %v", raw, err)
	}
	return rtn
}

func TestOnlyTheWindowsSetThePrioritiesAndPlaceATask(t *testing.T) {
	t.Parallel()
	e, link, _ := routeOf(t)
	set := SetRequest{Priorities: listOf(project(projA, 0))}
	// The app's own windows and Electron main are the developer's hands; no terminal and no forged caller is.
	outside := append([]routetest.From{e.Terminal()}, e.Forged()...)
	routetest.MustRefuseWith(t, link, outside, SetPrioritiesCommand, set, SetRefusal)
	routetest.MustRefuseWith(t, link, outside, PinCommand, PinRequest{Ids: []string{"x"}}, PinRefusal)
	if _, refusal := routetest.Ask(t, link, e.Window(), SetPrioritiesCommand, set); refusal != "" {
		t.Errorf("a window was refused: %q", refusal)
	}
}

func TestTheRefusalsSayWhatATerminalCanDoInstead(t *testing.T) {
	t.Parallel()
	for _, text := range []string{SetRefusal, PinRefusal} {
		if text == "" {
			t.Fatal("a refusal that says nothing")
		}
	}
	if !strings.Contains(SetRefusal, "molten queue propose") || !strings.Contains(SetRefusal, "window") {
		t.Errorf("the refusal of a write names no way out: %q", SetRefusal)
	}
	if !strings.Contains(PinRefusal, "drag") {
		t.Errorf("the refusal of a pin names no way out: %q", PinRefusal)
	}
}

func TestEveryReadIsOpenToTheWindowsAndLocalTerminalsAndNoOneElse(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projA, 1))
	b.enter(b.holder(2, projB, 2))
	reads := []struct {
		command string
		data    any
	}{
		{ListCommand, ListRequest{}},
		{PrioritiesCommand, nil},
		{ExplainCommand, ExplainRequest{Ticket: 2}},
		{ProposeCommand, ProposeRequest{Priorities: listOf(project(projB, 0))}},
		{DraftCommand, nil},
	}
	for _, read := range reads {
		routetest.MustRefuse(t, link, e.NonLocal(), read.command, read.data)
		for _, from := range []routetest.From{e.Window(), e.Terminal(), e.Electron()} {
			if _, errStr := routetest.Ask(t, link, from, read.command, read.data); errStr != "" {
				t.Errorf("%s from %s: %s", read.command, from.Name, errStr)
			}
		}
	}
}

func TestListAnswersTheSnapshotAndNarrowsItToAProject(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	inA, _ := b.enter(b.holder(2, projA, 2))
	inB, _ := b.enter(b.holder(3, projB, 3))
	b.setPriorities(listOf(project(projB, 0)))

	data, errStr := routetest.Ask(t, link, e.Terminal(), ListCommand, nil)
	if errStr != "" {
		t.Fatal(errStr)
	}
	all := answerOf[Snapshot](t, data)
	var got []string
	for _, row := range all.Waiting {
		got = append(got, row.Id)
	}
	equalIds(t, got, inB, inA)

	data, errStr = routetest.Ask(t, link, e.Terminal(), ListCommand, ListRequest{Dir: projA})
	if errStr != "" {
		t.Fatal(errStr)
	}
	one := answerOf[Snapshot](t, data)
	if len(one.Waiting) != 1 || one.Waiting[0].Id != inA || one.Waiting[0].Position != 2 {
		t.Fatalf("project alpha's tasks keep their place in the whole queue: %+v", one.Waiting)
	}
	if len(one.Running) != 0 {
		t.Errorf("project alpha runs nothing: %+v", one.Running)
	}
}

func TestExplainNamesATaskByItsIdOrItsTicketAndRefusesTheRest(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	inA, _ := b.enter(b.holder(2, projA, 7))
	b.setPriorities(listOf(project(projA, 0)))

	for _, req := range []ExplainRequest{{Id: inA}, {Ticket: 7}, {Ticket: 7, Dir: projA}} {
		data, errStr := routetest.Ask(t, link, e.Terminal(), ExplainCommand, req)
		if errStr != "" {
			t.Fatalf("%+v: %s", req, errStr)
		}
		got := answerOf[Explanation](t, data)
		if got.Id != inA {
			t.Errorf("%+v explained %q, want %q", req, got.Id, inA)
		}
	}
	for _, req := range []ExplainRequest{{}, {Ticket: 99}, {Id: "nope"}, {Ticket: 7, Dir: projB}} {
		if _, errStr := routetest.Ask(t, link, e.Terminal(), ExplainCommand, req); errStr == "" {
			t.Errorf("%+v was explained: nothing waits there", req)
		}
	}
}

func TestProposeWritesNothing(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projA, 2))
	b.enter(b.holder(3, projB, 3))
	before := b.store.Get()
	data, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: listOf(project(projB, 0))})
	if errStr != "" {
		t.Fatal(errStr)
	}
	got := answerOf[Proposal](t, data)
	if len(got.Moves) == 0 {
		t.Fatalf("project bravo's task moves ahead of project alpha's: %+v", got)
	}
	if after := b.store.Get(); after.UpdatedAt != before.UpdatedAt || len(after.Entries) != 0 {
		t.Fatalf("a proposal changed the priorities: %+v", after)
	}
	if _, errStr := routetest.Ask(t, link, e.Terminal(), ProposeCommand, ProposeRequest{Priorities: listOf(project("relative/dir", 0))}); errStr == "" {
		t.Error("a list that names a folder nobody knows was proposed")
	}
}

func TestDraftAnswersAListWorkedOutAgainstTheQueue(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	b.enter(b.holder(1, projC, 1))
	b.enter(b.holder(2, projA, 2))
	b.enter(b.holder(3, projB, 3))
	data, errStr := routetest.Ask(t, link, e.Terminal(), DraftCommand, nil)
	if errStr != "" {
		t.Fatal(errStr)
	}
	got := answerOf[Proposal](t, data)
	if len(got.Priorities.Entries) == 0 || got.Priorities.Version != FileVersion {
		t.Fatalf("the draft names the projects that wait: %+v", got.Priorities)
	}
	if len(b.store.Get().Entries) != 0 {
		t.Fatal("a draft was saved before the developer confirmed it")
	}
}

func TestASaveAnswersItsStatusAndAConflictKeepsTheListThatWasThere(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	ask := func(req SetRequest) SetAnswer {
		t.Helper()
		data, errStr := routetest.Ask(t, link, e.Window(), SetPrioritiesCommand, req)
		if errStr != "" {
			t.Fatalf("a write is an answer, not an error: %s", errStr)
		}
		return answerOf[SetAnswer](t, data)
	}

	saved := ask(SetRequest{Priorities: listOf(project(projA, 0))})
	if saved.Status != StatusSaved || len(saved.Priorities.Entries) != 1 || saved.Priorities.UpdatedAt == 0 {
		t.Fatalf("saved = %+v", saved)
	}
	stale := ask(SetRequest{Priorities: listOf(project(projB, 0)), Base: 1})
	if stale.Status != StatusConflict || stale.Priorities.Entries[0].Dir != projA {
		t.Fatalf("a window that edited an older list is told, and gets the one that stands: %+v", stale)
	}
	invalid := ask(SetRequest{Priorities: listOf(project(projB, 95)), Base: saved.Priorities.UpdatedAt})
	if invalid.Status != StatusInvalid || invalid.Code != RefusedShare || invalid.Args["number"] != "1" || invalid.Args["max"] != "90" {
		t.Fatalf("a share above the limit is refused with its code and its numbers: %+v", invalid)
	}
	unknown := ask(SetRequest{Priorities: listOf(project("/nowhere/known", 0)), Base: saved.Priorities.UpdatedAt})
	if unknown.Status != StatusInvalid || unknown.Code != RefusedUnknown || unknown.Args["project"] != "known" {
		t.Fatalf("a folder MoltenTerm does not know is refused with its code and its name: %+v", unknown)
	}
	if got := b.sched.Priorities(); len(got.Entries) != 1 || got.Entries[0].Dir != projA {
		t.Fatalf("a refused write changed the priorities: %+v", got)
	}
	cleared := ask(SetRequest{Priorities: Priorities{Version: FileVersion, Entries: []Entry{}}, Base: saved.Priorities.UpdatedAt})
	if cleared.Status != StatusSaved || len(b.sched.Priorities().Entries) != 0 {
		t.Fatalf("an empty list is how the developer goes back to the order before: %+v", cleared)
	}
}

// A file that cannot be written is a refusal with a code too: the English of the cause goes to the log, never to the window.
func TestAWriteThatCannotReachItsFileIsRefusedWithACodeAndNoEnglish(t *testing.T) {
	t.Parallel()
	none := MakeScheduler(Env{}).SetPriorities(SetRequest{Priorities: listOf(project(projA, 0))})
	if none.Status != StatusUnreadable || none.Code != RefusedNoFile || len(none.Args) != 0 {
		t.Fatalf("with no file: %+v", none)
	}

	blocker := filepath.Join(t.TempDir(), "blocker")
	if err := os.WriteFile(blocker, []byte("a file where a folder must be"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := MakeScheduler(Env{Store: MakeStore(filepath.Join(blocker, "molten", FileName))})
	broken := s.SetPriorities(SetRequest{Priorities: listOf(project(projA, 0))})
	if broken.Status != StatusUnreadable || broken.Code != RefusedUnreadable || len(broken.Args) != 0 {
		t.Fatalf("with a folder that cannot be made: %+v", broken)
	}
	raw, err := json.Marshal(broken)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "not a directory") || strings.Contains(string(raw), blocker) {
		t.Fatalf("the cause's English or a path reached the window: %s", raw)
	}
}

func TestASaveReordersTheBrokersQueueAtOnce(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	hold, _ := b.enter(b.holder(1, projC, 1))
	inA, _ := b.enter(b.holder(2, projA, 2))
	inB, _ := b.enter(b.holder(3, projB, 3))
	data, errStr := routetest.Ask(t, link, e.Window(), SetPrioritiesCommand, SetRequest{Priorities: listOf(project(projB, 0), project(projA, 0))})
	if errStr != "" || answerOf[SetAnswer](t, data).Status != StatusSaved {
		t.Fatalf("not saved: %q %v", errStr, data)
	}
	b.broker.Release(hold)
	if b.state(inB) != resources.SlotGranted || b.state(inA) != resources.SlotWaiting {
		t.Fatalf("the saved list is the order the broker grants in: %s %s", b.state(inB), b.state(inA))
	}
}

func TestPinPlacesTheWaitingRunsInTheOrderGivenAndCountsThem(t *testing.T) {
	t.Parallel()
	e, link, b := routeOf(t)
	hold, _ := b.enter(b.holder(1, projA, 1))
	one, _ := b.enter(b.holder(2, projA, 2))
	two, _ := b.enter(b.holder(3, projA, 3))
	data, errStr := routetest.Ask(t, link, e.Window(), PinCommand, PinRequest{Ids: []string{two, one, "gone"}})
	if errStr != "" {
		t.Fatal(errStr)
	}
	if got := answerOf[PinAnswer](t, data); got.Pinned != 2 {
		t.Fatalf("pinned = %d, want the two that wait", got.Pinned)
	}
	b.broker.Release(hold)
	if b.state(two) != resources.SlotGranted {
		t.Fatalf("the run the developer put first goes first: %s %s", b.state(two), b.state(one))
	}
	if _, errStr := routetest.Ask(t, link, e.Window(), PinCommand, PinRequest{}); errStr == "" {
		t.Error("a pin of nothing was accepted")
	}
}
