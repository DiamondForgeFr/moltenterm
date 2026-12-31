// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"sync"
	"time"
)

// The "[Image #N]" numbers an agent may have on its screen (FR-CONV-003, #3070, AC-7). The conversation view pastes an image's
// path and waits for the agent to draw a placeholder; the transcript is where the numbers of the images before it are written
// (the imagePasteIds of each message of the developer), and those that are only named (a compaction's summary, an answer).
//
// They are those of the agent's process, not of the file (#3194): a process that starts loads what follows the session's last
// compaction, and may number its images from 1 again. So the file is read whole, and each compaction is remembered.
//
// A transcript has no size limit here (#3157): it is read once, a line at a time, and then only what was appended to it. An
// answer is given only for a transcript read to its end, so a part that was not read is never taken for "no image there".

const (
	// imageNumberFiles bounds the transcripts remembered. Each is a few hundred bytes: a number, an offset, and the end of
	// what was read.
	imageNumberFiles = 64
	// imageNumberMark is how much of the end of what was read is kept, to tell a transcript that only grew from one that was
	// written again under the same name.
	imageNumberMark = 256
	// imageNumberCarry is how much of a line too long to hold is kept between two pieces of it: more than the numbers of one
	// message take.
	imageNumberCarry = 4 * 1024
	// A last line with no end is being written, unless it stays as it is for imageTailSettle: the agent was stopped in the
	// middle of it.
	imageTailSettle = time.Second
	imageTailPoll   = 50 * time.Millisecond
)

// ErrImagesReading: the time ran out before the end of the transcript. What was read is kept, so the next call goes on from
// there.
var ErrImagesReading = errors.New("the session's transcript is not read to its end yet")

var errImagesUnknown = errors.New("the session's transcript cannot be read for its images")

var imagePasteIdsMarker = []byte(`"imagePasteIds"`)

// imagePasteIdsRaw finds the numbers in a line that is not parsed. The quotes of a text that quotes the key are escaped in a
// JSON line, so what it matches is a key.
var imagePasteIdsRaw = regexp.MustCompile(`"imagePasteIds"\s*:\s*\[([0-9,\s]*)`)
var digitsRegex = regexp.MustCompile(`[0-9]+`)

// A number named in a text. A long paste takes one of the same numbers: "[Pasted text #414 +8 lines]".
var imageNamed, textNamed = []byte("[Image #"), []byte("[Pasted text #")
var imageNamedRegex = regexp.MustCompile(`\[Image #([0-9]{1,7})\]`)
var textNamedRegex = regexp.MustCompile(`\[Pasted text #([0-9]{1,7})[ \]]`)

var compactMarker = []byte(`"compact_boundary"`)

var sessionPasteNumbers = makePasteNumbers()

// ImageNumbers is what a transcript tells of the numbers one process of the agent knows: those of the records after the last
// compaction before it started, what it recorded itself included.
type ImageNumbers struct {
	// Highest is the highest number of an image there, 0 for none: the process never gives one at or below it again.
	Highest int
	// Named holds the numbers of images that a text there names: the process may draw any of them again.
	Named map[int]struct{}
	// Counters are other numbers the process may count on from, which a new one is then just above: the highest one named, of an
	// image or of a long paste, and the highest of the whole file.
	Counters []int
}

// ConversationImageNumbers reads the transcript of the agent running in a block for its process that started at since (Unix
// milliseconds; 0: not known, so every record counts). It fails when the numbers cannot be told: ErrImagesReading when ctx
// ended before the whole transcript was read, another error for a transcript that is not Claude Code's, not known for certain
// or unreadable. A transcript the agent has not written yet holds none.
//
// A process that went to this session later (/resume in a running agent) loaded it then, after a compaction that may be more
// recent than its own start (#3194).
func ConversationImageNumbers(ctx context.Context, blockId string, since int64) (ImageNumbers, error) {
	m := defaultManager
	if m == nil {
		return ImageNumbers{}, errImagesUnknown
	}
	return m.imageNumbers(ctx, blockId, since)
}

func (m *Manager) imageNumbers(ctx context.Context, blockId string, since int64) (ImageNumbers, error) {
	path, err := m.imageTranscript(blockId)
	if err != nil || path == "" {
		return ImageNumbers{}, err
	}
	if report, ok := m.report(blockId); ok && report.path == path {
		since = max(since, report.changed)
	}
	return sessionPasteNumbers.numbers(ctx, path, since)
}

// ConversationImageProgress is how much of that transcript was read, and its size then, in bytes: what the log of a refused
// message tells. Zeros when none was read.
func ConversationImageProgress(blockId string) (read int64, total int64) {
	m := defaultManager
	if m == nil {
		return 0, 0
	}
	path, err := m.imageTranscript(blockId)
	if err != nil || path == "" {
		return 0, 0
	}
	return sessionPasteNumbers.progress(path)
}

// imageTranscript is the transcript of the agent running in a block, "" for one it has not written yet: a new session, or the
// one /clear starts, which only the agent's own hook tells of (PendingSession).
func (m *Manager) imageTranscript(blockId string) (string, error) {
	agent, path, ok := m.LinkedSession(blockId)
	if !ok || path == "" {
		agent, path, ok = m.PendingSession(blockId)
	}
	if !ok || path == "" {
		return "", errImagesUnknown
	}
	adapter, isClaude := m.adapterFor(agent).(*ClaudeAdapter)
	if !isClaude {
		return "", errImagesUnknown
	}
	resolved, pending, err := ValidateReportedSessionPath(adapter, path)
	if err != nil || pending {
		return "", err
	}
	return resolved, nil
}

// numberNote is what one record tells of the numbers: the highest of its own images, the images and the highest long paste its
// texts name, and whether it is a compaction, and when.
type numberNote struct {
	highest int
	named   []int
	pasted  int
	compact bool
	at      int64
}

func (n numberNote) empty() bool {
	return n.highest == 0 && len(n.named) == 0 && n.pasted == 0 && !n.compact
}

// numbersSince is ImageNumbers of the process that started at since. A compaction whose time is not known cuts nothing.
func numbersSince(notes []numberNote, since int64) ImageNumbers {
	from, whole := 0, 0
	for i, note := range notes {
		whole = max(whole, note.highest)
		if note.compact && note.at > 0 && note.at < since {
			from = i
		}
	}
	rtn := ImageNumbers{Named: map[int]struct{}{}}
	named := 0
	for _, note := range notes[from:] {
		rtn.Highest = max(rtn.Highest, note.highest)
		named = max(named, note.pasted)
		for _, n := range note.named {
			rtn.Named[n] = struct{}{}
			named = max(named, n)
		}
	}
	rtn.Counters = []int{named, whole}
	return rtn
}

// pasteNumbers remembers, for each transcript, the numbers read and how far it was read.
type pasteNumbers struct {
	lineMax  int
	bufSize  int
	settle   time.Duration
	maxFiles int

	lock  sync.Mutex
	files map[string]*imageNumberFile
	uses  int64
}

// imageNumberFile is what is known of one transcript up to offset, which is always the start of a line. Its turn is held
// by the one call that reads it.
type imageNumberFile struct {
	turn   chan struct{}
	used   int64
	info   os.FileInfo
	offset int64
	notes  []numberNote
	mark   []byte
}

func makePasteNumbers() *pasteNumbers {
	return &pasteNumbers{
		lineMax: imageLineMax, bufSize: imageReadBuf, settle: imageTailSettle, maxFiles: imageNumberFiles,
		files: map[string]*imageNumberFile{},
	}
}

func (c *pasteNumbers) file(path string) *imageNumberFile {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.uses++
	f := c.files[path]
	if f == nil {
		if len(c.files) >= c.maxFiles {
			c.dropOldestLocked()
		}
		f = &imageNumberFile{turn: make(chan struct{}, 1)}
		c.files[path] = f
	}
	f.used = c.uses
	return f
}

func (c *pasteNumbers) dropOldestLocked() {
	oldest := ""
	for path, f := range c.files {
		if oldest == "" || f.used < c.files[oldest].used {
			oldest = path
		}
	}
	delete(c.files, oldest)
}

func (c *pasteNumbers) known(path string) *imageNumberFile {
	c.lock.Lock()
	defer c.lock.Unlock()
	return c.files[path]
}

// progress never waits: a transcript another call reads at this moment tells nothing.
func (c *pasteNumbers) progress(path string) (read int64, total int64) {
	f := c.known(path)
	if f == nil {
		return 0, 0
	}
	select {
	case f.turn <- struct{}{}:
	default:
		return 0, 0
	}
	defer func() { <-f.turn }()
	if f.info == nil {
		return 0, 0
	}
	return f.offset, f.info.Size()
}

func (c *pasteNumbers) numbers(ctx context.Context, path string, since int64) (ImageNumbers, error) {
	f := c.file(path)
	select {
	case f.turn <- struct{}{}:
	case <-ctx.Done():
		return ImageNumbers{}, ErrImagesReading
	}
	defer func() { <-f.turn }()
	end := int64(-1)
	var still time.Time
	for {
		tail, err := c.advance(ctx, path, f)
		if err != nil {
			return ImageNumbers{}, err
		}
		now := f.offset + tail.size
		if tail.complete || (now == end && time.Since(still) >= c.settle) {
			return numbersSince(append(slices.Clip(f.notes), tail.note), since), nil
		}
		if now != end {
			end, still = now, time.Now()
		}
		select {
		case <-time.After(imageTailPoll):
		case <-ctx.Done():
			return ImageNumbers{}, ErrImagesReading
		}
	}
}

// advance reads the transcript from where it was left to its end, and gives its last line when that has no end yet: it is
// not counted as read, since the rest of it may still come.
func (c *pasteNumbers) advance(ctx context.Context, path string, f *imageNumberFile) (numberLine, error) {
	li, err := os.Lstat(path)
	if err != nil || !li.Mode().IsRegular() {
		return numberLine{}, fmt.Errorf("not a regular session transcript")
	}
	file, err := os.Open(path)
	if err != nil {
		return numberLine{}, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return numberLine{}, err
	}
	if !f.continues(file, info) {
		f.offset, f.notes, f.mark = 0, nil, nil
	}
	f.info = info
	if _, err := file.Seek(f.offset, io.SeekStart); err != nil {
		return numberLine{}, err
	}
	reader := bufio.NewReaderSize(file, c.bufSize)
	for {
		line, err := c.readLine(ctx, reader, f.mark)
		if err != nil {
			return numberLine{}, err
		}
		if !line.ended {
			return line, nil
		}
		f.offset += line.size
		if !line.note.empty() {
			f.notes = append(f.notes, line.note)
		}
		f.mark = line.mark
	}
}

// continues tells whether the file is the one read before, with what was read still in it.
func (f *imageNumberFile) continues(file *os.File, info os.FileInfo) bool {
	if f.info == nil || !os.SameFile(f.info, info) || info.Size() < f.offset {
		return false
	}
	now := make([]byte, len(f.mark))
	if _, err := file.ReadAt(now, f.offset-int64(len(f.mark))); err != nil {
		return false
	}
	return bytes.Equal(now, f.mark)
}

// numberLine is a line of a transcript: its size, the numbers it holds, whether its line feed was read, and whether it is a
// whole record (or nothing) without it. mark is the end of the transcript up to it.
type numberLine struct {
	size     int64
	note     numberNote
	ended    bool
	complete bool
	mark     []byte
}

// readLine reads one line of any length. One longer than lineMax is not held: its numbers are found piece by piece.
func (c *pasteNumbers) readLine(ctx context.Context, reader *bufio.Reader, mark []byte) (numberLine, error) {
	line := numberLine{mark: mark}
	var held []byte
	long := false
	for {
		if ctx.Err() != nil {
			return numberLine{}, ErrImagesReading
		}
		piece, err := reader.ReadSlice('\n')
		more := err == bufio.ErrBufferFull
		if err != nil && !more && err != io.EOF {
			return numberLine{}, err
		}
		line.size += int64(len(piece))
		line.mark = lastBytes(line.mark, piece, imageNumberMark)
		if !long && !more && held == nil {
			held = piece
		} else {
			held = append(held, piece...)
		}
		if long || len(held) > c.lineMax {
			long = true
			line.note.highest = max(line.note.highest, rawPasteId(held))
			line.note.addNamed(held)
			held = lastBytes(nil, held, imageNumberCarry)
		}
		if more {
			continue
		}
		line.ended = err == nil
		if long {
			return line, nil
		}
		text := bytes.TrimSpace(held)
		line.note = lineNote(text)
		line.complete = len(text) == 0 || (!line.ended && json.Valid(text))
		return line, nil
	}
}

// lastBytes is a copy of the last n bytes of a followed by b.
func lastBytes(a []byte, b []byte, n int) []byte {
	if len(b) >= n {
		return append([]byte(nil), b[len(b)-n:]...)
	}
	a = a[max(0, len(a)+len(b)-n):]
	return append(append(make([]byte, 0, len(a)+len(b)), a...), b...)
}

// lineNote is what a line of the main conversation tells. A message sent while the agent works is not a user record: its
// numbers are in the attachment of a queued_command, and often nowhere else. So any other record counts for every number it
// holds, at any depth, of a type not known here too, and so does a line that is not a record (one cut by a stop, with the next
// glued to it): a number too high only refuses an image, one too low could send the message without it.
func lineNote(text []byte) numberNote {
	if !bytes.Contains(text, imagePasteIdsMarker) && !bytes.Contains(text, imageNamed) && !bytes.Contains(text, textNamed) &&
		!bytes.Contains(text, compactMarker) {
		return numberNote{}
	}
	var rec struct {
		Type          string    `json:"type"`
		Subtype       string    `json:"subtype"`
		Timestamp     string    `json:"timestamp"`
		IsSidechain   bool      `json:"isSidechain"`
		ImagePasteIds []float64 `json:"imagePasteIds"`
	}
	var note numberNote
	if json.Unmarshal(text, &rec) != nil {
		note.highest = rawPasteId(text)
		note.addNamed(text)
		return note
	}
	if rec.IsSidechain {
		return numberNote{}
	}
	note.addNamed(text)
	note.compact, note.at = rec.Type == "system" && rec.Subtype == "compact_boundary", parseTime(rec.Timestamp)
	if rec.Type != "user" {
		note.highest = rawPasteId(text)
		return note
	}
	for _, n := range rec.ImagePasteIds {
		if n >= 1 && n <= imageMaxN {
			note.highest = max(note.highest, int(n))
		}
	}
	return note
}

func (n *numberNote) addNamed(text []byte) {
	if bytes.Contains(text, imageNamed) {
		for _, m := range imageNamedRegex.FindAllSubmatch(text, -1) {
			if v := atoiSafe(string(m[1])); v >= 1 && v <= imageMaxN && !slices.Contains(n.named, v) {
				n.named = append(n.named, v)
			}
		}
	}
	if bytes.Contains(text, textNamed) {
		for _, m := range textNamedRegex.FindAllSubmatch(text, -1) {
			if v := atoiSafe(string(m[1])); v <= imageMaxN {
				n.pasted = max(n.pasted, v)
			}
		}
	}
}

func rawPasteId(text []byte) int {
	if !bytes.Contains(text, imagePasteIdsMarker) {
		return 0
	}
	highest := 0
	for _, m := range imagePasteIdsRaw.FindAllSubmatch(text, -1) {
		for _, digits := range digitsRegex.FindAll(m[1], -1) {
			if n := atoiSafe(string(digits)); n <= imageMaxN {
				highest = max(highest, n)
			}
		}
	}
	return highest
}
