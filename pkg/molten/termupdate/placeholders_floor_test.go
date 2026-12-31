// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// placeholderFloor is the highest number a new image may follow, for a session whose images go up to transcript.
func (w *inputWatch) placeholderFloor(blockId string, transcript int, readable bool) (int, bool) {
	base, known := w.placeholderBase(blockId, companion.ImageNumbers{Highest: transcript}, readable)
	return slices.Max(base.From), known
}

// FR-CONV-003 (#3070), AC-7: the floor of the next image is the session's own number. A number that the agent only printed,
// far above, does not raise it when the transcript can be read; the numbers of MoltenTerm's own pastes do, and so do the
// pictures a human pasted and removed, which the watch saw drawn one after the other.
func TestTheFloorIsTheSessionsOwnNumberAndNotWhatTheAgentPrinted(t *testing.T) {
	w := placeholderWatch()
	w.output("b1", []byte("The agent printed [Image #400] in an answer."))
	if floor, known := w.placeholderFloor("b1", 4, true); floor != 4 || !known {
		t.Fatalf("a readable transcript: floor %d, known %v", floor, known)
	}
	if floor, known := w.placeholderFloor("b1", 0, false); floor != 400 || !known {
		t.Fatalf("an unreadable transcript falls back on the highest drawn: floor %d, known %v", floor, known)
	}
	pw := w.watchPlaceholders("b1", above(4))
	pw.Expect("a1")
	w.output("b1", []byte("[Image #5]"))
	pw.Release()
	if floor, _ := w.placeholderFloor("b1", 4, true); floor != 5 {
		t.Fatalf("a number counted for MoltenTerm's own paste is not in the floor: %d", floor)
	}
	w.output("b1", []byte("[Image #6] [Image #7]"))
	if floor, _ := w.placeholderFloor("b1", 4, true); floor != 7 {
		t.Fatalf("pictures drawn one after the other above are not in the floor: %d", floor)
	}
	w.output("b1", []byte("[Image #20]"))
	if floor, _ := w.placeholderFloor("b1", 4, true); floor != 7 {
		t.Fatalf("a number far above raised the floor: %d", floor)
	}
}

func TestTheFloorIsNotKnownForARunTheWatchDidNotHearWhenTheTranscriptCannotBeRead(t *testing.T) {
	w := placeholderWatch()
	w.since = time.Now().UnixMilli() + 3_600_000
	if _, known := w.placeholderFloor("b1", 0, false); known {
		t.Fatal("a floor was given for a run the watch did not hear")
	}
	if _, known := w.placeholderFloor("b1", 3, true); !known {
		t.Fatal("a readable transcript is a floor whatever the watch heard")
	}
}
