// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentqueue

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

const (
	// retryFirst and retryFactor space a launch's counted failed starts: 2 minutes, then 10.
	retryFirst  = 2 * time.Minute
	retryFactor = 5
	// retryEnvironment: a start that failed for this computer's setting is tried again this much later, uncounted.
	retryEnvironment = 5 * time.Minute

	untrustedText = "MoltenTerm does not trust this launch as its file holds it (%s): remove it and queue it again"
)

// Store keeps the queue of every project in one file of MoltenTerm's data folder, written whole, synced and renamed into
// place, so a crash leaves the old queue or the new one, never half of one. Its lock makes each change one step: Claim
// moves a launch from waiting to starting only once, whoever asks.
//
// A file that cannot be read is moved aside (queue.json.corrupt-<time>) and the queue starts empty, so nothing is
// overwritten, and TakeAside hands the Aside to the runner once, to tell the developer (FR-MC-057); when it cannot even
// be moved aside, the store refuses every write. A launch the file holds that fails the checks a new one passes (its
// id, its branch, its provider, its brief inside BriefDir, its state) is held for the developer and never started.
type Store struct {
	lock     sync.Mutex
	file     string
	briefDir string
	now      func() time.Time
	changed  func()
	// What the file holds, read once: this process is its only writer.
	cache  queueFile
	loaded bool
	// broken: the file could not be read nor moved aside; no write is made over it.
	broken error
	// aside: the file set aside at the load, until TakeAside hands it over. The file is read once, so one unreadable file
	// is one Aside, whatever the number of reads after it.
	aside *Aside
}

type queueFile struct {
	// Seq is the last arrival number given.
	Seq int64 `json:"seq"`
	// LastStart is when each project last had a launch started (unix ms): the round-robin's turn.
	LastStart map[string]int64 `json:"laststart,omitempty"`
	// Starts are the last launches that started, oldest first (at most MaxStartRecords).
	Starts   []StartRecord `json:"starts,omitempty"`
	Launches []Launch      `json:"launches"`
}

var (
	ErrNotFound = errors.New("no launch with this id is in the queue")
	// ErrStarting: the launcher works on the launch now; it cannot be moved, removed or started again meanwhile.
	ErrStarting = errors.New("MoltenTerm is starting this launch now")
	// ErrNotWaiting: the launch is not waiting any more (it started, or waits for the developer).
	ErrNotWaiting = errors.New("the launch is not waiting in the queue")
	// ErrUntrusted: the launch as the file holds it fails the checks a new launch passes; it is never started.
	ErrUntrusted = errors.New("MoltenTerm does not trust this launch as its file holds it")
)

// FullError: the queue holds as many launches as it takes, for the project or in all.
type FullError struct {
	Limit   int
	Project bool
}

func (e *FullError) Error() string {
	if e.Project {
		return fmt.Sprintf("the queue holds %d launches of this project already, the most it takes: queue this one once some have started, or do the work yourself", e.Limit)
	}
	return fmt.Sprintf("the queue holds %d launches already, the most it takes: queue this one once some have started, or do the work yourself", e.Limit)
}

// DuplicateError: the ticket already has a launch in the queue of the project.
type DuplicateError struct {
	Id string
}

func (e *DuplicateError) Error() string {
	return fmt.Sprintf("this ticket is already queued for the project as %s", e.Id)
}

// MakeStore keeps the queue in file; briefDir is where MoltenTerm keeps the briefs' copies, the only folder a launch's
// brief may be in.
func MakeStore(file string, briefDir string) *Store {
	return &Store{file: file, briefDir: filepath.Clean(briefDir), now: time.Now}
}

// UseClock replaces the clock; the tests give one.
func (s *Store) UseClock(now func() time.Time) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.now = now
}

// OnChange registers what is told after each write (the runner publishes the Snapshot).
func (s *Store) OnChange(changed func()) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.changed = changed
}

func (s *Store) nowMs() int64 {
	return s.now().UnixMilli()
}

func copyFile(f queueFile) queueFile {
	rtn := queueFile{Seq: f.Seq, LastStart: map[string]int64{}, Starts: append([]StartRecord{}, f.Starts...), Launches: append([]Launch{}, f.Launches...)}
	for dir, at := range f.LastStart {
		rtn.LastStart[dir] = at
	}
	return rtn
}

// TakeAside is the file the store set aside when it could not read its own, once: the second call, and every later one,
// finds nothing. It reads the queue's file first when nobody has yet.
func (s *Store) TakeAside() (Aside, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.readLocked()
	if s.aside == nil {
		return Aside{}, false
	}
	taken := *s.aside
	s.aside = nil
	return taken, true
}

// readLocked is a copy of what the store holds, which the caller may change and write back.
func (s *Store) readLocked() queueFile {
	if !s.loaded {
		s.cache = s.load()
		s.loaded = true
	}
	return copyFile(s.cache)
}

// load reads the file once: an unreadable one is moved aside, and every launch it holds is checked.
func (s *Store) load() queueFile {
	var f queueFile
	data, err := os.ReadFile(s.file)
	if errors.Is(err, os.ErrNotExist) {
		return f
	}
	readErr := err
	if err == nil {
		err = json.Unmarshal(data, &f)
	}
	if err != nil {
		aside := fmt.Sprintf("%s.corrupt-%d", s.file, s.nowMs())
		if rerr := os.Rename(s.file, aside); rerr != nil {
			s.broken = fmt.Errorf("the agent queue's file could not be read (%v) nor moved aside (%v): MoltenTerm writes nothing over it", err, rerr)
			log.Printf("%s %v\n", logPrefix, s.broken)
			return queueFile{}
		}
		log.Printf("%s the agent queue's file could not be read (%v): it was kept as %s and the queue starts empty\n", logPrefix, err, aside)
		if set, tell := asideOf(aside, data, readErr); tell {
			s.aside = &set
		}
		return queueFile{}
	}
	kept := f.Launches[:0:0]
	for _, l := range f.Launches {
		if !ValidId(l.Id) {
			log.Printf("%s a launch with no valid id was dropped from the queue (#%d)\n", logPrefix, l.Ticket)
			continue
		}
		if why := s.untrusted(l); why != "" && l.State != StateStarted {
			log.Printf("%s %s (#%d) is held: %s\n", logPrefix, l.Id, l.Ticket, why)
			l.State, l.Error = StateHeld, fmt.Sprintf(untrustedText, why)
		}
		kept = append(kept, l)
	}
	f.Launches = kept
	return f
}

// untrusted says what a launch fails of the checks a new launch passes, "" when it passes them all.
func (s *Store) untrusted(l Launch) string {
	switch {
	case l.State != StateWaiting && l.State != StateStarting && l.State != StateStarted && l.State != StateHeld:
		return "an unknown state"
	case !TicketBranch(l.Branch, l.Ticket):
		return "a branch that is not the ticket's own"
	case !agentchoice.IsSupported(l.Provider):
		return "a provider MoltenTerm does not start"
	case !routePattern.MatchString(l.Route):
		return "a route that is not a route id"
	case l.Tier != "" && !tierPattern.MatchString(l.Tier):
		return "a tier that is not a tier name"
	case !filepath.IsAbs(l.Dir) || filepath.Clean(l.Dir) != l.Dir:
		return "a project folder that is not a clean absolute path"
	case filepath.Clean(l.BriefFile) != filepath.Join(s.briefDir, l.Id+".md"):
		return "a brief outside MoltenTerm's briefs folder"
	}
	return ""
}

// writeLocked writes the whole queue to a temporary file, syncs it, and renames it into place.
func (s *Store) writeLocked(f queueFile) error {
	if s.broken != nil {
		return s.broken
	}
	if err := os.MkdirAll(filepath.Dir(s.file), 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.file + ".tmp"
	if err := writeSynced(tmp, data); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, s.file); err != nil {
		return err
	}
	syncDir(filepath.Dir(s.file))
	s.cache, s.loaded = copyFile(f), true
	s.tell()
	return nil
}

func writeSynced(path string, data []byte) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	if _, err := file.Write(data); err != nil {
		return err
	}
	return file.Sync()
}

// syncDir makes the rename durable where the system allows it; a folder that cannot be synced changes nothing.
func syncDir(dir string) {
	d, err := os.Open(dir)
	if err != nil {
		return
	}
	defer d.Close()
	d.Sync()
}

// tell runs the change callback apart: it reads the store, whose lock the caller holds.
func (s *Store) tell() {
	if s.changed == nil {
		return
	}
	changed := s.changed
	go func() {
		defer func() { panichandler.PanicHandler("molten:agentqueue:changed", recover()) }()
		changed()
	}()
}

// List is every launch, in the order they were added.
func (s *Store) List() []Launch {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.readLocked().Launches
}

// LastStart is when each project last had a launch started.
func (s *Store) LastStart() map[string]int64 {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.readLocked().LastStart
}

// Starts are the last launches that started, oldest first.
func (s *Store) Starts() []StartRecord {
	s.lock.Lock()
	defer s.lock.Unlock()
	return s.readLocked().Starts
}

// Get is the launch with the id, or false.
func (s *Store) Get(id string) (Launch, bool) {
	for _, l := range s.List() {
		if l.Id == id {
			return l, true
		}
	}
	return Launch{}, false
}

func indexOf(f queueFile, id string) int {
	for i := range f.Launches {
		if f.Launches[i].Id == id {
			return i
		}
	}
	return -1
}

// queued: the launch still stands in the queue (it has not started).
func queued(l Launch) bool {
	return l.State == StateWaiting || l.State == StateStarting || l.State == StateHeld
}

// Insert adds a waiting launch at the end of its priority; a ticket that has a launch in the project's queue already is
// refused (DuplicateError), so one ticket never gets two agents from the queue.
func (s *Store) Insert(l Launch) (Launch, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	f := s.readLocked()
	all, ofProject := 0, 0
	for _, existing := range f.Launches {
		if !queued(existing) {
			continue
		}
		if existing.Dir == l.Dir && existing.Ticket == l.Ticket {
			return existing, &DuplicateError{Id: existing.Id}
		}
		all++
		if existing.Dir == l.Dir {
			ofProject++
		}
	}
	if ofProject >= MaxProjectLaunches {
		return Launch{}, &FullError{Limit: MaxProjectLaunches, Project: true}
	}
	if all >= MaxLaunches {
		return Launch{}, &FullError{Limit: MaxLaunches}
	}
	if why := s.untrusted(Launch{Id: l.Id, State: StateWaiting, Branch: l.Branch, Ticket: l.Ticket, Provider: l.Provider, Route: l.Route,
		Tier: l.Tier, Dir: l.Dir, BriefFile: l.BriefFile}); why != "" || !ValidId(l.Id) {
		return Launch{}, fmt.Errorf("the launch was not queued: %s", why)
	}
	if indexOf(f, l.Id) >= 0 {
		return Launch{}, fmt.Errorf("a launch with the id %s exists already", l.Id)
	}
	now := s.nowMs()
	f.Seq++
	l.Seq, l.State, l.CreatedAt, l.UpdatedAt = f.Seq, StateWaiting, now, now
	f.Launches = append(f.Launches, l)
	if err := s.writeLocked(f); err != nil {
		return Launch{}, err
	}
	return l, nil
}

// change applies fn to the launch under the lock and writes it when fn returns nil.
func (s *Store) change(id string, fn func(f *queueFile, l *Launch) error) (Launch, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	f := s.readLocked()
	i := indexOf(f, id)
	if i < 0 {
		return Launch{}, ErrNotFound
	}
	l := f.Launches[i]
	if err := fn(&f, &l); err != nil {
		return f.Launches[i], err
	}
	l.UpdatedAt = s.nowMs()
	f.Launches[i] = l
	if err := s.writeLocked(f); err != nil {
		return l, err
	}
	return l, nil
}

// Claim takes a waiting launch (or one held for the developer, when byHand: their start-now) for the launcher: it is
// starting from now on, and no other claim gets it. false when it is not there to take.
func (s *Store) Claim(id string, byHand bool, over bool) (Launch, bool, error) {
	claimed := false
	l, err := s.change(id, func(f *queueFile, l *Launch) error {
		if l.State != StateWaiting && !(byHand && l.State == StateHeld) {
			return ErrNotWaiting
		}
		if s.untrusted(*l) != "" {
			return ErrUntrusted
		}
		if l.State == StateHeld {
			l.Tries = 0
		}
		l.State, l.ClaimedAt, l.ByHand, l.Over = StateStarting, s.nowMs(), byHand, over
		claimed = true
		return nil
	})
	if errors.Is(err, ErrNotWaiting) || errors.Is(err, ErrNotFound) || errors.Is(err, ErrUntrusted) {
		return l, false, nil
	}
	return l, claimed, err
}

// MarkStarted records the agent a claimed launch got, and the project's turn of the round-robin.
func (s *Store) MarkStarted(id string, started Started) (Launch, error) {
	return s.change(id, func(f *queueFile, l *Launch) error {
		if l.State != StateStarting {
			return ErrNotWaiting
		}
		now := s.nowMs()
		l.State, l.StartedAt, l.Error, l.ErrorCode, l.RetryAt = StateStarted, now, "", "", 0
		l.WorkspaceId, l.TabId, l.BlockId, l.Worktree, l.AgentName = started.WorkspaceId, started.TabId, started.BlockId, started.Worktree, started.AgentName
		f.LastStart[l.Dir] = now
		f.Starts = append(f.Starts, StartRecord{Dir: l.Dir, Ticket: l.Ticket, Milestone: l.Milestone, At: now})
		if len(f.Starts) > MaxStartRecords {
			f.Starts = append([]StartRecord{}, f.Starts[len(f.Starts)-MaxStartRecords:]...)
		}
		return nil
	})
}

// minSeq is below every arrival number: the head of any priority of any project.
func minSeq(f queueFile) int64 {
	least := int64(0)
	for _, l := range f.Launches {
		if l.Seq < least {
			least = l.Seq
		}
	}
	return least - 1
}

// Fail records a claimed launch's failed start: it goes back to the head of its project's queue with the error, not tried
// again before a backoff, or waits for the developer after MaxTries. environment: the failure comes from this computer's
// setting (EnvironmentError), and is not counted.
func (s *Store) Fail(id string, failure string, environment bool) (Launch, error) {
	return s.FailWith(id, failure, ErrorOther, environment)
}

// FailWith is Fail with the code of what failed, which the window words (the Error* constants).
func (s *Store) FailWith(id string, failure string, code string, environment bool) (Launch, error) {
	return s.change(id, func(f *queueFile, l *Launch) error {
		if l.State != StateStarting {
			return ErrNotWaiting
		}
		now := s.nowMs()
		l.Error, l.ErrorCode, l.ClaimedAt = CleanLine(failure, maxErrorRunes), code, 0
		if environment {
			l.State, l.Seq, l.RetryAt = StateWaiting, minSeq(*f), now+retryEnvironment.Milliseconds()
			return nil
		}
		l.Tries++
		if l.Tries >= MaxTries {
			l.State, l.RetryAt = StateHeld, 0
			return nil
		}
		wait := retryFirst
		for i := 1; i < l.Tries; i++ {
			wait *= retryFactor
		}
		l.State, l.Seq, l.RetryAt = StateWaiting, minSeq(*f), now+wait.Milliseconds()
		return nil
	})
}

// SetTicket keeps the ticket's title and its page once they are known: one a launch holds already is not taken away.
func (s *Store) SetTicket(id string, title string, url string) (Launch, error) {
	return s.change(id, func(f *queueFile, l *Launch) error {
		if title != "" {
			l.Title = CleanLine(title, maxTitleRunes)
		}
		if url != "" {
			l.TicketUrl = url
		}
		return nil
	})
}

// SetMilestone keeps the milestone of the launch's ticket: the developer's priorities may name it.
func (s *Store) SetMilestone(id string, milestone string) (Launch, error) {
	return s.change(id, func(f *queueFile, l *Launch) error {
		l.Milestone = CleanLine(milestone, maxTitleRunes)
		return nil
	})
}

// SetPins gives the waiting launches ids the places the developer put them in by hand, 1 for the first: a drag inside a
// priority numbers the whole priority, so that the order it shows is the order it keeps. A launch that is not waiting any
// more is left out. It returns how many launches it pinned.
func (s *Store) SetPins(ids []string) (int, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	f := s.readLocked()
	pins := map[string]int64{}
	for i, id := range ids {
		pins[id] = int64(i + 1)
	}
	pinned := 0
	changed := false
	now := s.nowMs()
	for i := range f.Launches {
		l := &f.Launches[i]
		pin, ok := pins[l.Id]
		if !ok || l.State != StateWaiting {
			continue
		}
		pinned++
		if l.Pin != pin {
			l.Pin, l.UpdatedAt = pin, now
			changed = true
		}
	}
	if !changed {
		return pinned, nil
	}
	return pinned, s.writeLocked(f)
}

// projectWaiting is the waiting launches of a project in their order: priority, then arrival.
func projectWaiting(f queueFile, dir string) []Launch {
	var rtn []Launch
	for _, l := range f.Launches {
		if l.Dir == dir && l.State == StateWaiting {
			rtn = append(rtn, l)
		}
	}
	sort.SliceStable(rtn, func(i, j int) bool {
		if priorityRank(rtn[i].Priority) != priorityRank(rtn[j].Priority) {
			return priorityRank(rtn[i].Priority) < priorityRank(rtn[j].Priority)
		}
		return rtn[i].Seq < rtn[j].Seq
	})
	return rtn
}

// Move moves a waiting launch within its project's queue: one place up or down, to the top or to the bottom. A launch
// that passes one of a higher priority (going up) or a lower one (going down) takes that priority, since the queue is
// ordered by priority first: one place up from the first normal launch puts it before the last high one, as high.
func (s *Store) Move(id string, where string) (Launch, error) {
	return s.change(id, func(f *queueFile, l *Launch) error {
		if l.State == StateStarting {
			return ErrStarting
		}
		if l.State != StateWaiting {
			return ErrNotWaiting
		}
		list := projectWaiting(*f, l.Dir)
		at := -1
		for i := range list {
			if list[i].Id == l.Id {
				at = i
			}
		}
		if at < 0 {
			return ErrNotWaiting
		}
		to := at
		switch where {
		case MoveUp:
			to = max(at-1, 0)
		case MoveDown:
			to = min(at+1, len(list)-1)
		case MoveTop:
			to = 0
		case MoveBottom:
			to = len(list) - 1
		default:
			return fmt.Errorf("a launch moves up, down, top or bottom, not %q", where)
		}
		if to == at {
			return nil
		}
		passed := list[to]
		if (to < at && priorityRank(passed.Priority) < priorityRank(l.Priority)) || (to > at && priorityRank(passed.Priority) > priorityRank(l.Priority)) {
			l.Priority = passed.Priority
		}
		moved := append(append([]Launch{}, list[:at]...), list[at+1:]...)
		moved = append(moved[:to], append([]Launch{*l}, moved[to:]...)...)
		// The project's waiting launches are numbered again in their new order, above every number given so far.
		seqOf := map[string]int64{}
		for _, m := range moved {
			f.Seq++
			seqOf[m.Id] = f.Seq
		}
		for i := range f.Launches {
			if seq, ok := seqOf[f.Launches[i].Id]; ok {
				f.Launches[i].Seq = seq
			}
		}
		l.Seq = seqOf[l.Id]
		return nil
	})
}

// Remove drops a launch that is not being started, and returns it.
func (s *Store) Remove(id string) (Launch, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	f := s.readLocked()
	i := indexOf(f, id)
	if i < 0 {
		return Launch{}, ErrNotFound
	}
	l := f.Launches[i]
	if l.State == StateStarting {
		return l, ErrStarting
	}
	f.Launches = append(f.Launches[:i], f.Launches[i+1:]...)
	return l, s.writeLocked(f)
}

// Prune drops the launches that started more than keep ago: the window has shown their transition, and their agent is
// one of the agents at work.
func (s *Store) Prune(keep time.Duration) ([]Launch, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	f := s.readLocked()
	cutoff := s.nowMs() - keep.Milliseconds()
	var dropped []Launch
	kept := f.Launches[:0:0]
	for _, l := range f.Launches {
		if l.State == StateStarted && l.StartedAt < cutoff {
			dropped = append(dropped, l)
			continue
		}
		kept = append(kept, l)
	}
	if len(dropped) == 0 {
		return nil, nil
	}
	f.Launches = kept
	return dropped, s.writeLocked(f)
}
