// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// #3178: the small test runs beside the queue. The places are the test's own, or lock files in the test's own folder.

// fakeSmallPlaces are the computer's small places: several brokers share one value, as several MoltenTerms share the files.
type fakeSmallPlaces struct {
	places   chan struct{}
	notReady bool
}

func makeSmallPlaces() *fakeSmallPlaces {
	return &fakeSmallPlaces{places: make(chan struct{}, MaxSmallRuns)}
}

func (f *fakeSmallPlaces) Ready() bool { return !f.notReady }

func (f *fakeSmallPlaces) TryLock() (func(), bool) {
	select {
	case f.places <- struct{}{}:
		return func() { <-f.places }, true
	default:
		return nil, false
	}
}

func makeSmallLab(t *testing.T, ceiling int, places SmallPlaces) *lab {
	l := makeLab(t, ceiling)
	l.broker.cfg.SmallPlaces = places
	return l
}

func smallRequest(agent string, pid int32) SlotRequest {
	req := request(agent, pid, 3178, "vitest")
	req.Small = true
	return req
}

// ask is a request that waits asking again: it is answered at once, since the stamp it saw is none.
func (l *lab) ask(st SlotStatus) SlotStatus {
	return l.broker.Watch(l.t.Context(), st.Id, "")
}

func TestASmallRunStartsBehindNoFullSuite(t *testing.T) {
	t.Parallel()
	l := makeSmallLab(t, 1, makeSmallPlaces())
	l.setLimits(BrokerLimits{Max: 1, Ceiling: 1, Threads: 5, Open: false, Reason: ReasonMachineBusy})
	full := l.broker.Enter(request("Hilda", 101, 1, "vitest"))
	queued := l.broker.Enter(request("Sven", 102, 2, "gotest"))
	small := l.broker.Enter(smallRequest("Ingrid", 103))
	if small.State != SlotGranted || !small.Small || small.Threads != SmallThreads {
		t.Fatalf("a small run starts at once, narrow, while suites run and wait: %+v", small)
	}
	if st := l.broker.Status(queued.Id); st.State != SlotWaiting || st.Position != 1 || st.InUse != 1 || len(st.Holders) != 1 {
		t.Errorf("it takes no heavy place and moves nobody: %+v", st)
	}
	l.broker.Release(full.Id)
	if st := l.broker.Status(queued.Id); st.State != SlotGranted {
		t.Errorf("a small run that goes on holds no suite back: %+v", st)
	}
	work := l.broker.Heavy()
	if len(work.Holders) != 1 || len(work.Small) != 1 || !work.Small[0].Small || work.Small[0].Agent != "Ingrid" || work.Small[0].Since == 0 {
		t.Errorf("it is listed for what it is: %+v", work)
	}
}

func TestTheThirdSmallRunWaitsForASmallPlace(t *testing.T) {
	t.Parallel()
	l := makeSmallLab(t, 2, makeSmallPlaces())
	a := l.broker.Enter(smallRequest("Hilda", 101))
	b := l.broker.Enter(smallRequest("Hilda", 102))
	c := l.broker.Enter(smallRequest("Hilda", 103))
	d := l.broker.Enter(smallRequest("Sven", 104))
	if a.State != SlotGranted || b.State != SlotGranted || c.State != SlotWaiting || c.Position != 1 || d.Position != 2 || !d.Small {
		t.Fatalf("two at once, the others in the order they came: %+v %+v %+v %+v", a, b, c, d)
	}
	if line := WaitLine(d); !strings.Contains(line, "2 of 2 small runs") || !strings.Contains(line, "1 ahead of you") || strings.Contains(line, "heavy-work slot:") {
		t.Errorf("the line says what it waits for: %q", line)
	}
	noWait := smallRequest("Olaf", 105)
	noWait.NoWait = true
	if st := l.broker.Enter(noWait); st.State != SlotBusy || st.Id != "" || !strings.Contains(BusyLine(st), "2 of 2 small runs") {
		t.Errorf("a run that does not wait is told so: %+v", st)
	}
	if got := len(l.broker.Heavy().SmallQueued); got != 2 {
		t.Errorf("%d wait, want 2: the run that would not wait left nothing", got)
	}
	l.broker.Release(a.Id)
	if st := l.ask(c); st.State != SlotGranted {
		t.Errorf("a place given back goes to the next: %+v", st)
	}
	if st := l.ask(d); st.State != SlotWaiting || st.Position != 1 {
		t.Errorf("one place, one run: %+v", st)
	}
}

// The process is the proof: a wrapper that dies frees its place at the next sweep, as for a heavy one.
func TestASmallRunThatDiesFreesItsPlace(t *testing.T) {
	t.Parallel()
	places := makeSmallPlaces()
	l := makeSmallLab(t, 1, places)
	l.broker.Enter(smallRequest("Hilda", 101))
	l.broker.Enter(smallRequest("Hilda", 102))
	c := l.broker.Enter(smallRequest("Hilda", 103))
	d := l.broker.Enter(smallRequest("Hilda", 104))
	l.setProcess(101, ProcessEnded)
	l.setProcess(103, ProcessEnded)
	l.broker.Sweep()
	if st := l.broker.Status(c.Id); st.State != SlotGone {
		t.Errorf("one that dies while it waits leaves the line: %+v", st)
	}
	if st := l.broker.Status(d.Id); st.State != SlotGranted {
		t.Errorf("the place of the dead one goes to the next: %+v", st)
	}
	l.setProcess(102, ProcessEnded)
	l.setProcess(104, ProcessEnded)
	l.broker.Sweep()
	if len(places.places) != 0 {
		t.Errorf("%d places still locked with nobody running", len(places.places))
	}
}

func TestNoSmallRunStartsBesideTheQueueWhileTheMemoryIsCritical(t *testing.T) {
	t.Parallel()
	l := makeSmallLab(t, 1, makeSmallPlaces())
	critical := BrokerLimits{Max: 1, Ceiling: 1, Threads: 3, Open: false, Reason: ReasonMachineBusy, MemoryCritical: true}
	l.setLimits(critical)
	alone := l.broker.Enter(smallRequest("Hilda", 101))
	if alone.State != SlotGranted {
		t.Fatalf("with nothing else running work does not stop: %+v", alone)
	}
	second := l.broker.Enter(smallRequest("Hilda", 102))
	if second.State != SlotWaiting || !strings.Contains(WaitLine(second), "memory is at a critical level") {
		t.Fatalf("a second one waits and says why: %+v, %q", second, WaitLine(second))
	}
	l.broker.Release(alone.Id)
	if st := l.ask(second); st.State != SlotGranted {
		t.Errorf("then it is the one that runs: %+v", st)
	}
	l.broker.Release(second.Id)

	full := l.broker.Enter(request("Sven", 103, 1, "gotest"))
	small := l.broker.Enter(smallRequest("Hilda", 104))
	if full.State != SlotGranted || small.State != SlotWaiting {
		t.Fatalf("none starts beside a full suite: %+v %+v", full, small)
	}
	critical.MemoryCritical = false
	l.setLimits(critical)
	if st := l.ask(small); st.State != SlotGranted {
		t.Errorf("it starts as soon as the memory eases, the suite still running: %+v", st)
	}
}

// A pressure that is only a warning, or a load, refuses nothing (#3066).
func TestMemoryIsCriticalForTheReasonsAnAgentIsRefused(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		m    Machine
		want bool
	}{
		"calm":     {readComputer(PressureNormal, ptr(16*GiB), nil), false},
		"warning":  {readComputer(PressureWarn, ptr(8*GiB), nil), false},
		"critical": {readComputer(PressureCritical, ptr(16*GiB), nil), true},
		"short":    {readComputer(PressureNormal, ptr(GiB), nil), true},
	} {
		if got := MemoryCritical(tc.m); got != tc.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

// Two versions of MoltenTerm run at once, each with a broker of its own: the limit is the computer's.
func TestTwoMoltenTermsShareTheSmallPlaces(t *testing.T) {
	t.Parallel()
	dir := filepath.Join(t.TempDir(), "small-runs")
	if !SmallPlacesIn(dir).Ready() {
		t.Skip("no place is shared between two MoltenTerms on this system")
	}
	gold, dev := makeSmallLab(t, 1, SmallPlacesIn(dir)), makeSmallLab(t, 1, SmallPlacesIn(dir))
	a := gold.broker.Enter(smallRequest("Hilda", 101))
	b := dev.broker.Enter(smallRequest("Sven", 102))
	c := dev.broker.Enter(smallRequest("Sven", 103))
	if a.State != SlotGranted || b.State != SlotGranted || c.State != SlotWaiting {
		t.Fatalf("two on the whole computer: %+v %+v %+v", a, b, c)
	}
	if line := WaitLine(c); !strings.Contains(line, "another MoltenTerm") {
		t.Errorf("the line says who has the other place: %q", line)
	}
	gold.broker.Release(a.Id)
	if st := dev.ask(c); st.State != SlotGranted {
		t.Errorf("a place the other gave back is taken when the run asks again: %+v", st)
	}
	dev.broker.Release(b.Id)
	dev.broker.Release(c.Id)
}

func TestWithoutSharedPlacesASmallRunTakesItsTurn(t *testing.T) {
	t.Parallel()
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for name, places := range map[string]SmallPlaces{"none": nil, "not ready": &fakeSmallPlaces{notReady: true}, "no folder": SmallPlacesIn(""), "unwritable": SmallPlacesIn(file)} {
		l := makeSmallLab(t, 1, places)
		first := l.broker.Enter(smallRequest("Hilda", 101))
		second := l.broker.Enter(smallRequest("Hilda", 102))
		if first.State != SlotGranted || first.Small || second.State != SlotWaiting || second.Small {
			t.Errorf("%s: %+v %+v", name, first, second)
		}
	}
}

func TestASmallRunIsHeldAgainAfterARestart(t *testing.T) {
	t.Parallel()
	places := makeSmallPlaces()
	l := makeSmallLab(t, 1, places)
	req := smallRequest("Hilda", 101)
	req.Id, req.Held = "s7-old", true
	if st := l.broker.Renew(req); st.State != SlotGranted || st.Id != "s7-old" || !st.Small {
		t.Fatalf("%+v", st)
	}
	if len(places.places) != 1 {
		t.Error("its place is not taken again on the computer")
	}
	if work := l.broker.Heavy(); len(work.Holders) != 0 || len(work.Small) != 1 {
		t.Errorf("it came back as a heavy run: %+v", work)
	}
	if st := l.broker.Enter(request("Sven", 102, 1, "gotest")); st.State != SlotGranted {
		t.Errorf("it takes no heavy place: %+v", st)
	}
	if !l.broker.Release("s7-old") || len(places.places) != 0 {
		t.Error("the place is given back")
	}
}

// What a small run uses is MoltenTerm's own: it is measured, and lowers no ceiling.
func TestASmallRunIsMeasuredAndAccountedFor(t *testing.T) {
	t.Parallel()
	l := makeSmallLab(t, 1, makeSmallPlaces())
	st := l.broker.Enter(smallRequest("Hilda", 101))
	l.usage[st.Id] = Usage{Cores: 1.5, Mem: GiB}
	work := l.broker.Heavy()
	if work.Cores != 1.5 || work.Small[0].Cores != 1.5 || work.Small[0].Mem != GiB {
		t.Errorf("%+v", work)
	}
	if refs := l.broker.AccountedPlaces(); len(refs) != 1 || refs[0].Pid != 101 {
		t.Errorf("the look for work outside the queue would list it again: %+v", refs)
	}
}

func TestTheViewShowsTheSmallRunsBesideThePlaces(t *testing.T) {
	t.Parallel()
	machine := readComputer(PressureNormal, ptr(40*GiB), nil)
	before := Budget(Inputs{Machine: machine})
	view := Budget(Inputs{Machine: machine, Heavy: HeavyWork{
		Small:       []HeavyRun{{Id: "s1-a", Agent: "Hilda", Ticket: 3178, Kind: "vitest", Small: true}},
		SmallQueued: []HeavyRun{{Agent: "Sven", Kind: "gotest", Small: true, Position: 1}},
	}})
	if view.Slots.InUse != 0 || view.Slots.Ceiling != before.Slots.Ceiling || view.Slots.Max != before.Slots.Max || view.Agents != before.Agents {
		t.Errorf("a small run changes no limit: %+v", view.Slots)
	}
	lines := strings.Join(SlotLines(view.Slots), "\n")
	for _, want := range []string{"small run, no slot taken: Hilda #3178 vitest", "small run, waits for a small place: Sven go test, place 1"} {
		if !strings.Contains(lines, want) {
			t.Errorf("%q is missing from:\n%s", want, lines)
		}
	}
	empty, err := json.Marshal(before.Slots.Small)
	if err != nil || string(empty) != `{"max":2,"running":[],"queued":[]}` {
		t.Errorf("%s, %v", empty, err)
	}
}

// An older wavesrv does not know the field: the request it reads is an ordinary one.
func TestASmallRequestIsAnOrdinaryOneWithOneMoreField(t *testing.T) {
	t.Parallel()
	small, err := json.Marshal(smallRequest("Hilda", 101))
	if err != nil {
		t.Fatal(err)
	}
	ordinary, err := json.Marshal(request("Hilda", 101, 3178, "vitest"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Replace(string(small), `,"small":true`, "", 1) != string(ordinary) {
		t.Errorf("%s\n%s", small, ordinary)
	}
}

func TestARunOutsideTheQueueIsSaidSmall(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.test.ts"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	f := makeOutside(agentsTerminal(tproc(120, 110, "node", 3000), tproc(130, 110, "node", 4000)))
	f.start(120, "node", "/x/node_modules/vitest/vitest.mjs", "run", "a.test.ts")
	f.start(130, "node", "/x/node_modules/vitest/vitest.mjs", "run")
	f.cwds[120], f.cwds[130] = dir, dir
	rows := f.sweep(hilda).rows
	if len(rows) != 2 || !rows[0].Small || rows[1].Small {
		t.Fatalf("%+v", rows)
	}
	lines := slotRows(Slots{Outside: rows})
	if !slices.Contains(lines, "outside the queue: Hilda vitest, a small run") {
		t.Errorf("%q", lines)
	}
}
