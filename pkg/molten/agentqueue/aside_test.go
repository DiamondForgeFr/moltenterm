// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// FR-MC-057 (#3021): a queue file that cannot be read is set aside, and the developer is told once, with how many launches
// were waiting in it and where it went.

func TestAnUnreadableFileIsToldOnceWithTheLaunchesItHeld(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	proj := f.project("alpha")
	f.add(proj, 1)
	f.add(proj, 2)
	f.add(proj, 3)
	data, err := os.ReadFile(f.file)
	if err != nil {
		t.Fatalf("reading the queue's file: %v", err)
	}
	// Cut inside the third launch: the first two can still be read back.
	os.WriteFile(f.file, data[:bytes.LastIndex(data, []byte(`"id"`))+8], 0600)
	f.open()

	// A window reading the queue before the first pass does not swallow the notice.
	f.runner.Snapshot("")
	f.store.List()
	if got := f.asides(); len(got) != 0 {
		t.Fatalf("told before a pass ran: %+v", got)
	}
	f.tick()
	f.tick()
	f.store.List()
	f.runner.Snapshot("")
	f.tick()
	got := f.asides()
	if len(got) != 1 {
		t.Fatalf("one unreadable file must raise one notice, not one per read: %+v", got)
	}
	kept, _ := filepath.Glob(f.file + ".corrupt-*")
	if len(kept) != 1 || got[0].File != kept[0] {
		t.Fatalf("the notice names %q, the file is kept as %v", got[0].File, kept)
	}
	if got[0].Count != 2 || !got[0].Partial {
		t.Fatalf("two launches could be read back, the file was cut short: %+v", got[0])
	}

	// MoltenTerm started again: the file is not there to be set aside, so nothing more is told.
	f.open()
	f.tick()
	f.add(proj, 9)
	f.open()
	f.tick()
	if got := f.asides(); len(got) != 1 {
		t.Fatalf("a later start told the same file again: %+v", got)
	}
}

func TestTheSetAsideFileIsHandedOverOnce(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	os.MkdirAll(filepath.Dir(f.file), 0700)
	os.WriteFile(f.file, []byte(`{"seq": 3, "launches": [ {"id": "q01234`), 0600)
	f.open()
	first, ok := f.store.TakeAside()
	if !ok || first.File == "" {
		t.Fatalf("the file set aside was not handed over: %+v %v", first, ok)
	}
	for i := 0; i < 3; i++ {
		if again, ok := f.store.TakeAside(); ok {
			t.Fatalf("handed over twice: %+v", again)
		}
	}
}

func TestAHealthyFileTellsNothing(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	f.tick()
	f.add(f.project("alpha"), 1)
	f.open()
	f.tick()
	f.tick()
	if got := f.asides(); len(got) != 0 {
		t.Fatalf("a readable queue told a file was set aside: %+v", got)
	}
}

func TestAFileThatCannotBeReadAtAllIsToldToo(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	// A folder where the file should be: reading it fails, and it is set aside all the same.
	if err := os.MkdirAll(f.file, 0700); err != nil {
		t.Fatalf("making the folder: %v", err)
	}
	f.open()
	f.tick()
	f.tick()
	got := f.asides()
	if len(got) != 1 || got[0].Count != 0 || !got[0].Partial {
		t.Fatalf("a file that cannot be read has launches nobody can count: %+v", got)
	}
}

func TestWhatASetAsideFileHeldIsCountedAsFarAsItReads(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		content string
		tell    bool
		count   int
		partial bool
	}{
		{"cut inside a launch", `{"seq": 3, "launches": [{"id":"q1","state":"waiting"},{"id":"q2","state":"held"},{"id":"q3","sta`, true, 2, true},
		{"broken between two launches", `{"launches": [{"id":"q1","state":"waiting"} {"id":"q2","state":"waiting"}]}`, true, 1, true},
		{"read to the end, a field of the wrong type", `{"seq": "x", "launches": [{"id":"q1","state":"waiting"},{"id":"q2","state":"started"},{"id":"q3","state":"held"},{"id":"q4","state":"starting"}]}`, true, 3, false},
		{"a launch whose state is no word", `{"launches": [{"id":"q1","state":5}]}`, true, 1, false},
		{"text after a whole file", `{"launches": [{"id":"q1","state":"waiting"}]} x`, true, 1, false},
		{"not json at all", `not json`, true, 0, true},
		{"not an object", `[1, 2]`, true, 0, true},
		{"launches that are no list", `{"launches": 5}`, true, 0, true},
		{"only launches that started", `{"seq": "x", "launches": [{"id":"q1","state":"started"}]}`, false, 0, false},
		{"no launches", `{"seq": "x", "launches": null}`, false, 0, false},
		{"empty", ``, false, 0, false},
		{"blank", " \n\t ", false, 0, false},
	}
	for _, c := range cases {
		got, tell := asideOf("/queue/queue.json.corrupt-1", []byte(c.content), nil)
		if tell != c.tell {
			t.Errorf("%s: told %v, want %v (%+v)", c.name, tell, c.tell, got)
			continue
		}
		if tell && (got.Count != c.count || got.Partial != c.partial || got.File != "/queue/queue.json.corrupt-1") {
			t.Errorf("%s: %+v, want %d launches, partial %v", c.name, got, c.count, c.partial)
		}
	}
	if got, tell := asideOf("/queue/queue.json.corrupt-1", nil, errors.New("permission denied")); !tell || got.Count != 0 || !got.Partial {
		t.Errorf("a file that could not be read: %+v %v", got, tell)
	}
}
