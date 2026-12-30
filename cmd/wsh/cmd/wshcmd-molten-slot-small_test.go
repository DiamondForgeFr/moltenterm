// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #3178: `molten slot run` asks for a small place for a run on one or two test files, whoever typed it.

func smallSlotLab(t *testing.T, answers ...resources.SlotStatus) *slotLab {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.test.ts"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	l := makeSlotLab(answers...)
	l.deps.getwd = func() (string, error) { return dir, nil }
	return l
}

func smallGranted(id string) resources.SlotStatus {
	return resources.SlotStatus{Id: id, State: resources.SlotGranted, Small: true, Threads: 2, InUse: 1, Ceiling: 2, Max: 2, Open: true, Stamp: "granted:0"}
}

func TestSlotRunAsksForASmallPlaceForOneTestFile(t *testing.T) {
	t.Parallel()
	one := []string{"npx", "vitest", "run", "a.test.ts"}
	for _, tc := range []struct {
		name string
		opts slotRunOptions
		want bool
	}{
		{"typed by hand", slotRunOptions{Argv: one}, true},
		{"by the hook", slotRunOptions{Argv: one, Kind: "tests", Subagent: "a4e9"}, true},
		{"a line the shell expands", slotRunOptions{Argv: one, Kind: "tests", Queue: true}, false},
		{"at its own width", slotRunOptions{Argv: one, Wide: true}, false},
		{"called a browser test", slotRunOptions{Argv: one, Kind: "e2e"}, false},
		{"a full suite", slotRunOptions{Argv: []string{"npx", "vitest", "run"}, Kind: "tests"}, false},
		{"a file that is not there", slotRunOptions{Argv: []string{"npx", "vitest", "run", "b.test.ts"}}, false},
	} {
		l := smallSlotLab(t, resources.SlotStatus{State: resources.SlotBusy, Stamp: "busy:0"})
		if code := runSlot(l.deps, tc.opts); code != resources.ExitNoSlot {
			t.Errorf("%s: exit %d", tc.name, code)
		}
		if reqs := l.client.requests(); len(reqs) != 1 || reqs[0].Small != tc.want {
			t.Errorf("%s: small %v, want %v", tc.name, reqs, tc.want)
		}
	}
}

func TestASmallRunIsNarrowLoweredAndExitsWithItsOwnCode(t *testing.T) {
	t.Parallel()
	// An older MoltenTerm grants an ordinary place: the run is as narrow there.
	for name, answer := range map[string]resources.SlotStatus{"a small place": smallGranted("s1-a"), "an ordinary place": granted("s1-a")} {
		l := smallSlotLab(t, answer)
		out := l.start(slotRunOptions{Argv: []string{"npx", "vitest", "run", "a.test.ts"}})
		l.log.until(t, "start")
		if env := l.procs.env(); env["GOMAXPROCS"] != "2" || env["VITEST_MAX_WORKERS"] != "2" || env["MOLTEN_SLOT"] != "s1-a" {
			t.Errorf("%s: %v", name, env)
		}
		select {
		case l.renew <- time.Time{}:
		case <-time.After(slotTestDeadline):
			t.Fatal("nobody renews the place")
		}
		l.log.until(t, "renew")
		l.procs.exit <- 7
		if code := slotSettled(t, out); code != 7 {
			t.Errorf("%s: exit %d", name, code)
		}
		if got, want := l.log.events(), []string{"acquire", "lower", "start", "renew", "end", "release s1-a"}; !slices.Equal(got, want) {
			t.Errorf("%s: %v", name, got)
		}
		if l.client.renews[0].Small != answer.Small {
			t.Errorf("%s: a renewal asks for the place it holds: %+v", name, l.client.renews[0])
		}
	}
}

func TestASmallRunThatWaitsSaysWhatFor(t *testing.T) {
	t.Parallel()
	wait := resources.SlotStatus{Id: "s3-a", State: resources.SlotWaiting, Small: true, Position: 1, Stamp: "waiting:1", InUse: 2, Ceiling: 2, Max: 2, Open: true}
	l := smallSlotLab(t, wait, smallGranted("s3-a"))
	out := l.start(slotRunOptions{Argv: []string{"npx", "vitest", "run", "a.test.ts"}})
	l.log.until(t, "start")
	l.procs.exit <- 0
	slotSettled(t, out)
	notes := l.notes.String()
	if !strings.Contains(notes, "2 of 2 small runs at once, you are next") || !strings.Contains(notes, "small run let in beside the queue") {
		t.Errorf("%q", notes)
	}
	if reqs := l.client.requests(); len(reqs) != 2 || !reqs[1].Small || reqs[1].Id != "s3-a" {
		t.Errorf("%+v", reqs)
	}
}
