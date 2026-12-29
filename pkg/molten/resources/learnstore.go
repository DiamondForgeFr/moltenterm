// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package resources

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
)

// LearnerSaveEvery is how rarely the learned shares are written: a look is taken every few seconds while the companion
// shows, and a file rewritten that often would be work for nothing.
const LearnerSaveEvery = time.Minute

// ReadLearned reads the file. A file that is missing, unreadable, too big, not JSON or of another version is an empty one:
// learning starts again, and nothing fails.
func ReadLearned(path string) Learned {
	empty := Learned{Version: LearnedVersion}
	if path == "" {
		return empty
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > MaxLearnedBytes {
		return empty
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return empty
	}
	var read Learned
	if err := json.Unmarshal(raw, &read); err != nil || read.Version != LearnedVersion {
		return empty
	}
	return read.bounded()
}

// WriteLearned writes the file, bounded, through a temporary file and a rename: a reader sees the old file or the new one,
// never half of one.
func WriteLearned(path string, l Learned) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.Marshal(l.bounded())
	if err != nil {
		return err
	}
	return fileutil.AtomicWriteFile(path, raw, 0o600)
}

// Learner keeps what this computer learned of its agents: the shares of the budget, in memory and in the file. It looks at
// nothing by itself: the Reader gives it a look each time somebody asks for the budget, and the broker a run each time a
// heavy command ends. A learner whose path is empty keeps everything in memory only.
type Learner struct {
	path  func() string
	now   func() time.Time
	write func(path string, l Learned) error

	lock   sync.Mutex
	from   string
	tally  *Tally
	saved  int64
	dirty  bool
	failed bool
}

// MakeLearner is a Learner of the file path() names. path is asked each time, since the data folder is only known once
// wavesrv has started; now is the clock the saves are spaced by.
func MakeLearner(path func() string, now func() time.Time) *Learner {
	return &Learner{path: path, now: now, write: WriteLearned}
}

// loadedLocked reads the file the first time, and again when the path changed.
func (l *Learner) loadedLocked() {
	path := ""
	if l.path != nil {
		path = l.path()
	}
	if l.tally != nil && path == l.from {
		return
	}
	l.from = path
	l.tally = MakeTally(ReadLearned(path))
	l.dirty, l.failed = false, false
}

// Note takes a look.
func (l *Learner) Note(look Look) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.loadedLocked()
	if l.tally.Note(look) {
		l.dirty = true
	}
	l.saveLocked(false)
}

// NoteRun counts a heavy command that ended.
func (l *Learner) NoteRun(done HeavyDone) {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.loadedLocked()
	if l.tally.NoteRun(done) {
		l.dirty = true
	}
	l.saveLocked(false)
}

// Shares are what has been learned, as the budget reads it at the moment now.
func (l *Learner) Shares(now int64) Shares {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.loadedLocked()
	return l.tally.Learned().Shares(now)
}

// RunMs is how long a heavy command of this kind takes on this computer, in milliseconds: the median of its last runs at
// every width, 0 when none was learned (#2986: the queue's expected start).
func (l *Learner) RunMs(kind string) int64 {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.loadedLocked()
	return l.tally.Learned().MedianRunMs(kind)
}

// Flush writes what changed since the last save, now.
func (l *Learner) Flush() {
	l.lock.Lock()
	defer l.lock.Unlock()
	l.saveLocked(true)
}

func (l *Learner) saveLocked(force bool) {
	if !l.dirty || l.from == "" {
		return
	}
	at := l.now().UnixMilli()
	if !force && at-l.saved >= 0 && at-l.saved < LearnerSaveEvery.Milliseconds() {
		return
	}
	if err := l.write(l.from, l.tally.Learned()); err != nil {
		// One line a failure, not one a look: a folder that cannot be written would be told every few seconds.
		if !l.failed {
			log.Printf("molten: resources: cannot keep what was learned: %v\n", err)
		}
		l.failed = true
		l.saved = at
		return
	}
	l.failed, l.dirty, l.saved = false, false, at
}
