// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// stopMark is a clean mark of the stop at the given time, with no transcript, as the store gives it back.
func stopMark(at int64) map[string]any {
	return map[string]any{"at": float64(at)}
}

// storedMark is a mark as the store gives it back: written as JSON, read as JSON, so that its numbers are floats.
func storedMark(t testing.TB, mark cleanMark) map[string]any {
	t.Helper()
	raw, err := json.Marshal(mark.meta())
	if err != nil {
		t.Fatal(err)
	}
	rtn := map[string]any{}
	if err := json.Unmarshal(raw, &rtn); err != nil {
		t.Fatal(err)
	}
	return rtn
}

func writeTranscript(t testing.TB, path string, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

// #3108 (trial round 3): the mark is read back from the store as it was written, whatever the store did to its numbers; one
// that says no time, or a path with no agent, or the bare true an earlier version wrote, is no mark of a stop.
func TestACleanMarkIsReadBackAsItWasWritten(t *testing.T) {
	t.Parallel()
	withFile := cleanMark{At: 1_800_000_005_000, Agent: "claude", Path: "/sessions/one.jsonl", Size: 123_456, Mtime: 1_800_000_004_000}
	for name, want := range map[string]cleanMark{"a transcript known at the stop": withFile, "no transcript known": {At: 1_800_000_005_000}} {
		got, ok := cleanMarkOf(waveobj.MetaMapType{CleanMetaKey: storedMark(t, want)})
		if !ok || got != want {
			t.Errorf("%s: read %+v (%v), want %+v", name, got, ok, want)
		}
		inProcess, ok := cleanMarkOf(waveobj.MetaMapType{CleanMetaKey: want.meta()})
		if !ok || inProcess != want {
			t.Errorf("%s, read before the store ever saved it: %+v (%v), want %+v", name, inProcess, ok, want)
		}
	}
	for name, meta := range map[string]any{
		"the bare true of an earlier version": true,
		"no time":                             map[string]any{"agent": "claude", "path": "/sessions/one.jsonl"},
		"a time of zero":                      map[string]any{"at": float64(0)},
		"a path without its agent":            map[string]any{"at": float64(5), "path": "/sessions/one.jsonl"},
		"a text":                              "yes",
	} {
		if got, ok := cleanMarkOf(waveobj.MetaMapType{CleanMetaKey: meta}); ok {
			t.Errorf("%s was read as a mark of a stop: %+v", name, got)
		}
	}
	if _, ok := cleanMarkOf(waveobj.MetaMapType{}); ok {
		t.Errorf("a terminal with no mark was read as marked")
	}
}

// #3108 (trial round 3): the transcript of a terminal marked clean is carried across the restart for it, and no other: a
// terminal marked with no transcript carries none.
func TestTheStartCarriesTheTranscriptOfEachTerminalMarkedClean(t *testing.T) {
	t.Parallel()
	blocks := []*waveobj.Block{
		ownBlock("b-one", KindMain, waveobj.MetaMapType{CleanMetaKey: storedMark(t, cleanMark{At: 9, Agent: "claude", Path: "/sessions/one.jsonl", Size: 10, Mtime: 8})}),
		ownBlock("b-two", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: storedMark(t, cleanMark{At: 9, Agent: "codex", Path: "/sessions/two.jsonl", Size: 20, Mtime: 7})}),
		ownBlock("b-none", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: stopMark(9)}),
	}
	run := takeUpEarlierRun(blocks, earlierHooks{
		carryProof: func([]string) {},
		unmark:     func(string) error { return nil },
		unchanged:  func(cleanMark) bool { return true },
	})
	want := map[string]carriedTranscript{
		"b-one": {agent: "claude", path: "/sessions/one.jsonl"},
		"b-two": {agent: "codex", path: "/sessions/two.jsonl"},
	}
	if len(run.transcripts) != len(want) || run.transcripts["b-one"] != want["b-one"] || run.transcripts["b-two"] != want["b-two"] {
		t.Errorf("carried %v, want %v", run.transcripts, want)
	}
	if !run.clean["b-none"] {
		t.Errorf("a terminal marked clean with no transcript is still clean: %v", run.clean)
	}
}

// #3108 (third review, point 4): a mark that stays could be read again by a later start, for a terminal a human typed in
// since. A mark whose removal failed is trusted for nothing: not carried into the input watch, not clean, no transcript.
func TestAMarkThatCouldNotBeRemovedIsNeverTrusted(t *testing.T) {
	t.Parallel()
	blocks := []*waveobj.Block{
		ownBlock("b-stuck", KindMain, waveobj.MetaMapType{CleanMetaKey: storedMark(t, cleanMark{At: 9, Agent: "claude", Path: "/sessions/stuck.jsonl", Size: 1, Mtime: 1})}),
		ownBlock("b-fine", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: stopMark(9)}),
	}
	var carried []string
	run := takeUpEarlierRun(blocks, earlierHooks{
		carryProof: func(ids []string) { carried = append(carried, ids...) },
		unmark: func(blockId string) error {
			if blockId == "b-stuck" {
				return errors.New("the store did not answer")
			}
			return nil
		},
		unchanged: func(cleanMark) bool { return true },
	})
	if !slices.Equal(carried, []string{"b-fine"}) || run.clean["b-stuck"] || !run.clean["b-fine"] {
		t.Errorf("carried %v, clean %v: only the mark that was removed is taken up", carried, run.clean)
	}
	if _, has := run.transcripts["b-stuck"]; has {
		t.Errorf("the transcript of a terminal whose mark stays was carried: %v", run.transcripts)
	}
	if len(run.blocks) != 2 {
		t.Errorf("%d terminals in the earlier run, want both: the sweep gives the stuck one back", len(run.blocks))
	}
}

// #3108 (third review, point 4): a terminal whose transcript changed after the stop, or whose mark is the bare true of an
// earlier version or has no time, is no clean terminal: it is not carried into the input watch, and the sweep gives it back.
func TestATerminalThatChangedAfterTheStopIsNotTrusted(t *testing.T) {
	t.Parallel()
	blocks := []*waveobj.Block{
		ownBlock("b-changed", KindMain, waveobj.MetaMapType{CleanMetaKey: storedMark(t, cleanMark{At: 9, Agent: "claude", Path: "/sessions/changed.jsonl", Size: 1, Mtime: 1})}),
		ownBlock("b-bare", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: true}),
		ownBlock("b-timeless", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: map[string]any{"agent": "claude"}}),
		ownBlock("b-still", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: stopMark(9)}),
	}
	var carried, unmarked []string
	run := takeUpEarlierRun(blocks, earlierHooks{
		carryProof: func(ids []string) { carried = append(carried, ids...) },
		unmark: func(blockId string) error {
			unmarked = append(unmarked, blockId)
			return nil
		},
		unchanged: func(mark cleanMark) bool { return mark.Path != "/sessions/changed.jsonl" },
	})
	if !slices.Equal(carried, []string{"b-still"}) {
		t.Errorf("carried %v, want only the terminal nothing changed in", carried)
	}
	if run.clean["b-changed"] || run.clean["b-bare"] || run.clean["b-timeless"] || !run.clean["b-still"] {
		t.Errorf("clean %v", run.clean)
	}
	if len(run.transcripts) != 0 {
		t.Errorf("carried the transcripts %v: none of the terminals taken up had one", run.transcripts)
	}
	if want := []string{"b-changed", "b-bare", "b-timeless", "b-still"}; !slices.Equal(unmarked, want) {
		t.Errorf("unmarked %v, want every mark removed, trusted or not: %v", unmarked, want)
	}
}

// #3108 (trial round 3): two terminals marked with one transcript cannot be told apart: it is carried for neither, so that
// neither reads the other's agent as its own.
func TestATranscriptTwoMarksNameIsCarriedForNeither(t *testing.T) {
	t.Parallel()
	one := storedMark(t, cleanMark{At: 9, Agent: "claude", Path: "/sessions/shared.jsonl", Size: 5, Mtime: 4})
	blocks := []*waveobj.Block{
		ownBlock("b-first", KindMain, waveobj.MetaMapType{CleanMetaKey: one}),
		ownBlock("b-second", KindBrainstorm, waveobj.MetaMapType{CleanMetaKey: one}),
	}
	run := takeUpEarlierRun(blocks, earlierHooks{
		carryProof: func([]string) {},
		unmark:     func(string) error { return nil },
		unchanged:  func(cleanMark) bool { return true },
	})
	if len(run.transcripts) != 0 {
		t.Errorf("carried %v for two terminals that name one transcript", run.transcripts)
	}
}

// #3108 (third review, point 4): the file of a mark is the one it was, as it stood at the stop. One that grew, was written
// again, is gone, or whose mark says it changed after the stop itself, is not.
func TestTheTranscriptOfAMarkMustStandAsItDidAtTheStop(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "session.jsonl")
	writeTranscript(t, path, "{\"type\":\"user\"}\n")
	stamp := statTranscript("claude", path)
	if stamp.Path != path || stamp.Size != int64(len("{\"type\":\"user\"}\n")) || stamp.Mtime == 0 {
		t.Fatalf("stamp %+v", stamp)
	}
	mark := cleanMark{At: stamp.Mtime + 1_000, Agent: "claude", Path: path, Size: stamp.Size, Mtime: stamp.Mtime}
	if !transcriptUnchanged(mark) {
		t.Fatalf("a file as it stood at the stop was read as changed")
	}
	if !transcriptUnchanged(cleanMark{At: 1}) {
		t.Errorf("a mark with no transcript has nothing to compare, and holds")
	}
	for name, change := range map[string]func(m *cleanMark){
		"a file that changed after the stop time of its own mark": func(m *cleanMark) { m.At = stamp.Mtime - 1 },
		"a file of another size":                                  func(m *cleanMark) { m.Size++ },
	} {
		bad := mark
		change(&bad)
		if transcriptUnchanged(bad) {
			t.Errorf("%s was trusted", name)
		}
	}
	later := time.UnixMilli(stamp.Mtime).Add(time.Minute)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
	if transcriptUnchanged(mark) {
		t.Errorf("a file written again after the stop was trusted")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if transcriptUnchanged(mark) {
		t.Errorf("a file that is gone was trusted")
	}
	if got := statTranscript("claude", filepath.Dir(path)); got.Path != "" {
		t.Errorf("a folder was read as a transcript: %+v", got)
	}
}
