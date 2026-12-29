// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/tune"
)

// FR-MC-052 (#2983): the tune of the heavy-work budget and of the placements. The fixtures are the placement's: a project on
// GitHub (acme/app) with a fake gh, whose pipeline has two jobs, gotest (run by ci.yml's Backend job) and lint (no remote job).
// The runs are written as the local CI keeps them, and the budget, the settings writer and the opener of the system's settings
// are the rig's: no test writes a setting of this computer or opens a pane of the system's settings.

const (
	tuneNoOverflow = `{"workflow":{"workingBranch":"develop"}}`
	tuneNow        = int64(1_800_000_000_000)
	tuneDay        = int64(24 * 60 * 60 * 1000)
	tuneMinute     = int64(60 * 1000)
)

type tuneWrite struct {
	setting string
	value   *int64
}

type tuneRig struct {
	f *overflowFixture
	// clock is the time the Ci reads, in milliseconds; a test moves it forward.
	clock  atomic.Int64
	lock   sync.Mutex
	view   resources.View
	writes []tuneWrite
	opened []string
}

func tuneView() resources.View {
	return resources.View{
		Machine:  resources.Machine{System: tune.SystemDarwin, Known: true, Cores: 10, PerfCores: 10, MemTotal: 32 * resources.GiB, Pressure: resources.PressureNormal},
		Reserve:  resources.Reserve{Cores: 3, Mem: 6 * resources.GiB},
		Slots:    resources.Slots{Max: 2, Ceiling: 2, Threads: 3},
		Agents:   resources.Agents{Max: 6, PerMem: resources.GiB * 3 / 2, PerMemFrom: resources.FromDefault},
		Settings: resources.SettingsView{Slots: resources.Setting{Set: true, Value: 2, Auto: 2}, ReserveCores: resources.Setting{Value: 3, Auto: 3}, Agents: resources.Setting{Value: 6, Auto: 6}},
	}
}

func makeTuneRig(t *testing.T) *tuneRig {
	t.Helper()
	f := makePlacementFixture(t, "", `,"placement":"loaded"`, "public", "")
	r := &tuneRig{f: f, view: tuneView()}
	r.clock.Store(tuneNow)
	f.c.now = func() time.Time { return time.UnixMilli(r.clock.Load()) }
	f.c.UseTune(CiTuneSetup{Budget: r.budget, Write: r.write, Open: r.open})
	return r
}

func (r *tuneRig) budget() resources.View {
	r.lock.Lock()
	defer r.lock.Unlock()
	return r.view
}

func (r *tuneRig) write(setting string, value *int64) error {
	r.lock.Lock()
	defer r.lock.Unlock()
	if value != nil {
		kept := *value
		value = &kept
	}
	r.writes = append(r.writes, tuneWrite{setting, value})
	r.setLocked(setting, value)
	return nil
}

// setLocked changes a setting of the view as the resources cog does: a number is set, nil is automatic.
func (r *tuneRig) setLocked(setting string, value *int64) {
	var s *resources.Setting
	switch setting {
	case ciTuneSlots:
		s = &r.view.Settings.Slots
	case ciTuneCores:
		s = &r.view.Settings.ReserveCores
	case ciTuneAgents:
		s = &r.view.Settings.Agents
	default:
		return
	}
	if value == nil {
		s.Set, s.Value = false, s.Auto
		return
	}
	s.Set, s.Value = true, *value
}

// setByHand is the developer's own choice in the resources cog: a change of the view that is no write of the tune.
func (r *tuneRig) setByHand(setting string, value *int64) {
	r.lock.Lock()
	defer r.lock.Unlock()
	r.setLocked(setting, value)
}

func (r *tuneRig) open(address string) error {
	r.lock.Lock()
	defer r.lock.Unlock()
	r.opened = append(r.opened, address)
	return nil
}

func (r *tuneRig) written() []string {
	r.lock.Lock()
	defer r.lock.Unlock()
	rtn := []string{}
	for _, w := range r.writes {
		if w.value == nil {
			rtn = append(rtn, w.setting+"=auto")
			continue
		}
		rtn = append(rtn, fmt.Sprintf("%s=%d", w.setting, *w.value))
	}
	return rtn
}

func (r *tuneRig) openedPanes() []string {
	r.lock.Lock()
	defer r.lock.Unlock()
	return slices.Clone(r.opened)
}

// run keeps run number i as the local CI would: finished, newest first as i grows, with gotest lasting dur minutes after a
// wait of wait minutes for a place (wait < 0: not recorded).
func (r *tuneRig) run(t *testing.T, i int, dur int64, wait int64, load *CiRunLoad) {
	t.Helper()
	at := tuneNow - int64(i+1)*tuneDay
	job := CiJobRecord{Name: "gotest", Status: CiStateSuccess, Place: CiPlaceLocal, StartedAt: at, FinishedAt: at + dur*tuneMinute}
	if wait >= 0 {
		ms := wait * tuneMinute
		job.WaitedMs = &ms
	}
	rec := CiRunRecord{Id: fmt.Sprintf("run-%02d", i), Dir: r.f.dir, Sha: "abc", Tree: "def", StartedAt: at, FinishedAt: at + dur*tuneMinute, Status: CiStateSuccess, Jobs: []CiJobRecord{job}, Load: load}
	if err := r.f.c.writeRecord(rec); err != nil {
		t.Fatal(err)
	}
}

func (r *tuneRig) runs(t *testing.T, n int, dur int64, wait int64, load *CiRunLoad) {
	t.Helper()
	for i := 0; i < n; i++ {
		r.run(t, i, dur, wait, load)
	}
}

func (r *tuneRig) tune(t *testing.T) tune.Result {
	t.Helper()
	result, err := r.f.c.Tune(CiTuneRequest{Dir: r.f.dir})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func (r *tuneRig) act(id string, figures string, action string) CiTuneActRequest {
	return CiTuneActRequest{Dir: r.f.dir, Id: id, Figures: figures, Action: action}
}

func placementOf(t *testing.T, dir string, job string) string {
	t.Helper()
	report := molten.ValidatePipeline(dir)
	if report.Pipeline == nil || report.Pipeline.Ci == nil {
		t.Fatalf("pipeline: %v", report.Errors)
	}
	for _, one := range report.Pipeline.Ci.Jobs {
		if one.Name == job {
			return one.Placement
		}
	}
	t.Fatalf("no job %q", job)
	return ""
}

func TestTheTuneProposesFromTheRunsTheLocalCiKept(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, tune.MinRuns-1, 10, 10, nil)
	if result := r.tune(t); len(result.Proposals) != 0 || result.Read.Runs != tune.MinRuns-1 {
		t.Fatalf("four runs gave %+v", result.Proposals)
	}
	r.run(t, tune.MinRuns-1, 10, 10, nil)
	result := r.tune(t)
	p, ok := result.Find(tune.IdPlace + "gotest")
	if !ok || p.To != tune.PlaceRemote || p.From != tune.PlaceLoaded || p.GainMs != 20*tuneMinute {
		t.Fatalf("proposals = %+v", result.Proposals)
	}
	if result.Read.Visibility != "public" || !result.Read.RunnersKnown || result.Read.Runs != tune.MinRuns {
		t.Fatalf("read = %+v", result.Read)
	}
	if _, ok := result.Find(tune.IdPlace + "lint"); ok {
		t.Fatal("a job no remote job runs is never moved")
	}
}

func TestRunsThatCannotBeReadProposeNothingAndSayWhy(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	bad := filepath.Join(r.f.c.projectDir(r.f.dir), "runs", "broken")
	if err := os.MkdirAll(bad, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bad, ciRunFileName), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	result := r.tune(t)
	if !result.Unreadable || result.Nothing || len(result.Proposals) != 0 {
		t.Fatalf("result = %+v", result)
	}
}

func TestApplyingAPlacementGoesThroughSetPlacementAndUndoPutsItBack(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 10, 10, nil)
	p, _ := r.tune(t).Find(tune.IdPlace + "gotest")
	after, err := r.f.c.TuneApply(r.act(p.Id, p.Figures, ""))
	if err != nil {
		t.Fatal(err)
	}
	if got := placementOf(t, r.f.dir, "gotest"); got != tune.PlaceRemote {
		t.Fatalf("the pipeline file says %q", got)
	}
	if _, ok := after.Find(p.Id); ok {
		t.Fatal("an applied proposal is not proposed again")
	}
	if len(after.Settled) != 1 || after.Settled[0].State != tune.StateApplied || !after.Settled[0].Undo || after.Settled[0].NoteText.Code != "resources.tune.note.placed" {
		t.Fatalf("settled = %+v", after.Settled)
	}
	undone, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo))
	if err != nil {
		t.Fatal(err)
	}
	if got := placementOf(t, r.f.dir, "gotest"); got != tune.PlaceLoaded {
		t.Fatalf("the placement the job had is back, the file says %q", got)
	}
	if len(undone.Settled) != 0 {
		t.Fatalf("settled = %+v", undone.Settled)
	}
	if _, ok := undone.Find(p.Id); !ok {
		t.Fatal("the proposal is back once the change is put back")
	}
}

func TestAProposalThatMovedSinceItWasReadIsRefusedAndChangesNothing(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 10, 10, nil)
	p, _ := r.tune(t).Find(tune.IdPlace + "gotest")
	for name, req := range map[string]CiTuneActRequest{
		"other figures":    r.act(p.Id, p.Figures+"x", ""),
		"no figures":       r.act(p.Id, "", ""),
		"another proposal": r.act("place:lint", p.Figures, ""),
		"no proposal":      r.act("", "", ""),
	} {
		if _, err := r.f.c.TuneApply(req); uimsgCode(err) != "resources.tune.stale" {
			t.Fatalf("%s: err = %v", name, err)
		}
	}
	if got := placementOf(t, r.f.dir, "gotest"); got != tune.PlaceLoaded {
		t.Fatalf("nothing was written, the file says %q", got)
	}
	if got := r.written(); len(got) != 0 {
		t.Fatalf("settings written: %v", got)
	}
}

func TestApplyingABudgetNumberWritesTheSettingAndUndoRestoresWhatItReplaced(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 5, -1, &CiRunLoad{Looks: 3, Pressure: resources.PressureWarn, Held: 2})
	p, ok := r.tune(t).Find(tune.IdSlots)
	if !ok || p.After != 1 {
		t.Fatalf("proposal = %+v", p)
	}
	after, err := r.f.c.TuneApply(r.act(p.Id, p.Figures, ""))
	if err != nil {
		t.Fatal(err)
	}
	if got := r.written(); !slices.Equal(got, []string{"slots=1"}) {
		t.Fatalf("written = %v", got)
	}
	if _, still := after.Find(p.Id); still || len(after.Settled) != 1 || after.Settled[0].NoteText.Code != "resources.tune.note.slots" {
		t.Fatalf("after = %+v / %+v", after.Proposals, after.Settled)
	}
	if _, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo)); err != nil {
		t.Fatal(err)
	}
	if got := r.written(); !slices.Equal(got, []string{"slots=1", "slots=2"}) {
		t.Fatalf("the number the developer had is put back: %v", got)
	}
}

func TestUndoOfASettingThatWasAutomaticGoesBackToAutomatic(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.view.Settings.Slots = resources.Setting{Value: 2, Auto: 2}
	r.runs(t, 10, 5, -1, &CiRunLoad{Looks: 3, Pressure: resources.PressureWarn, Held: 2})
	p, _ := r.tune(t).Find(tune.IdSlots)
	if _, err := r.f.c.TuneApply(r.act(p.Id, p.Figures, "")); err != nil {
		t.Fatal(err)
	}
	if _, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo)); err != nil {
		t.Fatal(err)
	}
	if got := r.written(); !slices.Equal(got, []string{"slots=1", "slots=auto"}) {
		t.Fatalf("written = %v", got)
	}
}

func requireUndoMoved(t *testing.T, err error) {
	t.Helper()
	if uimsgCode(err) != "resources.tune.undoMoved" {
		t.Fatalf("Undo of a change that was changed since: err = %v", err)
	}
}

// A refused Undo keeps the row with its Undo for the day an answer is listed, and the row goes after that.
func requireRowLeavesAfterADay(t *testing.T, r *tuneRig, id string) {
	t.Helper()
	if settled := r.tune(t).Settled; len(settled) != 1 || settled[0].Id != id || !settled[0].Undo {
		t.Fatalf("the refused row is still listed: %+v", settled)
	}
	r.clock.Store(tuneNow + tuneDay + tuneMinute)
	if settled := r.tune(t).Settled; len(settled) != 0 {
		t.Fatalf("the row leaves after a day: %+v", settled)
	}
}

func TestUndoOfANumberTheDeveloperChangedSinceIsRefusedAndWritesNothing(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name, id, setting string
		load              *CiRunLoad
		byHand            int64
	}{
		{"slots", tune.IdSlots, ciTuneSlots, &CiRunLoad{Looks: 3, Pressure: resources.PressureWarn, Held: 2}, 3},
		{"cores", tune.IdCores, ciTuneCores, &CiRunLoad{Looks: 3, Pressure: resources.PressureNormal, Loaded: true, PerCore: 1.4}, 6},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			r := makeTuneRig(t)
			r.runs(t, 10, 5, -1, c.load)
			p, ok := r.tune(t).Find(c.id)
			if !ok {
				t.Fatalf("no %s proposal: %+v", c.name, r.tune(t).Proposals)
			}
			if _, err := r.f.c.TuneApply(r.act(p.Id, p.Figures, "")); err != nil {
				t.Fatal(err)
			}
			applied := r.written()
			if len(applied) != 1 {
				t.Fatalf("written = %v", applied)
			}
			r.setByHand(c.setting, &c.byHand)
			_, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo))
			requireUndoMoved(t, err)
			if got := r.written(); !slices.Equal(got, applied) {
				t.Fatalf("a refused Undo writes nothing: %v", got)
			}
			requireRowLeavesAfterADay(t, r, p.Id)
		})
	}
}

func TestUndoOfTheAgentsNumberThatWasLeftAutomaticIsRefusedOnceTheDeveloperSetOneByHand(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.view.Settings.Agents = resources.Setting{Set: true, Value: 12, Auto: 6}
	r.runs(t, 10, 5, -1, &CiRunLoad{Looks: 3, Pressure: resources.PressureWarn, Held: 1})
	p, ok := r.tune(t).Find(tune.IdAgents)
	if !ok {
		t.Fatalf("no agents proposal: %+v", r.tune(t).Proposals)
	}
	if _, err := r.f.c.TuneApply(r.act(p.Id, p.Figures, "")); err != nil {
		t.Fatal(err)
	}
	if got := r.written(); !slices.Equal(got, []string{"agents=auto"}) {
		t.Fatalf("written = %v", got)
	}
	eight := int64(8)
	r.setByHand(ciTuneAgents, &eight)
	_, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo))
	requireUndoMoved(t, err)
	if got := r.written(); !slices.Equal(got, []string{"agents=auto"}) {
		t.Fatalf("a refused Undo writes nothing: %v", got)
	}
	r.setByHand(ciTuneAgents, nil)
	if _, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo)); err != nil {
		t.Fatalf("automatic again is what the change left: %v", err)
	}
	if got := r.written(); !slices.Equal(got, []string{"agents=auto", "agents=12"}) {
		t.Fatalf("the number the developer had is put back: %v", got)
	}
}

func TestUndoOfAPlacementTheDeveloperEditedSinceIsRefusedAndWritesNothing(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 10, 10, nil)
	p, _ := r.tune(t).Find(tune.IdPlace + "gotest")
	if _, err := r.f.c.TuneApply(r.act(p.Id, p.Figures, "")); err != nil {
		t.Fatal(err)
	}
	if _, err := r.f.c.SetPlacement(CiPlacementRequest{Dir: r.f.dir, Job: "gotest", Placement: tune.PlaceLocal}); err != nil {
		t.Fatal(err)
	}
	_, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo))
	requireUndoMoved(t, err)
	if got := placementOf(t, r.f.dir, "gotest"); got != tune.PlaceLocal {
		t.Fatalf("the developer's own placement stands, the file says %q", got)
	}
	requireRowLeavesAfterADay(t, r, p.Id)

	r.clock.Store(tuneNow)
	if _, err := r.f.c.SetPlacement(CiPlacementRequest{Dir: r.f.dir, Job: "gotest", Placement: tune.PlaceRemote}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo)); err != nil {
		t.Fatalf("the placement is what the change wrote again: %v", err)
	}
	if got := placementOf(t, r.f.dir, "gotest"); got != tune.PlaceLoaded {
		t.Fatalf("the placement the job had is back, the file says %q", got)
	}
}

func TestNotNowKeepsAProposalAwayUntilItsFiguresChangeAndUndoBringsItBack(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 10, 10, nil)
	p, _ := r.tune(t).Find(tune.IdPlace + "gotest")
	after, err := r.f.c.TuneSettle(r.act(p.Id, p.Figures, CiTuneDismiss))
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := after.Find(p.Id); ok || len(after.Settled) != 1 || after.Settled[0].State != tune.StateDismissed {
		t.Fatalf("after = %+v / %+v", after.Proposals, after.Settled)
	}
	if got := placementOf(t, r.f.dir, "gotest"); got != tune.PlaceLoaded {
		t.Fatalf("not now writes nothing: %q", got)
	}
	r.runs(t, 10, 30, 10, nil)
	if _, ok := r.tune(t).Find(p.Id); !ok {
		t.Fatal("other figures bring the proposal back")
	}
	r.runs(t, 10, 10, 10, nil)
	if _, ok := r.tune(t).Find(p.Id); ok {
		t.Fatal("the same figures keep it away")
	}
	back, err := r.f.c.TuneSettle(r.act(p.Id, "", CiTuneUndo))
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := back.Find(p.Id); !ok {
		t.Fatal("undo brings the proposal back")
	}
}

func TestAnAnswerThatIsNotOneOfTheThreeIsRefused(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 10, 10, nil)
	p, _ := r.tune(t).Find(tune.IdPlace + "gotest")
	if _, err := r.f.c.TuneSettle(r.act(p.Id, p.Figures, "apply")); err == nil {
		t.Fatal("a settle is never an apply")
	}
	if _, err := r.f.c.TuneSettle(r.act(p.Id, p.Figures, CiTuneDone)); uimsgCode(err) != "resources.tune.notApplied" {
		t.Fatalf("only a setting of the system is done by hand: %v", err)
	}
	if _, err := r.f.c.TuneSettle(r.act("nothing", "", CiTuneUndo)); uimsgCode(err) != "resources.tune.stale" {
		t.Fatalf("an answer that is not kept: %v", err)
	}
}

func scannedLoad() *CiRunLoad {
	return &CiRunLoad{Looks: 3, Pressure: resources.PressureNormal, Scanned: true, Slowed: []string{tune.ScanMalware}}
}

func TestASystemProposalOpensOnlyItsOwnPaneAndIsAnsweredByHand(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 1, -1, scannedLoad())
	p, ok := r.tune(t).Find(tune.IdDevTools)
	if !ok || p.Band != tune.BandSystem {
		t.Fatalf("proposals = %+v", r.tune(t).Proposals)
	}
	if err := r.f.c.TuneOpen(r.act(p.Id, "", "")); err != nil {
		t.Fatal(err)
	}
	if got := r.openedPanes(); len(got) != 1 || !strings.HasPrefix(got[0], "x-apple.systempreferences:") {
		t.Fatalf("opened = %v", got)
	}
	for _, id := range []string{"place:gotest", tune.IdIndexing, "https://example.com", "../x", ""} {
		if err := r.f.c.TuneOpen(r.act(id, "", "")); uimsgCode(err) != "resources.tune.stale" {
			t.Fatalf("%q: err = %v", id, err)
		}
	}
	if got := r.openedPanes(); len(got) != 1 {
		t.Fatalf("a refused pane opened something: %v", got)
	}
	after, err := r.f.c.TuneSettle(r.act(p.Id, p.Figures, CiTuneDone))
	if err != nil {
		t.Fatal(err)
	}
	if _, still := after.Find(p.Id); still || len(after.Settled) != 1 || after.Settled[0].State != tune.StateDone {
		t.Fatalf("after = %+v / %+v", after.Proposals, after.Settled)
	}
	if got := r.written(); len(got) != 0 {
		t.Fatalf("a system setting is never changed from here, yet %v was written", got)
	}
}

func TestTheTuneIsUnavailableWithoutItsSetup(t *testing.T) {
	t.Parallel()
	c := MakeCi(filepath.Join(t.TempDir(), "ci"), nil, withoutGh, nil)
	dir := t.TempDir()
	if _, err := c.Tune(CiTuneRequest{Dir: dir}); uimsgCode(err) != "resources.tune.unavailable" {
		t.Fatalf("err = %v", err)
	}
	if _, err := c.TuneApply(CiTuneActRequest{Dir: dir, Id: "slots"}); uimsgCode(err) != "resources.tune.unavailable" {
		t.Fatalf("err = %v", err)
	}
}

func TestTheNudgeSetsABaselineThenSaysAChangeOnceWithoutAskingGitHub(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	var ghCalls atomic.Int64
	run := r.f.c.run
	r.f.c.run = func(ctx context.Context, dir string, name string, args ...string) ([]byte, error) {
		if name == "gh" {
			ghCalls.Add(1)
		}
		return run(ctx, dir, name, args...)
	}
	nudge := func() CiTuneNudge {
		t.Helper()
		got, err := r.f.c.TuneNudge(CiTuneNudgeRequest{Dir: r.f.dir})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := nudge(); len(got.Changes) != 0 {
		t.Fatalf("the first read says nothing: %+v", got.Changes)
	}
	if ghCalls.Load() != 0 {
		t.Fatalf("the nudge asked GitHub %d times", ghCalls.Load())
	}
	r.f.c.keepVisibility("acme/app", remoteci.VisibilityPrivate, nil)
	if got := nudge(); len(got.Changes) != 0 {
		t.Fatalf("a visibility read for the first time is the baseline, not a change: %+v", got.Changes)
	}
	r.f.c.keepVisibility("acme/app", remoteci.VisibilityPublic, nil)
	got := nudge()
	if len(got.Changes) != 1 || got.Changes[0].Signature != "visibility:public" || got.Changes[0].MessageText.Code != "resources.tune.nudge.public" {
		t.Fatalf("changes = %+v", got.Changes)
	}
	if again := nudge(); len(again.Changes) != 1 {
		t.Fatal("a change nobody answered is still said")
	}
	answered, err := r.f.c.TuneNudgeAck(CiTuneNudgeRequest{Dir: r.f.dir, Signatures: []string{"visibility:public"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(answered.Changes) != 0 || len(nudge().Changes) != 0 {
		t.Fatalf("an answered change is never said again: %+v", answered.Changes)
	}
	if ghCalls.Load() != 0 {
		t.Fatalf("the nudge asked GitHub %d times", ghCalls.Load())
	}
}

func TestTheNudgeSaysAJobThatWaitsInMostRunsOnceUntilItStops(t *testing.T) {
	t.Parallel()
	r := makeTuneRig(t)
	r.runs(t, 10, 9, 14, nil)
	nudge := func() []tune.Change {
		t.Helper()
		got, err := r.f.c.TuneNudge(CiTuneNudgeRequest{Dir: r.f.dir})
		if err != nil {
			t.Fatal(err)
		}
		return got.Changes
	}
	got := nudge()
	if len(got) != 1 || got[0].Signature != "waits:gotest" || got[0].MessageText.Vars["minutes"] != "14" {
		t.Fatalf("changes = %+v", got)
	}
	if _, err := r.f.c.TuneNudgeAck(CiTuneNudgeRequest{Dir: r.f.dir, Signatures: []string{"waits:gotest"}}); err != nil {
		t.Fatal(err)
	}
	if got := nudge(); len(got) != 0 {
		t.Fatalf("answered: %+v", got)
	}
	r.runs(t, 20, 9, 0, nil)
	if got := nudge(); len(got) != 0 {
		t.Fatalf("a job that stopped waiting: %+v", got)
	}
	r.runs(t, 20, 9, 14, nil)
	if got := nudge(); len(got) != 1 {
		t.Fatalf("a wait that came back is a new change: %+v", got)
	}
}

// What a run reads of this computer while it ran, and how long each lane waited for a place, are kept in the run's own record.
func TestARunKeepsWhatItReadOfTheComputerAndHowLongItsLanesWaited(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, tuneNoOverflow, "", "public", "")
	var scans atomic.Int64
	f.c.UseLoad(CiLoader{
		Look: func() CiLook { return CiLook{Pressure: resources.PressureWarn, Loaded: true, PerCore: 1.5, Held: 2} },
		Scan: func() (tune.Look, bool) {
			if scans.Add(1) == 1 {
				return tune.Look{1: {Name: "syspolicyd", CpuMs: 100}, 2: {Name: "go", CpuMs: 50}}, true
			}
			return tune.Look{1: {Name: "syspolicyd", CpuMs: 900}, 2: {Name: "go", CpuMs: 60}}, true
		},
	})
	started := f.start(t)
	rec := waitCi(t, f.c, f.dir, started.Id)
	if rec.Status != CiStateSuccess {
		t.Fatalf("run = %+v", rec)
	}
	load := rec.Load
	if load == nil || load.Looks < 3 || load.Pressure != resources.PressureWarn || !load.Loaded || load.PerCore != 1.5 || load.Held != 2 {
		t.Fatalf("load = %+v", load)
	}
	if !load.Scanned || !slices.Equal(load.Slowed, []string{tune.ScanMalware}) {
		t.Fatalf("scan = %+v", load)
	}
	for _, job := range rec.Jobs {
		if job.WaitedMs == nil || *job.WaitedMs < 0 {
			t.Fatalf("%s: the lane's wait was not recorded: %+v", job.Name, job)
		}
	}
}

func TestARunWithNoLoaderRecordsNoLoad(t *testing.T) {
	t.Parallel()
	f := makePlacementFixture(t, tuneNoOverflow, "", "public", "")
	started := f.start(t)
	if rec := waitCi(t, f.c, f.dir, started.Id); rec.Load != nil {
		t.Fatalf("load = %+v", rec.Load)
	}
}

func TestEveryCommandThatChangesSomethingIsAWindowsOnly(t *testing.T) {
	t.Parallel()
	for _, command := range []string{CiTuneApplyCommand, CiTuneSettleCommand, CiTuneOpenCommand, CiTuneNudgeAckCommand} {
		refusal, ok := windowCommands[command]
		if !ok || !strings.Contains(refusal, "from a MoltenTerm window") {
			t.Fatalf("%s is not a window's: %q", command, refusal)
		}
	}
	for _, command := range []string{CiTuneCommand, CiTuneNudgeCommand} {
		if _, ok := windowCommands[command]; ok {
			t.Fatalf("%s only reads, an agent may ask it", command)
		}
	}
}
