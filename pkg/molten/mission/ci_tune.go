// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/tune"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The tune of the heavy-work budget and of the placements (#2983, FR-MC-052). pkg/molten/tune works the proposals out of
// what is read here: the project's local CI runs (already kept, never copied), the placements and runners FR-MC-050 and
// FR-MC-051 read, the repository's visibility and this computer's budget. Reading changes nothing and answers a window, a
// terminal and an agent alike; every command that changes something is a window's (route.go, windowCommands), one proposal
// at a time, on the proposal as the developer saw it (its figures): a proposal that moved since is refused and read again.

const (
	// The answers a window gives a proposal besides applying it.
	CiTuneDismiss = "dismiss"
	CiTuneDone    = "done"
	CiTuneUndo    = "undo"

	// The settings a budget proposal writes, by the name a proposal carries (tune.Proposal.Setting).
	ciTuneSlots  = "slots"
	ciTuneCores  = "reservecores"
	ciTuneAgents = "agents"
)

// CiTuneSetup is what the tune needs of wavesrv: the live budget, a writer of the settings the resources cog writes (a nil
// value is automatic) and the opener of a pane of the system's settings. Tests give fakes, which open nothing.
type CiTuneSetup struct {
	Budget func() resources.View
	Write  func(setting string, value *int64) error
	Open   tune.Opener
}

type ciTuning struct {
	CiTuneSetup
	// lock holds a read, a change and a write of a project's tune file one at a time.
	lock sync.Mutex
}

// UseTune makes the tune available. Without it a request for the tune says it is not.
func (c *Ci) UseTune(setup CiTuneSetup) {
	c.tuning = &ciTuning{CiTuneSetup: setup}
}

type CiTuneRequest struct {
	Dir string `json:"dir"`
	// Refresh asks GitHub again for the runners and the visibility, once the shortest gap between two reads has passed.
	Refresh bool `json:"refresh,omitempty"`
}

// CiTuneActRequest names a proposal by its id and the figures the developer saw it with: a proposal that has other figures
// now is not the one that was read, and is refused.
type CiTuneActRequest struct {
	Dir     string `json:"dir"`
	Id      string `json:"id"`
	Figures string `json:"figures,omitempty"`
	// Action is CiTuneDismiss, CiTuneDone or CiTuneUndo (settle only).
	Action string `json:"action,omitempty"`
}

type CiTuneNudgeRequest struct {
	Dir string `json:"dir"`
	// Signatures are the nudges the developer answered (ack only).
	Signatures []string `json:"signatures,omitempty"`
}

// CiTuneNudge is what the CI/CD panel says once per change, never more than it was told: Changes is never null.
type CiTuneNudge struct {
	Dir     string        `json:"dir"`
	Changes []tune.Change `json:"changes"`
}

func (c *Ci) tuneStatePath(project string) string {
	return filepath.Join(c.projectDir(project), tune.FileName)
}

func (c *Ci) tuningOf() (*ciTuning, error) {
	if c.tuning == nil || c.tuning.Budget == nil {
		return nil, uimsg.Errorf(uimsg.Make("resources.tune.unavailable"), "the tune of the budget is not available here")
	}
	return c.tuning, nil
}

// tuneRead is everything one read of the tune worked from, so that an answer to it can be checked against the same reading.
type tuneRead struct {
	project string
	inputs  tune.Inputs
	// unreadable: the runs are on disk and none of them can be read.
	unreadable bool
	// placed is what the pipeline file says of each job's placement, to put it back on Undo.
	placed map[string]string
}

// tuneRuns are the finished runs of the project, newest first, as the engine reads them; unreadable is true when the records
// are on disk and none of them can be read.
func (c *Ci) tuneRuns(project string) ([]tune.Run, bool) {
	entries, err := os.ReadDir(filepath.Join(c.projectDir(project), "runs"))
	if err != nil {
		return nil, !errors.Is(err, fs.ErrNotExist)
	}
	records := c.runs(project)
	dirs := 0
	for _, entry := range entries {
		if entry.IsDir() {
			dirs++
		}
	}
	if dirs > 0 && len(records) == 0 {
		return nil, true
	}
	var rtn []tune.Run
	for _, rec := range records {
		if rec.Status != CiStateSuccess && rec.Status != CiStateFailure {
			continue
		}
		run := tune.Run{At: rec.StartedAt}
		for _, job := range rec.Jobs {
			if job.Reused || job.Place == CiPlaceRemote || (job.Status != CiStateSuccess && job.Status != CiStateFailure) {
				continue
			}
			if job.StartedAt <= 0 || job.FinishedAt <= job.StartedAt {
				continue
			}
			waited := int64(-1)
			if job.WaitedMs != nil {
				waited = *job.WaitedMs
			}
			run.Jobs = append(run.Jobs, tune.JobRun{Name: job.Name, DurationMs: job.FinishedAt - job.StartedAt, WaitedMs: waited})
		}
		if l := rec.Load; l != nil && l.Looks > 0 {
			run.Load = &tune.Load{Pressure: l.Pressure, Loaded: l.Loaded, PerCore: l.PerCore, Held: l.Held, Slowed: l.Slowed, Scanned: l.Scanned}
		}
		rtn = append(rtn, run)
		if len(rtn) >= tune.WindowRuns {
			break
		}
	}
	return rtn, false
}

// tuneFolders are the folders, relative to the project, where agents make their worktrees and that exist in it, and how many
// worktrees they hold.
func tuneFolders(project string) ([]string, int) {
	var folders []string
	copies := 0
	for _, kind := range molten.AgentKinds {
		if kind.WorktreesDir == "" || slices.Contains(folders, filepath.ToSlash(kind.WorktreesDir)) {
			continue
		}
		entries, err := os.ReadDir(filepath.Join(project, kind.WorktreesDir))
		if err != nil {
			continue
		}
		folders = append(folders, filepath.ToSlash(kind.WorktreesDir))
		for _, entry := range entries {
			if entry.IsDir() {
				copies++
			}
		}
	}
	return folders, copies
}

// tuneJobs lists the jobs with where a run places each, and the project's machine its remote jobs run on and what GitHub says of it.
func tuneJobs(placements CiPlacements, runners CiRunners) []tune.Job {
	rtn := make([]tune.Job, 0, len(placements.Jobs))
	for _, job := range placements.Jobs {
		entry := tune.Job{Name: job.Name, Title: job.Title, NeedsComputer: job.NeedsComputer, RemoteJobs: len(job.RemoteJobs), Placement: job.Placement, Effective: job.Effective}
		entry.Unread = job.Source == CiSourceUnavailable && job.NoteText != nil && job.NoteText.Code == "mission.ci.placement.visibilityUnknown"
		for _, runner := range runners.Runners {
			if !slices.ContainsFunc(runner.Jobs, func(on CiRunnerJob) bool { return on.Name == job.Name }) {
				continue
			}
			entry.Runner = runner.Label
			entry.Ready = remoteci.Ready(runner.State)
			entry.Exposed = len(runner.Exposed) > 0
			entry.Gone = runner.Registered == 0 && runner.State != remoteci.RunnerUnknown
			break
		}
		rtn = append(rtn, entry)
	}
	return rtn
}

func tuneRunners(runners CiRunners) ([]tune.Runner, bool) {
	rtn := make([]tune.Runner, 0, len(runners.Runners))
	known := true
	for _, runner := range runners.Runners {
		rtn = append(rtn, tune.Runner{Label: runner.Label, State: runner.State, Registered: runner.Registered})
		known = known && runner.State != remoteci.RunnerUnknown
	}
	return rtn, known
}

// tuneRead reads what the tune works from. refresh asks GitHub again for the runners and the visibility.
func (c *Ci) tuneRead(dir string, refresh bool) (tuneRead, error) {
	tuning, err := c.tuningOf()
	if err != nil {
		return tuneRead{}, err
	}
	if err := checkDir(dir); err != nil {
		return tuneRead{}, err
	}
	project := filepath.Clean(dir)
	rtn := tuneRead{project: project, placed: map[string]string{}}
	runs, unreadable := c.tuneRuns(project)
	rtn.unreadable = unreadable
	folders, copies := tuneFolders(project)
	state := tune.ReadState(c.tuneStatePath(project))
	rtn.inputs = tune.Inputs{Now: c.now().UnixMilli(), Dir: dir, Runs: runs, Budget: tuning.Budget(), Folders: folders, Copies: copies, Marks: state.Marks}
	ctx, cancel := context.WithTimeout(context.Background(), ciGitQueryTimeout)
	defer cancel()
	if value, reason := c.polledVisibility(ctx, project, refresh); reason == nil {
		rtn.inputs.Visibility = value
	}
	runners, err := c.Runners(CiRunnersRequest{Dir: dir, Refresh: refresh})
	if err != nil {
		return tuneRead{}, err
	}
	rtn.inputs.Runners, rtn.inputs.RunnersKnown = tuneRunners(runners)
	placements, err := c.Placements(CiPlacementsRequest{Dir: dir})
	if err != nil {
		return rtn, nil
	}
	rtn.inputs.Jobs = tuneJobs(placements, runners)
	for _, job := range placements.Jobs {
		rtn.placed[job.Name] = job.Placement
	}
	return rtn, nil
}

func (r tuneRead) answer() tune.Result {
	result := tune.Compute(r.inputs)
	if r.unreadable {
		result.Unreadable, result.Nothing = true, false
	}
	return result
}

// Tune reads what changed and proposes new placements and a new budget. It changes nothing, answers an agent as it answers a
// window, and applies nothing: an agent that reads it cannot apply what it reads.
func (c *Ci) Tune(req CiTuneRequest) (tune.Result, error) {
	read, err := c.tuneRead(req.Dir, req.Refresh)
	if err != nil {
		return tune.Result{}, err
	}
	return read.answer(), nil
}

func (c *Ci) stale() error {
	return uimsg.Errorf(uimsg.Make("resources.tune.stale"), "this proposal changed since you read it: read the tune again")
}

// proposalOf is the proposal the request names, as it is now: one that is gone, or whose figures moved, is the developer
// looking at an older reading.
func (c *Ci) proposalOf(read tuneRead, req CiTuneActRequest) (tune.Proposal, error) {
	p, ok := read.answer().Find(req.Id)
	if !ok || p.Figures != req.Figures {
		return tune.Proposal{}, c.stale()
	}
	return p, nil
}

// TuneApply applies one proposal the developer confirmed. A placement goes through FR-MC-050's own path (SetPlacement, which
// asks the command trust again), a number of the budget is written where the resources cog writes it. The change is kept with
// what it replaced, so that Undo can put it back.
func (c *Ci) TuneApply(req CiTuneActRequest) (tune.Result, error) {
	tuning, err := c.tuningOf()
	if err != nil {
		return tune.Result{}, err
	}
	err = tuning.locked(func() error {
		read, err := c.tuneRead(req.Dir, false)
		if err != nil {
			return err
		}
		p, err := c.proposalOf(read, req)
		if err != nil {
			return err
		}
		mark, err := c.tuneApplyProposal(tuning, read, p, req.Dir)
		if err != nil {
			return err
		}
		return c.tuneKeep(read.project, p.Id, &mark)
	})
	if err != nil {
		return tune.Result{}, err
	}
	return c.Tune(CiTuneRequest{Dir: req.Dir})
}

func (t *ciTuning) locked(fn func() error) error {
	t.lock.Lock()
	defer t.lock.Unlock()
	return fn()
}

// tuneKeep writes (mark != nil) or takes away (nil) the answer kept for a proposal.
func (c *Ci) tuneKeep(project string, id string, mark *tune.Mark) error {
	path := c.tuneStatePath(project)
	state := tune.ReadState(path)
	if mark == nil {
		delete(state.Marks, id)
	} else {
		state.Marks[id] = *mark
	}
	return tune.WriteState(path, state)
}

func (c *Ci) tuneApplyProposal(tuning *ciTuning, read tuneRead, p tune.Proposal, dir string) (tune.Mark, error) {
	now := read.inputs.Now
	switch p.Kind {
	case tune.KindPlace:
		res, err := c.SetPlacement(CiPlacementRequest{Dir: dir, Job: p.Job, Placement: p.To})
		if err != nil {
			return tune.Mark{}, err
		}
		file := res.File
		if rel, err := filepath.Rel(read.project, res.File); err == nil && filepath.IsLocal(rel) {
			file = filepath.ToSlash(rel)
		}
		mark := tune.MarkOf(p, tune.StateApplied, now, p.Job+" placed "+p.To+" in "+file+": the next run asks to trust its commands again.",
			uimsg.Make("resources.tune.note.placed", "job", p.Job, "placement", p.To, "file", file))
		mark.PreviousPlacement, mark.Undoable = read.placed[p.Job], true
		return mark, nil
	case tune.KindSlots, tune.KindCores, tune.KindAgents:
		if tuning.Write == nil {
			return tune.Mark{}, uimsg.Errorf(uimsg.Make("resources.tune.unavailable"), "the tune of the budget is not available here")
		}
		var value *int64
		appliedSet := p.Kind != tune.KindAgents
		if appliedSet {
			after := p.After
			value = &after
		}
		if err := tuneSettingInRange(p.Setting, value); err != nil {
			return tune.Mark{}, err
		}
		prior := tuneSettingOf(read.inputs.Budget.Settings, p.Setting)
		if err := tuning.Write(p.Setting, value); err != nil {
			return tune.Mark{}, err
		}
		var mark tune.Mark
		after := strconv.FormatInt(p.After, 10)
		switch p.Kind {
		case tune.KindSlots:
			mark = tune.MarkOf(p, tune.StateApplied, now, "Heavy-work slots set to "+after+".", uimsg.Make("resources.tune.note.slots", "value", after))
		case tune.KindCores:
			mark = tune.MarkOf(p, tune.StateApplied, now, "Cores kept for you set to "+after+".", uimsg.Make("resources.tune.note.cores", "value", after))
		default:
			mark = tune.MarkOf(p, tune.StateApplied, now, "The number of agents is worked out again.", uimsg.Make("resources.tune.note.agents"))
		}
		mark.HadPrevious, mark.PreviousValue, mark.Undoable = prior.Set, prior.Value, true
		mark.AppliedSet = appliedSet
		if appliedSet {
			mark.AppliedValue = p.After
		}
		return mark, nil
	}
	return tune.Mark{}, uimsg.Errorf(uimsg.Make("resources.tune.notApplied"), "this proposal is applied from the system's own settings, not from here")
}

func tuneSettingOf(s resources.SettingsView, setting string) resources.Setting {
	switch setting {
	case ciTuneSlots:
		return s.Slots
	case ciTuneCores:
		return s.ReserveCores
	case ciTuneAgents:
		return s.Agents
	}
	return resources.Setting{}
}

// tuneSettingInRange refuses a number that the settings would read as automatic or that is out of their range: nothing is
// written that the resources cog would not accept.
func tuneSettingInRange(setting string, value *int64) error {
	if value == nil {
		return nil
	}
	var lowest, highest int64
	switch setting {
	case ciTuneSlots:
		lowest, highest = resources.MinSettingSlots, resources.MaxSettingSlots
	case ciTuneCores:
		lowest, highest = resources.MinSettingReserveCores, resources.MaxSettingReserveCores
	case ciTuneAgents:
		lowest, highest = resources.MinSettingAgents, resources.MaxSettingAgents
	default:
		return errors.New("no such setting")
	}
	if *value < lowest || *value > highest {
		return errors.New("the number is out of the setting's range")
	}
	return nil
}

// TuneSettle answers a proposal without applying it: "Not now" (it stays away while its figures stand), "It is done" (a
// system proposal the developer did by hand), or Undo (a change put back, an answer taken back).
func (c *Ci) TuneSettle(req CiTuneActRequest) (tune.Result, error) {
	tuning, err := c.tuningOf()
	if err != nil {
		return tune.Result{}, err
	}
	err = tuning.locked(func() error {
		switch req.Action {
		case CiTuneDismiss, CiTuneDone:
			return c.tuneAnswer(req)
		case CiTuneUndo:
			return c.tuneUndo(tuning, req)
		}
		return errors.New("an answer to a proposal is dismiss, done or undo")
	})
	if err != nil {
		return tune.Result{}, err
	}
	return c.Tune(CiTuneRequest{Dir: req.Dir})
}

func (c *Ci) tuneAnswer(req CiTuneActRequest) error {
	read, err := c.tuneRead(req.Dir, false)
	if err != nil {
		return err
	}
	p, err := c.proposalOf(read, req)
	if err != nil {
		return err
	}
	state := tune.StateDismissed
	if req.Action == CiTuneDone {
		if p.Band != tune.BandSystem {
			return uimsg.Errorf(uimsg.Make("resources.tune.notApplied"), "only a setting of the system is done by hand")
		}
		state = tune.StateDone
	}
	mark := tune.MarkOf(p, state, read.inputs.Now, "", nil)
	return c.tuneKeep(read.project, p.Id, &mark)
}

func (c *Ci) tuneUndo(tuning *ciTuning, req CiTuneActRequest) error {
	if err := checkDir(req.Dir); err != nil {
		return err
	}
	project := filepath.Clean(req.Dir)
	mark, ok := tune.ReadState(c.tuneStatePath(project)).Marks[req.Id]
	if !ok {
		return c.stale()
	}
	if mark.State == tune.StateApplied {
		if !mark.Undoable {
			return uimsg.Errorf(uimsg.Make("resources.tune.cannotUndo"), "this change cannot be put back from here")
		}
		if err := c.tuneRevert(tuning, req.Dir, mark); err != nil {
			return err
		}
	}
	return c.tuneKeep(project, req.Id, nil)
}

// tuneMoved says whether the developer changed since what an applied proposal wrote: putting the previous value back would
// then overwrite a later choice, so Undo refuses and writes nothing.
func (c *Ci) tuneMoved(tuning *ciTuning, dir string, mark tune.Mark) (bool, error) {
	switch mark.Kind {
	case tune.KindPlace:
		placements, err := c.Placements(CiPlacementsRequest{Dir: dir})
		if err != nil {
			return false, err
		}
		for _, job := range placements.Jobs {
			if job.Name == mark.Job {
				return job.Placement != mark.To, nil
			}
		}
		return true, nil
	case tune.KindSlots, tune.KindCores, tune.KindAgents:
		current := tuneSettingOf(tuning.Budget().Settings, mark.Setting)
		if !mark.AppliedSet {
			return current.Set, nil
		}
		return !current.Set || current.Value != mark.AppliedValue, nil
	}
	return false, nil
}

// tuneRevert puts back what an applied proposal replaced.
func (c *Ci) tuneRevert(tuning *ciTuning, dir string, mark tune.Mark) error {
	moved, err := c.tuneMoved(tuning, dir, mark)
	if err != nil {
		return err
	}
	if moved {
		return uimsg.Errorf(uimsg.Make("resources.tune.undoMoved"), "this was changed since it was applied: nothing was put back")
	}
	switch mark.Kind {
	case tune.KindPlace:
		_, err := c.SetPlacement(CiPlacementRequest{Dir: dir, Job: mark.Job, Placement: mark.PreviousPlacement})
		return err
	case tune.KindSlots, tune.KindCores, tune.KindAgents:
		if tuning.Write == nil {
			return uimsg.Errorf(uimsg.Make("resources.tune.unavailable"), "the tune of the budget is not available here")
		}
		var value *int64
		if mark.HadPrevious {
			previous := mark.PreviousValue
			value = &previous
		}
		if err := tuneSettingInRange(mark.Setting, value); err != nil {
			return err
		}
		return tuning.Write(mark.Setting, value)
	}
	return uimsg.Errorf(uimsg.Make("resources.tune.cannotUndo"), "this change cannot be put back from here")
}

// TuneOpen opens the pane of the system's settings a system proposal is about, on the developer's click. The pane is the one
// of the proposal's own entry in a fixed list: nothing the request says picks an address, and nothing is changed there.
func (c *Ci) TuneOpen(req CiTuneActRequest) error {
	tuning, err := c.tuningOf()
	if err != nil {
		return err
	}
	read, err := c.tuneRead(req.Dir, false)
	if err != nil {
		return err
	}
	p, ok := read.answer().Find(req.Id)
	if !ok || p.Pane == "" {
		return c.stale()
	}
	return tune.OpenPane(read.inputs.Budget.Machine.System, p.Pane, tuning.Open)
}

// tuneNudgeInputs are what the nudge looks at: only what MoltenTerm already read. It never asks GitHub, so reading it costs
// two local git commands and the runs on disk.
func (c *Ci) tuneNudgeInputs(project string) tune.NudgeInputs {
	rtn := tune.NudgeInputs{Now: c.now().UnixMilli(), RunnersKnown: true}
	rtn.Runs, _ = c.tuneRuns(project)
	var pipeline *molten.Pipeline
	if p, err := readCiPipeline(project); err == nil {
		pipeline = p
		for _, job := range p.Ci.Jobs {
			rtn.Jobs = append(rtn.Jobs, tune.Job{Name: job.Name, Title: job.Title, NeedsComputer: job.NeedsComputer})
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), ciGitQueryTimeout)
	defer cancel()
	repo := c.pinnedRepo(ctx, project)
	if known, ok := c.knownVisibility(repo); ok && known.reason == nil {
		rtn.Visibility = known.value
	}
	declared := molten.DeclaredRunners(project, pipeline)
	if len(declared) == 0 {
		return rtn
	}
	read, ok := c.cachedRunners(repo)
	if !ok || read.reason != nil {
		rtn.RunnersKnown = false
		return rtn
	}
	for _, runner := range declared {
		got := remoteci.StateOfLabel(read.runners, runner.Label)
		rtn.Runners = append(rtn.Runners, tune.Runner{Label: runner.Label, State: got.State, Registered: got.Registered})
	}
	return rtn
}

// TuneNudge says what changed since the developer last answered a nudge: at most one line per change, never again for one
// that was answered. The first read sets what later reads compare with, and says nothing.
func (c *Ci) TuneNudge(req CiTuneNudgeRequest) (CiTuneNudge, error) {
	tuning, err := c.tuningOf()
	if err != nil {
		return CiTuneNudge{}, err
	}
	if err := checkDir(req.Dir); err != nil {
		return CiTuneNudge{}, err
	}
	project := filepath.Clean(req.Dir)
	rtn := CiTuneNudge{Dir: req.Dir, Changes: []tune.Change{}}
	err = tuning.locked(func() error {
		path := c.tuneStatePath(project)
		state := tune.ReadState(path)
		found := tune.Nudges(state, c.tuneNudgeInputs(project))
		rtn.Changes = append(rtn.Changes, found.Changes...)
		if !found.Init && len(found.Forget) == 0 {
			return nil
		}
		if found.Init {
			state.Baseline = found.Baseline
		}
		for _, sig := range found.Forget {
			delete(state.Seen, sig)
		}
		return tune.WriteState(path, state)
	})
	return rtn, err
}

// TuneNudgeAck records that the developer answered these nudges (opened the tune, or said "Not now"): a change of the
// repository or of the machines becomes what later reads compare with, and a wait is not said again until it stops.
func (c *Ci) TuneNudgeAck(req CiTuneNudgeRequest) (CiTuneNudge, error) {
	tuning, err := c.tuningOf()
	if err != nil {
		return CiTuneNudge{}, err
	}
	if err := checkDir(req.Dir); err != nil {
		return CiTuneNudge{}, err
	}
	project := filepath.Clean(req.Dir)
	err = tuning.locked(func() error {
		path := c.tuneStatePath(project)
		state := tune.Acknowledge(tune.ReadState(path), req.Signatures, c.tuneNudgeInputs(project), c.now().UnixMilli())
		return tune.WriteState(path, state)
	})
	if err != nil {
		return CiTuneNudge{}, err
	}
	return c.TuneNudge(CiTuneNudgeRequest{Dir: req.Dir})
}
