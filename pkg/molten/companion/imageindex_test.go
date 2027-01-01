// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The images of a long transcript (#3209). The limits are lowered, so that a few hundred kilobytes stand for a gigabyte; what
// is read is counted in bytes, never in time.

func smallImageIndexes() *imageIndexes {
	x := makeImageIndexes()
	x.step, x.recent, x.budget, x.growth = 8*1024, 32*1024, 64*1024*1024, 64*1024
	return x
}

func imageTestTime(minute int) string {
	return time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(minute) * time.Minute).Format("2006-01-02T15:04:05.000Z")
}

// fillerLine is an answer of the agent, about a kilobyte long, that names an image without holding one.
func fillerLine(minute int) string {
	return fmt.Sprintf(`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"about [Image #1] %s"}]},"timestamp":"%s"}`,
		strings.Repeat("x", 900), imageTestTime(minute))
}

func fillerLines(from, to int) []string {
	var lines []string
	for i := from; i < to; i++ {
		lines = append(lines, fillerLine(i))
	}
	return lines
}

func appendImageLines(t *testing.T, path string, text string) {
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

func assertImageUnread(t *testing.T, err error) {
	t.Helper()
	if text := uimsg.TextOf(err); err == nil || text == nil || text.Code != "companion.imageunread" {
		t.Fatalf("want an image that was not read for now, got %v", err)
	}
}

func findTestImage(t *testing.T, x *imageIndexes, a ImageFinder, path string, n int, minute int, want []byte) {
	t.Helper()
	view, err := x.find(a, path, n, parseTime(imageTestTime(minute)))
	if err != nil {
		t.Fatalf("image %d of minute %d: %v", n, minute, err)
	}
	assertImage(t, view, want)
}

func TestRecentImageOfALongTranscriptIsASmallRead(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	pasted := testPNG(t, 3, 3, red)
	lines := append(fillerLines(0, 1000), claudeImageRecord(t, "u1", imageTestTime(1000), []int{1}, "[Image #1]", imageBlock(pasted)))
	writeImageLines(t, path, append(lines, fillerLines(1001, 1005)...)...)
	x := smallImageIndexes()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	findTestImage(t, x, MakeClaudeAdapter([]string{dir}), path, 1, 1000, pasted)
	if read := x.file(path).read; read > 2*x.step+imageProbeSize || read > info.Size()/3 {
		t.Fatalf("%d bytes read of %d for an image at the end", read, info.Size())
	}
}

func TestOldImageIsReachedByItsTime(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	pasted := testPNG(t, 3, 3, red)
	lines := append(fillerLines(0, 300), claudeImageRecord(t, "u1", imageTestTime(300), []int{1}, "[Image #1]", imageBlock(pasted)))
	writeImageLines(t, path, append(lines, fillerLines(301, 6000)...)...)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	x := smallImageIndexes()
	findTestImage(t, x, MakeClaudeAdapter([]string{dir}), path, 1, 300, pasted)
	if back := info.Size() - x.file(path).lo; back > x.recent+2*x.step {
		t.Fatalf("read back over %d bytes of %d, past the %d that come before the jump", back, info.Size(), x.recent)
	}
}

func TestImageNumberGivenTwiceIsTheOneOfItsMessage(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	first, second, third := testPNG(t, 2, 2, red), testPNG(t, 3, 1, blue), testPNG(t, 5, 1, blue)
	lines := fillerLines(0, 20)
	lines = append(lines, claudeImageRecord(t, "u1", imageTestTime(20), []int{1}, "[Image #1]", imageBlock(first)))
	lines = append(lines, fillerLines(21, 200)...)
	lines = append(lines, claudeImageRecord(t, "u2", imageTestTime(200), []int{1}, "[Image #1]", imageBlock(second)))
	lines = append(lines, fillerLines(201, 210)...)
	lines = append(lines, claudeImageRecord(t, "u3", imageTestTime(210), []int{1}, "[Image #1]", imageBlock(third)))
	// The last message lost its image: another's is not shown in its place.
	lines = append(lines, claudeImageRecord(t, "u4", imageTestTime(220), []int{1}, "[Image #1]"))
	writeImageLines(t, path, lines...)
	a := MakeClaudeAdapter([]string{dir})
	for minute, want := range map[int][]byte{20: first, 200: second, 210: third} {
		findTestImage(t, smallImageIndexes(), a, path, 1, minute, want)
	}
	_, err := smallImageIndexes().find(a, path, 1, parseTime(imageTestTime(220)))
	assertNoImage(t, err)
	// An answer that names the number later means the last one before it.
	findTestImage(t, smallImageIndexes(), a, path, 1, 205, second)
}

func TestImageSourceAfterItsMessage(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	pasted := testPNG(t, 4, 4, blue)
	file := filepath.Join(dir, "shot.png")
	if err := os.WriteFile(file, pasted, 0o600); err != nil {
		t.Fatal(err)
	}
	message := claudeImageRecord(t, "u1", imageTestTime(50), []int{7}, "[Image #7]")
	// The message and the record that names its file are in two steps of the reading.
	lines := append(fillerLines(0, 50), message, fillerLine(51), fillerLine(51), fillerLine(51), claudeSourceRecord(t, "u1", file))
	writeImageLines(t, path, append(lines, fillerLines(52, 60)...)...)
	x := smallImageIndexes()
	x.step = 1024
	findTestImage(t, x, MakeClaudeAdapter([]string{dir}), path, 7, 50, pasted)

	// Far back, reached by its time.
	appendImageLines(t, path, strings.Join(fillerLines(60, 3000), "\n")+"\n")
	findTestImage(t, smallImageIndexes(), MakeClaudeAdapter([]string{dir}), path, 7, 50, pasted)
}

func TestImageOfAGrowingTranscript(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	a := MakeClaudeAdapter([]string{dir})
	first, second := testPNG(t, 2, 2, red), testPNG(t, 3, 1, blue)
	writeImageLines(t, path, claudeImageRecord(t, "u1", imageTestTime(1), []int{1}, "[Image #1]", imageBlock(first)))
	x := smallImageIndexes()
	findTestImage(t, x, a, path, 1, 1, first)

	record := claudeImageRecord(t, "u2", imageTestTime(2), []int{2}, "[Image #2]", imageBlock(second))
	appendImageLines(t, path, record[:len(record)/2])
	_, err := x.find(a, path, 2, parseTime(imageTestTime(2)))
	assertImageUnread(t, err)
	appendImageLines(t, path, record[len(record)/2:]+"\n")
	findTestImage(t, x, a, path, 2, 2, second)
	findTestImage(t, x, a, path, 1, 1, first)

	// More than an index carries on with: the transcript is read from its end again.
	third := testPNG(t, 6, 1, blue)
	appendImageLines(t, path, strings.Join(fillerLines(3, 200), "\n")+"\n"+
		claudeImageRecord(t, "u3", imageTestTime(200), []int{3}, "[Image #3]", imageBlock(third))+"\n")
	before := x.file(path).read
	findTestImage(t, x, a, path, 3, 200, third)
	if read := x.file(path).read - before; read > 32*1024+imageProbeSize {
		t.Fatalf("%d bytes read for the newest image", read)
	}

	// Written again under the same name: nothing of the old file is given.
	writeImageLines(t, path, claudeImageRecord(t, "u9", imageTestTime(1), []int{1}, "[Image #1]", imageBlock(second)), strings.Join(fillerLines(3, 400), "\n"))
	findTestImage(t, x, a, path, 1, 1, second)
}

func TestImageReadIsBoundedAndGoesOn(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	pasted := testPNG(t, 2, 2, red)
	// No record but the message's has a time to jump to.
	filler := `{"type":"assistant","message":{"content":"` + strings.Repeat("y", 900) + `"}}`
	lines := []string{claudeImageRecord(t, "u1", imageTestTime(1), []int{1}, "[Image #1]", imageBlock(pasted))}
	for i := 0; i < 400; i++ {
		lines = append(lines, filler)
	}
	writeImageLines(t, path, lines...)
	a := MakeClaudeAdapter([]string{dir})
	x := smallImageIndexes()
	x.step, x.budget, x.recent = 8*1024, 100*1024, 1<<40
	asked := 0
	for {
		asked++
		before := x.file(path).read
		view, err := x.find(a, path, 1, parseTime(imageTestTime(1)))
		if read := x.file(path).read - before; read > x.budget+imageProbeSize+x.step {
			t.Fatalf("one request read %d bytes", read)
		}
		if err == nil {
			assertImage(t, view, pasted)
			break
		}
		assertImageUnread(t, err)
		if asked > 20 {
			t.Fatal("the requests do not go on from one another")
		}
	}
	if asked < 3 {
		t.Fatalf("found after %d requests: the budget bounds nothing", asked)
	}
	// Known to its first byte: an image that is not there is not there.
	_, err := x.find(a, path, 2, parseTime(imageTestTime(1)))
	assertNoImage(t, err)
}

func TestImagesAskedAtOnceShareTheReading(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	const images = 12
	var lines []string
	want := map[int][]byte{}
	for i := 1; i <= images; i++ {
		want[i] = testPNG(t, i, 2, red)
		lines = append(lines, claudeImageRecord(t, fmt.Sprintf("u%d", i), imageTestTime(i), []int{i}, "look", imageBlock(want[i])))
		lines = append(lines, fillerLine(i))
	}
	lines = append(lines, fillerLines(images+1, 600)...)
	writeImageLines(t, path, lines...)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	a := MakeClaudeAdapter([]string{dir})
	x := smallImageIndexes()
	x.recent = 1 << 40
	var wg sync.WaitGroup
	errs := make([]error, images+1)
	for i := 1; i <= images; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			view, err := x.find(a, path, i, parseTime(imageTestTime(i)))
			if err == nil && string(view.Data) != string(want[i]) {
				err = fmt.Errorf("another image")
			}
			errs[i] = err
		}()
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("image %d: %v", i, err)
		}
	}
	// Each step may read again the line it began in the middle of.
	if read := x.file(path).read; read < info.Size()/2 || read > info.Size()*3/2+imageProbeSize {
		t.Fatalf("%d bytes read for %d images of a transcript of %d", read, images, info.Size())
	}
}

// An image that is found does not wait for the reading another one needs: the index is free between two steps.
func TestAReadingLeavesItsTurnBetweenSteps(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "s.jsonl")
	newest := testPNG(t, 2, 2, red)
	writeImageLines(t, path, append(fillerLines(0, 300), claudeImageRecord(t, "u1", imageTestTime(300), []int{1}, "look", imageBlock(newest)))...)
	a := MakeClaudeAdapter([]string{dir})
	x := smallImageIndexes()
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	long := &imageHunt{n: 9, at: parseTime(imageTestTime(0))}
	steps := 0
	for settled := false; !settled; steps++ {
		if _, settled, err = x.file(path).turn(x, a, file, long); err != nil {
			t.Fatal(err)
		}
		before := x.file(path).read
		findTestImage(t, x, a, path, 1, 300, newest)
		if steps > 0 && x.file(path).read != before {
			t.Fatal("an image that is known was looked for again")
		}
	}
	if steps < 5 {
		t.Fatalf("the whole transcript was read in %d steps", steps)
	}
}

// heldFinder stops in the middle of its reading until it is let go.
type heldFinder struct {
	ImageFinder
	once    sync.Once
	reading chan struct{}
	release chan struct{}
}

func (h *heldFinder) ImageRecord(line []byte) (imageRecord, bool) {
	h.once.Do(func() {
		close(h.reading)
		<-h.release
	})
	return h.ImageFinder.ImageRecord(line)
}

// The reading of one session keeps nobody waiting for an image of another: were they to share a lock, this test would hang.
func TestAReadingKeepsNoOtherSessionWaiting(t *testing.T) {
	dir := t.TempDir()
	long, short := filepath.Join(dir, "long.jsonl"), filepath.Join(dir, "short.jsonl")
	first, second := testPNG(t, 2, 2, red), testPNG(t, 3, 2, red)
	writeImageLines(t, long, claudeImageRecord(t, "u1", imageTestTime(1), []int{1}, "look", imageBlock(first)))
	writeImageLines(t, short, claudeImageRecord(t, "u2", imageTestTime(2), []int{1}, "look", imageBlock(second)))
	a := MakeClaudeAdapter([]string{dir})
	x := smallImageIndexes()
	held := &heldFinder{ImageFinder: a, reading: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() {
		_, err := x.find(held, long, 1, parseTime(imageTestTime(1)))
		done <- err
	}()
	<-held.reading
	findTestImage(t, x, a, short, 1, 2, second)
	close(held.release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestPicturesOfAToolAreNoImageOfAMessage(t *testing.T) {
	line := jsonLine(t, map[string]any{"type": "user", "timestamp": imageTestTime(1), "message": map[string]any{"role": "user", "content": []any{
		map[string]any{"type": "tool_result", "tool_use_id": "t1", "content": []any{imageBlock(testPNG(t, 2, 2, red))}},
	}}})
	if rec, ok := MakeClaudeAdapter(nil).ImageRecord([]byte(line)); ok {
		t.Fatalf("%d images", len(rec.images))
	}
	// A message that quotes the name of such a block keeps its own.
	quoting := claudeImageRecord(t, "u1", imageTestTime(1), nil, `a "tool_result" here`, imageBlock(testPNG(t, 2, 2, red)))
	if rec, ok := MakeClaudeAdapter(nil).ImageRecord([]byte(quoting)); !ok || len(rec.images) != 1 {
		t.Fatal("the image of a message that quotes a block is lost")
	}
}
