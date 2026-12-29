// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func nudgeInputs(visibility string, runners ...Runner) NudgeInputs {
	return NudgeInputs{Now: nowMs, Visibility: visibility, Runners: runners, RunnersKnown: true}
}

func present(label string) Runner {
	return Runner{Label: label, State: RunnerOnline, Registered: 1}
}

func signatures(r NudgeResult) []string {
	rtn := []string{}
	for _, change := range r.Changes {
		rtn = append(rtn, change.Signature)
	}
	return rtn
}

// settled runs a read and keeps its baseline, as the mission route does.
func settled(state State, in NudgeInputs) (State, NudgeResult) {
	found := Nudges(state, in)
	if found.Init {
		state.Baseline = found.Baseline
	}
	return state, found
}

func TestTheFirstReadSetsTheBaselineAndSaysNothing(t *testing.T) {
	t.Parallel()
	state, found := settled(emptyState(), nudgeInputs(VisibilityPublic, present("vps-atelier")))
	if len(found.Changes) != 0 || !found.Init || !state.Baseline.Set || state.Baseline.Visibility != VisibilityPublic || !state.Baseline.Runners["vps-atelier"] {
		t.Fatalf("state = %+v, found = %+v", state.Baseline, found)
	}
	_, again := settled(state, nudgeInputs(VisibilityPublic, present("vps-atelier")))
	if len(again.Changes) != 0 || again.Init {
		t.Fatalf("nothing changed, yet %+v", again)
	}
}

func TestAVisibilityThatBecamePublicIsSaidOnceUntilAnswered(t *testing.T) {
	t.Parallel()
	state, _ := settled(emptyState(), nudgeInputs(VisibilityPrivate))
	_, found := settled(state, nudgeInputs(VisibilityPublic))
	if got := signatures(found); !slices.Equal(got, []string{"visibility:public"}) || found.Changes[0].Kind != NudgePublic {
		t.Fatalf("changes = %v", got)
	}
	if found.Changes[0].MessageText == nil || found.Changes[0].MessageText.Code != "resources.tune.nudge.public" {
		t.Fatalf("message = %+v", found.Changes[0].MessageText)
	}
	_, still := settled(state, nudgeInputs(VisibilityPublic))
	if len(still.Changes) != 1 {
		t.Fatal("a change not answered is still said")
	}
	answered := Acknowledge(state, signatures(found), nudgeInputs(VisibilityPublic), nowMs)
	if _, again := settled(answered, nudgeInputs(VisibilityPublic)); len(again.Changes) != 0 {
		t.Fatalf("an answered change is never said again: %v", signatures(again))
	}
	back := Nudges(answered, nudgeInputs(VisibilityPrivate))
	if got := signatures(back); !slices.Equal(got, []string{"visibility:private"}) || back.Changes[0].Kind != NudgePrivate {
		t.Fatalf("going private again is a new change: %v", got)
	}
}

func TestPrivateAndInternalAreTheSameSideOfPublic(t *testing.T) {
	t.Parallel()
	state, _ := settled(emptyState(), nudgeInputs(VisibilityPrivate))
	if found := Nudges(state, nudgeInputs(VisibilityInternal)); len(found.Changes) != 0 {
		t.Fatalf("private to internal: %v", signatures(found))
	}
	if found := Nudges(state, nudgeInputs("")); len(found.Changes) != 0 {
		t.Fatalf("a visibility that is not known is no change: %v", signatures(found))
	}
}

func TestAMachineAddedOrGoneIsSaidWithItsLabel(t *testing.T) {
	t.Parallel()
	state, _ := settled(emptyState(), nudgeInputs(VisibilityPublic, present("old")))
	found := Nudges(state, nudgeInputs(VisibilityPublic, present("old"), present("vps-atelier")))
	if got := signatures(found); !slices.Equal(got, []string{"runner+:vps-atelier"}) || found.Changes[0].Warn {
		t.Fatalf("added = %v", got)
	}
	gone := Nudges(state, nudgeInputs(VisibilityPublic, Runner{Label: "old", State: RunnerOffline}))
	if got := signatures(gone); !slices.Equal(got, []string{"runner-:old"}) || !gone.Changes[0].Warn {
		t.Fatalf("gone = %v", got)
	}
	undeclared := Nudges(state, nudgeInputs(VisibilityPublic))
	if got := signatures(undeclared); !slices.Equal(got, []string{"runner-:old"}) {
		t.Fatalf("a machine the project stopped naming is gone: %v", got)
	}
	answered := Acknowledge(state, signatures(gone), nudgeInputs(VisibilityPublic, Runner{Label: "old", State: RunnerOffline}), nowMs)
	if again := Nudges(answered, nudgeInputs(VisibilityPublic, Runner{Label: "old", State: RunnerOffline})); len(again.Changes) != 0 {
		t.Fatalf("answered: %v", signatures(again))
	}
}

func TestMachinesThatCouldNotBeReadAreNotAChange(t *testing.T) {
	t.Parallel()
	state, _ := settled(emptyState(), nudgeInputs(VisibilityPublic, present("vps-atelier")))
	unread := NudgeInputs{Now: nowMs, Visibility: VisibilityPublic}
	if found := Nudges(state, unread); len(found.Changes) != 0 {
		t.Fatalf("no read, no change: %v", signatures(found))
	}
}

func TestAJobThatWaitsInMostRunsIsSaidUntilAnsweredAndAgainOnlyAfterItStopped(t *testing.T) {
	t.Parallel()
	in := nudgeInputs(VisibilityPublic)
	in.Jobs = []Job{localJob("gotest")}
	in.Runs = jobRuns(20, "gotest", 9, 14)
	state, found := settled(emptyState(), in)
	if got := signatures(found); !slices.Equal(got, []string{"waits:gotest"}) {
		t.Fatalf("changes = %v", got)
	}
	vars := found.Changes[0].MessageText.Vars
	if vars["waited"] != "20" || vars["runs"] != "20" || vars["minutes"] != "14" {
		t.Fatalf("figures = %v", vars)
	}
	state = Acknowledge(state, signatures(found), in, nowMs)
	again := Nudges(state, in)
	if len(again.Changes) != 0 || len(again.Forget) != 0 {
		t.Fatalf("answered: %v forget %v", signatures(again), again.Forget)
	}
	calm := in
	calm.Runs = jobRuns(20, "gotest", 9, 0)
	stopped := Nudges(state, calm)
	if !slices.Equal(stopped.Forget, []string{"waits:gotest"}) {
		t.Fatalf("forget = %v", stopped.Forget)
	}
	delete(state.Seen, "waits:gotest")
	if back := Nudges(state, in); len(back.Changes) != 1 {
		t.Fatal("a wait that came back is a new change")
	}
}

func TestAJobThatNeedsThisComputerOrWaitedInFewRunsIsNotNudged(t *testing.T) {
	t.Parallel()
	in := nudgeInputs(VisibilityPublic)
	pinned := localJob("gotest")
	pinned.NeedsComputer = true
	in.Jobs = []Job{pinned}
	in.Runs = jobRuns(20, "gotest", 9, 14)
	if found := Nudges(emptyState(), in); len(found.Changes) != 0 {
		t.Fatalf("a job that always runs here: %v", signatures(found))
	}
	in.Jobs = []Job{localJob("gotest")}
	in.Runs = jobRuns(MinRuns-1, "gotest", 9, 14)
	if found := Nudges(emptyState(), in); len(found.Changes) != 0 {
		t.Fatalf("four runs: %v", signatures(found))
	}
}

func TestTheStateIsKeptInAFileAndABadFileIsAnEmptyOne(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "project", FileName)
	if got := ReadState(path); len(got.Marks) != 0 || got.Version != StateVersion {
		t.Fatalf("a missing file = %+v", got)
	}
	state := emptyState()
	state.Marks["slots"] = Mark{State: StateApplied, Figures: "2|8|0", At: nowMs, Setting: "slots", HadPrevious: true, PreviousValue: 3, Undoable: true}
	state.Seen["waits:gotest"] = nowMs
	state.Baseline = Baseline{Set: true, Visibility: VisibilityPublic, RunnersSet: true, Runners: map[string]bool{"vps-atelier": true}}
	if err := WriteState(path, state); err != nil {
		t.Fatal(err)
	}
	got := ReadState(path)
	if got.Marks["slots"].PreviousValue != 3 || !got.Marks["slots"].Undoable || got.Seen["waits:gotest"] != nowMs || !got.Baseline.Runners["vps-atelier"] {
		t.Fatalf("read back = %+v", got)
	}
	for name, text := range map[string]string{"not json": "{", "another version": `{"version":99,"marks":{"a":{"state":"applied"}}}`} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := ReadState(path); len(got.Marks) != 0 {
			t.Fatalf("%s: %+v", name, got)
		}
	}
}

func TestTheAnswersKeptAreBoundedAndTheOldestGoFirst(t *testing.T) {
	t.Parallel()
	marks := map[string]Mark{}
	for i := 0; i < MaxMarks+20; i++ {
		marks[strings.Repeat("a", 1)+string(rune('A'+i%26))+strings.Repeat("b", i)] = Mark{State: StateDismissed, At: int64(i)}
	}
	kept := boundedMarks(marks)
	if len(kept) != MaxMarks {
		t.Fatalf("kept %d", len(kept))
	}
	for _, mark := range kept {
		if mark.At < 20 {
			t.Fatalf("an old answer was kept: %+v", mark)
		}
	}
}
