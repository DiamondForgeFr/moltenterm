// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"testing"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

func quietWatch() *inputWatch {
	return makeInputWatch(func(string) (molten.AgentRunInfo, bool) { return molten.AgentRunInfo{}, false }, func(string) bool { return true })
}

// #3108 (AC-9): a terminal is proved to hold nothing of a human when the watch saw every input since the terminal
// opened and all of it was MoltenTerm's own or a terminal's automatic report. That is what lets a session left close
// its terminal.
func TestNoHumanInputProofHoldsForMoltenTermsOwnInputAlone(t *testing.T) {
	t.Parallel()
	w := quietWatch()
	opened := w.since + 1
	if !w.noHumanInput("b1", opened) {
		t.Fatal("a terminal that took no input has no human in it")
	}
	// What MoltenTerm types (the command line that starts the agent, then the messages) is declared before it is sent.
	w.expectOwn("b1", []byte("claude --permission-mode default\r"))
	w.input("b1", []byte("claude --permission-mode default\r"))
	// What a terminal sends back by itself: focus reports, cursor positions, device attributes, colour replies, mouse
	// reports.
	for _, reply := range []string{"\x1b[I", "\x1b[O", "\x1b[12;40R", "\x1b[?62;4c", "\x1b]11;rgb:0000/0000/0000\x07", "\x1b]11;rgb:0000/0000/0000\x1b\\", "\x1b[<0;10;5M", "\x1b[?2004;1$y", "\x1b[I\x1b[12;40R"} {
		w.input("b1", []byte(reply))
	}
	if !w.noHumanInput("b1", opened) {
		t.Fatal("MoltenTerm's own input and a terminal's own reports made a human of nothing")
	}
}

// #3108 (AC-9): the proof fails on any key or paste that MoltenTerm did not declare, on a terminal that opened before the
// watch (a restart of wavesrv forgets what it saw), and on a terminal the watch never knew.
func TestNoHumanInputProofFailsWhenAHumanMayHaveTyped(t *testing.T) {
	t.Parallel()
	for name, keys := range map[string][]byte{
		"a letter":                          []byte("l"),
		"a command":                         []byte("ls\r"),
		"an escape sequence":                []byte("\x1b[A"),
		"a paste":                           []byte("\x1b[200~text\x1b[201~"),
		"a reply with a letter":             []byte("\x1b[I\x1b[12;40Rx"),
		"a lone escape":                     []byte("\x1b"),
		"an open report":                    []byte("\x1b]11;rgb:0000"),
		"a text MoltenTerm did not declare": []byte("hello\r"),
	} {
		w := quietWatch()
		opened := w.since + 1
		w.expectOwn("b1", []byte("claude\r"))
		w.input("b1", keys)
		if w.noHumanInput("b1", opened) {
			t.Errorf("%s: input MoltenTerm did not declare left the proof standing", name)
		}
		if !w.noHumanInput("b2", opened) {
			t.Errorf("%s: input of one terminal took the proof from another", name)
		}
	}
	w := quietWatch()
	if w.noHumanInput("b1", w.since-1) {
		t.Error("a terminal opened before the watch started is proved to hold nothing of a human")
	}
	if w.noHumanInput("b1", 0) {
		t.Error("a terminal with no start time is proved to hold nothing of a human")
	}
}

// #3108 (review): a human's typing is a fact the watch saw, and only that: MoltenTerm's own input, a terminal's own
// reports and a terminal the watch never knew are not a human who typed. The proof's failure for a terminal of before a
// restart is not that fact.
func TestHumanTypedIsAFactTheWatchSawAndNothingElse(t *testing.T) {
	t.Parallel()
	w := quietWatch()
	w.expectOwn("b1", []byte("claude\r"))
	w.input("b1", []byte("claude\r"))
	w.input("b1", []byte("\x1b[I\x1b[12;40R"))
	if w.humanTyped("b1") {
		t.Fatal("MoltenTerm's own input and a terminal's own reports made a human of nothing")
	}
	if w.humanTyped("b-of-before-a-restart") {
		t.Fatal("a terminal the watch never knew is not one where a human was seen typing")
	}
	if w.noHumanInput("b-of-before-a-restart", w.since-1) {
		t.Fatal("the proof for a terminal of before the watch must still fail")
	}
	w.input("b1", []byte("ls\r"))
	if !w.humanTyped("b1") || w.humanTyped("b2") {
		t.Fatalf("a human's keys: b1 %v, b2 %v, want b1 alone", w.humanTyped("b1"), w.humanTyped("b2"))
	}
}

// #3108: a chunk MoltenTerm declared is counted once. The same bytes sent again by a human are a human's.
func TestAnOwnChunkIsTakenOnce(t *testing.T) {
	t.Parallel()
	w := quietWatch()
	opened := w.since + 1
	w.expectOwn("b1", []byte("hello\r"))
	w.input("b1", []byte("hello\r"))
	if !w.noHumanInput("b1", opened) {
		t.Fatal("a declared chunk made a human")
	}
	w.input("b1", []byte("hello\r"))
	if w.noHumanInput("b1", opened) {
		t.Fatal("the same bytes typed again, undeclared, were taken as MoltenTerm's")
	}
}
