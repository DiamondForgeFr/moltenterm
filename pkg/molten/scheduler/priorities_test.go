// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"errors"
	"strings"
	"testing"
)

func TestValidate(t *testing.T) {
	t.Parallel()
	many := Priorities{Version: FileVersion}
	for i := 1; i <= MaxEntries+1; i++ {
		many.Entries = append(many.Entries, ticketEntry(projA, i, 0))
	}
	known := func(dir string) bool { return dir == projA || dir == projB }
	cases := []struct {
		name    string
		prio    Priorities
		known   func(string) bool
		refused string
		// code and args are what a window words: the refusal's Refused* code and its arguments.
		code string
		args map[string]string
	}{
		{name: "empty", prio: listOf()},
		{name: "a project, a milestone and a ticket", prio: listOf(project(projA, 0), milestone(projB, "1.2.0", 0), ticketEntry(projA, 12, 0))},
		{name: "shares that leave the rest a part", prio: listOf(project(projA, 50), project(projB, 40))},
		{name: "shares that take everything", prio: listOf(project(projA, 50), project(projB, 41)), refused: "shares add up to 91 %",
			code: RefusedShares, args: map[string]string{"total": "91", "max": "90"}},
		{name: "a share over the bound", prio: listOf(project(projA, 91)), refused: "share is between 0 and 90",
			code: RefusedShare, args: map[string]string{"number": "1", "max": "90"}},
		{name: "a negative share", prio: listOf(project(projA, -1)), refused: "share is between 0 and 90",
			code: RefusedShare, args: map[string]string{"number": "1", "max": "90"}},
		{name: "a relative folder", prio: listOf(project("alpha", 0)), refused: "not a clean absolute project folder",
			code: RefusedFolder, args: map[string]string{"number": "1"}},
		{name: "an unclean folder", prio: listOf(project(projA, 0), project("/work/alpha/../bravo", 0)), refused: "not a clean absolute project folder",
			code: RefusedFolder, args: map[string]string{"number": "2"}},
		{name: "a project that names a ticket", prio: listOf(Entry{Kind: KindProject, Dir: projA, Ticket: 3}), refused: "names no milestone nor ticket",
			code: RefusedProjectEntry, args: map[string]string{"number": "1"}},
		{name: "a milestone without a title", prio: listOf(Entry{Kind: KindMilestone, Dir: projA, Milestone: "  "}), refused: "names a milestone",
			code: RefusedMilestoneEntry, args: map[string]string{"number": "1", "max": "100"}},
		{name: "a milestone that names a ticket", prio: listOf(Entry{Kind: KindMilestone, Dir: projA, Milestone: "1.2.0", Ticket: 4}), refused: "names a milestone",
			code: RefusedMilestoneEntry, args: map[string]string{"number": "1", "max": "100"}},
		{name: "a ticket without a number", prio: listOf(Entry{Kind: KindTicket, Dir: projA}), refused: "names a ticket's number",
			code: RefusedTicketEntry, args: map[string]string{"number": "1"}},
		{name: "an unknown kind", prio: listOf(Entry{Kind: "label", Dir: projA}), refused: "a project, a milestone or a ticket",
			code: RefusedKind, args: map[string]string{"number": "1"}},
		{name: "the same entry twice", prio: listOf(project(projA, 0), project(projA, 10)), refused: "a second time",
			code: RefusedDuplicate, args: map[string]string{"number": "2"}},
		{name: "too many entries", prio: many, refused: "the most is 20", code: RefusedEntries, args: map[string]string{"count": "21", "max": "20"}},
		{name: "a folder MoltenTerm does not know", prio: listOf(project(projC, 0)), known: known, refused: "is not a project MoltenTerm knows",
			code: RefusedUnknown, args: map[string]string{"number": "1", "project": "charlie"}},
		{name: "a known folder", prio: listOf(project(projA, 0)), known: known},
		{name: "an answer with the rest", prio: Priorities{Version: FileVersion, Asked: map[string]string{projA: AskedRest}}},
		{name: "an answer that is not the rest", prio: Priorities{Version: FileVersion, Asked: map[string]string{projA: "first"}}, refused: "an answer is kept",
			code: RefusedAsked},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			err := tc.prio.Validate(tc.known)
			if tc.refused == "" {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				return
			}
			var invalid *InvalidError
			if !errors.As(err, &invalid) || !strings.Contains(err.Error(), tc.refused) {
				t.Fatalf("error = %v, want one that says %q", err, tc.refused)
			}
			if invalid.Code != tc.code {
				t.Errorf("code = %q, want %q: the window words the code, never the English", invalid.Code, tc.code)
			}
			for name, want := range tc.args {
				if got := invalid.Args[name]; got != want {
					t.Errorf("argument %s = %q, want %q (all: %v)", name, got, want, invalid.Args)
				}
			}
			if len(invalid.Args) != len(tc.args) {
				t.Errorf("arguments = %v, want exactly %v", invalid.Args, tc.args)
			}
		})
	}
}

func TestMatchTakesTheFirstPriorityThatNamesTheTask(t *testing.T) {
	t.Parallel()
	task := Task{Dir: projA, Ticket: 12, Milestone: "1.2.0"}
	cases := []struct {
		name  string
		prio  Priorities
		task  Task
		class int
		by    string
	}{
		{name: "its ticket", prio: listOf(ticketEntry(projA, 12, 0), project(projA, 0)), task: task, class: 0, by: KindTicket},
		{name: "its project first when it is listed first", prio: listOf(project(projA, 0), ticketEntry(projA, 12, 0)), task: task, class: 0, by: KindProject},
		{name: "its milestone", prio: listOf(project(projB, 0), milestone(projA, "1.2.0", 0)), task: task, class: 1, by: KindMilestone},
		{name: "another milestone of its project is no match", prio: listOf(milestone(projA, "1.3.0", 0)), task: task, class: 1, by: ByRest},
		{name: "the same ticket number of another project is no match", prio: listOf(ticketEntry(projB, 12, 0)), task: task, class: 1, by: ByRest},
		{name: "a task with no ticket is named by its project only", prio: listOf(ticketEntry(projA, 0, 0), project(projA, 0)), task: Task{Dir: projA}, class: 1, by: KindProject},
		{name: "a task of no project is the rest", prio: listOf(project(projA, 0)), task: Task{Ticket: 12}, class: 1, by: ByRest},
		{name: "no priority is the rest", prio: listOf(), task: task, class: 0, by: ByRest},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			m := tc.prio.Match(tc.task)
			if m.Class != tc.class || m.By != tc.by {
				t.Fatalf("match = %+v, want class %d by %s", m, tc.class, tc.by)
			}
		})
	}
}

func TestCloneSharesNothing(t *testing.T) {
	t.Parallel()
	original := Priorities{Version: FileVersion, Entries: []Entry{project(projA, 10)}, Asked: map[string]string{projB: AskedRest}, UpdatedAt: 7}
	clone := original.Clone()
	clone.Entries[0].Share = 50
	clone.Asked[projC] = AskedRest
	if original.Entries[0].Share != 10 || len(original.Asked) != 1 {
		t.Fatalf("a change of the clone reached the original: %+v", original)
	}
	if clone.UpdatedAt != 7 || clone.Version != FileVersion {
		t.Fatalf("the clone lost the stamp or the version: %+v", clone)
	}
}

func TestKnowsProjectAndNamesMilestone(t *testing.T) {
	t.Parallel()
	p := Priorities{Version: FileVersion, Entries: []Entry{milestone(projA, "1.2.0", 0)}, Asked: map[string]string{projB: AskedRest}}
	if !p.KnowsProject(projA) || !p.KnowsProject(projB) || p.KnowsProject(projC) {
		t.Fatalf("a project is known when an entry names it or the developer answered for it: %+v", p)
	}
	if !p.NamesMilestone() || listOf(project(projA, 0)).NamesMilestone() {
		t.Fatalf("a milestone is named only by a milestone entry")
	}
}

func TestLabelsAreEnglishWords(t *testing.T) {
	t.Parallel()
	if got := ticketEntry(projA, 12, 0).Label(); got != "ticket #12 of alpha" {
		t.Errorf("ticket label = %q", got)
	}
	if got := milestone(projA, "1.2.0", 0).Label(); got != "milestone 1.2.0 of alpha" {
		t.Errorf("milestone label = %q", got)
	}
	if got := project(projB, 0).Label(); got != "project bravo" {
		t.Errorf("project label = %q", got)
	}
	if got := listOf(project(projA, 0)).ClassLabel(1); got != "the rest" {
		t.Errorf("the rest's label = %q", got)
	}
}
