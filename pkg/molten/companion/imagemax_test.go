// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// #3157: the highest image number of a transcript of any length, read once and then only where it grew.

func pasteRecord(n int) string {
	return fmt.Sprintf(`{"type":"user","imagePasteIds":[%d],"message":{"content":[]}}`, n)
}

func pasteTranscript(t *testing.T, text string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "s.jsonl")
	writePastes(t, path, text)
	return path
}

func writePastes(t *testing.T, path string, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func appendPastes(t *testing.T, path string, text string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteString(text); err != nil {
		t.Fatal(err)
	}
}

func smallPasteNumbers() *pasteNumbers {
	c := makePasteNumbers()
	c.lineMax, c.bufSize = 256, 16
	return c
}

// highest is the highest number of an image in the whole transcript.
func (c *pasteNumbers) highest(ctx context.Context, path string) (int, error) {
	got, err := c.numbers(ctx, path, 0)
	return got.Highest, err
}

// #3194: a process knows the numbers after the last compaction before it started, and those it recorded since, whatever
// compactions came after. The texts it loaded, the summary first, name others.
func TestImageNumbersAreThoseOfTheProcess(t *testing.T) {
	compact := func(minute int) string {
		return fmt.Sprintf(`{"type":"system","subtype":"compact_boundary","timestamp":"2026-12-01T10:%02d:00.000Z"}`, minute)
	}
	path := pasteTranscript(t, strings.Join([]string{
		pasteRecord(1), pasteRecord(325),
		compact(10),
		pasteRecord(300),
		compact(20),
		`{"type":"user","isCompactSummary":true,"message":{"content":"It showed [Image #402], then [Pasted text #405 +8 lines]."}}`,
		`{"type":"user","isSidechain":true,"message":{"content":"[Image #900]"}}`,
		pasteRecord(2),
		compact(40),
		pasteRecord(9),
	}, "\n")+"\n")
	at := func(minute int) int64 { return time.Date(2026, 12, 1, 10, minute, 0, 0, time.UTC).UnixMilli() }
	for name, tc := range map[string]struct {
		since    int64
		highest  int
		named    string
		counters string
	}{
		"started after the second compaction": {at(30), 9, "map[402:{}]", "[405 325]"},
		"started after the third":             {at(50), 9, "map[]", "[0 325]"},
		"started before any":                  {at(5), 325, "map[402:{}]", "[405 325]"},
		"a start that is not known":           {0, 325, "map[402:{}]", "[405 325]"},
	} {
		got, err := makePasteNumbers().numbers(context.Background(), path, tc.since)
		if err != nil || got.Highest != tc.highest || fmt.Sprint(got.Named) != tc.named || fmt.Sprint(got.Counters) != tc.counters {
			t.Errorf("%s: got %+v, %v", name, got, err)
		}
	}
}

// #3194: a new session has no transcript until its first message, and its images start from no number at all. The other terminal
// of the folder, whose hook reported nothing, is still not known.
func TestImageNumbersOfASessionNotWrittenYet(t *testing.T) {
	m, _, dir, path := newSessionFixture(t)
	if got, err := m.imageNumbers(context.Background(), "b1", 0); err != nil || got.Highest != 0 || len(got.Named) != 0 {
		t.Fatalf("the new session: %+v, %v", got, err)
	}
	if _, err := m.imageNumbers(context.Background(), "b2", 0); err == nil {
		t.Fatal("a terminal with no session of its own has numbers")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	appendFile(t, path, pasteRecord(3)+"\n")
	if got, err := m.imageNumbers(context.Background(), "b1", 0); err != nil || got.Highest != 3 {
		t.Fatalf("once written: %+v, %v", got, err)
	}
}

// #3194: /resume in a running agent goes to a session that another agent compacted after this one started. The process loaded
// it then: the numbers before that compaction are not its own. A compaction reports the same transcript and changes nothing.
func TestImageNumbersOfASessionResumedInARunningAgent(t *testing.T) {
	m, _, dir, first := newSessionFixture(t)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	m.now = func() time.Time { return start }
	boundary := func(at time.Time) string {
		return fmt.Sprintf(`{"type":"system","subtype":"compact_boundary","timestamp":%q}`, at.UTC().Format(time.RFC3339Nano)) + "\n"
	}
	appendFile(t, first, pasteRecord(40)+"\n")
	other := filepath.Join(dir, "d0000022-0000-0000-0000-000000000022.jsonl")
	appendFile(t, other, pasteRecord(325)+"\n"+boundary(start.Add(time.Minute))+pasteRecord(2)+"\n")
	report := func(path string, at time.Time) {
		t.Helper()
		m.now = func() time.Time { return at }
		if err := m.ReportSession(molten.AgentSessionRequest{BlockId: "b1", Agent: "claude", Path: path}); err != nil {
			t.Fatal(err)
		}
	}
	want := func(when string, highest int) {
		t.Helper()
		if got, err := m.imageNumbers(context.Background(), "b1", start.UnixMilli()); err != nil || got.Highest != highest {
			t.Fatalf("%s: %+v, %v", when, got, err)
		}
	}
	want("its first session", 40)
	report(other, start.Add(2*time.Minute))
	want("the session it went to", 2)
	appendFile(t, other, pasteRecord(7)+"\n"+boundary(start.Add(3*time.Minute))+pasteRecord(5)+"\n")
	report(other, start.Add(3*time.Minute+time.Second))
	want("after its own compaction", 7)
}

func wantHighest(t *testing.T, c *pasteNumbers, path string, want int) {
	t.Helper()
	if got, err := c.highest(context.Background(), path); err != nil || got != want {
		t.Fatalf("got %d, %v, want %d", got, err, want)
	}
}

// cutContext ends after it was looked at a number of times: a read that runs out of time at a known place.
type cutContext struct {
	context.Context
	left int
}

func (c *cutContext) Err() error {
	if c.left <= 0 {
		return context.DeadlineExceeded
	}
	c.left--
	return nil
}

func queuedRecord(n int, sidechain bool) string {
	return fmt.Sprintf(`{"type":"attachment","isSidechain":%t,"attachment":{"type":"queued_command","commandMode":"prompt","prompt":"look","imagePasteIds":[%d],"humanTurn":true}}`, sidechain, n)
}

func TestImageMaxCountsTheMainConversationOnly(t *testing.T) {
	path := pasteTranscript(t, strings.Join([]string{
		pasteRecord(3),
		`{"type":"user","isSidechain":true,"imagePasteIds":[40]}`,
		queuedRecord(41, true),
		`{"type":"user","message":{"content":"it says \"imagePasteIds\":[42]"}}`,
		`{"type":"user","toolUseResult":{"imagePasteIds":[43]}}`,
		`{"type":"user","imagePasteIds":[4,6,5]}`,
	}, "\n")+"\n")
	wantHighest(t, makePasteNumbers(), path, 6)
}

// A message sent while the agent works is written as a queued command, and its numbers may be in no user record.
func TestImageMaxCountsAQueuedMessage(t *testing.T) {
	path := pasteTranscript(t, pasteRecord(3)+"\n"+queuedRecord(4, false)+"\n")
	c := makePasteNumbers()
	wantHighest(t, c, path, 4)
	appendPastes(t, path, queuedRecord(9, true)+"\n"+queuedRecord(5, false)+"\n")
	wantHighest(t, c, path, 5)
}

func TestImageMaxCountsARecordOfAnUnknownType(t *testing.T) {
	path := pasteTranscript(t, pasteRecord(3)+"\n"+`{"type":"later","data":{"imagePasteIds":[7]}}`+"\n")
	wantHighest(t, makePasteNumbers(), path, 7)
}

// What was read is not read again: the first record is changed in place, which a second read of it would see.
func TestImageMaxReadsOnlyWhatWasAppended(t *testing.T) {
	filler := strings.Repeat(`{"type":"assistant","message":{"content":"work"}}`+"\n", 20)
	path := pasteTranscript(t, pasteRecord(5)+"\n"+filler)
	c := smallPasteNumbers()
	wantHighest(t, c, path, 5)
	f, err := os.OpenFile(path, os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteAt([]byte(pasteRecord(9)), 0); err != nil {
		t.Fatal(err)
	}
	f.Close()
	wantHighest(t, c, path, 5)
	appendPastes(t, path, pasteRecord(6)+"\n")
	wantHighest(t, c, path, 6)
}

func TestImageMaxStartsAgainWhenTheTranscriptIsNotTheSame(t *testing.T) {
	filler := strings.Repeat(`{"type":"assistant"}`+"\n", 40)
	before := pasteRecord(50) + "\n" + filler
	for name, change := range map[string]func(t *testing.T, path string){
		"shorter": func(t *testing.T, path string) { writePastes(t, path, pasteRecord(7)+"\n") },
		"replaced by a longer file": func(t *testing.T, path string) {
			other := path + ".new"
			writePastes(t, other, pasteRecord(7)+"\n"+filler+filler)
			if err := os.Rename(other, path); err != nil {
				t.Fatal(err)
			}
		},
		"written again, longer, in the same file": func(t *testing.T, path string) {
			writePastes(t, path, pasteRecord(7)+"\n"+strings.Repeat(`{"type":"system"}`+"\n", 200))
		},
	} {
		t.Run(name, func(t *testing.T) {
			path := pasteTranscript(t, before)
			c := smallPasteNumbers()
			wantHighest(t, c, path, 50)
			change(t, path)
			wantHighest(t, c, path, 7)
		})
	}
}

// A line longer than what is held gives its numbers, wherever they are in it, and the lines after it are read.
func TestImageMaxReadsALineTooLongToHold(t *testing.T) {
	data := strings.Repeat("A", 3*imageNumberCarry)
	for name, line := range map[string]string{
		"at its end":   `{"type":"user","message":{"content":"` + data + `"},"imagePasteIds":[11, 12]}`,
		"at its start": `{"type":"user","imagePasteIds":[11,12],"message":{"content":"` + data + `"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			path := pasteTranscript(t, pasteRecord(3)+"\n"+line+"\n")
			c := smallPasteNumbers()
			wantHighest(t, c, path, 12)
			appendPastes(t, path, pasteRecord(13)+"\n")
			wantHighest(t, c, path, 13)
		})
	}
}

// A read that runs out of time gives no number, not the one it had come to, and the next goes on from there.
func TestImageMaxNeverAnswersForAPartRead(t *testing.T) {
	path := pasteTranscript(t, pasteRecord(1)+"\n"+pasteRecord(2)+"\n"+pasteRecord(3)+"\n")
	c := makePasteNumbers()
	got, err := c.highest(&cutContext{Context: context.Background(), left: 2}, path)
	if !errors.Is(err, ErrImagesReading) || got != 0 {
		t.Fatalf("a part read answered %d, %v", got, err)
	}
	if at := c.file(path).offset; at != int64(2*len(pasteRecord(1)+"\n")) {
		t.Fatalf("the read is left at %d: the next one does not go on from the lines read", at)
	}
	wantHighest(t, c, path, 3)
}

// The last line is being written: its number may not be there yet, so the answer waits for the rest of it.
func TestImageMaxWaitsForALineBeingWritten(t *testing.T) {
	path := pasteTranscript(t, pasteRecord(1)+"\n"+`{"type":"user","message":{"content":[]},`)
	c := makePasteNumbers()
	c.settle = time.Hour
	short, cancel := context.WithTimeout(context.Background(), 2*imageTailPoll)
	defer cancel()
	if got, err := c.highest(short, path); !errors.Is(err, ErrImagesReading) {
		t.Fatalf("a line half written was taken for read: %d, %v", got, err)
	}
	appendPastes(t, path, `"imagePasteIds":[2]}`+"\n")
	wantHighest(t, c, path, 2)
}

// A line cut by a stop stays as it is: it is taken for what it holds, and so is the line that is glued to it later.
func TestImageMaxTakesALineCutForGood(t *testing.T) {
	path := pasteTranscript(t, pasteRecord(1)+"\n"+`{"type":"user","imagePasteIds":[2],"mess`)
	c := makePasteNumbers()
	c.settle = 0
	wantHighest(t, c, path, 2)
	appendPastes(t, path, pasteRecord(3)+"\n")
	wantHighest(t, c, path, 3)
}

// #3194: the log of a refused message says how far the transcript was read.
func TestImageMaxTellsHowFarItRead(t *testing.T) {
	text := strings.Repeat(pasteRecord(1)+"\n", 20)
	path := pasteTranscript(t, text)
	c := smallPasteNumbers()
	if read, total := c.progress(path); read != 0 || total != 0 {
		t.Fatalf("read %d of %d before any read", read, total)
	}
	if _, err := c.highest(&cutContext{context.Background(), 30}, path); !errors.Is(err, ErrImagesReading) {
		t.Fatalf("got %v", err)
	}
	if read, total := c.progress(path); read <= 0 || read >= total || total != int64(len(text)) {
		t.Fatalf("read %d of %d after a read cut short", read, total)
	}
	wantHighest(t, c, path, 1)
	if read, total := c.progress(path); read != int64(len(text)) || total != read {
		t.Fatalf("read %d of %d at the end", read, total)
	}
}

func TestImageMaxTakesAWholeLastLineWithoutItsLineFeed(t *testing.T) {
	path := pasteTranscript(t, pasteRecord(1)+"\n"+pasteRecord(2))
	c := makePasteNumbers()
	c.settle = time.Hour
	wantHighest(t, c, path, 2)
	appendPastes(t, path, "\n"+pasteRecord(3)+"\n")
	wantHighest(t, c, path, 3)
}

func TestImageMaxConcurrentReadsAgree(t *testing.T) {
	var text strings.Builder
	for n := 1; n <= 300; n++ {
		text.WriteString(pasteRecord(n) + "\n")
	}
	path := pasteTranscript(t, text.String())
	c := smallPasteNumbers()
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if got, err := c.highest(context.Background(), path); err != nil || got != 300 {
				t.Errorf("got %d, %v", got, err)
			}
		})
	}
	wg.Wait()
}

func TestImageMaxRemembersABoundedNumberOfTranscripts(t *testing.T) {
	c := makePasteNumbers()
	c.maxFiles = 2
	first := pasteTranscript(t, pasteRecord(1)+"\n")
	second := pasteTranscript(t, pasteRecord(2)+"\n")
	third := pasteTranscript(t, pasteRecord(3)+"\n")
	wantHighest(t, c, first, 1)
	wantHighest(t, c, second, 2)
	wantHighest(t, c, first, 1)
	wantHighest(t, c, third, 3)
	if len(c.files) != 2 || c.files[first] == nil || c.files[third] == nil {
		t.Fatalf("%d transcripts remembered: the one used longest ago goes first", len(c.files))
	}
}

func TestImageMaxReadsNoLink(t *testing.T) {
	path := pasteTranscript(t, pasteRecord(1)+"\n")
	link := path + ".link"
	if err := os.Symlink(path, link); err != nil {
		t.Skipf("no symbolic links here: %v", err)
	}
	if _, err := makePasteNumbers().highest(context.Background(), link); err == nil || errors.Is(err, ErrImagesReading) {
		t.Fatalf("a link was read: %v", err)
	}
}

// Run by hand for the speed of a first read: go test -run '^$' -bench ImageMaxFirstRead ./pkg/molten/companion
func BenchmarkImageMaxFirstRead(b *testing.B) {
	image := strings.Repeat("iVBORw0KGgo", 100_000)
	block := `{"type":"user","imagePasteIds":[1],"message":{"content":[{"type":"image","source":{"type":"base64","data":"` + image + `"}}]}}` + "\n" +
		strings.Repeat(`{"type":"assistant","message":{"content":[{"type":"text","text":"`+strings.Repeat("work ", 200)+`"}]}}`+"\n", 1000)
	path := filepath.Join(b.TempDir(), "s.jsonl")
	if err := os.WriteFile(path, []byte(strings.Repeat(block, 16)), 0o600); err != nil {
		b.Fatal(err)
	}
	b.SetBytes(int64(16 * len(block)))
	for b.Loop() {
		if _, err := makePasteNumbers().highest(context.Background(), path); err != nil {
			b.Fatal(err)
		}
	}
}
