// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestExplainSaysWhyATaskIsWhereItIs(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 50), project(projB, 0))
	mem := Memory{Agents: History{Starts: []Start{{Dir: projA}, {Dir: projB}, {Dir: projA}, {Dir: projC}}}}
	order := Rank([]Task{
		agentT("launch-b", projB, 21, 1),
		agentT("launch-a", projA, 20, 2),
		slotTask("ci-a", projA, 20, finishing()),
	}, prio, mem)
	eta := map[string]int64{"launch-a": 3 * minute, "ci-a": 0}

	e, ok := Explain("launch-a", order, prio, mem, eta)
	if !ok {
		t.Fatal("launch-a is in the queue")
	}
	if e.By != KindProject || e.Class != 0 || e.Entry == nil || e.Entry.Dir != projA {
		t.Errorf("named by %s in class %d: %+v", e.By, e.Class, e.Entry)
	}
	if e.Share != 50 || e.ShareHave != 2 || e.ShareOf != 4 {
		t.Errorf("share %d %%, %d of the last %d starts", e.Share, e.ShareHave, e.ShareOf)
	}
	if !e.Gate || e.GateBy != "ci-a" {
		t.Errorf("the finishing CI of the same priority holds the agents back: gate %v by %q", e.Gate, e.GateBy)
	}
	if e.EtaMs != 3*minute {
		t.Errorf("eta = %d", e.EtaMs)
	}
	text := strings.Join(e.Words, "\n")
	for _, want := range []string{"priority number 1, project alpha", "50 % share", "took 2 of the last 4", "ci-a", "about 3 minutes", "never stopped"} {
		if !strings.Contains(text, want) {
			t.Errorf("the words do not say %q:\n%s", want, text)
		}
	}
}

func TestExplainTheRestTheDeveloperAndAWait(t *testing.T) {
	t.Parallel()
	prio := listOf(project(projA, 0))
	order := Rank([]Task{
		slotTask("own", projC, 0, developers()),
		agentT("rest", projC, 5, 1),
		agentT("follower", projA, 6, 2, waitingFor(5), held()),
	}, prio, Memory{})
	cases := []struct {
		id   string
		want []string
		eta  int64
	}{
		{id: "own", want: []string{"The developer started it from a window"}, eta: Unknown},
		{id: "rest", want: []string{"No priority names", "the rest comes last"}, eta: Unknown},
		{id: "follower", want: []string{"waits for #5 to be merged", "Nobody can say yet"}, eta: Unknown},
	}
	for _, tc := range cases {
		e, ok := Explain(tc.id, order, prio, Memory{}, nil)
		if !ok {
			t.Fatalf("%s is in the queue", tc.id)
		}
		if e.EtaMs != tc.eta {
			t.Errorf("%s: eta = %d", tc.id, e.EtaMs)
		}
		text := strings.Join(e.Words, "\n")
		for _, want := range tc.want {
			if !strings.Contains(text, want) {
				t.Errorf("%s: the words do not say %q:\n%s", tc.id, want, text)
			}
		}
	}
	if _, ok := Explain("gone", order, prio, Memory{}, nil); ok {
		t.Fatal("a task that is not in the queue has no explanation")
	}
}

func TestProposeShowsWhatMovesAndWritesNothing(t *testing.T) {
	t.Parallel()
	tasks := []Task{agentT("a1", projA, 1, 1), agentT("b1", projB, 2, 2)}
	current := Priorities{Version: FileVersion}
	proposed := listOf(project(projB, 0))
	known := func(dir string) bool { return dir == projA || dir == projB }
	p, err := Propose(tasks, current, proposed, Memory{}, known)
	if err != nil {
		t.Fatal(err)
	}
	sameIds(t, p.Order, "b1", "a1")
	if len(p.Moves) != 2 || p.Moves[0].Id != "b1" || p.Moves[0].From != 2 || p.Moves[0].To != 1 || p.Moves[1].Id != "a1" || p.Moves[1].To != 2 {
		t.Fatalf("moves = %+v", p.Moves)
	}
	if p.Moves[0].FromClass != 0 || p.Moves[0].ToClass != 0 || p.Moves[1].ToClass != 1 || p.Moves[1].ClassLabel != "the rest" {
		t.Errorf("classes = %+v", p.Moves)
	}
	if len(current.Entries) != 0 {
		t.Fatal("a proposal writes nothing")
	}
}

func TestProposeRefusesAListTheStoreWouldRefuse(t *testing.T) {
	t.Parallel()
	tasks := []Task{agentT("a1", projA, 1, 1)}
	known := func(dir string) bool { return dir == projA }
	cases := []Priorities{
		listOf(project(projA, 95)),
		listOf(project(projB, 0)),
		listOf(project(projA, 0), project(projA, 0)),
	}
	for _, proposed := range cases {
		_, err := Propose(tasks, Priorities{}, proposed, Memory{}, known)
		var invalid *InvalidError
		if !errors.As(err, &invalid) {
			t.Fatalf("%+v: error = %v, want an *InvalidError", proposed, err)
		}
	}
}

func TestProposeLeavesAnUnchangedTaskOutOfTheMoves(t *testing.T) {
	t.Parallel()
	tasks := []Task{agentT("a1", projA, 1, 1), agentT("a2", projA, 2, 2)}
	p, err := Propose(tasks, Priorities{}, listOf(project(projA, 0)), Memory{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Moves) != 0 {
		t.Fatalf("both keep their places and their class number: %+v", p.Moves)
	}
}

func TestDraftNamesTheMilestonesDueThenTheProjectsWithWork(t *testing.T) {
	t.Parallel()
	tasks := []Task{
		agentT("a1", projA, 1, 1, inMilestone("1.2.0")),
		agentT("a2", projA, 2, 2),
		agentT("b1", projB, 3, 3, inMilestone("1.0.0")),
		agentT("c1", projC, 4, 4),
		agentT("c2", projC, 5, 5),
	}
	due := []MilestoneDue{
		{Dir: projA, Title: "1.2.0", DueOn: 100},
		{Dir: projB, Title: "1.0.0", DueOn: 50},
		{Dir: projA, Title: "2.0.0", DueOn: 10},
		{Dir: projC, Title: "someday"},
	}
	draft := Draft(tasks, due, Priorities{})
	want := []Entry{milestone(projB, "1.0.0", 0), milestone(projA, "1.2.0", 0), project(projC, 0)}
	if len(draft.Entries) != len(want) {
		t.Fatalf("entries = %+v", draft.Entries)
	}
	for i, e := range want {
		if draft.Entries[i] != e {
			t.Errorf("entry %d = %+v, want %+v", i, draft.Entries[i], e)
		}
	}
	if draft.Version != FileVersion {
		t.Errorf("version = %d", draft.Version)
	}
	for _, e := range draft.Entries {
		if e.Share != 0 {
			t.Errorf("the draft takes no share: %+v", e)
		}
	}
}

func TestDraftKeepsWhatTheListAlreadyNamesAndAnswersOfTheDeveloper(t *testing.T) {
	t.Parallel()
	tasks := []Task{agentT("a1", projA, 1, 1), agentT("b1", projB, 2, 2), agentT("c1", projC, 3, 3)}
	current := Priorities{Version: FileVersion, Entries: []Entry{project(projC, 30)}, Asked: map[string]string{projB: AskedRest}, UpdatedAt: 9}
	draft := Draft(tasks, nil, current)
	if len(draft.Entries) != 2 || draft.Entries[0] != project(projC, 30) || draft.Entries[1] != project(projA, 0) {
		t.Fatalf("entries = %+v: the list keeps its entries, and project bravo was answered with the rest", draft.Entries)
	}
	if draft.Asked[projB] != AskedRest || draft.UpdatedAt != 9 {
		t.Errorf("the draft keeps the answers and the stamp: %+v", draft)
	}
	if len(current.Entries) != 1 {
		t.Fatal("the draft changed the list it started from")
	}
}

func TestDraftStopsAtTheMostEntries(t *testing.T) {
	t.Parallel()
	var tasks []Task
	for i := 0; i < MaxEntries+5; i++ {
		tasks = append(tasks, agentT("t", "/work/p"+string(rune('a'+i)), i+1, int64(i)))
	}
	if got := len(Draft(tasks, nil, Priorities{}).Entries); got != MaxEntries {
		t.Fatalf("entries = %d, want %d", got, MaxEntries)
	}
}

func TestAskOfSaysWhatBrokkHasStillToAsk(t *testing.T) {
	t.Parallel()
	rows := func(dirs ...string) []Row {
		var rtn []Row
		for _, dir := range dirs {
			rtn = append(rtn, Row{Dir: dir})
		}
		return rtn
	}
	asked := func(dirs ...string) Priorities {
		p := Priorities{Version: FileVersion, Asked: map[string]string{}}
		for _, dir := range dirs {
			p.Asked[dir] = AskedRest
		}
		return p
	}
	cases := []struct {
		name string
		prio Priorities
		rows []Row
		want string
	}{
		{name: "nothing waits", prio: Priorities{}, want: AskNone},
		{name: "one project and no priority is nothing to choose", prio: Priorities{}, rows: rows(projA, projA), want: AskNone},
		{name: "two projects and no priority", prio: Priorities{}, rows: rows(projA, projB), want: AskPriorities},
		{name: "two projects, both answered with the rest", prio: asked(projA, projB), rows: rows(projA, projB), want: AskNone},
		{name: "two projects, one answered", prio: asked(projA), rows: rows(projA, projB), want: AskPriorities},
		{name: "a project no priority names", prio: listOf(project(projA, 0)), rows: rows(projA, projB), want: AskProject + projB},
		{name: "a project named by a milestone is known", prio: listOf(milestone(projB, "1.0", 0), project(projA, 0)), rows: rows(projA, projB), want: AskNone},
		{name: "a project answered with the rest", prio: Priorities{Version: FileVersion, Entries: []Entry{project(projA, 0)}, Asked: map[string]string{projB: AskedRest}}, rows: rows(projA, projB), want: AskNone},
		{name: "a task of no project asks nothing", prio: listOf(project(projA, 0)), rows: rows("", projA), want: AskNone},
	}
	for _, tc := range cases {
		if got := AskOf(tc.prio, tc.rows); got != tc.want {
			t.Errorf("%s: ask = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestLongWaitingListsOnlyTheRestThatHasWaitedLongAndIsReady(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	ago := func(d time.Duration) int64 { return now.Add(-d).UnixMilli() }
	rows := []Row{
		{Id: "long", By: ByRest, Since: ago(LongWait + time.Minute)},
		{Id: "short", By: ByRest, Since: ago(LongWait - time.Minute)},
		{Id: "named", By: KindProject, Since: ago(5 * LongWait)},
		{Id: "waits-for-ticket", By: ByRest, Since: ago(5 * LongWait), Wait: "after"},
		{Id: "unknown-since", By: ByRest},
	}
	got := LongWaiting(rows, now)
	if len(got) != 1 || got[0] != "long" {
		t.Fatalf("long waiting = %v", got)
	}
}
