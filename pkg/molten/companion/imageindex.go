// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"slices"
	"sort"
	"sync"
)

// Where the images of a transcript are (#3209). A transcript has no size limit: one of more than a gigabyte is common after
// weeks of work, and the image somebody asks for is nearly always in its last megabytes. So it is read from its end, a step at
// a time, and what was read is remembered: the place of each message that holds images, never the images themselves. An image
// far back is looked for where its message's time points to first, since the records of a transcript follow one another in time.
//
// What is known is one range of the file, [lo, hi), and the records found around a time outside it. Requests for the same
// transcript share it and take turns between two steps, so each one profits from what the others read. One request reads a
// bounded number of bytes: past it, it says the image is not read for now, and the next one goes on from there.

const (
	imageStepSize = 4 * 1024 * 1024
	// What is read from the end before the time of the message is used to jump to it.
	imageRecentSize = 32 * 1024 * 1024
	// What one request reads at most.
	imageReadBudget = 1 << 30
	// A transcript that grew by more than this since it was read is read from its end again: the newest part comes first.
	imageGrowthMax = 64 * 1024 * 1024
	// How much is read at a place of the file to find the time there.
	imageProbeSize = 256 * 1024
	imageProbeMax  = 16 * 1024 * 1024
	// A jump reads this much before and after the place the time points to, for records a little out of order.
	imageJumpMargin = 1024 * 1024
	imageIndexFiles = 32
	// The records an agent writes for one message (its text, its images, their files) are dated within this of one another.
	sameMessageMs = 5000
)

var errImageStale = errors.New("the transcript is not read far enough, or changed meanwhile")

// recordedImage is an image of a record: the number its message calls it by, its base64 text as the transcript holds it, and
// the path the transcript records for it. Neither is trusted: readImage decodes and checks what it gets.
type recordedImage struct {
	n    int
	b64  string
	path string
}

// imageRecord is what one line of a transcript tells of the images of the user's messages.
type imageRecord struct {
	at     int64
	uuid   string
	images []recordedImage
	// unnumbered: the record numbers none of its images, so only its message's time and their order tell them.
	unnumbered bool
	// sources are the files the images of the record sourceOf came from.
	sourceOf string
	sources  []string
}

type imagePlace struct {
	recordedImage
	has bool
}

type imageEntry struct {
	off, size  int64
	at         int64
	uuid       string
	unnumbered bool
	images     []imagePlace
}

// imagePick is one place an image may be read from.
type imagePick struct {
	off, size int64
	index     int
	at        int64
	has       bool
	path      string
}

type imageIndexes struct {
	step, recent, budget, growth int64

	lock  sync.Mutex
	files map[string]*imageIndex
	uses  int64
}

func makeImageIndexes() *imageIndexes {
	return &imageIndexes{
		step: imageStepSize, recent: imageRecentSize, budget: imageReadBudget, growth: imageGrowthMax,
		files: map[string]*imageIndex{},
	}
}

var sessionImages = makeImageIndexes()

// imageIndex is what is known of one transcript. Its lock is held for one step at a time.
type imageIndex struct {
	lock sync.Mutex
	used int64

	info   os.FileInfo
	lo, hi int64
	// mark is the end of what was read, to tell a file that only grew from one written again under the same name.
	mark []byte
	// open: the last line has no end yet, and may hold the image asked for once it does.
	open    bool
	entries map[int64]*imageEntry
	sources map[string][]string
	// read counts the bytes read from the file, for the tests.
	read int64
}

func (x *imageIndexes) file(path string) *imageIndex {
	x.lock.Lock()
	defer x.lock.Unlock()
	x.uses++
	f := x.files[path]
	if f == nil {
		if len(x.files) >= imageIndexFiles {
			oldest := ""
			for p, other := range x.files {
				if oldest == "" || other.used < x.files[oldest].used {
					oldest = p
				}
			}
			delete(x.files, oldest)
		}
		f = &imageIndex{}
		x.files[path] = f
	}
	f.used = x.uses
	return f
}

// imageHunt is one request: the image it wants, what it read, and the ways it has used.
type imageHunt struct {
	n      int
	at     int64
	spent  int64
	jumped bool
}

// find gives the image numbered n of the message dated at. errNoImage only once it is known not to be there.
func (x *imageIndexes) find(finder ImageFinder, path string, n int, at int64) (ImageView, error) {
	li, err := os.Lstat(path)
	if os.IsNotExist(err) || (err == nil && !li.Mode().IsRegular()) {
		return ImageView{}, errNoImage()
	}
	file, err := os.Open(path)
	if err != nil {
		return ImageView{}, errImageUnread()
	}
	defer file.Close()
	index := x.file(path)
	hunt := &imageHunt{n: n, at: at}
	var tried []imagePick
	last := false
	for {
		picks, settled, err := index.turn(x, finder, file, hunt)
		if err != nil {
			return ImageView{}, errImageUnread()
		}
		if !settled {
			continue
		}
		for _, pick := range picks {
			if slices.Contains(tried, pick) {
				continue
			}
			tried = append(tried, pick)
			view, err := readPick(finder, file, n, at, pick)
			if err == nil {
				return view, nil
			}
			if errors.Is(err, errImageStale) {
				return ImageView{}, errImageUnread()
			}
		}
		// An agent may record an image twice, the second time as a file that is gone: the record before is one step away.
		if last || len(picks) == 0 || !index.stepBefore(x, finder, file, picks) {
			return ImageView{}, errNoImage()
		}
		last = true
	}
}

// turn does one step of a request. settled: what the transcript tells is known, and picks are the places to read, the best
// first, none when the image is not there.
func (f *imageIndex) turn(x *imageIndexes, finder ImageFinder, file *os.File, hunt *imageHunt) (picks []imagePick, settled bool, err error) {
	f.lock.Lock()
	defer f.lock.Unlock()
	before := f.read
	defer func() { hunt.spent += f.read - before }()
	if err := f.follow(x, finder, file); err != nil {
		return nil, false, err
	}
	counted, readable := imagesCounted(finder, f.info.Size())
	if !readable {
		return nil, true, nil
	}
	if f.lo == 0 || (!counted && f.settled(hunt.n, hunt.at)) {
		picks = f.picks(hunt.n, hunt.at, counted)
		if len(picks) == 0 && f.open && f.lo == 0 {
			return nil, false, errImageStale
		}
		return picks, true, nil
	}
	if hunt.spent >= x.budget {
		return nil, false, errImageStale
	}
	if !counted && hunt.at > 0 && !hunt.jumped && f.hi-f.lo >= x.recent {
		hunt.jumped = true
		return nil, false, f.jump(finder, file, hunt.at, x.step)
	}
	return nil, false, f.back(x.step, finder, file)
}

// stepBefore reads one step more before the picks that could not be read, and tells whether it could.
func (f *imageIndex) stepBefore(x *imageIndexes, finder ImageFinder, file *os.File, picks []imagePick) bool {
	f.lock.Lock()
	defer f.lock.Unlock()
	if f.lo == 0 || !f.same(file) || slices.ContainsFunc(picks, func(p imagePick) bool { return p.off < f.lo }) {
		return false
	}
	return f.back(x.step, finder, file) == nil
}

// follow makes the index the one of the file as it is now: started at its end, or carried on with what was appended.
func (f *imageIndex) follow(x *imageIndexes, finder ImageFinder, file *os.File) error {
	info, err := file.Stat()
	if err != nil {
		return err
	}
	size := info.Size()
	if !f.same(file) || size-f.hi > x.growth {
		start, err := f.lineStart(file, size)
		if err != nil {
			return err
		}
		f.lo, f.hi, f.mark, f.open = start, start, nil, false
		f.entries, f.sources = map[int64]*imageEntry{}, map[string][]string{}
	} else if f.info.Size() == size {
		return nil
	}
	f.info = info
	if f.hi < size {
		end, err := f.forward(finder, file, f.hi, size, func(int64) bool { return true })
		if err != nil {
			return err
		}
		f.hi = end
	}
	f.open = f.hi < size
	mark := make([]byte, min(f.hi, imageNumberMark))
	if _, err := file.ReadAt(mark, f.hi-int64(len(mark))); err != nil {
		return err
	}
	f.mark = mark
	return nil
}

// same tells whether the file is the one read before, with what was read still in it.
func (f *imageIndex) same(file *os.File) bool {
	info, err := file.Stat()
	if err != nil || f.info == nil || !os.SameFile(f.info, info) || info.Size() < f.hi {
		return false
	}
	now := make([]byte, len(f.mark))
	if _, err := file.ReadAt(now, f.hi-int64(len(f.mark))); err != nil {
		return false
	}
	return bytes.Equal(now, f.mark)
}

// lineStart is where the line that holds the byte before end begins: the last line of a file that ends there, which is empty
// when it ends with a line feed.
func (f *imageIndex) lineStart(file *os.File, end int64) (int64, error) {
	buf := make([]byte, min(end, imageProbeSize))
	for end > 0 {
		n := min(end, int64(len(buf)))
		if _, err := file.ReadAt(buf[:n], end-n); err != nil {
			return 0, err
		}
		f.read += n
		if i := bytes.LastIndexByte(buf[:n], '\n'); i >= 0 {
			return end - n + int64(i) + 1, nil
		}
		end -= n
	}
	return 0, nil
}

// back reads the lines before lo, at least one and a step of them.
func (f *imageIndex) back(step int64, finder ImageFinder, file *os.File) error {
	for size := step; f.lo > 0; size *= 2 {
		start := max(0, f.lo-size)
		buf := make([]byte, f.lo-start)
		if _, err := file.ReadAt(buf, start); err != nil {
			return err
		}
		f.read += int64(len(buf))
		skip := 0
		if start > 0 {
			skip = bytes.IndexByte(buf, '\n') + 1
		}
		if (start > 0 && skip == 0) || skip == len(buf) {
			// The line before lo is longer than what was read.
			if size <= imageLineMax {
				continue
			}
			line, err := f.lineStart(file, f.lo-1)
			if err != nil {
				return err
			}
			f.lo = line
			return nil
		}
		off := start + int64(skip)
		for rest := buf[skip:]; len(rest) > 0; {
			line := rest
			if i := bytes.IndexByte(rest, '\n'); i >= 0 {
				line = rest[:i+1]
			}
			f.note(finder, line, off)
			off += int64(len(line))
			rest = rest[len(line):]
		}
		f.lo = start + int64(skip)
		return nil
	}
	return nil
}

// forward reads the lines that begin in [from, to) as long as more says so of the place of the next one, and gives where it
// stopped. A last line with no end is read only once it is a whole record.
func (f *imageIndex) forward(finder ImageFinder, file *os.File, from, to int64, more func(off int64) bool) (int64, error) {
	reader := bufio.NewReaderSize(io.NewSectionReader(file, from, 1<<62-from), imageProbeSize)
	off := from
	for off < to && more(off) {
		line, size, err := readTranscriptLine(reader)
		f.read += size
		if err != nil && err != io.EOF {
			return off, err
		}
		if err == io.EOF && !json.Valid(line) {
			return off, nil
		}
		f.note(finder, line, off)
		off += size
		if err == io.EOF {
			break
		}
	}
	return off, nil
}

// readTranscriptLine reads one line and its size. One longer than imageLineMax is read and not given.
func readTranscriptLine(reader *bufio.Reader) (line []byte, size int64, err error) {
	for {
		piece, err := reader.ReadSlice('\n')
		size += int64(len(piece))
		if size > imageLineMax {
			line = nil
		} else {
			line = append(line, piece...)
		}
		if err != bufio.ErrBufferFull {
			return line, size, err
		}
	}
}

func (f *imageIndex) note(finder ImageFinder, line []byte, off int64) {
	if len(line) > imageLineMax || f.entries[off] != nil {
		return
	}
	rec, ok := finder.ImageRecord(bytes.TrimSpace(line))
	if !ok {
		return
	}
	if len(rec.sources) > 0 {
		f.sources[rec.sourceOf] = rec.sources
	}
	if len(rec.images) == 0 {
		return
	}
	entry := &imageEntry{off: off, size: int64(len(line)), at: rec.at, uuid: rec.uuid, unnumbered: rec.unnumbered}
	for _, image := range rec.images {
		entry.images = append(entry.images, imagePlace{recordedImage: recordedImage{n: image.n, path: image.path}, has: image.b64 != ""})
	}
	f.entries[off] = entry
}

// indexOf is which image of the entry a message dated at calls n, -1 for none.
func (e *imageEntry) indexOf(n int, at int64) int {
	if e.unnumbered {
		if at > 0 && e.at == at && n <= len(e.images) {
			return n - 1
		}
		return -1
	}
	return slices.IndexFunc(e.images, func(p imagePlace) bool { return p.n == n })
}

// settled tells whether nothing that was not read yet can change the answer: the message itself was found, or, for a time
// that is no message's, the last one before it that holds the number.
func (f *imageIndex) settled(n int, at int64) bool {
	for _, e := range f.entries {
		if e.indexOf(n, at) < 0 {
			continue
		}
		if at > 0 && e.at == at {
			return true
		}
		if e.off >= f.lo && (at <= 0 || e.at <= at) {
			return true
		}
	}
	return false
}

// picks are the places of the image: those of the message nearest to at, or of the newest one without a time. Another message
// that gave the number to another image is none of them, even when its image is all that can be read.
func (f *imageIndex) picks(n int, at int64, counted bool) []imagePick {
	var rtn []imagePick
	add := func(e *imageEntry, i int) {
		p := imagePick{off: e.off, size: e.size, index: i, at: e.at, has: e.images[i].has, path: e.images[i].path}
		if paths := f.sources[e.uuid]; e.uuid != "" && i < len(paths) {
			p.path = paths[i]
		}
		rtn = append(rtn, p)
	}
	entries := make([]*imageEntry, 0, len(f.entries))
	for _, e := range f.entries {
		entries = append(entries, e)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].off < entries[j].off })
	if counted {
		for _, e := range entries {
			if n <= len(e.images) {
				add(e, n-1)
				return rtn
			}
			n -= len(e.images)
		}
		return nil
	}
	for _, e := range entries {
		if i := e.indexOf(n, at); i >= 0 {
			add(e, i)
		}
	}
	if len(rtn) == 0 {
		return nil
	}
	distance := func(p imagePick) int64 {
		if at <= 0 {
			return -p.at
		}
		return max(p.at-at, at-p.at)
	}
	sort.SliceStable(rtn, func(i, j int) bool {
		di, dj := distance(rtn[i]), distance(rtn[j])
		if di != dj {
			return di < dj
		}
		return rtn[i].has && !rtn[j].has
	})
	best := rtn[0].at
	return slices.DeleteFunc(rtn, func(p imagePick) bool { return max(p.at-best, best-p.at) > sameMessageMs })
}

var recordTimeRegex = regexp.MustCompile(`"timestamp"\s*:\s*"([^"\\]{10,40})"`)

// timeFrom is the first time written in the file from off on, 0 for none within reach.
func (f *imageIndex) timeFrom(file *os.File, off, end int64) (int64, error) {
	const carry = 128
	buf := make([]byte, imageProbeSize)
	for stop := min(end, off+imageProbeMax); off < stop; off += imageProbeSize - carry {
		n, err := file.ReadAt(buf, off)
		if err != nil && err != io.EOF {
			return 0, err
		}
		f.read += int64(n)
		if m := recordTimeRegex.FindSubmatch(buf[:n]); m != nil {
			return parseTime(string(m[1])), nil
		}
	}
	return 0, nil
}

// jump reads the records around the time at, before lo. It is a shortcut: a transcript whose records are out of order, or
// whose times cannot be read, is read back from lo instead.
func (f *imageIndex) jump(finder ImageFinder, file *os.File, at int64, step int64) error {
	low, high := int64(0), f.lo
	for high-low > step {
		mid := low + (high-low)/2
		t, err := f.timeFrom(file, mid, f.lo)
		if err != nil {
			return err
		}
		if t == 0 {
			return nil
		}
		if t < at {
			low = mid
		} else {
			high = mid
		}
	}
	start, err := f.lineStart(file, max(0, low-imageJumpMargin))
	if err != nil {
		return err
	}
	// Once the message is found, what follows it may still name the files of its images.
	end := min(f.lo, high+imageJumpMargin)
	_, err = f.forward(finder, file, start, end, func(int64) bool { return true })
	return err
}

// readPick reads the image of a pick from its line of the transcript, else from the file the transcript records for it.
func readPick(finder ImageFinder, file *os.File, n int, at int64, pick imagePick) (ImageView, error) {
	if pick.has {
		b64, err := lineImage(finder, file, pick)
		if err != nil {
			return ImageView{}, err
		}
		if view, err := decodeImage(b64); err == nil || pick.path == "" {
			return view, err
		}
	}
	return readImageFile(pick.path)
}

// imageLineLock lets one image be taken out of its line at a time: a line of several megabytes is held several times over
// while it is parsed.
var imageLineLock sync.Mutex

func lineImage(finder ImageFinder, file *os.File, pick imagePick) (string, error) {
	imageLineLock.Lock()
	defer imageLineLock.Unlock()
	line := make([]byte, pick.size)
	if _, err := file.ReadAt(line, pick.off); err != nil {
		return "", errImageStale
	}
	rec, ok := finder.ImageRecord(bytes.TrimSpace(line))
	if !ok || rec.at != pick.at || pick.index >= len(rec.images) {
		return "", errImageStale
	}
	return rec.images[pick.index].b64, nil
}
