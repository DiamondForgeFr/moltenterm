// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The pages of earlier turns (FR-CONV-002, AC-5): a window of the transcript before the oldest turn the view holds, read
// on its own.

// writeLongTranscript writes a session of turns turns, each a question, an answer of pad bytes and the end of its turn,
// and returns where each turn begins. big, when it is a turn number, makes that answer 100 times longer.
func writeLongTranscript(t *testing.T, dir string, turns int, pad int, big int) (string, []int64) {
	t.Helper()
	var b strings.Builder
	var offsets []int64
	for i := 0; i < turns; i++ {
		offsets = append(offsets, int64(b.Len()))
		stamp := fmt.Sprintf("2026-12-03T%02d:%02d:", (i/60)%24, i%60)
		fmt.Fprintf(&b, `{"type":"user","message":{"role":"user","content":"question %d"},"uuid":"u%d","sessionId":"c0000020-0000-0000-0000-000000000020","timestamp":"%s00.000Z"}`+"\n", i, i, stamp)
		size := pad
		if i == big {
			size = 100 * pad
		}
		fmt.Fprintf(&b, `{"type":"assistant","message":{"id":"m%d","role":"assistant","content":[{"type":"text","text":"answer %d %s"}]},"uuid":"a%d","sessionId":"c0000020-0000-0000-0000-000000000020","timestamp":"%s01.000Z"}`+"\n", i, i, strings.Repeat("w", size), i, stamp)
		fmt.Fprintf(&b, `{"type":"system","subtype":"turn_duration","durationMs":1000,"uuid":"s%d","sessionId":"c0000020-0000-0000-0000-000000000020","timestamp":"%s02.000Z"}`+"\n", i, stamp)
	}
	path := filepath.Join(dir, "long.jsonl")
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	return path, offsets
}

func lowerPageWindows(t *testing.T, start int64, max int64) {
	t.Helper()
	oldStart, oldMax := pageWindowStart, pageWindowMax
	pageWindowStart, pageWindowMax = start, max
	t.Cleanup(func() { pageWindowStart, pageWindowMax = oldStart, oldMax })
}

func keyOf(offset int64) string {
	return fmt.Sprintf("o%d", offset)
}

func TestEarlierTurnsPageBackToTheStart(t *testing.T) {
	lowerPageWindows(t, 16*1024, 1024*1024)
	path, offsets := writeLongTranscript(t, t.TempDir(), 120, 3000, -1)
	a := MakeClaudeAdapter([]string{"/nowhere"})

	before := offsets[100]
	var seen []string
	pages := 0
	for {
		page, err := readTurnsBefore(path, a, before)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		if page.Unreadable || len(page.Turns) == 0 || len(page.Turns) > convPageTurns {
			t.Fatalf("page %d: %+v", pages, page)
		}
		var keys []string
		for _, turn := range page.Turns {
			if !turn.Ended {
				t.Errorf("a turn that is paged in is over: %s", turn.Key)
			}
			keys = append(keys, turn.Key)
		}
		seen = append(keys, seen...)
		if !page.Earlier {
			break
		}
		off, ok := turnOffset(page.Turns[0].Key)
		if !ok {
			t.Fatalf("the first turn of a page has a key of an offset: %q", page.Turns[0].Key)
		}
		before = off
		if pages > 50 {
			t.Fatal("the pages never reach the start")
		}
	}
	if len(seen) != 100 {
		t.Fatalf("%d turns in %d pages, want 100", len(seen), pages)
	}
	for i, key := range seen {
		if key != keyOf(offsets[i]) {
			t.Fatalf("turn %d is %s, want %s: no turn twice, none missing, in order", i, key, keyOf(offsets[i]))
		}
	}
	if pages < 3 {
		t.Errorf("the window is small, the pages are many: %d", pages)
	}
}

// A page is twenty turns, the newest first kept: the memory the pager of the view holds grows by that much at a time (R8).
func TestEarlierTurnsAPageIsTwentyTurns(t *testing.T) {
	lowerPageWindows(t, 1024*1024, 8*1024*1024)
	path, offsets := writeLongTranscript(t, t.TempDir(), 100, 200, -1)
	a := MakeClaudeAdapter([]string{"/nowhere"})
	page, err := readTurnsBefore(path, a, offsets[90])
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Turns) != 20 || !page.Earlier {
		t.Fatalf("%d turns, earlier %v: want 20 turns and more before them", len(page.Turns), page.Earlier)
	}
	if page.Turns[0].Key != keyOf(offsets[70]) || page.Turns[19].Key != keyOf(offsets[89]) {
		t.Errorf("the page is the 20 turns right before the one asked: %s to %s", page.Turns[0].Key, page.Turns[19].Key)
	}
}

// What a page shows of a turn is what the whole timeline shows of it: the same keys, the same items.
func TestEarlierTurnsAreTheTurnsOfAFullRead(t *testing.T) {
	lowerPageWindows(t, 8*1024, 1024*1024)
	path, offsets := writeLongTranscript(t, t.TempDir(), 40, 1500, -1)
	a := MakeClaudeAdapter([]string{"/nowhere"})
	whole := allTurns(t, readConversation(t, path))
	page, err := readTurnsBefore(path, a, offsets[30])
	if err != nil {
		t.Fatal(err)
	}
	byKey := map[string]ConvTurn{}
	for _, turn := range whole {
		byKey[turn.Key] = turn
	}
	for _, turn := range page.Turns {
		full, ok := byKey[turn.Key]
		if !ok {
			t.Fatalf("a turn the full read does not have: %s", turn.Key)
		}
		if len(turn.Items) != len(full.Items) {
			t.Fatalf("%s: %d items, want %d", turn.Key, len(turn.Items), len(full.Items))
		}
		for i := range turn.Items {
			if turn.Items[i].Key != full.Items[i].Key || turn.Items[i].Text != full.Items[i].Text || turn.Items[i].Kind != full.Items[i].Kind {
				t.Errorf("%s item %d: %+v, want %+v", turn.Key, i, turn.Items[i], full.Items[i])
			}
		}
		if turn.Start != full.Start || turn.End != full.End {
			t.Errorf("%s: times %d-%d, want %d-%d", turn.Key, turn.Start, turn.End, full.Start, full.End)
		}
	}
}

// A turn longer than the window is read with a bigger one.
func TestEarlierTurnsGrowTheWindowForALongTurn(t *testing.T) {
	lowerPageWindows(t, 64*1024, 2*1024*1024)
	path, offsets := writeLongTranscript(t, t.TempDir(), 12, 4000, 5)
	a := MakeClaudeAdapter([]string{"/nowhere"})
	page, err := readTurnsBefore(path, a, offsets[6])
	if err != nil {
		t.Fatal(err)
	}
	if page.Unreadable || len(page.Turns) == 0 {
		t.Fatalf("the long turn is read: %+v", page)
	}
	last := page.Turns[len(page.Turns)-1]
	if last.Key != keyOf(offsets[5]) || !strings.HasPrefix(last.Items[1].Text, "answer 5 ") || len(last.Items[1].Text) < 100000 {
		t.Errorf("the page ends with the long turn, whole: %s, %d bytes", last.Key, len(last.Items[1].Text))
	}
}

// A turn longer than the biggest window is not read: the page says so, and the view shows the rest in the terminal.
func TestEarlierTurnsSayWhenATurnIsTooLong(t *testing.T) {
	lowerPageWindows(t, 16*1024, 64*1024)
	path, offsets := writeLongTranscript(t, t.TempDir(), 12, 4000, 5)
	a := MakeClaudeAdapter([]string{"/nowhere"})
	page, err := readTurnsBefore(path, a, offsets[6])
	if err != nil {
		t.Fatal(err)
	}
	if !page.Unreadable || !page.Earlier || len(page.Turns) != 0 {
		t.Errorf("a turn too long for the biggest window: %+v", page)
	}
}

func TestEarlierTurnsRefuseWhatIsNotATurn(t *testing.T) {
	path, offsets := writeLongTranscript(t, t.TempDir(), 5, 100, -1)
	a := MakeClaudeAdapter([]string{"/nowhere"})
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	for name, before := range map[string]int64{"the middle of a line": offsets[2] + 7, "past the end": info.Size() + 100} {
		if _, err := readTurnsBefore(path, a, before); err == nil {
			t.Errorf("%s is no turn", name)
		}
	}
	for _, key := range []string{"", "x", "o", "o0", "o-5", "oabc", "../etc/passwd", "o1;rm"} {
		if _, ok := turnOffset(key); ok {
			t.Errorf("%q is no key of a turn", key)
		}
	}
	for key, want := range map[string]int64{"o1": 1, "o12345": 12345, "o700.t2": 700} {
		if got, ok := turnOffset(key); !ok || got != want {
			t.Errorf("%q: %d %v, want %d", key, got, ok, want)
		}
	}
}

// The window asks the manager, which reads the transcript it follows for the block, only while a conversation view holds
// it, and never a path the window names.
func TestConversationEarlierTurns(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	m := f.m
	v := waitConversation(t, m, "b1", "conv", 0, ready(2))
	second := v.Keys[1]

	page, err := m.EarlierTurns("b1", "conv", second)
	if err != nil {
		t.Fatal(err)
	}
	if page.BlockId != "b1" || len(page.Turns) != 1 || page.Turns[0].Key != v.Keys[0] || page.Earlier || page.Unreadable || !page.Turns[0].Ended {
		t.Errorf("the turn before the second: %+v", page)
	}
	wantShape(t, page.Turns,
		"1 user Add a greeting to hello.go, then run the tests",
		"1 text I will read the file first.\\n\\nThen I will **edit** it.",
		"1 tool Read /work/demo/hello.go done",
		"1 tool Edit /work/demo/hello.go done",
		"1 tool Bash go test ./... done",
		"1 text Done. The greeting prints, and the tests pass.\\n\\n- `hello.go` changed\\n- run it with `go run hello.go`",
	)

	if _, err := m.EarlierTurns("b1", "another-view", second); err == nil {
		t.Error("a view that holds no lease asks for nothing")
	}
	if _, err := m.EarlierTurns("b1", "conv", "/etc/passwd"); err == nil {
		t.Error("a path is not a turn")
	}
	if _, err := m.EarlierTurns("b1", "conv", "o999999999"); err == nil {
		t.Error("a turn past the end of the transcript")
	}
	if _, err := m.EarlierTurns("nobody", "conv", second); err == nil {
		t.Error("no such block")
	}
	m.CloseConversation("b1", "conv")
	if _, err := m.EarlierTurns("b1", "conv", second); err == nil {
		t.Error("a view that was closed asks for nothing")
	}
}
