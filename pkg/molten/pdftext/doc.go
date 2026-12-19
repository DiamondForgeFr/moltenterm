// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pdftext

import (
	"bytes"
	"compress/zlib"
	"encoding/ascii85"
	"errors"
	"io"
	"regexp"
	"sort"
	"strconv"
)

var objectRegex = regexp.MustCompile(`(?:^|[\s>\]])(\d{1,10})[ \t\r\n]+(\d{1,5})[ \t\r\n]+obj\b`)

// maxContentParts is the most streams a page's content is made of: a page whose list names thousands, shared with every
// other page, would cost a lookup for each.
const maxContentParts = 4096

// A cut of the file's bytes is never read as an object of its own inside a stream, so a scan skips the matches the last
// object already covered.
type doc struct {
	objects   map[int]any
	root      ref
	hasRoot   bool
	encrypted bool
	limits    Limits
	decoded   int
	fonts     map[int]*font
	// The work the file may make the readers do: the objects (and the object streams they hold), the trailers, and the
	// fonts' maps each have their own, so a file that spends one keeps the others.
	work, trailerWork, mapWork budget
	// What the fonts' maps may keep, a range of codes counting for one entry: the work above bounds what is read, this
	// bounds what is held.
	mapEntries budget
}

func readDoc(data []byte, limits Limits) (*doc, error) {
	d := &doc{objects: map[int]any{}, limits: limits, fonts: map[int]*font{}, work: limits.work(), trailerWork: limits.work(), mapWork: limits.work(), mapEntries: budget{left: maxMapEntries}}
	if !bytes.Contains(data[:min(len(data), 1024)], []byte("%PDF-")) {
		return nil, errors.New("not a PDF file")
	}
	covered := 0
	for _, m := range objectRegex.FindAllSubmatchIndex(data, -1) {
		if len(d.objects) >= limits.MaxObjects || d.work.spent() {
			break
		}
		numStart, numEnd, objEnd := m[2], m[3], m[1]
		if numStart < covered {
			continue
		}
		num, err := strconv.Atoi(string(data[numStart:numEnd]))
		if err != nil {
			continue
		}
		p := newParser(data, objEnd, &d.work)
		v, err := p.value()
		if err != nil && v == nil {
			continue
		}
		if dc, ok := v.(dict); ok {
			v = d.readStream(data, p, dc)
		}
		covered = p.i
		d.objects[num] = v
		if st, ok := v.(*stream); ok {
			if t, _ := st.dict["Type"].(name); t == "ObjStm" {
				d.expand(st)
			} else if t == "XRef" {
				d.trailer(st.dict)
			}
		}
	}
	d.findTrailers(data)
	if d.encrypted {
		return nil, ErrEncrypted
	}
	return d, nil
}

// readStream takes the data of a stream that follows a dictionary, when there is one.
func (d *doc) readStream(data []byte, p *parser, dc dict) any {
	save := p.i
	p.skipSpace()
	if !bytes.HasPrefix(data[p.i:], []byte("stream")) {
		p.i = save
		return dc
	}
	start := p.i + len("stream")
	if start < len(data) && data[start] == '\r' {
		start++
		if start < len(data) && data[start] == '\n' {
			start++
		}
	} else if start < len(data) && data[start] == '\n' {
		start++
	}
	end := -1
	if n, ok := asInt(dc["Length"]); ok && n >= 0 && start+n <= len(data) {
		rest := bytes.TrimLeft(data[start+n:min(len(data), start+n+16)], "\r\n \t")
		if bytes.HasPrefix(rest, []byte("endstream")) {
			end = start + n
		}
	}
	if end < 0 {
		i := bytes.Index(data[start:], []byte("endstream"))
		if i < 0 {
			p.i = len(data)
			return &stream{dict: dc, raw: data[start:]}
		}
		end = start + i
		if end > start && data[end-1] == '\n' {
			end--
		}
		if end > start && data[end-1] == '\r' {
			end--
		}
	}
	p.i = end
	if i := bytes.Index(data[end:], []byte("endstream")); i >= 0 {
		p.i = end + i + len("endstream")
	}
	return &stream{dict: dc, raw: data[start:end]}
}

// expand reads the objects an object stream holds. The objects of a stream follow one another, so the offsets of its header
// must grow and stay inside the stream, and each object is read within its own bytes, up to the next one's: a stream
// whose objects share an offset, or point back, is not one a producer made, and is refused whole, as it would make the
// same bytes be read and kept again for each object number it gives them.
func (d *doc) expand(st *stream) {
	body, ok := d.decode(st)
	if !ok {
		return
	}
	n, okN := asInt(st.dict["N"])
	first, okF := asInt(st.dict["First"])
	if !okN || !okF || n <= 0 || first < 0 || first > len(body) {
		return
	}
	head := newParser(body[:first], 0, &d.work)
	type entry struct{ num, off int }
	var entries []entry
	for len(entries) < n && len(entries) < d.limits.MaxObjects {
		a, err1 := head.value()
		b, err2 := head.value()
		if err1 != nil || err2 != nil {
			break
		}
		num, ok1 := asInt(a)
		off, ok2 := asInt(b)
		if !ok1 || !ok2 {
			break
		}
		inBody := off >= 0 && first+off < len(body)
		if num < 0 || !inBody || (len(entries) > 0 && off <= entries[len(entries)-1].off) {
			return
		}
		entries = append(entries, entry{num, off})
	}
	for i, e := range entries {
		if d.work.spent() {
			return
		}
		if _, known := d.objects[e.num]; !known && len(d.objects) >= d.limits.MaxObjects {
			return
		}
		end := len(body)
		if i+1 < len(entries) {
			end = first + entries[i+1].off
		}
		p := newParser(body[:end], first+e.off, &d.work)
		v, err := p.value()
		if err != nil && v == nil {
			continue
		}
		d.objects[e.num] = v
	}
}

func (d *doc) trailer(dc dict) {
	if _, ok := dc["Encrypt"]; ok {
		d.encrypted = true
	}
	if r, ok := dc["Root"].(ref); ok {
		d.root, d.hasRoot = r, true
	}
}

func (d *doc) findTrailers(data []byte) {
	rest := data
	for {
		i := bytes.Index(rest, []byte("trailer"))
		if i < 0 {
			return
		}
		p := newParser(rest, i+len("trailer"), &d.trailerWork)
		if v, _ := p.value(); v != nil {
			if dc, ok := v.(dict); ok {
				d.trailer(dc)
			}
		}
		rest = rest[i+len("trailer"):]
	}
}

func (d *doc) resolve(v any) any {
	for n := 0; n < 8; n++ {
		r, ok := v.(ref)
		if !ok {
			return v
		}
		v = d.objects[r.num]
	}
	return nil
}

func (d *doc) dict(v any) dict {
	v = d.resolve(v)
	switch t := v.(type) {
	case dict:
		return t
	case *stream:
		return t.dict
	}
	return nil
}

func (d *doc) array(v any) array {
	a, _ := d.resolve(v).(array)
	return a
}

// decode applies a stream's filters; false for one this reader does not know or for a stream that would swell past the limits.
func (d *doc) decode(st *stream) ([]byte, bool) {
	if d.decoded >= d.limits.MaxTotal {
		return nil, false
	}
	var filters []name
	switch f := d.resolve(st.dict["Filter"]).(type) {
	case name:
		filters = []name{f}
	case array:
		for _, e := range f {
			if n, ok := d.resolve(e).(name); ok {
				filters = append(filters, n)
			}
		}
	}
	data := st.raw
	for _, f := range filters {
		var err error
		switch f {
		case "FlateDecode", "Fl":
			data, err = d.inflate(data)
		case "ASCIIHexDecode", "AHx":
			data = (&parser{b: append([]byte("<"), data...)}).hex()
		case "ASCII85Decode", "A85":
			data, err = decode85(data, d.room())
		default:
			return nil, false
		}
		if err != nil && len(data) == 0 {
			return nil, false
		}
	}
	d.decoded += len(data)
	if d.decoded > d.limits.MaxTotal {
		return nil, false
	}
	return data, true
}

// inflate keeps what it could read of a stream that is cut or damaged, and stops at the size limit.
func (d *doc) inflate(data []byte) ([]byte, error) {
	zr, err := zlib.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	out, err := io.ReadAll(io.LimitReader(zr, int64(d.room())))
	return out, err
}

// room is the most one stream may be inflated to: the limit of a stream, and what is left of the total, so that a stream
// that many pages share is not inflated whole each time it is asked for, only to be refused at the end.
func (d *doc) room() int {
	return min(d.limits.MaxStream, max(d.limits.MaxTotal-d.decoded, 0))
}

func decode85(data []byte, max int) ([]byte, error) {
	data = bytes.TrimSpace(data)
	data = bytes.TrimPrefix(data, []byte("<~"))
	if i := bytes.Index(data, []byte("~>")); i >= 0 {
		data = data[:i]
	}
	return io.ReadAll(io.LimitReader(ascii85.NewDecoder(bytes.NewReader(data)), int64(max)))
}

type page struct {
	dict dict
	res  dict
}

// pages lists the pages in the order of the page tree; a file whose tree is damaged gives its page objects in file order.
func (d *doc) pages(limit int) []page {
	var out []page
	if d.hasRoot {
		if root := d.dict(d.root); root != nil {
			visited := map[int]bool{}
			d.walk(root["Pages"], nil, 0, visited, &out, limit)
		}
	}
	if len(out) > 0 {
		return out
	}
	nums := make([]int, 0, len(d.objects))
	for num, v := range d.objects {
		if dc, ok := v.(dict); ok {
			if t, _ := dc["Type"].(name); t == "Page" {
				nums = append(nums, num)
			}
		}
	}
	sort.Ints(nums)
	for _, num := range nums {
		if len(out) >= limit {
			break
		}
		dc := d.objects[num].(dict)
		out = append(out, page{dict: dc, res: d.dict(dc["Resources"])})
	}
	return out
}

func (d *doc) walk(node any, inherited dict, depth int, visited map[int]bool, out *[]page, limit int) {
	if depth > 32 || len(*out) >= limit {
		return
	}
	if r, ok := node.(ref); ok {
		if visited[r.num] {
			return
		}
		visited[r.num] = true
	}
	dc := d.dict(node)
	if dc == nil {
		return
	}
	res := inherited
	if own := d.dict(dc["Resources"]); own != nil {
		res = own
	}
	if kids := d.array(dc["Kids"]); kids != nil {
		for _, kid := range kids {
			d.walk(kid, res, depth+1, visited, out, limit)
		}
		return
	}
	*out = append(*out, page{dict: dc, res: res})
}

// contents is a page's content, its streams joined.
func (d *doc) contents(pg page) []byte {
	var parts []any
	switch c := d.resolve(pg.dict["Contents"]).(type) {
	case *stream:
		parts = []any{c}
	case array:
		parts = c[:min(len(c), maxContentParts)]
	}
	var out []byte
	for _, part := range parts {
		st, ok := d.resolve(part).(*stream)
		if !ok {
			continue
		}
		data, ok := d.decode(st)
		if !ok {
			continue
		}
		out = append(out, data...)
		out = append(out, '\n')
	}
	return out
}
