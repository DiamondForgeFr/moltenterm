// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
)

// #2773: what this computer learns of its agents. The arithmetic is pure on fixed samples, every timestamp is given and
// nothing reads the clock. The file and the learner are checked in a temporary folder, with a clock and a writer of the
// test's own.

const (
	// day0 is a day in the middle of 2026, a whole number of days since 1970, so a look at day0 + 3 hours is in day0.
	day0   = int64(20_800)
	start  = day0 * DayMs
	second = int64(1000)
	minute = 60 * second
	hour   = 60 * minute
)

func tallyOf(looks ...Look) *Tally {
	t := MakeTally(Learned{})
	for _, look := range looks {
		t.Note(look)
	}
	return t
}

// treeLooks is n looks, one tree each, MemLookEveryMs apart, the i-th tree taking values[i % len(values)] GiB.
func treeLooks(n int, values ...int64) []Look {
	var looks []Look
	for i := 0; i < n; i++ {
		looks = append(looks, Look{At: start + int64(i)*MemLookEveryMs, Trees: []int64{values[i%len(values)] * GiB}})
	}
	return looks
}

func TestTheMemoryOfAnAgentIsTheMedianOfTheLastLooks(t *testing.T) {
	t.Parallel()
	// 25 looks of 1 to 25 GiB: the last 20 are 6 to 25, whose median is the mean of 15 and 16.
	var values []int64
	for i := int64(1); i <= 25; i++ {
		values = append(values, i)
	}
	tally := tallyOf(treeLooks(25, values...)...)
	shares := tally.Learned().Shares(start + 25*MemLookEveryMs)
	if shares.MemLooks != MemLooksKept || shares.PerAgentMem != 15*GiB+GiB/2 {
		t.Errorf("the median of the last %d looks: %d looks, %.2f GiB", MemLooksKept, shares.MemLooks, float64(shares.PerAgentMem)/float64(GiB))
	}
	if shares.MemSince != start+5*MemLookEveryMs {
		t.Errorf("since the oldest look kept: %d, want %d", shares.MemSince, start+5*MemLookEveryMs)
	}
}

func TestTheMemoryIsToldOnceEnoughLooksWereTaken(t *testing.T) {
	t.Parallel()
	tally := tallyOf(treeLooks(MemLooksNeeded-1, 3)...)
	if shares := tally.Learned().Shares(start + hour); shares.PerAgentMem != 0 || shares.MemLooks != 0 || shares.MemSince != 0 {
		t.Errorf("%d looks say nothing: %+v", MemLooksNeeded-1, shares)
	}
	tally = tallyOf(treeLooks(MemLooksNeeded, 3)...)
	if shares := tally.Learned().Shares(start + hour); shares.PerAgentMem != 3*GiB || shares.MemLooks != MemLooksNeeded {
		t.Errorf("%d looks say it: %+v", MemLooksNeeded, shares)
	}
}

// Looks are spaced: 20 of them cover a stretch of use and not a minute of polling.
func TestLooksAreKeptApart(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	if !tally.Note(Look{At: start, Trees: []int64{GiB}}) {
		t.Error("the first look is kept")
	}
	for _, at := range []int64{start + second, start + minute, start + MemLookEveryMs - 1} {
		if tally.Note(Look{At: at, Trees: []int64{5 * GiB}}) {
			t.Errorf("a look at +%d ms is too soon after the last one", at-start)
		}
	}
	if !tally.Note(Look{At: start + MemLookEveryMs, Trees: []int64{3 * GiB}}) {
		t.Error("a look MemLookEveryMs later is kept")
	}
	if got := tally.Learned().Mem; len(got) != 2 || got[0].Mem != GiB || got[1].Mem != 3*GiB {
		t.Errorf("two looks kept, the early ones dropped: %+v", got)
	}
}

func TestALookIsTheMedianOfTheTreesMeasured(t *testing.T) {
	t.Parallel()
	tally := tallyOf(Look{At: start, Trees: []int64{GiB, 9 * GiB, 2 * GiB, 0, -4}})
	if got := tally.Learned().Mem; len(got) != 1 || got[0].Mem != 2*GiB {
		t.Errorf("the median of 1, 2 and 9 GiB, the empty and negative trees left out: %+v", got)
	}
	tally = tallyOf(Look{At: start}, Look{At: start + hour, Trees: []int64{0}})
	if got := tally.Learned().Mem; len(got) != 0 {
		t.Errorf("a look with no tree measured adds no memory: %+v", got)
	}
}

func TestTheHeavyShareIsTheHeavyTimeOverTheWorkingTime(t *testing.T) {
	t.Parallel()
	// Looks 10 s apart for an hour: three agents work and `held` of them hold a place.
	hourOfWork := func(working int, held int) Shares {
		tally := MakeTally(Learned{})
		for at := int64(0); at <= hour; at += 10 * second {
			tally.Note(Look{At: start + 3*hour + at, Working: working, Held: held})
		}
		return tally.Learned().Shares(start + 5*hour)
	}
	for _, tc := range []struct {
		name          string
		working, held int
		share         float64
		agentsPerSlot int
	}{
		{"a third of the time", 3, 1, 1.0 / 3, 3},
		{"a quarter of the time", 4, 1, 0.25, 4},
		{"half of the time", 2, 1, 0.5, 2},
		{"a tenth of the time, held to the least", 10, 1, MinHeavyShare, 5},
		{"all of the time, held to the most", 2, 2, MaxHeavyShare, 2},
		{"no heavy work at all", 3, 0, MinHeavyShare, 5},
	} {
		got := hourOfWork(tc.working, tc.held)
		if got.AgentsPerSlot != tc.agentsPerSlot || got.HeavyShare < tc.share-1e-9 || got.HeavyShare > tc.share+1e-9 {
			t.Errorf("%s: %+v, want a share of %.3f and %d agents to a place", tc.name, got, tc.share, tc.agentsPerSlot)
		}
		if got.ShareSince != start {
			t.Errorf("%s: since the start of the day: %d, want %d", tc.name, got.ShareSince, start)
		}
	}
}

func TestAPlaceHeldWhileNoAgentWorksIsNotAnAgentsTime(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	for at := int64(0); at <= hour; at += 10 * second {
		tally.Note(Look{At: start + at, Working: 2, Held: 5})
	}
	if got := tally.Learned().Shares(start + hour); got.HeavyShare != MaxHeavyShare {
		t.Errorf("more places than agents is every agent's time, no more: %+v", got)
	}
	tally = MakeTally(Learned{})
	for at := int64(0); at <= hour; at += 10 * second {
		tally.Note(Look{At: start + at, Working: 0, Held: 2})
	}
	if got := tally.Learned().Shares(start + hour); got.AgentsPerSlot != 0 || len(tally.Learned().Days) != 0 {
		t.Errorf("nobody at work, nothing counted: %+v %+v", got, tally.Learned().Days)
	}
}

func TestTheHeavyShareNeedsEnoughWorkToBeTold(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	// 29 minutes of one agent at work, 30 s a look: under ShareMinWorkedMs.
	for at := int64(0); at <= 29*minute; at += LookGapMs {
		tally.Note(Look{At: start + at, Working: 1, Held: 1})
	}
	if got := tally.Learned().Shares(start + hour); got.AgentsPerSlot != 0 || got.HeavyShare != 0 || got.ShareSince != 0 {
		t.Errorf("under half an hour of work says nothing: %+v", got)
	}
	tally.Note(Look{At: start + 29*minute + LookGapMs*2, Working: 1, Held: 1})
	for at := 29*minute + LookGapMs*2; at <= 32*minute; at += LookGapMs {
		tally.Note(Look{At: start + at, Working: 1, Held: 1})
	}
	if got := tally.Learned().Shares(start + hour); got.AgentsPerSlot != 2 {
		t.Errorf("half an hour of work says it (all of it heavy, so two agents to a place): %+v", got)
	}
}

// What happened between two looks that are far apart is not known: a look stands for LookGapMs at most.
func TestALookStandsForALimitedTime(t *testing.T) {
	t.Parallel()
	tally := tallyOf(Look{At: start, Working: 2, Held: 1}, Look{At: start + 5*hour, Working: 0})
	days := tally.Learned().Days
	if len(days) != 1 || days[0].Worked != 2*LookGapMs || days[0].Held != LookGapMs {
		t.Errorf("two agents for the 30 s a look stands for: %+v", days)
	}
}

func TestLooksOutOfOrderCountNothing(t *testing.T) {
	t.Parallel()
	tally := tallyOf(Look{At: start + hour, Working: 2, Held: 1}, Look{At: start + hour, Working: 2, Held: 1}, Look{At: start, Working: 2, Held: 1})
	if days := tally.Learned().Days; len(days) != 0 {
		t.Errorf("no time passed forwards: %+v", days)
	}
	tally = tallyOf(Look{At: start, Working: -4, Held: -1}, Look{At: start + 10*second, Working: -4, Held: -1})
	if days := tally.Learned().Days; len(days) != 0 {
		t.Errorf("a negative count is none: %+v", days)
	}
}

func TestOnlyTheLastSevenDaysOfUseCount(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	// Ten days of use, one hour each: the first three days have no heavy work, the last seven a half hour of it.
	for day := int64(0); day < 10; day++ {
		held := 0
		if day >= 3 {
			held = 1
		}
		for at := int64(0); at <= hour; at += 10 * second {
			tally.Note(Look{At: (day0+day)*DayMs + at, Working: 1, Held: held})
		}
	}
	days := tally.Learned().Days
	if len(days) != ShareDaysKept || days[0].Day != day0+3 || days[len(days)-1].Day != day0+9 {
		t.Fatalf("the last %d days of use are kept: %+v", ShareDaysKept, days)
	}
	shares := tally.Learned().Shares((day0+9)*DayMs + 2*hour)
	if shares.HeavyShare != MaxHeavyShare || shares.ShareSince != (day0+3)*DayMs {
		t.Errorf("only the days kept count: %+v", shares)
	}
}

// A computer left alone for a month has learned nothing that still holds.
func TestWhatWasLearnedLongAgoIsNotUsed(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	for at := int64(0); at <= hour; at += 10 * second {
		tally.Note(Look{At: start + at, Working: 2, Held: 1})
	}
	learned := tally.Learned()
	if got := learned.Shares(start + hour + (ShareMaxAgeDays-1)*DayMs); got.AgentsPerSlot != 2 {
		t.Errorf("used a month less a day ago still counts: %+v", got)
	}
	if got := learned.Shares(start + hour + (ShareMaxAgeDays+1)*DayMs); got.AgentsPerSlot != 0 || got.ShareSince != 0 {
		t.Errorf("used more than a month ago does not: %+v", got)
	}
}

func TestTheWidthThatHelpsIsToldFromTheRunTimes(t *testing.T) {
	t.Parallel()
	runs := func(kind string, threads int, ms int64, n int) []HeavyDone {
		var done []HeavyDone
		for i := 0; i < n; i++ {
			done = append(done, HeavyDone{Kind: kind, Threads: threads, Ms: ms + int64(i)*second})
		}
		return done
	}
	note := func(groups ...[]HeavyDone) []WidthNote {
		tally := MakeTally(Learned{})
		for _, group := range groups {
			for _, done := range group {
				tally.NoteRun(done)
			}
		}
		return tally.Learned().Shares(start).Width
	}

	// Twice as wide and no faster: a wider place would not help.
	got := note(runs("gotest", 3, 240*second, 4), runs("gotest", 6, 238*second, 4))
	if len(got) != 1 || got[0].Kind != "gotest" || got[0].Narrow != 3 || got[0].Wide != 6 || got[0].Helps || got[0].NarrowMs != 241*second+500 || got[0].WideMs != 239*second+500 {
		t.Errorf("no faster at twice the width: %+v", got)
	}
	// Twice as wide and clearly faster: it helps.
	got = note(runs("vitest", 2, 120*second, 3), runs("vitest", 4, 70*second, 3))
	if len(got) != 1 || !got[0].Helps || got[0].NarrowMs != 121*second || got[0].WideMs != 71*second {
		t.Errorf("clearly faster at twice the width: %+v", got)
	}
	// Ten percent faster is the border: under 90% of the time helps, 90% itself does not.
	got = note(runs("build", 3, 100*second, 3), runs("build", 6, 90*second, 3))
	if len(got) != 1 || got[0].Helps {
		t.Errorf("a tenth faster is not enough: %+v", got)
	}
	// The narrowest and the widest are compared, whatever is between.
	got = note(runs("gotest", 3, 100*second, 3), runs("gotest", 4, 100*second, 3), runs("gotest", 8, 50*second, 3))
	if len(got) != 1 || got[0].Narrow != 3 || got[0].Wide != 8 || !got[0].Helps {
		t.Errorf("the narrowest and the widest: %+v", got)
	}
	// Each kind is its own, in the order of their names.
	got = note(runs("vitest", 2, 90*second, 3), runs("vitest", 4, 90*second, 3), runs("build", 3, 60*second, 3), runs("build", 6, 30*second, 3))
	if len(got) != 2 || got[0].Kind != "build" || got[1].Kind != "vitest" || !got[0].Helps || got[1].Helps {
		t.Errorf("one note a kind: %+v", got)
	}

	// Not enough to say: one width only, or too few runs at one of two.
	if got = note(runs("gotest", 3, 240*second, 9)); len(got) != 0 {
		t.Errorf("one width compares to nothing: %+v", got)
	}
	if got = note(runs("gotest", 3, 240*second, WidthMinRuns), runs("gotest", 6, 100*second, WidthMinRuns-1)); len(got) != 0 {
		t.Errorf("%d runs at a width say nothing: %+v", WidthMinRuns-1, got)
	}
}

func TestARunThatSaysNothingOfAWidthIsNotCounted(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	for _, done := range []HeavyDone{
		{Kind: "", Threads: 3, Ms: 60 * second},
		{Kind: "gotest", Threads: 0, Ms: 60 * second},
		{Kind: "gotest", Threads: -2, Ms: 60 * second},
		{Kind: "gotest", Threads: 3, Ms: MinRunMs - 1},
		{Kind: "gotest", Threads: 3, Ms: -5},
	} {
		if tally.NoteRun(done) {
			t.Errorf("%+v is not a run to learn from", done)
		}
	}
	if runs := tally.Learned().Runs; len(runs) != 0 {
		t.Errorf("nothing counted: %+v", runs)
	}
	if !tally.NoteRun(HeavyDone{Kind: "gotest", Threads: 3, Ms: MinRunMs}) {
		t.Error("a run of at least MinRunMs counts")
	}
}

func TestOnlyTheLastRunsOfAWidthAreKept(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	for i := int64(1); i <= 15; i++ {
		tally.NoteRun(HeavyDone{Kind: "gotest", Threads: 3, Ms: i * 10 * second})
	}
	runs := tally.Learned().Runs
	if len(runs) != 1 || len(runs[0].Ms) != RunsKept || runs[0].Ms[0] != 70*second || runs[0].Ms[RunsKept-1] != 150*second {
		t.Errorf("the last %d runs: %+v", RunsKept, runs)
	}
}

// The knowledge stays a few kilobytes however long MoltenTerm has run: every list has its bound.
func TestWhatIsLearnedStaysBounded(t *testing.T) {
	t.Parallel()
	tally := MakeTally(Learned{})
	for i := int64(0); i < 20_000; i++ {
		tally.Note(Look{
			At: start + i*7*second, Working: int(i%5) + 1, Held: int(i % 3),
			Trees: []int64{(i%9 + 1) * GiB, (i%4 + 1) * GiB},
		})
	}
	for i := int64(0); i < 3_000; i++ {
		tally.NoteRun(HeavyDone{Kind: "kind-" + strings.Repeat("x", int(i%70)) + string(rune('a'+i%26)), Threads: int(i%40) + 1, Ms: (i%90 + 3) * second})
	}
	learned := tally.Learned()
	if len(learned.Mem) > MemLooksKept || len(learned.Days) > ShareDaysKept || len(learned.Runs) > RunGroupsKept {
		t.Errorf("the lists are bounded: %d looks, %d days, %d run groups", len(learned.Mem), len(learned.Days), len(learned.Runs))
	}
	for _, group := range learned.Runs {
		if len(group.Ms) > RunsKept || len(group.Kind) > MaxKindLength {
			t.Errorf("a run group is bounded: %+v", group)
		}
	}
	raw, err := json.Marshal(learned)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) > 16<<10 {
		t.Errorf("the file is %d bytes after a long life", len(raw))
	}
}

// A file that someone edited is bounded and cleaned when it is read.
func TestAFileOutOfItsBoundsIsBoundedWhenRead(t *testing.T) {
	t.Parallel()
	var mem []MemLook
	for i := int64(1); i <= 100; i++ {
		mem = append(mem, MemLook{At: i, Mem: i * MiB})
	}
	mem = append(mem, MemLook{At: 5, Mem: -1}, MemLook{At: -9, Mem: GiB})
	var days []DayWork
	for i := int64(0); i < 30; i++ {
		days = append(days, DayWork{Day: i, Worked: 10, Held: 5})
	}
	days = append(days, DayWork{Day: 29, Worked: 10, Held: 5}, DayWork{Day: -1, Worked: 1}, DayWork{Day: 3, Worked: -1})
	runs := []RunTimes{{Kind: "", Threads: 3, Ms: []int64{5000}}, {Kind: "gotest", Threads: 0, Ms: []int64{5000}}, {Kind: "gotest", Threads: 3, Ms: []int64{1, 5000, 6000}}, {Kind: "empty", Threads: 3}}
	bounded := Learned{Version: 99, Since: -4, Mem: mem, Days: days, Runs: runs}.bounded()
	if bounded.Version != LearnedVersion || bounded.Since != 0 {
		t.Errorf("the version is ours and a negative start is none: %+v", bounded)
	}
	if len(bounded.Mem) != MemLooksKept || bounded.Mem[len(bounded.Mem)-1].At != 100 {
		t.Errorf("the last %d looks: %+v", MemLooksKept, bounded.Mem)
	}
	if len(bounded.Days) != ShareDaysKept || bounded.Days[len(bounded.Days)-1].Day != 29 || bounded.Days[len(bounded.Days)-1].Worked != 20 {
		t.Errorf("the last days, the same day added up and the senseless ones left out: %+v", bounded.Days)
	}
	if len(bounded.Runs) != 1 || bounded.Runs[0].Kind != "gotest" || len(bounded.Runs[0].Ms) != 2 {
		t.Errorf("a run group with no kind, no width or no valid run is dropped: %+v", bounded.Runs)
	}
}

func readyFile(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "molten", LearnedFileName)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAnUnreadableFileIsReadAsEmpty(t *testing.T) {
	t.Parallel()
	empty := Learned{Version: LearnedVersion}
	dir := t.TempDir()
	if got := ReadLearned(filepath.Join(dir, "missing", LearnedFileName)); got.Version != empty.Version || len(got.Mem)+len(got.Days)+len(got.Runs) != 0 {
		t.Errorf("a missing file: %+v", got)
	}
	if got := ReadLearned(""); got.Version != empty.Version || got.Since != 0 {
		t.Errorf("no path: %+v", got)
	}
	if got := ReadLearned(dir); len(got.Mem) != 0 {
		t.Errorf("a folder where the file should be: %+v", got)
	}
	for name, content := range map[string]string{
		"not json":            "mem: [",
		"another version":     `{"version": 7, "mem": [{"at": 1, "mem": 1073741824}]}`,
		"no version":          `{"mem": [{"at": 1, "mem": 1073741824}]}`,
		"a list that is none": `{"version": 1, "mem": {"at": 1}}`,
		"empty":               ``,
		"too big":             `{"version": 1, "since": 1, "pad": "` + strings.Repeat("x", MaxLearnedBytes) + `"}`,
	} {
		path := readyFile(t, content)
		if got := ReadLearned(path); len(got.Mem)+len(got.Days)+len(got.Runs) != 0 || got.Version != LearnedVersion || got.Since != 0 {
			t.Errorf("%s: read as empty, got %+v", name, got)
		}
	}
}

func TestTheFileIsWrittenWholeAndReadBack(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "data", "molten", LearnedFileName)
	tally := tallyOf(treeLooks(5, 2, 4)...)
	for i := int64(0); i < 6; i++ {
		tally.NoteRun(HeavyDone{Kind: "gotest", Threads: 3, Ms: (i + 3) * second})
	}
	want := tally.Learned()
	if err := WriteLearned(path, want); err != nil {
		t.Fatal(err)
	}
	if got := ReadLearned(path); !equalLearned(got, want) {
		t.Errorf("read back:\n got %+v\nwant %+v", got, want)
	}
	// A second write replaces the first whole, and leaves no temporary file behind.
	tally.Note(Look{At: start + 10*hour, Trees: []int64{7 * GiB}})
	next := tally.Learned()
	if err := WriteLearned(path, next); err != nil {
		t.Fatal(err)
	}
	if got := ReadLearned(path); !equalLearned(got, next) {
		t.Errorf("the second write replaces the first:\n got %+v\nwant %+v", got, next)
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != LearnedFileName {
		t.Errorf("only the file is left: %v", entries)
	}
	if _, err := os.Stat(path + fileutil.TempFileSuffix); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the temporary file is gone: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("the file is the developer's alone: %v %v", info, err)
	}
}

// A write that cannot be made leaves the file that was there as it was.
func TestAWriteThatFailsKeepsTheOldFile(t *testing.T) {
	t.Parallel()
	path := readyFile(t, "")
	old := Learned{Version: LearnedVersion, Mem: []MemLook{{At: 1, Mem: GiB}}}
	if err := WriteLearned(path, old); err != nil {
		t.Fatal(err)
	}
	// The temporary file's name is a folder: the write cannot even start.
	if err := os.Mkdir(path+fileutil.TempFileSuffix, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := WriteLearned(path, Learned{Version: LearnedVersion, Mem: []MemLook{{At: 2, Mem: 2 * GiB}}}); err == nil {
		t.Fatal("the write was refused")
	}
	if got := ReadLearned(path); !equalLearned(got, old.bounded()) {
		t.Errorf("the old file stands: %+v", got)
	}
}

func equalLearned(a Learned, b Learned) bool {
	left, err1 := json.Marshal(a.bounded())
	right, err2 := json.Marshal(b.bounded())
	return err1 == nil && err2 == nil && string(left) == string(right)
}

// ── the learner ──────────────────────────────────────────────────────────────────────────────────────────────────────────

// learnerClock is a clock the test moves and a writer that keeps what it was asked to write.
type learnerClock struct {
	lock   sync.Mutex
	at     time.Time
	writes []Learned
	paths  []string
	err    error
}

func (c *learnerClock) now() time.Time {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.at
}

func (c *learnerClock) advance(d time.Duration) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.at = c.at.Add(d)
}

func (c *learnerClock) write(path string, l Learned) error {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.err != nil {
		return c.err
	}
	c.paths = append(c.paths, path)
	c.writes = append(c.writes, l)
	return nil
}

func (c *learnerClock) count() int {
	c.lock.Lock()
	defer c.lock.Unlock()
	return len(c.writes)
}

func learnerOf(path string) (*Learner, *learnerClock) {
	c := &learnerClock{at: time.UnixMilli(start)}
	l := MakeLearner(func() string { return path }, c.now)
	l.write = c.write
	return l, c
}

func TestTheLearnerKeepsWhatItLearnedNoMoreOftenThanAMinute(t *testing.T) {
	t.Parallel()
	l, c := learnerOf(filepath.Join(t.TempDir(), LearnedFileName))
	l.Note(Look{At: start, Working: 1, Trees: []int64{GiB}})
	if c.count() != 1 {
		t.Fatalf("the first change is kept at once: %d writes", c.count())
	}
	for i := int64(1); i <= 5; i++ {
		c.advance(10 * time.Second)
		l.Note(Look{At: start + i*10*second, Working: 1, Trees: []int64{GiB}})
	}
	if c.count() != 1 {
		t.Errorf("a minute is not up: %d writes", c.count())
	}
	c.advance(LearnerSaveEvery)
	l.Note(Look{At: start + 6*minute, Working: 1, Trees: []int64{2 * GiB}})
	if c.count() != 2 || len(c.writes[1].Mem) != 2 {
		t.Errorf("a minute later what changed is kept, all of it: %d writes, %+v", c.count(), c.writes)
	}
	// Nothing changed since: nothing is written.
	c.advance(10 * LearnerSaveEvery)
	l.Note(Look{At: start + 6*minute})
	l.Flush()
	if c.count() != 2 {
		t.Errorf("nothing changed, nothing written: %d writes", c.count())
	}
}

func TestFlushKeepsWhatWaitsNow(t *testing.T) {
	t.Parallel()
	l, c := learnerOf(filepath.Join(t.TempDir(), LearnedFileName))
	l.Note(Look{At: start, Working: 2, Held: 1})
	l.Note(Look{At: start + 10*second, Working: 2, Held: 1})
	l.Note(Look{At: start + 20*second, Working: 2, Held: 1})
	if c.count() != 1 {
		t.Fatalf("the first change was kept, the next one waits for its minute: %d writes", c.count())
	}
	l.Flush()
	l.Flush()
	if c.count() != 2 || c.writes[1].Days[0].Worked != 2*20*second {
		t.Errorf("one flush writes what waited, the second nothing: %d writes %+v", c.count(), c.writes)
	}
}

func TestTheLearnerReadsTheFileOnceAndLearnsOnTopOfIt(t *testing.T) {
	t.Parallel()
	existing := tallyOf(treeLooks(MemLooksNeeded, 6)...).Learned()
	path := filepath.Join(t.TempDir(), "molten", LearnedFileName)
	if err := WriteLearned(path, existing); err != nil {
		t.Fatal(err)
	}
	l, _ := learnerOf(path)
	if got := l.Shares(start + hour); got.PerAgentMem != 6*GiB || got.MemLooks != MemLooksNeeded {
		t.Errorf("what an earlier run learned is there from the start: %+v", got)
	}
	l.Note(Look{At: start + hour, Trees: []int64{12 * GiB}})
	if got := l.Shares(start + 2*hour); got.MemLooks != MemLooksNeeded+1 || got.PerAgentMem != 6*GiB {
		t.Errorf("a look on top of it: %+v", got)
	}
}

func TestALearnerWithNoPathKeepsItInMemoryOnly(t *testing.T) {
	t.Parallel()
	l, c := learnerOf("")
	for _, look := range treeLooks(4, 5) {
		l.Note(look)
	}
	l.NoteRun(HeavyDone{Kind: "gotest", Threads: 3, Ms: 30 * second})
	l.Flush()
	if c.count() != 0 {
		t.Errorf("nowhere to write: %d writes", c.count())
	}
	if got := l.Shares(start + hour); got.PerAgentMem != 5*GiB {
		t.Errorf("it learns all the same: %+v", got)
	}
}

func TestTheLearnerFollowsThePathWhenItChanges(t *testing.T) {
	t.Parallel()
	first := filepath.Join(t.TempDir(), LearnedFileName)
	second := filepath.Join(t.TempDir(), LearnedFileName)
	if err := WriteLearned(second, tallyOf(treeLooks(MemLooksNeeded, 9)...).Learned()); err != nil {
		t.Fatal(err)
	}
	path := first
	c := &learnerClock{at: time.UnixMilli(start)}
	l := MakeLearner(func() string { return path }, c.now)
	l.write = c.write
	if got := l.Shares(start); got.PerAgentMem != 0 {
		t.Errorf("an empty folder, nothing learned: %+v", got)
	}
	path = second
	if got := l.Shares(start); got.PerAgentMem != 9*GiB {
		t.Errorf("the data folder is another one: its file is read: %+v", got)
	}
}

func TestAFailedWriteIsTriedAgainAMinuteLater(t *testing.T) {
	t.Parallel()
	l, c := learnerOf(filepath.Join(t.TempDir(), LearnedFileName))
	c.err = errors.New("the disk is full")
	l.Note(Look{At: start, Trees: []int64{GiB}})
	c.advance(10 * time.Second)
	l.Note(Look{At: start + 10*second, Working: 1})
	if c.count() != 0 {
		t.Fatalf("nothing could be written: %d", c.count())
	}
	c.advance(LearnerSaveEvery)
	c.lock.Lock()
	c.err = nil
	c.lock.Unlock()
	l.Note(Look{At: start + 70*second, Working: 1})
	if c.count() != 1 || len(c.writes[0].Mem) != 1 {
		t.Errorf("what waited is kept once the disk can be written: %d writes %+v", c.count(), c.writes)
	}
}

func TestTheLearnerIsSafeForSeveralGoroutines(t *testing.T) {
	t.Parallel()
	l, c := learnerOf(filepath.Join(t.TempDir(), LearnedFileName))
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := int64(0); i < 200; i++ {
				l.Note(Look{At: start + i*second, Working: 2, Held: 1, Trees: []int64{GiB}})
				l.NoteRun(HeavyDone{Kind: "gotest", Threads: 3, Ms: 10 * second})
				l.Shares(start + i*second)
			}
		}()
	}
	wg.Wait()
	l.Flush()
	if c.count() == 0 {
		t.Error("something was kept")
	}
}
