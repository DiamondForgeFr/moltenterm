// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package prexplain

import (
	"sort"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/milestones"
)

// Entry is one text as the store keeps it, keyed by repository, pull request, head commit, hash of the text read
// (hashOf) and language. An entry with no Title is a try that failed: FailedAt (Unix ms), Reason and Retry say how.
type Entry struct {
	Repo   string `json:"repo"`
	Number int    `json:"number"`
	Head   string `json:"head"`
	Hash   string `json:"hash"`
	Lang   string `json:"lang"`
	Title  string `json:"title,omitempty"`
	Goal   string `json:"goal,omitempty"`
	Done   string `json:"done,omitempty"`
	Tech   Tech   `json:"tech,omitempty"`

	FailedAt int64  `json:"failedat,omitempty"`
	Reason   string `json:"reason,omitempty"`
	Retry    bool   `json:"retry,omitempty"`
	At       int64  `json:"at"`
}

// StoreFile is what is kept on disk: the texts and failures, when the automatic runs of the last hour started (Unix ms)
// and the day's count of them.
type StoreFile struct {
	Version int     `json:"version"`
	Entries []Entry `json:"entries"`
	Hour    []int64 `json:"hour,omitempty"`
	Day     string  `json:"day,omitempty"`
	Runs    int     `json:"runs,omitempty"`
}

func (e *Entry) key() entryKey {
	return entryKey{repo: e.Repo, number: e.Number, head: e.Head, hash: e.Hash, lang: e.Lang}
}

// loadLocked reads the store once. What it holds is read again like anything from outside: a text that no longer holds
// to the shape, or a key that is not one, is dropped.
func (s *Service) loadLocked() {
	if s.loaded {
		return
	}
	s.loaded = true
	if s.env.Load == nil {
		return
	}
	file := s.env.Load()
	if file.Version != storeVersion {
		return
	}
	for i := range file.Entries {
		e := file.Entries[i]
		e.Lang = milestones.CleanLang(e.Lang)
		if !validRepo(e.Repo) || e.Number <= 0 || e.Lang == "" || !validOid(e.Head) || !validHash(e.Hash) {
			continue
		}
		if e.Title != "" {
			clean, ok := cleanEntryText(e)
			if !ok {
				continue
			}
			e = clean
			e.FailedAt, e.Reason, e.Retry = 0, "", false
		} else if e.FailedAt <= 0 || !knownReason(e.Reason) {
			continue
		}
		s.entries[e.key()] = &e
	}
	for _, at := range file.Hour {
		if at > 0 {
			s.hour = append(s.hour, time.UnixMilli(at))
		}
	}
	s.day, s.dayRuns = file.Day, max(0, file.Runs)
}

func knownReason(reason string) bool {
	switch reason {
	case ReasonAgent, ReasonNoForge, ReasonNetwork, ReasonTimeout, ReasonRun, ReasonInvalid, ReasonTooLarge, ReasonBusy:
		return true
	}
	return false
}

// fileLocked is the store as it is now, with a number that orders it among the others.
func (s *Service) fileLocked() (StoreFile, int64) {
	s.rev++
	file := StoreFile{Version: storeVersion, Entries: sortedEntries(s.entries), Day: s.day, Runs: s.dayRuns}
	for _, at := range s.hour {
		file.Hour = append(file.Hour, at.UnixMilli())
	}
	return file, s.rev
}

// persist keeps a store unless a later one was kept already.
func (s *Service) persist(file StoreFile, rev int64) {
	if s.env.Save == nil {
		return
	}
	s.saveLock.Lock()
	defer s.saveLock.Unlock()
	if rev <= s.saved {
		return
	}
	s.saved = rev
	s.env.Save(file)
}

func (s *Service) trimLocked() {
	if len(s.entries) <= maxEntries {
		return
	}
	all := make([]entryKey, 0, len(s.entries))
	for key := range s.entries {
		all = append(all, key)
	}
	sort.Slice(all, func(i, j int) bool { return s.entries[all[i]].At < s.entries[all[j]].At })
	for _, key := range all[:len(all)-maxEntries] {
		delete(s.entries, key)
	}
}

// claim takes the cap's room for an automatic run (the developer's click takes none), marks the run as writing and
// returns the store with the counts that include it, to keep before the agent starts: a crash or a quit during the run
// still spends its place. Two runs that both saw room for one more are told apart here: the one refused ends having asked
// nothing, so it gives its try back.
func (s *Service) claim(j *job) (StoreFile, int64, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	now := s.now()
	if !j.explicit {
		if s.cappedLocked(now) {
			s.refundAheadLocked(j)
			return StoreFile{}, 0, false
		}
		s.dayRuns++
		s.hour = append(s.hour, now)
		j.placed, j.placedAt, j.placedDay = true, now, s.day
	}
	j.writing, j.changed = true, true
	file, rev := s.fileLocked()
	return file, rev, true
}

// stopsForOff: the explanations were turned off while the run went, and nobody asked this one by a click: it ends before
// it spends anything more. The click is the developer's own and goes on whatever the setting says. The setting is read
// before the lock is taken: it reads the client's record, which the service's lock must not wait for.
func (s *Service) stopsForOff(j *job) bool {
	if s.explainOn() {
		return false
	}
	s.lock.Lock()
	defer s.lock.Unlock()
	return !j.explicit
}

// stopCleanly ends a run that was stopped for the setting: its place in the cap is given back when it took one, and its try
// when it was a run ahead, and no failure is told. A run at this point has asked the agent nothing.
func (s *Service) stopCleanly(j *job) {
	s.lock.Lock()
	s.releaseLocked(j)
	s.refundAheadLocked(j)
	end := s.settleLocked(j, nil, nil)
	s.lock.Unlock()
	s.tell(j, end)
}

// releaseLocked gives back the place a run took in the cap: the moment it was counted at, and the day's count when the day
// has not turned since.
func (s *Service) releaseLocked(j *job) {
	if !j.placed {
		return
	}
	j.placed = false
	for i, at := range s.hour {
		if at.Equal(j.placedAt) {
			s.hour = append(s.hour[:i], s.hour[i+1:]...)
			break
		}
	}
	if s.day == j.placedDay && s.dayRuns > 0 {
		s.dayRuns--
	}
	j.writing = false
}

// adopt notes what a read found, and tells what the run does next: stepHave when the text of this head and content is
// there already, stepSkip when an automatic run must not try again yet, stepWrite otherwise.
const (
	stepHave = iota
	stepSkip
	stepWrite
)

// adopt also ends a read-only run, in the same hold of the lock as the one in which it finds that no click turned it into
// a run that writes: a click that comes after finds no run and starts its own.
func (s *Service) adopt(j *job, src *sources) (entryKey, int, *ended) {
	s.lock.Lock()
	defer s.lock.Unlock()
	pr := s.prLocked(j.pk, s.now())
	before := pr.snap
	pr.snap = &snapshot{head: src.head, hash: src.hash, at: s.now()}
	pr.readFail = nil
	if before == nil || before.head != src.head || before.hash != src.hash {
		j.changed = true
	}
	if before != nil && before.head != src.head {
		pr.replaced(before.head, src.head)
	}
	if j.readOnly {
		return entryKey{}, stepHave, s.settleLocked(j, nil, nil)
	}
	key := entryKey{repo: j.pk.repo, number: j.pk.number, head: src.head, hash: src.hash, lang: j.lang}
	if e := s.entries[key]; e != nil {
		if e.Title != "" {
			return key, stepHave, nil
		}
		if !j.explicit && e.FailedAt > 0 && (!e.Retry || s.now().Sub(time.UnixMilli(e.FailedAt)) < retryFailed) {
			return key, stepSkip, nil
		}
	}
	return key, stepWrite, nil
}

// ended is what an ended run keeps and tells, once the lock is let go.
type ended struct {
	file   StoreFile
	rev    int64
	signal bool
}

// finish ends a run once: it stores the text or the failure, frees the pull request and tells the windows when what
// they show may have changed.
func (s *Service) finish(j *job, entry *Entry, fail *failure) {
	s.lock.Lock()
	end := s.settleLocked(j, entry, fail)
	s.lock.Unlock()
	s.tell(j, end)
}

// tell keeps the store of an ended run and publishes its signal.
func (s *Service) tell(j *job, end *ended) {
	if end == nil {
		return
	}
	s.persist(end.file, end.rev)
	if end.signal && s.env.Publish != nil {
		s.env.Publish(Signal{Repo: j.pk.repo, Number: j.pk.number, Rev: end.rev})
	}
}

// settleLocked ends a run once. A run that only reads tells no failure: nothing was asked of it. It returns nil when the
// run was over already.
func (s *Service) settleLocked(j *job, entry *Entry, fail *failure) *ended {
	if j.settled {
		return nil
	}
	if j.readOnly {
		fail = nil
	}
	j.settled = true
	pr := s.prLocked(j.pk, s.now())
	if pr.run == j {
		pr.run = nil
	}
	s.jobs--
	// A window that asked by a click shows "being written" from that click on: it hears of the end of the run, even when
	// the run found nothing to change.
	if j.explicit {
		j.changed = true
	}
	switch {
	case entry != nil:
		s.entries[entry.key()] = entry
		pr.readFail = nil
		j.changed = true
	case fail != nil:
		j.changed = true
		if key, ok := s.failKeyLocked(j, pr); ok {
			s.entries[key] = &Entry{
				Repo: key.repo, Number: key.number, Head: key.head, Hash: key.hash, Lang: key.lang,
				FailedAt: fail.at.UnixMilli(), Reason: fail.reason, Retry: fail.retry, At: fail.at.UnixMilli(),
			}
		} else {
			pr.readFail = fail
		}
	}
	s.trimLocked()
	file, rev := s.fileLocked()
	return &ended{file: file, rev: rev, signal: j.changed}
}

// failKeyLocked is the key a failure of this run is kept under: known once the sources were read, and only for a failure
// of the writing, which asking again on the same head and content can mend. A failure to read the sources has no key.
func (s *Service) failKeyLocked(j *job, pr *prState) (entryKey, bool) {
	if !j.writing || pr.snap == nil {
		return entryKey{}, false
	}
	return entryKey{repo: j.pk.repo, number: j.pk.number, head: pr.snap.head, hash: pr.snap.hash, lang: j.lang}, true
}
