// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"strings"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #2773: a heavy command is warned when the volume of its folder is short of space, and a run that keeps its own width says
// so to the places, so that its run time is not taken for the width a place gives.

func freeDisk(free int64, ok bool) func() (int64, bool) {
	return func() (int64, bool) { return free, ok }
}

func TestACommandIsWarnedWhenItsVolumeIsShortOfSpaceAndStillRuns(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	l.deps.freeDisk = freeDisk(3*resources.GiB, true)
	out := l.start(slotRunOptions{Argv: []string{"go", "test", "./..."}})
	l.log.until(t, "start")
	l.procs.exit <- 0
	if code := slotSettled(t, out); code != 0 {
		t.Errorf("a warning stops nothing: %d", code)
	}
	notes := l.notes.String()
	if !strings.HasPrefix(notes, "molten: warning: only 3.0 GiB free on the volume this folder is on") || strings.Count(notes, "\n") != 1 {
		t.Errorf("one warning line, before the command: %q", notes)
	}
	for _, name := range []string{"macos", "darwin", "linux", "windows", "finder"} {
		if strings.Contains(strings.ToLower(notes), name) {
			t.Errorf("the warning names a system: %q", notes)
		}
	}
}

func TestACommandWithRoomOrAnUnreadableVolumeIsNotWarned(t *testing.T) {
	t.Parallel()
	for name, check := range map[string]func() (int64, bool){
		"exactly the least":      freeDisk(resources.LowDiskFree, true),
		"plenty":                 freeDisk(400*resources.GiB, true),
		"a volume nobody can read": freeDisk(0, false),
		"no check":               nil,
	} {
		l := makeSlotLab(granted("s1-a"))
		l.deps.freeDisk = check
		out := l.start(slotRunOptions{Argv: []string{"go", "test"}})
		l.log.until(t, "start")
		l.procs.exit <- 0
		slotSettled(t, out)
		if l.notes.Len() != 0 {
			t.Errorf("%s: nothing is said: %q", name, l.notes.String())
		}
	}
}

func TestAScriptsSlotIsWarnedToo(t *testing.T) {
	t.Parallel()
	l := makeSlotLab(granted("s1-a"))
	l.deps.freeDisk = freeDisk(resources.GiB/2, true)
	if code := acquireSlot(l.deps, slotRunOptions{}); code != 0 || l.stdout.String() != "s1-a\n" {
		t.Errorf("the slot is held all the same: %d %q", code, l.stdout.String())
	}
	if !strings.Contains(l.notes.String(), "warning: only 0.5 GiB free") {
		t.Errorf("the script is warned: %q", l.notes.String())
	}
}

func TestAWideRunSaysSoToThePlaces(t *testing.T) {
	t.Parallel()
	wide := makeSlotLab(granted("s1-a"))
	out := wide.start(slotRunOptions{Argv: []string{"npx", "vitest", "run"}, Wide: true})
	wide.log.until(t, "start")
	wide.procs.exit <- 0
	slotSettled(t, out)
	if reqs := wide.client.requests(); len(reqs) != 1 || !reqs[0].Wide {
		t.Errorf("--wide is in the request: %+v", reqs)
	}

	narrow := makeSlotLab(granted("s1-a"))
	out = narrow.start(slotRunOptions{Argv: []string{"npx", "vitest", "run"}})
	narrow.log.until(t, "start")
	narrow.procs.exit <- 0
	slotSettled(t, out)
	if reqs := narrow.client.requests(); len(reqs) != 1 || reqs[0].Wide {
		t.Errorf("a run at the place's width is not wide: %+v", reqs)
	}
}
