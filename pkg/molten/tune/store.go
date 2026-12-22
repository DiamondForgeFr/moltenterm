// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package tune

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
)

// What MoltenTerm keeps for the tune of a project, in one small file beside the project's local CI records: the answers the
// developer gave, what the nudge last compared, and the nudges already seen. It holds no duration, no figure of a run and no
// measure: those are the runs' own records, which are read, never copied.

const (
	StateVersion = 1
	// FileName is the file's name in the project's folder of the local CI.
	FileName = "tune.json"
	// MaxStateBytes bounds what is read.
	MaxStateBytes = 1 << 20
	// MaxMarks bounds the answers kept; the oldest go first.
	MaxMarks = 200
)

// Baseline is what the nudge compares the present with: the repository's visibility and the machines GitHub listed, as of
// the last time the developer answered a nudge (the first read sets it, without a nudge).
type Baseline struct {
	Set        bool   `json:"set"`
	Visibility string `json:"visibility,omitempty"`
	// RunnersSet says Runners was read; a project's machine is present when GitHub lists a runner under its label.
	RunnersSet bool            `json:"runnersset,omitempty"`
	Runners    map[string]bool `json:"runners,omitempty"`
}

// State is the file.
type State struct {
	Version  int              `json:"version"`
	Marks    map[string]Mark  `json:"marks"`
	Baseline Baseline         `json:"baseline"`
	Seen     map[string]int64 `json:"seen"`
}

func emptyState() State {
	return State{Version: StateVersion, Marks: map[string]Mark{}, Seen: map[string]int64{}}
}

// ReadState reads the file. A file that is missing, unreadable, too big, not JSON or of another version is an empty one:
// nothing fails, and the developer is asked again.
func ReadState(path string) State {
	if path == "" {
		return emptyState()
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > MaxStateBytes {
		return emptyState()
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return emptyState()
	}
	var read State
	if err := json.Unmarshal(raw, &read); err != nil || read.Version != StateVersion {
		return emptyState()
	}
	if read.Marks == nil {
		read.Marks = map[string]Mark{}
	}
	if read.Seen == nil {
		read.Seen = map[string]int64{}
	}
	return read
}

// WriteState writes the file through a temporary file and a rename: a reader sees the old file or the new one, never half
// of one.
func WriteState(path string, s State) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	s.Version = StateVersion
	s.Marks = boundedMarks(s.Marks)
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return fileutil.AtomicWriteFile(path, raw, 0o600)
}

func boundedMarks(marks map[string]Mark) map[string]Mark {
	if len(marks) <= MaxMarks {
		return marks
	}
	ids := make([]string, 0, len(marks))
	for id := range marks {
		ids = append(ids, id)
	}
	slices.SortFunc(ids, func(a string, b string) int {
		switch {
		case marks[a].At > marks[b].At:
			return -1
		case marks[a].At < marks[b].At:
			return 1
		}
		return 0
	})
	rtn := map[string]Mark{}
	for _, id := range ids[:MaxMarks] {
		rtn[id] = marks[id]
	}
	return rtn
}
