// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// The red runs the developer dismissed from the CI/CD panel's queue (#2695), kept per project. A dismissed run is the
// run itself: the next failure of the same workflow on the same branch is another run, and it comes back.

const cicdMasksMax = 200

type cicdMaskFile struct {
	Dismissed map[string]int64 `json:"dismissed"`
}

type CicdMasks struct {
	lock  sync.Mutex
	dir   string
	now   func() time.Time
	cache map[string]map[string]int64
}

// MakeCicdMasks keeps the masks in dir, one file per project; with no folder they live in memory only.
func MakeCicdMasks(dir string) *CicdMasks {
	return &CicdMasks{dir: dir, now: time.Now, cache: map[string]map[string]int64{}}
}

func CicdMasksDir(dataDir string) string {
	return filepath.Join(CacheDir(dataDir), "cicd")
}

func (m *CicdMasks) file(project string) string {
	return filepath.Join(m.dir, projectKey(project)+".json")
}

func (m *CicdMasks) loadLocked(project string) map[string]int64 {
	if loaded, ok := m.cache[project]; ok {
		return loaded
	}
	loaded := map[string]int64{}
	if m.dir != "" {
		var stored cicdMaskFile
		if data, err := os.ReadFile(m.file(project)); err == nil && json.Unmarshal(data, &stored) == nil && stored.Dismissed != nil {
			loaded = stored.Dismissed
		}
	}
	m.cache[project] = loaded
	return loaded
}

// Dismissed is the set of the runs dismissed from the project's queue.
func (m *CicdMasks) Dismissed(project string) map[string]bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	rtn := map[string]bool{}
	for id := range m.loadLocked(project) {
		rtn[id] = true
	}
	return rtn
}

// Dismiss hides a red run from the project's queue until another run of its kind fails; the oldest masks are forgotten
// past cicdMasksMax, runs long gone from every list.
func (m *CicdMasks) Dismiss(project string, id string) error {
	m.lock.Lock()
	defer m.lock.Unlock()
	dismissed := m.loadLocked(project)
	dismissed[id] = m.now().UnixMilli()
	if len(dismissed) > cicdMasksMax {
		type entry struct {
			id string
			at int64
		}
		entries := make([]entry, 0, len(dismissed))
		for key, at := range dismissed {
			entries = append(entries, entry{key, at})
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].at > entries[j].at })
		kept := map[string]int64{}
		for _, e := range entries[:cicdMasksMax] {
			kept[e.id] = e.at
		}
		dismissed = kept
		m.cache[project] = kept
	}
	if m.dir == "" {
		return nil
	}
	if err := os.MkdirAll(m.dir, 0700); err != nil {
		return err
	}
	data, err := json.Marshal(cicdMaskFile{Dismissed: dismissed})
	if err != nil {
		return err
	}
	return writeFileAtomic(m.file(project), data)
}
