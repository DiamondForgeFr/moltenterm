// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// A build takes one heavy-work place for its verify and its build (#2768, FR-SHELL-161): the gold and release builds are
// the heaviest thing the developer starts. The place is taken when the build first needs the computer (the local CI of its
// verify, else its prepare command), not while it waits for GitHub's CI, and given back when the run ends. The local CI
// the build starts for its verify runs inside that place, so that it never waits behind its own build. A build the
// developer started from a window goes ahead of the agents' in the queue, and runs anyway when the developer chose it.

// UseSlots makes a build take a heavy-work place. Without it a build runs at once, as it did before the slots.
func (r *Runs) UseSlots(places resources.Places) {
	r.slots = places
}

// buildPlace is the place of one build, taken when the build first needs it.
type buildPlace struct {
	runs   *Runs
	ask    slotAsk
	holder resources.Holder
	ctx    context.Context
	cancel context.CancelFunc

	lock   sync.Mutex
	held   *resources.Held
	closed bool
}

// openPlace makes the place a build will take: no place is held until the build needs one. dir is the project the build
// belongs to, for the priorities.
func (r *Runs) openPlace(runId string, dir string, ask slotAsk) {
	if r.slots == nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	p := &buildPlace{runs: r, ask: ask, holder: resources.Holder{Kind: jobline.KindBuild, Dir: ProjectDirOf(dir)}, ctx: ctx, cancel: cancel}
	r.lock.Lock()
	defer r.lock.Unlock()
	if r.places == nil {
		r.places = map[string]*buildPlace{}
	}
	r.places[runId] = p
}

func (r *Runs) placeOf(runId string) *buildPlace {
	r.lock.Lock()
	defer r.lock.Unlock()
	return r.places[runId]
}

// dropPlace gives back what a build holds, at its end.
func (r *Runs) dropPlace(runId string) {
	r.lock.Lock()
	p := r.places[runId]
	delete(r.places, runId)
	r.lock.Unlock()
	if p != nil {
		p.release()
	}
}

// stopWaitingForPlace ends the wait of a build whose cancel was asked while it waited for a place.
func (r *Runs) stopWaitingForPlace(runId string) {
	if p := r.placeOf(runId); p != nil {
		p.cancel()
	}
}

func (p *buildPlace) heldPlace() *resources.Held {
	if p == nil {
		return nil
	}
	p.lock.Lock()
	defer p.lock.Unlock()
	return p.held
}

// ensure holds the build's place, waiting for it and saying so in the build's log. It says whether the build goes on: false
// when the build was cancelled while it waited. A place the broker cannot give (it refused) does not stop a build.
func (p *buildPlace) ensure(b *buildLog) bool {
	if p == nil || p.heldPlace() != nil {
		return true
	}
	told := ""
	req := resources.SlotRequest{Holder: p.holder, Developer: p.ask.developer, Over: p.ask.developer && p.ask.answer == SlotAnyway}
	held, err := resources.Take(p.ctx, p.runs.slots, req, func(st resources.SlotStatus) {
		if line, _ := slotWaiting(st); line != told {
			told = line
			b.say("%s", line)
		}
	})
	if err != nil {
		if p.ctx.Err() != nil {
			return false
		}
		b.say("no heavy-work place was granted (%v): the build goes on without one", err)
		return true
	}
	p.lock.Lock()
	if p.closed {
		p.lock.Unlock()
		held.Release()
		return false
	}
	p.held = held
	p.lock.Unlock()
	return true
}

// run is what the build's commands need to run in its place: nothing while it holds none. outlives: the command goes on if
// MoltenTerm stops (a build is followed again after a restart), so it is not stopped with its holder.
func (p *buildPlace) run(outlives bool) jobRun {
	return jobRun{place: p.heldPlace(), outlives: outlives}
}

func (p *buildPlace) release() {
	p.cancel()
	p.lock.Lock()
	p.closed = true
	held := p.held
	p.held = nil
	p.lock.Unlock()
	if held != nil {
		held.Release()
	}
}
