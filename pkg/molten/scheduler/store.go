// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package scheduler

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	logPrefix = "molten: scheduler:"

	// FileName is the priorities' file, in the molten folder of MoltenTerm's data folder: one per computer, not per project.
	FileName = "priorities.json"
	// maxFileBytes bounds what is read: twenty entries are a few kilobytes, so a bigger file is not ours.
	maxFileBytes = 256 << 10
)

// ErrConflict: the list changed since the window read it; it reads it again before it changes it.
var ErrConflict = errors.New("the priorities changed since they were read: read them again")

// Aside is a priorities file the store could not read: it kept it under another name and starts with no priorities, which
// is the order MoltenTerm had before them (FR-MC-057's pattern).
type Aside struct {
	// File is where the unreadable file was kept.
	File string
}

// Store keeps the priorities in one file, written whole, synced and renamed into place, so a crash leaves the old list or
// the new one and never half of one. This process is its only writer: the list is read once and kept.
type Store struct {
	lock    sync.Mutex
	file    string
	now     func() time.Time
	changed func()
	cache   Priorities
	loaded  bool
	// broken: the file could not be read nor moved aside; nothing is written over it.
	broken error
	aside  *Aside
}

// MakeStore keeps the priorities in file.
func MakeStore(file string) *Store {
	return &Store{file: file, now: time.Now}
}

// UseClock replaces the clock; the tests give one.
func (s *Store) UseClock(now func() time.Time) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.now = now
}

// OnChange registers what is told after each write.
func (s *Store) OnChange(changed func()) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.changed = changed
}

func (s *Store) loadLocked() {
	if s.loaded {
		return
	}
	s.loaded = true
	s.cache = Priorities{Version: FileVersion, Entries: []Entry{}}
	info, err := os.Stat(s.file)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	var read Priorities
	if err == nil && info.Size() > maxFileBytes {
		err = fmt.Errorf("the file holds %d bytes, more than %d", info.Size(), maxFileBytes)
	}
	if err == nil {
		var data []byte
		if data, err = os.ReadFile(s.file); err == nil {
			err = json.Unmarshal(data, &read)
		}
	}
	if err == nil && read.Version != FileVersion {
		err = fmt.Errorf("a file of version %d, not %d", read.Version, FileVersion)
	}
	if err == nil {
		err = read.Validate(nil)
	}
	if err != nil {
		s.setAsideLocked(err)
		return
	}
	if read.Entries == nil {
		read.Entries = []Entry{}
	}
	s.cache = read
}

func (s *Store) setAsideLocked(cause error) {
	aside := fmt.Sprintf("%s.corrupt-%d", s.file, s.now().UnixMilli())
	if err := os.Rename(s.file, aside); err != nil {
		s.broken = fmt.Errorf("the priorities' file could not be read (%v) nor moved aside (%v): MoltenTerm writes nothing over it", cause, err)
		log.Printf("%s %v\n", logPrefix, s.broken)
		return
	}
	log.Printf("%s the priorities' file could not be read (%v): it was kept as %s and there are no priorities\n", logPrefix, cause, aside)
	s.aside = &Aside{File: aside}
}

// TakeAside is the file the store set aside when it could not read its own, once.
func (s *Store) TakeAside() (Aside, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.loadLocked()
	if s.aside == nil {
		return Aside{}, false
	}
	taken := *s.aside
	s.aside = nil
	return taken, true
}

// Get is the priorities as they stand.
func (s *Store) Get() Priorities {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.loadLocked()
	return s.cache.Clone()
}

// Set replaces the priorities. base is the UpdatedAt of the list the caller edited: a different one is a conflict. known,
// when given, tells which folders are projects MoltenTerm knows. It returns the list as written.
func (s *Store) Set(next Priorities, base int64, known func(dir string) bool) (Priorities, error) {
	written, wrote, err := s.setOnce(next, base, known)
	if wrote {
		s.tell()
	}
	return written, err
}

func (s *Store) setOnce(next Priorities, base int64, known func(dir string) bool) (Priorities, bool, error) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.loadLocked()
	if s.broken != nil {
		return s.cache.Clone(), false, s.broken
	}
	if s.cache.UpdatedAt != base {
		return s.cache.Clone(), false, ErrConflict
	}
	next = next.Clone()
	next.Version = FileVersion
	if next.Entries == nil {
		next.Entries = []Entry{}
	}
	if err := next.Validate(known); err != nil {
		return s.cache.Clone(), false, err
	}
	written, err := s.writeLocked(next)
	return written, err == nil, err
}

// tell calls what OnChange registered, with no lock held: the store's reader may ask the list again.
func (s *Store) tell() {
	s.lock.Lock()
	changed := s.changed
	s.lock.Unlock()
	if changed != nil {
		changed()
	}
}

// writeLocked stamps the list (strictly after the one it replaces, so that two writes in one millisecond differ), writes it
// to a temporary file, syncs it and renames it into place.
func (s *Store) writeLocked(next Priorities) (Priorities, error) {
	next.UpdatedAt = max(s.now().UnixMilli(), s.cache.UpdatedAt+1)
	if err := os.MkdirAll(filepath.Dir(s.file), 0700); err != nil {
		return s.cache.Clone(), err
	}
	data, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return s.cache.Clone(), err
	}
	tmp := s.file + ".tmp"
	if err := writeSynced(tmp, data); err != nil {
		os.Remove(tmp)
		return s.cache.Clone(), err
	}
	if err := os.Rename(tmp, s.file); err != nil {
		return s.cache.Clone(), err
	}
	syncDir(filepath.Dir(s.file))
	s.cache = next.Clone()
	return next.Clone(), nil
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

func syncDir(dir string) {
	d, err := os.Open(dir)
	if err != nil {
		return
	}
	defer d.Close()
	d.Sync()
}
