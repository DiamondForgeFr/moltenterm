// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var storeClock = time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)

func openStore(t *testing.T) (*Store, string) {
	t.Helper()
	file := priorityFile(t)
	s := MakeStore(file)
	s.UseClock(func() time.Time { return storeClock })
	return s, file
}

func readFile(t *testing.T, file string) Priorities {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var p Priorities
	if err := json.Unmarshal(data, &p); err != nil {
		t.Fatalf("the file is not JSON: %v\n%s", err, data)
	}
	return p
}

func TestAFreshStoreHasNoPrioritiesAndWritesNothing(t *testing.T) {
	t.Parallel()
	s, file := openStore(t)
	p := s.Get()
	if !p.Empty() || p.Entries == nil || p.Version != FileVersion {
		t.Fatalf("a fresh store holds %+v", p)
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("reading wrote a file: %v", err)
	}
	if _, ok := s.TakeAside(); ok {
		t.Fatal("nothing was set aside")
	}
}

func TestSetWritesTheWholeListAndAnotherStoreReadsItBack(t *testing.T) {
	t.Parallel()
	s, file := openStore(t)
	written, err := s.Set(listOf(project(projA, 30), milestone(projB, "1.2.0", 0)), 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if written.UpdatedAt != storeClock.UnixMilli() || len(written.Entries) != 2 {
		t.Fatalf("written = %+v", written)
	}
	onDisk := readFile(t, file)
	if onDisk.UpdatedAt != written.UpdatedAt || len(onDisk.Entries) != 2 || onDisk.Entries[0].Share != 30 {
		t.Fatalf("on disk = %+v", onDisk)
	}
	if _, err := os.Stat(file + ".tmp"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the temporary file stayed: %v", err)
	}
	if info, err := os.Stat(file); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("the file is private to its owner: %v %v", info, err)
	}
	again := MakeStore(file).Get()
	if len(again.Entries) != 2 || again.Entries[1].Milestone != "1.2.0" || again.UpdatedAt != written.UpdatedAt {
		t.Fatalf("a store opened later reads %+v", again)
	}
}

func TestTwoWritesInOneMillisecondGetDifferentStamps(t *testing.T) {
	t.Parallel()
	s, _ := openStore(t)
	first, err := s.Set(listOf(project(projA, 0)), 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.Set(listOf(project(projB, 0)), first.UpdatedAt, nil)
	if err != nil {
		t.Fatal(err)
	}
	if second.UpdatedAt <= first.UpdatedAt {
		t.Fatalf("stamps %d then %d: the second must be after the first", first.UpdatedAt, second.UpdatedAt)
	}
}

func TestAWindowThatEditedAStaleListIsToldToReadAgain(t *testing.T) {
	t.Parallel()
	s, file := openStore(t)
	first, err := s.Set(listOf(project(projA, 0)), 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	kept, err := s.Set(listOf(project(projB, 0)), 0, nil)
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("error = %v, want the conflict", err)
	}
	if len(kept.Entries) != 1 || kept.Entries[0].Dir != projA || kept.UpdatedAt != first.UpdatedAt {
		t.Fatalf("the answer is the list as it stands: %+v", kept)
	}
	if readFile(t, file).Entries[0].Dir != projA {
		t.Fatal("a refused write changed the file")
	}
}

func TestAnInvalidListIsRefusedAndNothingIsWritten(t *testing.T) {
	t.Parallel()
	s, file := openStore(t)
	_, err := s.Set(listOf(project(projA, 95)), 0, nil)
	var invalid *InvalidError
	if !errors.As(err, &invalid) {
		t.Fatalf("error = %v", err)
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a refused list was written: %v", err)
	}
	_, err = s.Set(listOf(project(projC, 0)), 0, func(dir string) bool { return dir != projC })
	if !errors.As(err, &invalid) || !strings.Contains(err.Error(), "not a project MoltenTerm knows") {
		t.Fatalf("error = %v, want a folder that MoltenTerm does not know", err)
	}
}

func TestOnChangeIsToldAfterEachWriteAndNeverAfterARefusal(t *testing.T) {
	t.Parallel()
	s, _ := openStore(t)
	told := 0
	s.OnChange(func() {
		told++
		if got := s.Get(); len(got.Entries) != 1 {
			t.Errorf("the store reads %+v when it is told", got)
		}
	})
	if _, err := s.Set(listOf(project(projA, 0)), 0, nil); err != nil {
		t.Fatal(err)
	}
	if told != 1 {
		t.Fatalf("told %d times after a write", told)
	}
	if _, err := s.Set(listOf(project(projB, 0)), 0, nil); err == nil {
		t.Fatal("a stale write was accepted")
	}
	if told != 1 {
		t.Fatalf("told %d times: a refusal changed nothing", told)
	}
}

func TestAFileThatCannotBeReadIsSetAsideOnceAndTheOrderIsTheOldOne(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"not JSON":         "this is not json",
		"another version":  `{"version": 9, "entries": []}`,
		"an invalid list":  `{"version": 1, "entries": [{"kind": "project", "dir": "alpha"}]}`,
		"a share too high": `{"version": 1, "entries": [{"kind": "project", "dir": "/work/alpha", "share": 99}]}`,
	}
	for name, content := range cases {
		content := content
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, file := openStore(t)
			if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, []byte(content), 0600); err != nil {
				t.Fatal(err)
			}
			if p := s.Get(); !p.Empty() {
				t.Fatalf("an unreadable file gave %+v", p)
			}
			aside, ok := s.TakeAside()
			if !ok || !strings.HasPrefix(aside.File, file+".corrupt-") {
				t.Fatalf("aside = %+v %v", aside, ok)
			}
			kept, err := os.ReadFile(aside.File)
			if err != nil || string(kept) != content {
				t.Fatalf("the unreadable file is kept as it was: %q %v", kept, err)
			}
			if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("the unreadable file stayed in place: %v", err)
			}
			if _, ok := s.TakeAside(); ok {
				t.Fatal("the store told it twice")
			}
			if _, err := s.Set(listOf(project(projA, 0)), 0, nil); err != nil {
				t.Fatalf("a list is written again after the set-aside: %v", err)
			}
		})
	}
}

func TestAFileFarBiggerThanAListIsNotOurs(t *testing.T) {
	t.Parallel()
	s, file := openStore(t)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(`{"version":1,"entries":[],"pad":"`+strings.Repeat("x", maxFileBytes)+`"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if p := s.Get(); !p.Empty() {
		t.Fatalf("holds %+v", p)
	}
	if _, ok := s.TakeAside(); !ok {
		t.Fatal("a file of that size was read instead of being set aside")
	}
}

func TestTheStoreKeepsAnswersWithTheRest(t *testing.T) {
	t.Parallel()
	s, file := openStore(t)
	next := listOf(project(projA, 0))
	next.Asked = map[string]string{projB: AskedRest}
	if _, err := s.Set(next, 0, nil); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, file); got.Asked[projB] != AskedRest {
		t.Fatalf("the answer was lost: %+v", got)
	}
	if got := MakeStore(file).Get(); !got.KnowsProject(projB) {
		t.Fatalf("a store opened later does not know the answer: %+v", got)
	}
}
