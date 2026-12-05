// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"context"
	"testing"
)

// #2768 (FR-SHELL-161): the developer's own heavy runs. Pure state like the rest of the broker: the clock, the process table
// and the ceiling are the lab's.

func developerRequest(kind string, ticket int) SlotRequest {
	return SlotRequest{Holder: Holder{Kind: kind, Ticket: ticket}, Developer: true}
}

func queuedNames(l *lab) []string {
	var names []string
	for _, run := range l.broker.Heavy().Queued {
		name := run.Agent
		if name == "" {
			name = run.Kind
		}
		names = append(names, name)
	}
	return names
}

func TestTheDevelopersRunGoesAheadOfTheAgentsInTheQueue(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	l.broker.Enter(request("Sven", 102, 2761, "gotest"))
	l.broker.Enter(request("Ingrid", 103, 2770, "tests"))
	first := l.broker.Enter(developerRequest("moltenci", 2768))
	second := l.broker.Enter(developerRequest("build", 0))

	if first.State != SlotWaiting || first.Position != 1 || second.State != SlotWaiting || second.Position != 2 {
		t.Fatalf("the developer's runs are the first in line, in the order they asked: %+v %+v", first, second)
	}
	names := queuedNames(l)
	want := []string{"moltenci", "build", "Sven", "Ingrid"}
	if len(names) != len(want) {
		t.Fatalf("the queue: %v", names)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("the agents keep the order they asked in, behind the developer's: %v want %v", names, want)
		}
	}

	l.broker.Release(holder.Id)
	if st := l.broker.Watch(context.Background(), first.Id, first.Stamp); st.State != SlotGranted {
		t.Errorf("the place that comes back goes to the developer's run: %+v", st)
	}
}

func TestRunningAnywayGrantsOnePlaceOverTheCeilingAndMarksIt(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	holder := l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	waiting := l.broker.Enter(request("Sven", 102, 2761, "gotest"))

	over := l.broker.Enter(SlotRequest{Holder: Holder{Kind: "moltenci", Ticket: 2768}, Developer: true, Over: true})
	if over.State != SlotGranted || over.InUse != 2 || over.Ceiling != 1 || over.Threads != 3 {
		t.Fatalf("run anyway holds a place now, over the ceiling: %+v", over)
	}
	work := l.broker.Heavy()
	if len(work.Holders) != 2 || work.Holders[0].Over || !work.Holders[1].Over || work.Holders[1].Kind != "moltenci" {
		t.Errorf("the places say which one is over the ceiling: %+v", work.Holders)
	}

	l.broker.Release(holder.Id)
	if st := l.broker.Status(waiting.Id); st.State != SlotWaiting {
		t.Errorf("the agent's run waits while the place over the ceiling is held: %+v", st)
	}
	l.broker.Release(over.Id)
	if st := l.broker.Status(waiting.Id); st.State != SlotGranted {
		t.Errorf("then it has its place: %+v", st)
	}
}

func TestRunningAnywayWorksWhileTheComputerIsBusy(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 2)
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: false, Reason: ReasonMachineBusy})
	if st := l.broker.Enter(request("Hilda", 101, 1, "vitest")); st.State != SlotGranted {
		t.Fatalf("a busy computer never holds back the first heavy run: %+v", st)
	}
	if st := l.broker.Enter(request("Sven", 102, 2, "gotest")); st.State != SlotWaiting {
		t.Fatalf("but it holds back what comes beyond it: %+v", st)
	}
	over := l.broker.Enter(SlotRequest{Holder: Holder{Kind: "build"}, Developer: true, Over: true})
	if over.State != SlotGranted {
		t.Errorf("the developer chose to run it: %+v", over)
	}
}

func TestProbeSaysWhetherAPlaceIsFreeAndQueuesNothing(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	if st, free := l.broker.Probe(); !free || st.State != SlotGranted {
		t.Fatalf("a place is free: %+v %v", st, free)
	}
	holder := l.broker.Enter(request("Hilda", 101, 2758, "vitest"))
	st, free := l.broker.Probe()
	if free || st.State != SlotBusy || st.InUse != 1 || len(st.Holders) != 1 || st.Holders[0].Agent != "Hilda" {
		t.Fatalf("the places are taken and the answer names who holds them: %+v %v", st, free)
	}
	l.broker.Release(holder.Id)
	l.setLimits(BrokerLimits{Max: 2, Ceiling: 2, Threads: 3, Open: false, Reason: ReasonMachineBusy})
	if st, free := l.broker.Probe(); !free || st.Open {
		t.Errorf("a busy computer never holds back the first heavy run, so a place is free: %+v %v", st, free)
	}
	l.broker.Enter(request("Sven", 102, 2761, "gotest"))
	if st, free := l.broker.Probe(); free || st.Open || st.Reason != ReasonMachineBusy || st.State != SlotBusy {
		t.Errorf("beyond that one a busy computer is not free, whatever its places: %+v %v", st, free)
	}
	if work := l.broker.Heavy(); len(work.Queued) != 0 || len(work.Holders) != 1 {
		t.Errorf("asking holds and queues nothing: %+v", work)
	}
}

func TestAttachNamesTheProcessUnderAPlaceAndItsEndFreesIt(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	st := l.broker.Enter(developerRequest("moltenci", 2768))
	if st.State != SlotGranted {
		t.Fatalf("a place: %+v", st)
	}
	if !l.broker.Attach(st.Id, 4242, 1000) {
		t.Fatal("a held place takes its process")
	}
	if l.broker.Attach("s99-nobody", 7, 1) {
		t.Error("a place that is not held takes none")
	}
	l.broker.Sweep()
	if work := l.broker.Heavy(); len(work.Holders) != 1 {
		t.Fatalf("a process that runs keeps its place: %+v", work)
	}
	l.setProcess(4242, ProcessEnded)
	l.broker.Sweep()
	if got := l.broker.Status(st.Id); got.State != SlotGone {
		t.Errorf("the process ended, so the place is free even if wavesrv forgot to give it back: %+v", got)
	}
	if got := l.broker.Heavy(); len(got.Holders) != 0 {
		t.Errorf("nothing is held: %+v", got)
	}
}

func TestAPlaceNamedByAProcessIsMeasuredByIt(t *testing.T) {
	t.Parallel()
	l := makeLab(t, 1)
	st := l.broker.Enter(developerRequest("moltenci", 2768))
	l.broker.Attach(st.Id, 4242, 1000)
	l.lock.Lock()
	l.usage[st.Id] = Usage{Cores: 2.5, Mem: 1 << 30}
	l.lock.Unlock()
	work := l.broker.Heavy()
	if len(work.Holders) != 1 || work.Holders[0].Cores != 2.5 || work.Holders[0].Mem != 1<<30 {
		t.Errorf("the companion sees what the job takes: %+v", work.Holders)
	}
	l.lock.Lock()
	defer l.lock.Unlock()
	if len(l.measured) == 0 || l.measured[0][0].Pid != 4242 {
		t.Errorf("the measure looks at the attached process: %+v", l.measured)
	}
}
