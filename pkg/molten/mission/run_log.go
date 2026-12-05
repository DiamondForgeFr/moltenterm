// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"bytes"
	"os"
	"regexp"
	"sync"
	"sync/atomic"
)

// A running command's log is followed from a cursor (#819): each update reads only the bytes appended since the last
// one, so its cost follows the new output, not the size of the log. The cursor lives in memory, one per run, shared by
// the watcher, List and a build's own updates; it is dropped once the run ends.
//
// It reads the whole log once, in chunks, when it starts (the run is new, or wavesrv restarted and follows it again),
// and again from the start when the log was replaced (another file at its path) or truncated (shorter than what was
// read). A log rewritten in place to the same length or longer between two updates is not seen: the runs only ever
// append to it.
//
// Only phase markers are taken from the text, never the run's end (that is the supervisor's completion file). A line
// is complete at its newline; the last line, still without one, counts as a provisional phase and is replaced by the
// line once complete.

const (
	logReadChunk = 64 << 10
	// The longest line the cursor keeps while it waits for its newline: a longer line is dropped up to its newline and
	// is never a phase. It bounds the memory a cursor holds, whatever the log holds.
	maxLogCarry = 64 << 10
)

var (
	phaseLineRegex = regexp.MustCompile(`^\s*▶ phase:\s*(.+?)\s*$`)
	phaseMark      = []byte("▶ phase:")
)

type runLogCursor struct {
	lock   sync.Mutex
	path   string
	info   os.FileInfo
	offset int64
	carry  []byte
	// The current line is longer than maxLogCarry: its bytes are dropped until its newline.
	skipping bool
	// The phases of the complete lines read, then the last line's if it is one.
	phases         []string
	provisional    string
	hasProvisional bool
}

func (r *Runs) logCursor(id string) *runLogCursor {
	if cursor, ok := r.logCursors.Load(id); ok {
		return cursor.(*runLogCursor)
	}
	cursor, _ := r.logCursors.LoadOrStore(id, &runLogCursor{})
	return cursor.(*runLogCursor)
}

func (r *Runs) dropLogCursor(id string) {
	r.logCursors.Delete(id)
}

// logBytesRead is how many log bytes r's cursors have read, for the tests and benchmarks.
func logBytesRead(r *Runs) int64 {
	return r.logRead.Load()
}

func (c *runLogCursor) reset(path string) {
	c.path = path
	c.info = nil
	c.offset = 0
	c.carry = nil
	c.skipping = false
	c.phases = nil
	c.provisional, c.hasProvisional = "", false
}

// follow reads what was appended to the log at path and returns its size, and its phases when they differ from known
// (a copy the caller owns; nil when they are the same). A missing or unreadable log is an empty one.
func (c *runLogCursor) follow(path string, known []string, counter *atomic.Int64) (int64, []string) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.path != path {
		c.reset(path)
	}
	info, err := os.Stat(path)
	if err != nil {
		c.reset(path)
		return 0, c.differs(known)
	}
	if c.info != nil && os.SameFile(c.info, info) && info.Size() == c.offset {
		return c.offset, c.differs(known)
	}
	file, err := os.Open(path)
	if err != nil {
		c.reset(path)
		return 0, c.differs(known)
	}
	defer file.Close()
	if info, err = file.Stat(); err != nil {
		c.reset(path)
		return 0, c.differs(known)
	}
	if c.info == nil || !os.SameFile(c.info, info) || info.Size() < c.offset {
		c.reset(path)
	}
	c.info = info
	counter.Add(c.readTo(file, info.Size()))
	return c.offset, c.differs(known)
}

// readTo reads from the cursor to end, the size the log had when it was looked at: what is written meanwhile is for
// the next update.
func (c *runLogCursor) readTo(file *os.File, end int64) int64 {
	if end <= c.offset {
		return 0
	}
	buf := make([]byte, min(end-c.offset, logReadChunk))
	var read int64
	for c.offset < end {
		want := min(end-c.offset, int64(len(buf)))
		n, _ := file.ReadAt(buf[:want], c.offset)
		if n > 0 {
			c.consume(buf[:n])
			c.offset += int64(n)
			read += int64(n)
		}
		if int64(n) < want {
			break
		}
	}
	c.provisional, c.hasProvisional = "", false
	if !c.skipping {
		c.provisional, c.hasProvisional = phaseOf(c.carry)
	}
	return read
}

func (c *runLogCursor) consume(data []byte) {
	for len(data) > 0 {
		end := bytes.IndexByte(data, '\n')
		if end < 0 {
			c.keep(data)
			return
		}
		line := data[:end]
		data = data[end+1:]
		if c.skipping {
			c.skipping = false
			continue
		}
		if len(c.carry) > 0 {
			if len(c.carry)+len(line) > maxLogCarry {
				c.carry = c.carry[:0]
				continue
			}
			line = append(c.carry, line...)
			c.carry = c.carry[:0]
		}
		if phase, ok := phaseOf(line); ok {
			c.phases = append(c.phases, phase)
		}
	}
}

// keep holds the start of a line until its newline, up to maxLogCarry bytes.
func (c *runLogCursor) keep(data []byte) {
	if c.skipping {
		return
	}
	if len(c.carry)+len(data) > maxLogCarry {
		c.carry = nil
		c.skipping = true
		return
	}
	c.carry = append(c.carry, data...)
}

func phaseOf(line []byte) (string, bool) {
	if len(line) > maxLogCarry || !bytes.Contains(line, phaseMark) {
		return "", false
	}
	m := phaseLineRegex.FindSubmatch(line)
	if m == nil {
		return "", false
	}
	return string(m[1]), true
}

func (c *runLogCursor) differs(known []string) []string {
	count := len(c.phases)
	if c.hasProvisional {
		count++
	}
	same := len(known) == count
	for i := 0; same && i < len(c.phases); i++ {
		same = known[i] == c.phases[i]
	}
	if same && c.hasProvisional {
		same = known[count-1] == c.provisional
	}
	if same {
		return nil
	}
	phases := make([]string, 0, count)
	phases = append(phases, c.phases...)
	if c.hasProvisional {
		phases = append(phases, c.provisional)
	}
	return phases
}
