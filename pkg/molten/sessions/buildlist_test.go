// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package sessions

import (
	"context"
	"maps"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// jobStore is the database as a build sees it: a read gives copies of the jobs, a write changes the stored ones, and
// the writes are counted.
type jobStore struct {
	lock   sync.Mutex
	w      *world
	writes int
}

// makeJobStore holds two sessions shown in tab1 and tab2 whose jobs record their tab, and one no pane shows.
func makeJobStore() *jobStore {
	w := makeWorld()
	w.workspace("ws1", "Work", "#f00", "tab1", "tab2")
	first := localJob("job-first", 1000)
	w.pane(first, "b1", "tab1", waveobj.MetaMapType{})
	first.Meta = waveobj.MetaMapType{molten.SessionTabMetaKey: "tab1"}
	second := localJob("job-second", 1100)
	w.pane(second, "b2", "tab2", waveobj.MetaMapType{})
	second.Meta = waveobj.MetaMapType{molten.SessionTabMetaKey: "tab2"}
	detached := localJob("job-detached", 1200)
	w.s.Jobs = append(w.s.Jobs, detached)
	return &jobStore{w: w}
}

func (st *jobStore) read(ctx context.Context) (*Snapshot, error) {
	st.lock.Lock()
	defer st.lock.Unlock()
	s := *st.w.s
	s.Jobs = nil
	for _, job := range st.w.s.Jobs {
		cp := *job
		cp.Meta = maps.Clone(job.Meta)
		s.Jobs = append(s.Jobs, &cp)
	}
	return &s, nil
}

func (st *jobStore) write(ctx context.Context, jobId string, tabId string) error {
	st.lock.Lock()
	defer st.lock.Unlock()
	st.writes++
	for _, job := range st.w.s.Jobs {
		if job.OID != jobId {
			continue
		}
		if job.Meta == nil {
			job.Meta = waveobj.MetaMapType{}
		}
		job.Meta[molten.SessionTabMetaKey] = tabId
	}
	return nil
}

func (st *jobStore) writeCount() int {
	st.lock.Lock()
	defer st.lock.Unlock()
	return st.writes
}

func (st *jobStore) edit(change func(w *world)) {
	st.lock.Lock()
	defer st.lock.Unlock()
	change(st.w)
}

func (st *jobStore) build() (molten.DurableSessionsData, error) {
	return buildList(st.read, st.write)
}

// A build writes a job only when its pane's tab is not the one the job records: building again over an unchanged
// list writes nothing (#2853).
func TestBuildWritesOnlyTheJobsWhoseTabChanged(t *testing.T) {
	t.Parallel()
	st := makeJobStore()
	st.edit(func(w *world) {
		w.s.Jobs[0].Meta = nil
	})
	build := func() molten.DurableSessionsData {
		data, err := st.build()
		if err != nil {
			t.Fatalf("build: %v", err)
		}
		return data
	}

	if build(); st.writeCount() != 1 {
		t.Fatalf("the first build records the tab of the job that has none: %d writes, want 1", st.writeCount())
	}
	for i := 0; i < 3; i++ {
		build()
	}
	if got := st.writeCount(); got != 1 {
		t.Fatalf("builds over an unchanged list: %d writes in all, want 1", got)
	}

	st.edit(func(w *world) {
		w.s.BlockTab["b1"] = "tab2"
	})
	if build(); st.writeCount() != 2 {
		t.Fatalf("a pane moved to another tab: %d writes in all, want 2", st.writeCount())
	}
	if build(); st.writeCount() != 2 {
		t.Fatalf("builds after the move: %d writes in all, want 2", st.writeCount())
	}

	if data := build(); len(data.Sessions) != 3 {
		t.Fatalf("the list holds the three sessions: %+v", data.Sessions)
	}
}

// What an idle minute costs, in builds and database writes, with the period the model has and with the 5 s one it had
// before the safety tick (#2853). Idle: no event, and every job already records its tab.
func TestIdleMinuteBuildsAndWrites(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		tick       time.Duration
		wantBuilds int
	}{
		{"5 s tick of v1.0.0", 5 * time.Second, 12},
		{"safety tick", 0, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			st := makeJobStore()
			r := runModel(t, tc.tick, st.build)
			period := r.m.tick
			ticks := int(time.Minute / period)
			for i := 1; i <= ticks; i++ {
				r.clock.advance(period)
				r.waitBuilds(i)
			}
			r.stop()
			builds, _ := r.f.counts()
			t.Logf("an idle minute, %s: %d builds, %d database writes", tc.name, builds, st.writeCount())
			if builds != tc.wantBuilds {
				t.Fatalf("%d builds in an idle minute, want %d", builds, tc.wantBuilds)
			}
			if got := st.writeCount(); got != 0 {
				t.Fatalf("%d database writes in an idle minute, want 0", got)
			}
		})
	}
}
