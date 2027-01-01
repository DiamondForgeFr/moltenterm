// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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

// Two turns in a row that together are over the reply budget still make a page: the budget keeps the newest turns that
// fit, and the newest one always. Walking back a transcript of such turns reaches the first one.
func TestEarlierTurnsBigTurnsInARowStillMakePages(t *testing.T) {
	lowerPageWindows(t, 64*1024, 256*1024)
	old := convReplyBytes
	convReplyBytes = 40 * 1024
	t.Cleanup(func() { convReplyBytes = old })
	path, offsets := writeLongTranscript(t, t.TempDir(), 40, 25000, -1)
	a := MakeClaudeAdapter([]string{"/nowhere"})

	before := offsets[30]
	var seen []string
	for pages := 0; ; pages++ {
		page, err := readTurnsBefore(path, a, before)
		if err != nil {
			t.Fatal(err)
		}
		if page.Unreadable || len(page.Turns) == 0 {
			t.Fatalf("page %d: two turns over the budget make no page: %+v", pages, page)
		}
		var keys []string
		for _, turn := range page.Turns {
			keys = append(keys, turn.Key)
		}
		seen = append(keys, seen...)
		if !page.Earlier {
			break
		}
		off, _ := turnOffset(page.Turns[0].Key)
		before = off
		if pages > 60 {
			t.Fatal("the pages never reach the start")
		}
	}
	if len(seen) != 30 {
		t.Fatalf("%d turns, want 30", len(seen))
	}
	for i, key := range seen {
		if key != keyOf(offsets[i]) {
			t.Fatalf("turn %d is %s, want %s", i, key, keyOf(offsets[i]))
		}
	}
}

// A turn that alone is over the budget is returned, its oldest items left out and the turn said to be cut.
func TestEarlierTurnsATurnOverTheBudgetIsCutAndSaysSo(t *testing.T) {
	lowerPageWindows(t, 64*1024, 256*1024)
	old := convReplyBytes
	convReplyBytes = 8 * 1024
	t.Cleanup(func() { convReplyBytes = old })
	path, offsets := writeLongTranscript(t, t.TempDir(), 10, 20000, -1)
	page, err := readTurnsBefore(path, MakeClaudeAdapter([]string{"/nowhere"}), offsets[5])
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Turns) != 1 || !page.Earlier {
		t.Fatalf("the newest turn, and more before it: %+v", page)
	}
	turn := page.Turns[0]
	if turn.Key != keyOf(offsets[4]) || !turn.Cut || len(turn.Items) == 0 || len(turn.ItemKeys) != len(turn.Items) {
		t.Errorf("the turn is returned cut, saying so: %+v", turn)
	}
}

// A transcript read from a point inside a turn (the tail of a long one) starts with records whose message is before the
// read. The window does not hold that turn: the first page reads it whole, so every turn is there once, whole, in order.
func TestReadFromTheMiddleOfATurnEveryTurnIsThereOnceAndWhole(t *testing.T) {
	path, offsets := writeLongTranscript(t, t.TempDir(), 30, 300, -1)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// The line after the question of turn 10: its answer.
	mid := offsets[10]
	for data[mid] != '\n' {
		mid++
	}
	mid++
	a := MakeClaudeAdapter([]string{"/nowhere"})
	s := newConversationSession(a, path, false, true)
	f := openTestFollower(t, path)
	f.offset = mid
	pollConversation(t, a, s, f)

	live := allTurns(t, s)
	_, keys, _ := s.Timeline().Turns(0, convReplyBytes)
	if len(live) != 19 || live[0].Key != keyOf(offsets[11]) || len(keys) != 19 || keys[0] != keyOf(offsets[11]) {
		t.Fatalf("the window holds the turns after the one it began in, not that one: %d turns from %s, keys %v", len(live), live[0].Key, keys[:min(len(keys), 2)])
	}
	if !s.Timeline().Earlier() {
		t.Error("the turn left out is before the first one held")
	}

	// The window a page reads starts in every kind of place of turn 8: on its first line, inside its question (the first
	// record read is then the answer, which opens a turn whose message is before the window), inside its answer and
	// inside the record that ends it.
	answer := offsets[8] + int64(bytes.IndexByte(data[offsets[8]:], '\n')) + 1
	end := answer + int64(bytes.IndexByte(data[answer:], '\n')) + 1
	for name, at := range map[string]int64{
		"at the start of a turn": offsets[8],
		"in a question":          offsets[8] + 20,
		"in an answer":           answer + 20,
		"in an end":              end + 20,
	} {
		t.Run(name, func(t *testing.T) {
			lowerPageWindows(t, offsets[11]-at, 1024*1024)
			var earlier []ConvTurn
			before, _ := turnOffset(live[0].Key)
			for pages := 0; ; pages++ {
				page, err := readTurnsBefore(path, a, before)
				if err != nil {
					t.Fatal(err)
				}
				if page.Unreadable || len(page.Turns) == 0 || pages > 30 {
					t.Fatalf("page %d: %+v", pages, page)
				}
				earlier = append(append([]ConvTurn{}, page.Turns...), earlier...)
				if !page.Earlier {
					break
				}
				before, _ = turnOffset(page.Turns[0].Key)
			}
			all := append(earlier, live...)
			if len(all) != 30 {
				t.Fatalf("%d turns across the pages and the window, want 30", len(all))
			}
			for i, turn := range all {
				if turn.Key != keyOf(offsets[i]) {
					t.Fatalf("turn %d is %s, want %s: once, in order", i, turn.Key, keyOf(offsets[i]))
				}
				wantShape(t, []ConvTurn{turn},
					fmt.Sprintf("1 user question %d", i),
					fmt.Sprintf("1 text answer %d %s", i, strings.Repeat("w", 300)),
				)
			}
		})
	}
}

// A turn so long that the read begins and ends in it is all there is to show: the window holds it, and drops it for the
// turn after it, which is the one that tells where it began.
func TestReadFromTheMiddleOfTheOnlyTurnShowsItUntilTheNextOne(t *testing.T) {
	path, offsets := writeLongTranscript(t, t.TempDir(), 3, 100, -1)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	mid := offsets[0]
	for data[mid] != '\n' {
		mid++
	}
	mid++
	cut := offsets[1]
	if err := os.WriteFile(path, data[:cut], 0o600); err != nil {
		t.Fatal(err)
	}
	a := MakeClaudeAdapter([]string{"/nowhere"})
	s := newConversationSession(a, path, false, true)
	f := openTestFollower(t, path)
	f.offset = mid
	pollConversation(t, a, s, f)
	if turns := allTurns(t, s); len(turns) != 1 || len(turns[0].Items) == 0 {
		t.Fatalf("the turn in progress is shown, whatever it began with: %+v", turns)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	pollConversation(t, a, s, f)
	turns := allTurns(t, s)
	if len(turns) != 2 || turns[0].Key != keyOf(offsets[1]) {
		t.Errorf("once another turn begins, the partial one is left to the page before: %d turns from %s", len(turns), turns[0].Key)
	}
}

// The reading of a picture holds the index of its transcript for a step, and a line of it: a page of earlier
// turns, which parses megabytes, is not made to wait for it, nor does it make a picture wait.
func TestConversationEarlierTurnsDoNotHoldThePictureScan(t *testing.T) {
	f := makeConversationFixture(t, "claude-turns.jsonl")
	v := waitConversation(t, f.m, "b1", "conv", 0, ready(2))
	index := sessionImages.file(f.path)
	index.lock.Lock()
	imageLineLock.Lock()
	held := true
	release := func() {
		if held {
			held = false
			imageLineLock.Unlock()
			index.lock.Unlock()
		}
	}
	defer release()
	done := make(chan error, 1)
	go func() {
		_, err := f.m.EarlierTurns("b1", "conv", v.Keys[1])
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Minute):
		t.Fatal("a page waited for the picture scan")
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
