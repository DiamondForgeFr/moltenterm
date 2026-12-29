// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"os/exec"
	"path/filepath"
	"runtime"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/jobline"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/ticketref"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// A lane of the local CI holds one heavy-work place while its jobs run (#2768, FR-SHELL-161). A lane with no place leaves
// its jobs queued, with the reason on each, and starts when one comes back. The places a run carries (the one it was
// started inside, the one the developer chose to run anyway on) are not given back between lanes: the next lane takes
// them, so that a run inside one place, or one over the ceiling, never waits for a place it holds already, and never holds
// more than it was given.

// UseSlots makes each lane of a run take a heavy-work place. Without it a lane runs at once, as it did before the slots.
func (c *Ci) UseSlots(places resources.Places) {
	c.slots = places
}

// UseFinishing says which runs finish work: a run of a branch that has an open pull request (draft or ready) goes before a
// new agent of its priority (#2986, FR-MC-055). The answer comes from what the collector holds already, never from a new
// GitHub call: a lane asks it once, when it opens its places.
func (c *Ci) UseFinishing(hasOpenPullRequest func(dir string, branch string) bool) {
	c.finishing = hasOpenPullRequest
}

// ProjectDirOf is the main checkout of the project a folder belongs to: a worktree of it names it, any other folder is
// itself.
func ProjectDirOf(dir string) string {
	dir = filepath.Clean(dir)
	root := molten.FindGitRoot(dir)
	if root == "" {
		return dir
	}
	if main := molten.MainCheckoutOfTree(root); main != "" {
		return filepath.Clean(main)
	}
	return dir
}

// laneSlots is the places of one run.
type laneSlots struct {
	places    resources.Places
	holder    resources.Holder
	developer bool
	ctx       context.Context
	// spare holds the places the run carries while no lane runs in them; owned are those the run must give back at its end.
	spare chan *resources.Held
	owned []*resources.Held
}

// lanePlace is the place a lane runs in, and where it goes back when the lane ends.
type lanePlace struct {
	held   *resources.Held
	pooled bool
}

// run is what a job needs to run in the lane's place.
func (p lanePlace) run() jobRun {
	return jobRun{place: p.held}
}

// jobRun says a job runs in a heavy-work place: it takes the place's width, runs politer than the developer's own apps,
// and stops with wavesrv where the system can. Its zero value runs the command as it is.
type jobRun struct {
	place *resources.Held
	// outlives: the command goes on if wavesrv stops (a build is followed again after a restart), so it is not stopped with it.
	outlives bool
	// polite: prepare made the command start at the slot priority, so started leaves its group alone.
	polite bool
}

// prepare gives the command the place's width and name, makes it start politer than the developer's own apps, and arranges
// that it stops with wavesrv. It runs before the command starts; started after.
func (j *jobRun) prepare(cmd *exec.Cmd, env []string) {
	if j.place == nil {
		cmd.Env = env
		return
	}
	cmd.Env = resources.RunEnv(env, j.place.Id(), "", j.place.Threads())
	j.polite = resources.StartPolitely(cmd)
	if !j.outlives {
		resources.StopWithHolder(cmd)
	}
}

// started names the command's process to the place that holds it and, where prepare could not make the command start
// politer, lowers its whole group. A command that starts politer is never lowered again (#2821): the call would land while
// nice runs, which then adds its own step on top. A system that cannot lower a priority leaves the command as it is.
func (j jobRun) started(pid int) {
	if j.place == nil {
		return
	}
	j.place.AttachProcess(int32(pid))
	if j.polite {
		return
	}
	_ = resources.LowerPriorityOf(int32(pid))
}

// pinThread keeps the goroutine that starts a job on one thread until the job ends: Linux ties the signal that stops the job
// with its holder to the thread that started it, and the Go runtime may end an idle one.
func (j jobRun) pinThread() func() {
	if j.place == nil || j.outlives {
		return func() {}
	}
	runtime.LockOSThread()
	return runtime.UnlockOSThread
}

// openLaneSlots takes the places a run carries: the one it is nested in, the one the developer chose to run anyway on. It
// runs in the run's own goroutine and never waits: a place that cannot be had at once is not carried.
func (c *Ci) openLaneSlots(ctx context.Context, rec CiRunRecord, ask slotAsk) *laneSlots {
	if c.slots == nil {
		return nil
	}
	branch := rec.Branch
	if commitIdRegex.MatchString(branch) {
		branch = ""
	}
	dir := ProjectDirOf(rec.Dir)
	s := &laneSlots{
		places: c.slots,
		holder: resources.Holder{Kind: jobline.KindMoltenCi, Branch: branch, Ticket: ticketref.OfBranch(rec.Dir, branch), Dir: dir,
			Finishing: c.finishing != nil && branch != "" && c.finishing(dir, branch)},
		developer: ask.developer,
		ctx:       ctx,
		spare:     make(chan *resources.Held, 2),
	}
	switch {
	case ask.carried != nil:
		s.spare <- ask.carried
	case ask.nested != "":
		nested := resources.SlotRequest{Holder: s.holder, Nested: ask.nested, NoWait: true, Developer: ask.developer}
		if held, err := resources.Take(ctx, c.slots, nested, nil); err == nil {
			s.keep(held)
		}
	case ask.developer && ask.answer == SlotAnyway:
		over := resources.SlotRequest{Holder: s.holder, Developer: true, Over: true}
		if held, err := resources.Take(ctx, c.slots, over, nil); err == nil {
			s.keep(held)
		}
	}
	return s
}

// keep carries a place the run holds and gives it back at its end, unless it is somebody else's (a place the run is nested in).
func (s *laneSlots) keep(held *resources.Held) {
	if !held.Joined() {
		s.owned = append(s.owned, held)
	}
	s.spare <- held
}

// take gives a lane its place: a carried one when one is free, else the first the broker grants, whichever comes first. A
// request that waits tells onWait each state of the queue. It returns an error when the run is cancelled while it waits.
func (s *laneSlots) take(onWait func(resources.SlotStatus)) (lanePlace, error) {
	select {
	case held := <-s.spare:
		return lanePlace{held: held, pooled: true}, nil
	default:
	}
	type result struct {
		held *resources.Held
		err  error
	}
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	done := make(chan result, 1)
	req := resources.SlotRequest{Holder: s.holder, Developer: s.developer}
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:mission:ci:place", recover())
		}()
		held, err := resources.Take(ctx, s.places, req, onWait)
		done <- result{held, err}
	}()
	select {
	case held := <-s.spare:
		cancel()
		if got := <-done; got.held != nil {
			got.held.Release()
		}
		return lanePlace{held: held, pooled: true}, nil
	case got := <-done:
		return lanePlace{held: got.held}, got.err
	}
}

// give takes a lane's place back: a carried place goes to the next lane, any other one to the broker.
func (s *laneSlots) give(place lanePlace) {
	if place.held == nil {
		return
	}
	if place.pooled {
		s.spare <- place.held
		return
	}
	place.held.Release()
}

// close gives back what the run was given and still holds.
func (s *laneSlots) close() {
	for _, held := range s.owned {
		held.Release()
	}
}

// takeLane gives a lane of a run its place, and tells its queued jobs why they wait. A run with no places (the CI has none)
// gives every lane an empty one at once. The error is the run being cancelled while the lane waited.
func (c *Ci) takeLane(progress *ciRunProgress, slots *laneSlots, lane []molten.PipelineJob) (lanePlace, error) {
	if slots == nil {
		return lanePlace{}, nil
	}
	names := make([]string, 0, len(lane))
	for _, job := range lane {
		names = append(names, job.Name)
	}
	told := ""
	waited := false
	asked := c.now()
	place, err := slots.take(func(st resources.SlotStatus) {
		line, text := slotWaiting(st)
		if line == told {
			return
		}
		told, waited = line, true
		progress.setJobs(names, func(j *CiJobRecord) {
			if j.Status == CiStateQueued {
				j.Wait, j.WaitText = line, text
			}
		})
	})
	if waited {
		progress.setJobs(names, func(j *CiJobRecord) { j.Wait, j.WaitText = "", nil })
	}
	if err == nil {
		ms := max(c.now().Sub(asked).Milliseconds(), 0)
		progress.setJobs(names, func(j *CiJobRecord) { j.WaitedMs = &ms })
	}
	return place, err
}
