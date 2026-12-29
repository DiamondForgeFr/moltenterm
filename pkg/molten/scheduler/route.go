// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"context"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

// `molten queue` and the windows reach the scheduler through a leaf of wavesrv's router answering plain command names, like
// the agent queue (pkg/molten/agentqueue/route.go): nothing is declared in pkg/wshrpc. Reading the queue, explaining it,
// proposing a list and drafting one are open to this computer's windows and local terminals, so an agent can talk the order
// through with the developer. Writing the priorities and placing a task by hand admit the windows only: a terminal's token,
// its block, or a scan of its processes cannot prove that the developer and not an agent asked.

const (
	RouteId = "molten:queue"

	ListCommand          = "moltenqueuelist"
	PrioritiesCommand    = "moltenqueuepriorities"
	ExplainCommand       = "moltenqueueexplain"
	ProposeCommand       = "moltenqueuepropose"
	DraftCommand         = "moltenqueuedraft"
	SetPrioritiesCommand = "moltenqueuesetpriorities"
	PinCommand           = "moltenqueuepin"
	DismissCommand       = "moltenqueuedismiss"

	// SetRefusal, PinRefusal and DismissRefusal are what a terminal gets: they say what it can do instead.
	SetRefusal = "the priorities are set from MoltenTerm's window only (the queue in the Agents panel): agents and terminals read " +
		"the queue, explain it and propose a list with `molten queue propose`, and the developer confirms it in the window"
	PinRefusal = "a task is placed by hand from MoltenTerm's window only (drag it in the queue of the Agents panel): agents and " +
		"terminals read the queue and explain it"
	DismissRefusal = "a proposal is answered from MoltenTerm's window only: the developer confirms or cancels it where it is shown"

	// Statuses of a write.
	StatusSaved       = "saved"
	StatusConflict    = "conflict"
	StatusInvalid     = "invalid"
	StatusUnreadable  = "unreadable"
	milestonesTimeout = 20 * time.Second
)

// ListRequest filters the Snapshot to one project when Dir is set; positions stay those of the whole queue.
type ListRequest struct {
	Dir string `json:"dir,omitempty"`
}

// ExplainRequest names a task by its id, or by its ticket (Dir narrows it to one project).
type ExplainRequest struct {
	Id     string `json:"id,omitempty"`
	Ticket int    `json:"ticket,omitempty"`
	Dir    string `json:"dir,omitempty"`
}

// ProposeRequest is a list of priorities to work out, written nowhere. Show puts the result before the developer, who
// confirms or cancels it in the window (show.go).
type ProposeRequest struct {
	Priorities Priorities `json:"priorities"`
	Show       bool       `json:"show,omitempty"`
}

// SetRequest is the developer's new list; Base is the UpdatedAt of the list the window edited.
type SetRequest struct {
	Priorities Priorities `json:"priorities"`
	Base       int64      `json:"base"`
}

// SetAnswer is what a write came to. Priorities are the list as it stands after it. A refusal says why as a Code (the
// Refused* constants) with its Args: the window words them in the interface language, so no sentence of ours travels.
type SetAnswer struct {
	Status     string            `json:"status"`
	Code       string            `json:"code,omitempty"`
	Args       map[string]string `json:"args,omitempty"`
	Priorities Priorities        `json:"priorities"`
}

// PinRequest places tasks by hand: the ids of the tasks of one priority, in the order the developer wants them.
type PinRequest struct {
	Ids []string `json:"ids"`
}

// PinAnswer is how many tasks were placed; the others had started or gone.
type PinAnswer struct {
	Pinned int `json:"pinned"`
}

func routePolicy() localroute.Policy {
	return localroute.Policy{
		Default: localroute.AllowUi,
		Commands: map[string]string{
			ListCommand:          localroute.AllowLocal,
			PrioritiesCommand:    localroute.AllowLocal,
			ExplainCommand:       localroute.AllowLocal,
			ProposeCommand:       localroute.AllowLocal,
			DraftCommand:         localroute.AllowLocal,
			SetPrioritiesCommand: localroute.AllowUi,
			PinCommand:           localroute.AllowUi,
			DismissCommand:       localroute.AllowUi,
		},
		Refusals: map[string]string{
			SetPrioritiesCommand: SetRefusal,
			PinCommand:           PinRefusal,
			DismissCommand:       DismissRefusal,
		},
	}
}

// Route is the scheduler's leaf of the router.
func (s *Scheduler) Route() localroute.Route {
	return localroute.Route{
		Id:     RouteId,
		Policy: routePolicy(),
		Handler: func(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
			return s.handle(ctx, command, caller, data)
		},
	}
}

// Register adds the route to the router; wavesrv calls it once at startup.
func (s *Scheduler) Register(router *wshutil.WshRouter) {
	if _, err := localroute.Register(router, s.Route()); err != nil {
		log.Printf("%s route not started: %v\n", logPrefix, err)
	}
}

func decode[T any](data any) (T, error) {
	var req T
	if data == nil {
		return req, nil
	}
	err := utilfn.ReUnmarshal(&req, data)
	return req, err
}

func (s *Scheduler) handle(ctx context.Context, command string, caller localroute.Caller, data any) (any, error) {
	switch command {
	case ListCommand:
		req, err := decode[ListRequest](data)
		if err != nil {
			return nil, err
		}
		return s.List(req.Dir), nil
	case PrioritiesCommand:
		return s.Priorities(), nil
	case ExplainCommand:
		req, err := decode[ExplainRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Explain(req)
	case ProposeCommand:
		req, err := decode[ProposeRequest](data)
		if err != nil {
			return nil, err
		}
		proposal, err := s.Propose(req.Priorities)
		if err != nil {
			return nil, err
		}
		if req.Show {
			if err := s.Show(proposal, s.proposerOf(caller)); err != nil {
				return nil, err
			}
		}
		return proposal, nil
	case DismissCommand:
		s.Dismiss()
		return struct{}{}, nil
	case DraftCommand:
		return s.Draft(ctx)
	case SetPrioritiesCommand:
		req, err := decode[SetRequest](data)
		if err != nil {
			return nil, err
		}
		return s.SetPriorities(req), nil
	case PinCommand:
		req, err := decode[PinRequest](data)
		if err != nil {
			return nil, err
		}
		return s.Pin(req)
	}
	return nil, fmt.Errorf("unknown queue command %q", command)
}

// proposerOf is the first name of the agent whose terminal sent the call: the card says who proposed, never Brokk, who only
// relays it. "" when the caller is no terminal with a block, or no agent runs there.
func (s *Scheduler) proposerOf(caller localroute.Caller) string {
	if s.env.Proposer == nil || caller.BlockId == "" {
		return ""
	}
	return s.env.Proposer(caller.BlockId)
}

// List is the Snapshot, of one project's tasks when dir is set.
func (s *Scheduler) List(dir string) Snapshot {
	snap := s.Snapshot()
	if dir == "" {
		return snap
	}
	dir = filepath.Clean(dir)
	snap.Running = keepRunning(snap.Running, dir)
	snap.Waiting = keepRows(snap.Waiting, dir)
	snap.Yours = keepRows(snap.Yours, dir)
	return snap
}

func keepRows(rows []Row, dir string) []Row {
	kept := []Row{}
	for _, row := range rows {
		if row.Dir == dir {
			kept = append(kept, row)
		}
	}
	return kept
}

func keepRunning(rows []RunningRow, dir string) []RunningRow {
	kept := []RunningRow{}
	for _, row := range rows {
		if row.Dir == dir {
			kept = append(kept, row)
		}
	}
	return kept
}

// Explain says why a task is where it is.
func (s *Scheduler) Explain(req ExplainRequest) (Explanation, error) {
	rd := s.read()
	id := req.Id
	if id == "" && req.Ticket > 0 {
		dir := ""
		if req.Dir != "" {
			dir = filepath.Clean(req.Dir)
		}
		for _, r := range rd.order {
			if r.Task.Ticket == req.Ticket && (dir == "" || r.Task.Dir == dir) {
				id = r.Task.Id
				break
			}
		}
	}
	if id == "" {
		return Explanation{}, errors.New("name a task by its id or by its ticket number")
	}
	explanation, ok := Explain(id, rd.order, rd.prio, rd.mem, rd.eta)
	if !ok {
		return Explanation{}, fmt.Errorf("nothing waits with that id or ticket: a task that already started is not in the queue")
	}
	return explanation, nil
}

// Propose works a list of priorities out against what waits now and writes nothing.
func (s *Scheduler) Propose(proposed Priorities) (Proposal, error) {
	rd := s.read()
	proposed = proposed.Clone()
	proposed.Version = FileVersion
	if proposed.Entries == nil {
		proposed.Entries = []Entry{}
	}
	return Propose(rd.tasks, rd.prio, proposed, rd.mem, s.env.Known)
}

// Draft is Brokk's first proposal of a list from what waits and the milestones due, worked out like any proposal.
func (s *Scheduler) Draft(ctx context.Context) (Proposal, error) {
	rd := s.read()
	var due []MilestoneDue
	if s.env.Milestones != nil {
		mctx, cancel := context.WithTimeout(ctx, milestonesTimeout)
		defer cancel()
		seen := map[string]bool{}
		for _, t := range rd.tasks {
			if t.Dir == "" || seen[t.Dir] {
				continue
			}
			seen[t.Dir] = true
			list, err := s.env.Milestones(mctx, t.Dir)
			if err != nil {
				log.Printf("%s the milestones of %s could not be read: %v\n", logPrefix, filepath.Base(t.Dir), err)
				continue
			}
			due = append(due, list...)
		}
	}
	return Propose(rd.tasks, rd.prio, Draft(rd.tasks, due, rd.prio), rd.mem, s.env.Known)
}

// SetPriorities writes the developer's list. A refusal is an answer, not an error: the window words each of them. The
// English of the cause goes to the log, never to the window.
func (s *Scheduler) SetPriorities(req SetRequest) SetAnswer {
	if s.env.Store == nil {
		return SetAnswer{Status: StatusUnreadable, Code: RefusedNoFile, Priorities: s.Priorities()}
	}
	written, err := s.env.Store.Set(req.Priorities, req.Base, s.env.Known)
	var bad *InvalidError
	switch {
	case err == nil:
		s.reload()
		return SetAnswer{Status: StatusSaved, Priorities: written}
	case errors.Is(err, ErrConflict):
		return SetAnswer{Status: StatusConflict, Priorities: written}
	case errors.As(err, &bad):
		return SetAnswer{Status: StatusInvalid, Code: bad.Code, Args: bad.Args, Priorities: written}
	}
	log.Printf("%s the priorities could not be written: %v\n", logPrefix, err)
	return SetAnswer{Status: StatusUnreadable, Code: RefusedUnreadable, Priorities: written}
}

// Pin places tasks by hand: the launches of the agent queue and the heavy runs that wait, whichever the ids name.
func (s *Scheduler) Pin(req PinRequest) (PinAnswer, error) {
	if len(req.Ids) == 0 {
		return PinAnswer{}, errors.New("give the ids of the tasks, in the order they must start")
	}
	pinned := len(s.PinSlots(req.Ids))
	if r := s.agentRunner(); r != nil {
		n, err := r.Pin(req.Ids)
		if err != nil {
			return PinAnswer{Pinned: pinned + n}, err
		}
		pinned += n
	}
	s.Changed()
	return PinAnswer{Pinned: pinned}, nil
}
