// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/paralleltest"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// Every test of this package runs in parallel: each one builds its own inputs, and the package keeps no state of its own.
func TestEveryTestChoosesParallelism(t *testing.T) {
	t.Parallel()
	paralleltest.EveryTestChoosesParallelism(t, nil, nil)
}

const (
	minuteMs = int64(60 * 1000)
	nowMs    = int64(1_800_000_000_000)
)

// jobRun is a run of a job that lasted dur minutes and waited wait minutes for a place (wait < 0: not recorded).
func jobRun(name string, dur int64, wait int64) JobRun {
	rtn := JobRun{Name: name, DurationMs: dur * minuteMs, WaitedMs: -1}
	if wait >= 0 {
		rtn.WaitedMs = wait * minuteMs
	}
	return rtn
}

// runsOf builds n runs, newest first, one a day, each with what mod gives it.
func runsOf(n int, mod func(i int) Run) []Run {
	rtn := make([]Run, 0, n)
	for i := 0; i < n; i++ {
		run := mod(i)
		run.At = nowMs - int64(i)*dayMs
		rtn = append(rtn, run)
	}
	return rtn
}

func jobRuns(n int, name string, dur int64, wait int64) []Run {
	return runsOf(n, func(int) Run { return Run{Jobs: []JobRun{jobRun(name, dur, wait)}} })
}

func loadRuns(n int, load Load) []Run {
	return runsOf(n, func(int) Run {
		l := load
		return Run{Load: &l}
	})
}

// calmView is a 10-core computer with 32 GiB, two slots and nothing set by hand.
func calmView() resources.View {
	return resources.View{
		Machine:  resources.Machine{System: SystemDarwin, Known: true, Cores: 10, PerfCores: 10, MemTotal: 32 * resources.GiB, Pressure: resources.PressureNormal},
		Reserve:  resources.Reserve{Cores: 3, Mem: 6 * resources.GiB},
		Slots:    resources.Slots{Max: 2, Ceiling: 2, Threads: 3},
		Agents:   resources.Agents{Max: 6, PerMem: resources.GiB * 3 / 2, PerMemFrom: resources.FromDefault},
		Settings: resources.SettingsView{Slots: resources.Setting{Value: 2, Auto: 2}, ReserveCores: resources.Setting{Value: 3, Auto: 3}, Agents: resources.Setting{Value: 6, Auto: 6}},
	}
}

// localJob runs here while a heavy-work slot is open and goes remote when this computer is loaded.
func localJob(name string) Job {
	return Job{Name: name, Title: name, RemoteJobs: 1, Effective: PlaceLoaded}
}

// unreadJob stays here only because the repository's visibility could not be read.
func unreadJob(name string) Job {
	return Job{Name: name, Title: name, RemoteJobs: 1, Effective: PlaceLocal, Unread: true}
}

func inputsOf(runs []Run, jobs ...Job) Inputs {
	return Inputs{Now: nowMs, Dir: "/work/alpha", Runs: runs, Jobs: jobs, Visibility: VisibilityPublic, RunnersKnown: true, Budget: calmView(), Marks: map[string]Mark{}}
}

func proposalIds(r Result) []string {
	rtn := []string{}
	for _, p := range r.Proposals {
		rtn = append(rtn, p.Id)
	}
	return rtn
}

func mustFind(t *testing.T, r Result, id string) Proposal {
	t.Helper()
	p, ok := r.Find(id)
	if !ok {
		t.Fatalf("no proposal %q among %v", id, proposalIds(r))
	}
	return p
}

func TestNothingToProposeIsSaidAndNeverNull(t *testing.T) {
	t.Parallel()
	r := Compute(Inputs{Now: nowMs, Budget: calmView()})
	if !r.Nothing || len(r.Proposals) != 0 {
		t.Fatalf("an empty reading proposes %v", proposalIds(r))
	}
	raw, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{`"proposals":[]`, `"settled":[]`, `"runners":[]`} {
		if !strings.Contains(string(raw), field) {
			t.Fatalf("%s is missing from %s", field, raw)
		}
	}
}

func TestAJobWithFewerThanFiveRunsIsNeverProposed(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(MinRuns-1, "gotest", 10, 10), localJob("gotest"))
	if r := Compute(in); len(r.Proposals) != 0 {
		t.Fatalf("four runs gave %v", proposalIds(r))
	}
	in = inputsOf(jobRuns(MinRuns, "gotest", 10, 10), localJob("gotest"))
	mustFind(t, Compute(in), IdPlace+"gotest")
}

func TestAHeavyJobOfAPublicRepositoryMovesToGitHubWithAGainFromTheRuns(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(20, "gotest", 10, 10), localJob("gotest"))
	p := mustFind(t, Compute(in), IdPlace+"gotest")
	if p.To != PlaceRemote || p.From != PlaceLoaded || p.Band != BandPlacement || p.Kind != KindPlace {
		t.Fatalf("proposal = %+v", p)
	}
	if p.GainMs != 20*minuteMs || p.Key != "-20 min a run" {
		t.Fatalf("the time freed is the run plus the wait: gain %d, key %q", p.GainMs, p.Key)
	}
	if p.Cost != "" || p.CostText != nil {
		t.Fatalf("a public repository's remote runs cost nothing, got %q", p.Cost)
	}
	if p.WhyText == nil || p.WhyText.Code != "resources.tune.why.placePublicWaits" || p.WhyText.Vars["job"] != "gotest" {
		t.Fatalf("why = %+v", p.WhyText)
	}
}

func TestAGainThatCannotBeMeasuredIsNotMadeUp(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(20, "gotest", 10, -1), localJob("gotest"))
	p := mustFind(t, Compute(in), IdPlace+"gotest")
	if p.GainMs != 10*minuteMs {
		t.Fatalf("with no wait recorded the gain is the run alone: %d", p.GainMs)
	}
	if strings.Contains(p.Why, "waited") {
		t.Fatalf("no wait was recorded, the reason must not claim one: %q", p.Why)
	}
}

func TestAJobKeptHereForWantOfAVisibilityGoesLoadedAndDoesNotSayItIsFree(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(20, "vitest", 4, 6), unreadJob("vitest"))
	in.Visibility = ""
	p := mustFind(t, Compute(in), IdPlace+"vitest")
	if p.To != PlaceLoaded || p.From != PlaceLocal {
		t.Fatalf("proposal = %+v", p)
	}
	if p.CostText == nil || p.CostText.Code != "resources.tune.cost.billedMaybe" {
		t.Fatalf("an unknown visibility is not said to be free: %+v", p.CostText)
	}
	if p.GainMs != 6*minuteMs || p.Key != "-6 min when loaded" {
		t.Fatalf("the gain is the wait it spares: %d %q", p.GainMs, p.Key)
	}
}

func TestAJobThatWaitsOnAPrivateRepositoryIsLeftWhereItIsSinceItIsAlreadySentAwayWhenLoaded(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(20, "vitest", 4, 6), localJob("vitest"))
	in.Visibility = VisibilityPrivate
	if r := Compute(in); len(r.Proposals) != 0 {
		t.Fatalf("a job already sent away when loaded, in a repository whose remote minutes are billed, gave %v", proposalIds(r))
	}
}

func TestAJobThatDoesNotWaitAndIsLightIsLeftWhereItRuns(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(20, "lint", 2, 0), localJob("lint"))
	if r := Compute(in); len(r.Proposals) != 0 {
		t.Fatalf("lint gave %v", proposalIds(r))
	}
	in = inputsOf(jobRuns(20, "gotest", 10, 0), localJob("gotest"))
	in.Visibility = VisibilityPrivate
	if r := Compute(in); len(r.Proposals) != 0 {
		t.Fatalf("a private repository's job that never waits gave %v", proposalIds(r))
	}
}

func TestAJobIsNotMovedWhenItCannotGoOrTheDeveloperPlacedIt(t *testing.T) {
	t.Parallel()
	runs := jobRuns(20, "gotest", 10, 10)
	cases := map[string]func(*Job){
		"needs this computer": func(j *Job) { j.NeedsComputer = true },
		"no remote job":       func(j *Job) { j.RemoteJobs = 0 },
		"placed local":        func(j *Job) { j.Placement = PlaceLocal },
		"already remote":      func(j *Job) { j.Effective = PlaceRemote },
		"kept here by rules":  func(j *Job) { j.Effective = PlaceLocal },
	}
	for name, mod := range cases {
		job := localJob("gotest")
		mod(&job)
		if r := Compute(inputsOf(runs, job)); len(r.Proposals) != 0 {
			t.Fatalf("%s: %v", name, proposalIds(r))
		}
	}
}

func TestAProjectsOwnRunnerIsProposedOnlyWhileItIsUpAndNoForkCanStartAJobOnIt(t *testing.T) {
	t.Parallel()
	runs := jobRuns(20, "gotest", 10, 10)
	job := localJob("gotest")
	job.Runner, job.Ready = "vps-atelier", true
	in := inputsOf(runs, job)
	in.Visibility = VisibilityPrivate
	p := mustFind(t, Compute(in), IdPlace+"gotest")
	if p.To != PlaceRemote || p.Runner != "vps-atelier" || p.Cost != "" {
		t.Fatalf("a ready machine costs nothing and is named: %+v", p)
	}
	job.Exposed = true
	if r := Compute(inputsOf(runs, job)); len(r.Proposals) != 0 {
		t.Fatalf("a machine a fork can reach is never proposed: %v", proposalIds(r))
	}
	job.Exposed, job.Ready = false, false
	if r := Compute(inputsOf(runs, job)); len(r.Proposals) != 0 {
		t.Fatalf("a machine that is down is never proposed: %v", proposalIds(r))
	}
}

func TestAJobPlacedOnARunnerThatIsGoneComesBackHere(t *testing.T) {
	t.Parallel()
	job := localJob("gotest")
	job.Runner, job.Gone, job.Effective, job.Placement = "vps-atelier", true, PlaceRemote, PlaceRemote
	p := mustFind(t, Compute(inputsOf(jobRuns(MinRuns, "gotest", 10, 0), job)), IdPlace+"gotest")
	if p.To != PlaceLocal || p.Runner != "vps-atelier" || p.WhyText.Code != "resources.tune.why.runnerGone" {
		t.Fatalf("proposal = %+v", p)
	}
	if r := Compute(inputsOf(jobRuns(MinRuns-1, "gotest", 10, 0), job)); len(r.Proposals) != 0 {
		t.Fatalf("four runs gave %v", proposalIds(r))
	}
}

func TestTheSlotsAreLoweredWhenMemoryWasUnderPressureWithRunsSideBySide(t *testing.T) {
	t.Parallel()
	load := Load{Pressure: resources.PressureWarn, Held: 2}
	p := mustFind(t, Compute(inputsOf(loadRuns(10, load))), IdSlots)
	if p.Setting != "slots" || p.Before != 2 || p.After != 1 || p.Band != BandBudget {
		t.Fatalf("proposal = %+v", p)
	}
	if p.WhyText.Vars["pressured"] != "10" || p.WhyText.Vars["percent"] != "100" || p.CostText == nil {
		t.Fatalf("the reason and the cost are figures of the runs: %+v %+v", p.WhyText, p.CostText)
	}
	if r := Compute(inputsOf(loadRuns(MinRuns-1, load))); len(r.Proposals) != 0 {
		t.Fatalf("four looks gave %v", proposalIds(r))
	}
	one := inputsOf(loadRuns(10, load))
	one.Budget.Slots.Max = 1
	if r := Compute(one); len(r.Proposals) != 0 {
		t.Fatalf("one slot is the least: %v", proposalIds(r))
	}
}

func TestSlotsAreNotLoweredForPressureThatNeverCameWithRunsSideBySide(t *testing.T) {
	t.Parallel()
	alone := Load{Pressure: resources.PressureCritical, Held: 1}
	if r := Compute(inputsOf(loadRuns(10, alone))); len(r.Proposals) != 0 {
		t.Fatalf("pressure with one run at a time gave %v", proposalIds(r))
	}
}

func TestTheSlotsAreRaisedWhenJobsWaitWhileTheComputerWasCalm(t *testing.T) {
	t.Parallel()
	runs := runsOf(10, func(int) Run {
		return Run{Jobs: []JobRun{jobRun("gotest", 5, 8)}, Load: &Load{Pressure: resources.PressureNormal, Held: 2}}
	})
	p := mustFind(t, Compute(inputsOf(runs)), IdSlots)
	if p.After != 3 || p.Before != 2 || p.Cost == "" {
		t.Fatalf("proposal = %+v", p)
	}
	if p.CostText.Vars["before"] != "3" || p.CostText.Vars["after"] != "2" {
		t.Fatalf("the cost is the width of a run before and after: %+v", p.CostText.Vars)
	}
	loaded := runsOf(10, func(int) Run {
		return Run{Jobs: []JobRun{jobRun("gotest", 5, 8)}, Load: &Load{Pressure: resources.PressureNormal, Loaded: true}}
	})
	if _, ok := Compute(inputsOf(loaded)).Find(IdSlots); ok {
		t.Fatal("a loaded computer is not given more slots")
	}
}

func TestMoreCoresAreKeptWhenTheComputerWasLoaded(t *testing.T) {
	t.Parallel()
	p := mustFind(t, Compute(inputsOf(loadRuns(10, Load{Pressure: resources.PressureNormal, Loaded: true, PerCore: 1.4}))), IdCores)
	if p.Before != 3 || p.After != 4 || p.Setting != "reservecores" {
		t.Fatalf("proposal = %+v", p)
	}
	if p.CostText.Vars["after"] != "6" || p.CostText.Vars["before"] != "7" {
		t.Fatalf("heavy work gets one core less: %+v", p.CostText.Vars)
	}
}

func TestTooManyAgentsSetByHandAreProposedBackToAutomatic(t *testing.T) {
	t.Parallel()
	in := inputsOf(loadRuns(10, Load{Pressure: resources.PressureWarn, Held: 1}))
	in.Budget.Settings.Agents = resources.Setting{Set: true, Value: 12, Auto: 6}
	p := mustFind(t, Compute(in), IdAgents)
	if p.Before != 12 || p.After != 6 || p.Setting != "agents" {
		t.Fatalf("proposal = %+v", p)
	}
	in.Budget.Settings.Agents = resources.Setting{Value: 6, Auto: 6}
	if _, ok := Compute(in).Find(IdAgents); ok {
		t.Fatal("automatic agents are never proposed anything")
	}
}

func scannedRuns(n int, slowed ...string) []Run {
	return loadRuns(n, Load{Pressure: resources.PressureNormal, Scanned: true, Slowed: slowed})
}

func TestSystemSettingsAreProposedOnlyWhereTheSystemHasThemAndTheScannerWasHeavy(t *testing.T) {
	t.Parallel()
	in := inputsOf(scannedRuns(10, ScanMalware, ScanIndexing))
	in.Folders, in.Copies = []string{".claude/worktrees"}, 12
	r := Compute(in)
	dev, idx := mustFind(t, r, IdDevTools), mustFind(t, r, IdIndexing)
	if dev.Band != BandSystem || dev.Pane != PaneDevTools || dev.Cost == "" || dev.Figures != "" {
		t.Fatalf("devtools = %+v", dev)
	}
	if idx.Pane != PaneIndexing || idx.Folders[0] != ".claude/worktrees" || idx.WhyText.Vars["copies"] != "12" {
		t.Fatalf("indexing = %+v", idx)
	}
	linux := in
	linux.Budget.Machine.System = "linux"
	if r := Compute(linux); len(r.Proposals) != 0 {
		t.Fatalf("a system without the settings gave %v", proposalIds(r))
	}
	few := inputsOf(scannedRuns(MinRuns-1, ScanMalware))
	if r := Compute(few); len(r.Proposals) != 0 {
		t.Fatalf("four scans gave %v", proposalIds(r))
	}
	rare := inputsOf(append(scannedRuns(4, ScanMalware), scannedRuns(6)...))
	if r := Compute(rare); len(r.Proposals) != 0 {
		t.Fatalf("a scanner heavy in 4 of 10 runs gave %v", proposalIds(r))
	}
	noFolder := inputsOf(scannedRuns(10, ScanIndexing))
	if r := Compute(noFolder); len(r.Proposals) != 0 {
		t.Fatalf("no worktrees folder in the project, yet %v", proposalIds(r))
	}
}

func TestBandsComeInOrderAndTheBiggestGainFirst(t *testing.T) {
	t.Parallel()
	runs := runsOf(20, func(int) Run {
		return Run{Jobs: []JobRun{jobRun("gotest", 10, 10), jobRun("build", 6, 2)}, Load: &Load{Pressure: resources.PressureWarn, Held: 2, Scanned: true, Slowed: []string{ScanMalware}}}
	})
	in := inputsOf(runs, localJob("build"), localJob("gotest"))
	got := proposalIds(Compute(in))
	want := []string{IdPlace + "gotest", IdPlace + "build", IdSlots, IdDevTools}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("order = %v, want %v", got, want)
	}
}

func TestAnAnsweredProposalStaysAwayWhileItsFiguresStandAndComesBackWhenTheyMove(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(20, "gotest", 10, 10), localJob("gotest"))
	p := mustFind(t, Compute(in), IdPlace+"gotest")
	in.Marks = map[string]Mark{p.Id: MarkOf(p, StateDismissed, nowMs-minuteMs, "", nil)}
	r := Compute(in)
	if len(r.Proposals) != 0 || len(r.Settled) != 1 || r.Settled[0].State != StateDismissed || !r.Settled[0].Undo {
		t.Fatalf("proposals %v settled %+v", proposalIds(r), r.Settled)
	}
	slower := inputsOf(jobRuns(20, "gotest", 25, 10), localJob("gotest"))
	slower.Marks = in.Marks
	if _, ok := Compute(slower).Find(p.Id); !ok {
		t.Fatal("other figures bring the proposal back")
	}
}

func TestASystemProposalAnsweredIsNeverProposedAgain(t *testing.T) {
	t.Parallel()
	in := inputsOf(scannedRuns(10, ScanMalware))
	p := mustFind(t, Compute(in), IdDevTools)
	for _, state := range []string{StateDismissed, StateDone} {
		in.Marks = map[string]Mark{IdDevTools: MarkOf(p, state, nowMs-10*dayMs, "", nil)}
		if r := Compute(in); len(r.Proposals) != 0 {
			t.Fatalf("%s: %v", state, proposalIds(r))
		}
	}
}

func TestAnAnswerIsListedForADayAndAnAppliedOneUndoesOnlyWhenItRemembersWhatItReplaced(t *testing.T) {
	t.Parallel()
	applied := Mark{State: StateApplied, At: nowMs - minuteMs, Kind: KindPlace, Job: "gotest", To: PlaceRemote, Title: "Move gotest to GitHub"}
	kept := Mark{State: StateApplied, At: nowMs - minuteMs, Kind: KindSlots, Setting: "slots", Undoable: true}
	old := Mark{State: StateDismissed, At: nowMs - 2*dayMs}
	in := inputsOf(nil)
	in.Marks = map[string]Mark{"place:gotest": applied, "slots": kept, "cores": old}
	r := Compute(in)
	if len(r.Settled) != 2 {
		t.Fatalf("settled = %+v", r.Settled)
	}
	for _, s := range r.Settled {
		if (s.Id == "slots") != s.Undo {
			t.Fatalf("%s: undo = %v", s.Id, s.Undo)
		}
	}
}

func TestTheReadSaysWhatWasLookedAt(t *testing.T) {
	t.Parallel()
	in := inputsOf(jobRuns(20, "gotest", 1, 0))
	in.Runners = []Runner{{Label: "vps-atelier", State: RunnerOnline, Registered: 1}}
	r := Compute(in)
	if r.Read.Runs != 20 || r.Read.Days != 20 || r.Read.Slots != 2 || r.Read.KeptCores != 3 || r.Read.Agents != 6 || len(r.Read.Runners) != 1 {
		t.Fatalf("read = %+v", r.Read)
	}
	longer := inputsOf(jobRuns(30, "gotest", 1, 0))
	if got := Compute(longer).Read.Runs; got != WindowRuns {
		t.Fatalf("only the last %d runs are read, got %d", WindowRuns, got)
	}
}
