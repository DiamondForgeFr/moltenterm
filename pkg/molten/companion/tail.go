// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"fmt"
	"io"
	"os"
)

const (
	// A transcript larger than this is read from its last tailStartBytes only (its start would cost seconds and
	// memory for answers long scrolled away).
	tailFullReadMax = 64 * 1024 * 1024
	tailStartBytes  = 32 * 1024 * 1024
	// At most this much is read per poll, so a burst never blocks the follower for long.
	tailChunkMax = 2 * 1024 * 1024
	// Longer records (a large tool result, an image) are skipped whole.
	tailLineMax  = 8 * 1024 * 1024
	tailReadSize = 256 * 1024
)

// ReadStats counts what a follower asked of the file system: the stats of the path, the reads that returned bytes, the
// bytes read and the opens (the measure of #2841: a transcript is read once per change, whoever follows it).
type ReadStats struct {
	Stats int64
	Reads int64
	Bytes int64
	Opens int64
}

func (s ReadStats) add(o ReadStats) ReadStats {
	return ReadStats{Stats: s.Stats + o.Stats, Reads: s.Reads + o.Reads, Bytes: s.Bytes + o.Bytes, Opens: s.Opens + o.Opens}
}

// follower reads a transcript as it grows: only the appended bytes, complete lines only (the last line may be
// half-written), and starts over when the file shrinks or is replaced. The file is opened read-only.
type follower struct {
	path     string
	file     *os.File
	info     os.FileInfo
	offset   int64
	partial  []byte
	skipping bool
	buf      []byte
	stats    ReadStats
	// lineAt: the offset in the file of the line emit is given, which the conversation's keys are made of.
	lineAt int64
}

func openFollower(path string) (*follower, error) {
	f := &follower{path: path, buf: make([]byte, tailReadSize)}
	if err := f.open(); err != nil {
		return nil, err
	}
	return f, nil
}

func (f *follower) open() error {
	// The path was checked resolved; a file replaced by a link since then is not followed out of the session root.
	if li, err := os.Lstat(f.path); err != nil || li.Mode()&os.ModeSymlink != 0 || !li.Mode().IsRegular() {
		return fmt.Errorf("not a regular session transcript")
	}
	file, err := os.Open(f.path)
	if err != nil {
		return err
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return err
	}
	if f.file != nil {
		f.file.Close()
	}
	f.stats.Opens++
	f.file, f.info = file, info
	f.offset, f.partial, f.skipping = 0, nil, false
	return nil
}

func (f *follower) close() {
	if f.file != nil {
		f.file.Close()
		f.file = nil
	}
}

// poll reads what was appended since the last call and hands each complete line to emit. reset tells that the file
// was replaced or truncated: what was read before no longer holds. more tells that unread bytes remain.
func (f *follower) poll(emit func(line []byte)) (reset bool, more bool, err error) {
	f.stats.Stats++
	cur, err := os.Stat(f.path)
	if err != nil {
		return false, false, err
	}
	if !os.SameFile(cur, f.info) {
		if err := f.open(); err != nil {
			return false, false, err
		}
		reset = true
	}
	size := cur.Size()
	if size < f.offset {
		f.offset, f.partial, f.skipping = 0, nil, false
		reset = true
	}
	if reset {
		// The caller starts a new session first: lines read now would go to the old one.
		return true, size > 0, nil
	}
	if f.offset == 0 && size > tailFullReadMax {
		f.offset = size - tailStartBytes
		// The first line read is most likely cut.
		f.skipping = true
	}
	end := size
	if end-f.offset > tailChunkMax {
		end = f.offset + tailChunkMax
	}
	for f.offset < end {
		want := int64(len(f.buf))
		if end-f.offset < want {
			want = end - f.offset
		}
		n, rerr := f.file.ReadAt(f.buf[:want], f.offset)
		if n > 0 {
			f.stats.Reads++
			f.stats.Bytes += int64(n)
			f.offset += int64(n)
			f.feed(f.buf[:n], emit)
		}
		if rerr != nil && rerr != io.EOF {
			return reset, false, rerr
		}
		if n == 0 {
			break
		}
	}
	return reset, f.offset < size, nil
}

func (f *follower) feed(data []byte, emit func(line []byte)) {
	// data ends at f.offset: the offset of a line is the file's, whatever the buffers that carried it.
	base := f.offset - int64(len(data))
	total := len(data)
	for len(data) > 0 {
		at := total - len(data)
		idx := bytes.IndexByte(data, '\n')
		if idx < 0 {
			if !f.skipping {
				f.partial = append(f.partial, data...)
				if len(f.partial) > tailLineMax {
					f.partial, f.skipping = nil, true
				}
			}
			return
		}
		chunk := data[:idx]
		data = data[idx+1:]
		if f.skipping {
			f.skipping = false
			f.partial = nil
			continue
		}
		var line []byte
		start := base + int64(at)
		if len(f.partial) > 0 {
			start -= int64(len(f.partial))
			line = append(f.partial, chunk...)
			f.partial = nil
		} else {
			line = chunk
		}
		if len(line) > tailLineMax {
			continue
		}
		if len(bytes.TrimSpace(line)) > 0 {
			f.lineAt = start
			emit(line)
		}
	}
}
