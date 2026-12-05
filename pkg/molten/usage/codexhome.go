// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package usage

import (
	"bytes"
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The global Codex reading (FR-SHELL-029, #2074): the plan is the account's, not a terminal's, so Brokk shows it in
// every workspace, with no Codex terminal open. It reads the last `rate_limits` Codex wrote into its newest rollouts,
// only their ends and only their token_count lines, else Codex's app-server.
//
// A CodexHomeReader keeps where it stopped in each of those rollouts (#2841): a pass reads only what Codex appended
// since the previous one, and a rollout that did not grow is not even opened.

const (
	// The newest rollouts by change time: a long session resumed today keeps its first day's folder.
	codexHomeFiles = 4
	// Only the end of a rollout is read; a token_count follows every model reply, so its last one sits there.
	codexHomeTailBytes = 8 * 1024 * 1024
	// Rollouts walked at most, so that a huge archive never holds the read.
	codexHomeMaxEntries = 50000
	// A home reading older than this lets the app-server read a fresher one, within its own limits.
	codexGlobalFreshAfter = time.Hour
)

var codexTokenCountMarker = []byte(`"token_count"`)

// CodexHomeDir is Codex's folder on this computer: CODEX_HOME, else ~/.codex; "" when there is none.
func CodexHomeDir() string {
	home, _ := os.UserHomeDir()
	dir := molten.CodexHome(molten.AgentEnv{Home: home, Getenv: os.Getenv})
	if dir == "" {
		return ""
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return ""
	}
	return dir
}

type codexRollout struct {
	path     string
	modified time.Time
	size     int64
	info     os.FileInfo
}

// keepNewest keeps the codexHomeFiles newest rollouts, newest first; of two with the same time, the one met first.
func keepNewest(files []codexRollout, c codexRollout) []codexRollout {
	at := len(files)
	for i := range files {
		if files[i].modified.Before(c.modified) {
			at = i
			break
		}
	}
	if at >= codexHomeFiles {
		return files
	}
	if len(files) < codexHomeFiles {
		files = append(files, codexRollout{})
	}
	copy(files[at+1:], files[at:len(files)-1])
	files[at] = c
	return files
}

// newestCodexRollouts walks the folder and returns its newest rollouts and how many entries it visited.
func newestCodexRollouts(home string) ([]codexRollout, int) {
	var files []codexRollout
	entries := 0
	for _, sub := range []string{"sessions", "archived_sessions"} {
		root := filepath.Join(home, sub)
		filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				if path == root {
					return fs.SkipAll
				}
				return nil
			}
			entries++
			if entries > codexHomeMaxEntries {
				return fs.SkipAll
			}
			if d.IsDir() || d.Type()&fs.ModeSymlink != 0 {
				return nil
			}
			name := d.Name()
			if !strings.HasPrefix(name, "rollout-") || !strings.HasSuffix(name, ".jsonl") {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			files = keepNewest(files, codexRollout{path: path, modified: info.ModTime(), size: info.Size(), info: info})
			return nil
		})
	}
	return files, entries
}

type codexTokenCount struct {
	Timestamp string `json:"timestamp"`
	Payload   struct {
		Type       string `json:"type"`
		RateLimits any    `json:"rate_limits"`
	} `json:"payload"`
}

type codexTimedLimits struct {
	id         string
	rateLimits any
	at         int64
}

// parseTokenCount reads a line only when it names a token_count: the rest of a rollout is the conversation, never parsed.
func parseTokenCount(line []byte) (codexTimedLimits, bool) {
	if !bytes.Contains(line, codexTokenCountMarker) {
		return codexTimedLimits{}, false
	}
	var rec codexTokenCount
	if json.Unmarshal(line, &rec) != nil || rec.Payload.Type != "token_count" {
		return codexTimedLimits{}, false
	}
	at := int64(0)
	if t, err := time.Parse(time.RFC3339Nano, rec.Timestamp); err == nil {
		at = t.UnixMilli()
	}
	limits := codexTimedLimits{rateLimits: rec.Payload.RateLimits, at: at}
	if bucket, ok := rec.Payload.RateLimits.(map[string]any); ok {
		limits.id = looseText(bucket, "limit_id", "limitId")
	}
	return limits, true
}

// codexRolloutState is what a pass keeps of one rollout: where the next one starts, and the latest token_count of each
// bucket it read, which is all the merge of the rollouts needs.
type codexRolloutState struct {
	info os.FileInfo
	// read: the rollout was read at least once, up to size.
	read bool
	size int64
	// offset: the start of the first line not read yet.
	offset int64
	// skipping: offset is inside a line (the tail window started in one): its rest is passed over.
	skipping bool
	records  []codexTimedLimits
	noLimits bool
}

// add keeps the latest record of its bucket by the record's own time, a later line winning a tie, as the merge of every
// record in time order would.
func (s *codexRolloutState) add(rec codexTimedLimits) {
	if rec.rateLimits == nil {
		s.noLimits = true
		return
	}
	for i := range s.records {
		if s.records[i].id == rec.id {
			if rec.at >= s.records[i].at {
				s.records[i] = rec
			}
			return
		}
	}
	if len(s.records) >= maxCodexBuckets {
		oldest := 0
		for i := range s.records {
			if s.records[i].at < s.records[oldest].at {
				oldest = i
			}
		}
		s.records = append(s.records[:oldest], s.records[oldest+1:]...)
	}
	s.records = append(s.records, rec)
}

// CodexHomeStats counts what a CodexHomeReader did: the passes, the entries they walked, the rollouts they opened and
// the bytes they read (the measure of #2841's before and after).
type CodexHomeStats struct {
	Passes  int64
	Walked  int64
	Opened  int64
	Bytes   int64
	Skipped int64
}

// CodexHomeReader reads the plan limits Codex last wrote in its folder, pass after pass.
type CodexHomeReader struct {
	lock  sync.Mutex
	home  string
	files map[string]*codexRolloutState
	stats CodexHomeStats
}

func MakeCodexHomeReader() *CodexHomeReader {
	return &CodexHomeReader{files: map[string]*codexRolloutState{}}
}

// Stats is what the reader did so far.
func (r *CodexHomeReader) Stats() CodexHomeStats {
	r.lock.Lock()
	defer r.lock.Unlock()
	return r.stats
}

// ReadCodexHomeLimits reads the plan limits Codex last wrote in its folder: the latest record of each bucket across
// its newest rollouts, by the records' own time. ok is false when the folder holds no rollout. It reads every rollout's
// tail; a reader that lives across passes (CodexHomeReader) reads only what was appended.
func ReadCodexHomeLimits(home string) (CodexTranscriptLimits, bool) {
	return MakeCodexHomeReader().Read(home)
}

// Read is one pass: the latest record of each bucket across the folder's newest rollouts, by the records' own time.
func (r *CodexHomeReader) Read(home string) (CodexTranscriptLimits, bool) {
	if home == "" {
		return CodexTranscriptLimits{}, false
	}
	r.lock.Lock()
	defer r.lock.Unlock()
	if r.home != home {
		r.home, r.files = home, map[string]*codexRolloutState{}
	}
	files, walked := newestCodexRollouts(home)
	r.stats.Passes++
	r.stats.Walked += int64(walked)
	if len(files) == 0 {
		r.files = map[string]*codexRolloutState{}
		return CodexTranscriptLimits{}, false
	}
	keep := make(map[string]bool, len(files))
	for _, f := range files {
		keep[f.path] = true
		r.refresh(f)
	}
	for path := range r.files {
		if !keep[path] {
			delete(r.files, path)
		}
	}
	return r.merge(files), true
}

// refresh reads what a rollout gained since the previous pass: from where it stopped, the last codexHomeTailBytes at
// most. A rollout that is another file now, or shorter, is read as a new one.
func (r *CodexHomeReader) refresh(f codexRollout) {
	st := r.files[f.path]
	if st != nil && (!os.SameFile(st.info, f.info) || f.size < st.offset) {
		st = nil
	}
	if st == nil {
		st = &codexRolloutState{info: f.info}
		r.files[f.path] = st
		if f.size > codexHomeTailBytes {
			// The first line of the window is most likely cut.
			st.offset, st.skipping = f.size-codexHomeTailBytes, true
		}
	}
	if st.read && st.size == f.size {
		r.stats.Skipped++
		return
	}
	st.read, st.size = true, f.size
	if f.size-st.offset > codexHomeTailBytes {
		st.offset, st.skipping = f.size-codexHomeTailBytes, true
	}
	n := f.size - st.offset
	if n <= 0 {
		return
	}
	file, err := os.Open(f.path)
	if err != nil {
		st.read = false
		return
	}
	defer file.Close()
	r.stats.Opened++
	buf := make([]byte, n)
	got, _ := file.ReadAt(buf, st.offset)
	r.stats.Bytes += int64(got)
	if got == 0 {
		st.read = false
		return
	}
	data := buf[:got]
	if st.skipping {
		nl := bytes.IndexByte(data, '\n')
		if nl < 0 {
			st.offset += int64(got)
			return
		}
		data = data[nl+1:]
		st.offset += int64(nl + 1)
		st.skipping = false
	}
	end := bytes.LastIndexByte(data, '\n') + 1
	for lines := data[:end]; len(lines) > 0; {
		line := lines
		if nl := bytes.IndexByte(lines, '\n'); nl >= 0 {
			line, lines = lines[:nl], lines[nl+1:]
		} else {
			lines = nil
		}
		if rec, ok := parseTokenCount(line); ok {
			st.add(rec)
		}
	}
	st.offset += int64(end)
	// The last line may be half-written: it counts when it already reads, and is read again whole once it is complete
	// (a record kept twice is the same record).
	if rec, ok := parseTokenCount(data[end:]); ok {
		st.add(rec)
	}
}

// merge adds the rollouts' records in the order of their own time; records of the same time keep the rollouts' order,
// newest rollout first.
func (r *CodexHomeReader) merge(files []codexRollout) CodexTranscriptLimits {
	var all []codexTimedLimits
	noLimits := false
	for _, f := range files {
		st := r.files[f.path]
		if st == nil {
			continue
		}
		all = append(all, st.records...)
		noLimits = noLimits || st.noLimits
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].at < all[j].at })
	var lim CodexTranscriptLimits
	lim.NoLimits = noLimits
	for _, rec := range all {
		lim.Add(rec.rateLimits, rec.at)
	}
	return lim
}

// HomeStats is what the global passes read so far.
func (cu *CodexUsage) HomeStats() CodexHomeStats {
	return cu.homeReader.Stats()
}

// ReadGlobal reads Codex's plan limits for the whole app: the home's latest reading while its windows hold, else, or
// when it is over an hour old, the app-server within its limits (a process only when ctx allows one). A reading past
// its reset that nothing replaces gives "expired".
func (cu *CodexUsage) ReadGlobal(ctx context.Context, home string) (UsageSnapshot, error) {
	now := cu.now()
	nowMs := now.UnixMilli()
	lim, ok := cu.homeReader.Read(home)
	snap, err := cu.transcriptSnapshot(lim, ok)
	homeLive := err == nil && live(&snap, nowMs)
	if err == nil && !homeLive {
		err = Unavailable(ReasonExpired)
	}
	if homeLive && nowMs-snap.ReadAt <= codexGlobalFreshAfter.Milliseconds() {
		return snap, nil
	}
	cached, reason, run := cu.decide(false, !processAllowed(ctx) || !CanFetch(ctx), now)
	if run {
		app, appErr := cu.readAppServer(ctx)
		if appErr == nil {
			cached = &app
		} else {
			reason = ReasonOf(appErr)
		}
	}
	if live(cached, nowMs) && (!homeLive || cached.ReadAt > snap.ReadAt) {
		return *cached, nil
	}
	if homeLive {
		return snap, nil
	}
	if ReasonOf(err) == ReasonWaiting && reason != "" {
		return UsageSnapshot{}, Unavailable(reason)
	}
	return UsageSnapshot{}, err
}
