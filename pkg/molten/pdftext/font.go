// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pdftext

import (
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

// A font says how the bytes of a shown string become characters: a ToUnicode map when the file has one, else the font's
// own encoding for a simple font. A composite font without a ToUnicode map has no text this reader can tell.

type font struct {
	composite bool
	codeLen   int
	// toUni holds the bfchar entries, one per code, and ranges the bfrange ones, disjoint and sorted by their first code
	// once the map is read. A range is kept as the range it is and resolved when a code is shown: a map of ranges that each
	// cover the whole code space would otherwise be a table of billions of codes.
	toUni  map[uint32]string
	ranges []cmapRange
	base   *[256]rune
	diff   map[byte]rune
}

// cmapRange is a bfrange: the codes first to last. Its destination is either one string whose last unit grows with the
// code (units), or a list of one string for each code from the first (listed).
type cmapRange struct {
	first, last uint32
	units       []uint16
	list        []string
	listed      bool
}

// at is what a code of the range stands for; false for a code the list does not reach.
func (r *cmapRange) at(code uint32) (string, bool) {
	if r.listed {
		i := uint64(code - r.first)
		if i >= uint64(len(r.list)) || r.list[i] == "" {
			return "", false
		}
		return r.list[i], true
	}
	shifted := append([]uint16(nil), r.units...)
	shifted[len(shifted)-1] += uint16(code - r.first)
	return string(utf16.Decode(shifted)), true
}

const maxCMapRange = 1 << 16

// maxDestUnits is the longest destination a map keeps, in UTF-16 units.
const maxDestUnits = 256

// maxMapEntries is how many entries the font maps of a file may hold together, a range counting for one: what a map
// keeps grows with the file, never with the codes its ranges cover.
const maxMapEntries = 1 << 20

func (d *doc) fontNamed(res dict, fontName name) *font {
	fonts := d.dict(res["Font"])
	if fonts == nil {
		return nil
	}
	v := fonts[string(fontName)]
	if r, ok := v.(ref); ok {
		if f, ok := d.fonts[r.num]; ok {
			return f
		}
		f := d.loadFont(d.dict(v))
		d.fonts[r.num] = f
		return f
	}
	return d.loadFont(d.dict(v))
}

func (d *doc) loadFont(fd dict) *font {
	if fd == nil {
		return nil
	}
	f := &font{codeLen: 1, base: &winAnsi}
	if sub, _ := d.resolve(fd["Subtype"]).(name); sub == "Type0" {
		f.composite, f.codeLen = true, 2
	}
	switch enc := d.resolve(fd["Encoding"]).(type) {
	case name:
		f.base = baseEncoding(enc, f.base)
	case dict:
		if b, ok := d.resolve(enc["BaseEncoding"]).(name); ok {
			f.base = baseEncoding(b, f.base)
		}
		f.diff = d.differences(d.array(enc["Differences"]))
	}
	if st, ok := d.resolve(fd["ToUnicode"]).(*stream); ok {
		if data, ok := d.decode(st); ok {
			f.readCMap(data, &d.mapWork, &d.mapEntries)
		}
	}
	return f
}

func baseEncoding(n name, fallback *[256]rune) *[256]rune {
	switch n {
	case "MacRomanEncoding":
		return &macRoman
	case "WinAnsiEncoding":
		return &winAnsi
	}
	return fallback
}

// maxDifferences is how many entries of an encoding's list are read: it names at most 256 codes.
const maxDifferences = 1024

// differences reads [code /name /name code /name ...] of an encoding.
func (d *doc) differences(list array) map[byte]rune {
	if len(list) == 0 {
		return nil
	}
	list = list[:min(len(list), maxDifferences)]
	out := map[byte]rune{}
	code := 0
	for _, e := range list {
		switch t := d.resolve(e).(type) {
		case float64:
			code = int(t)
		case name:
			if r, ok := glyphRune(string(t)); ok && code >= 0 && code < 256 {
				out[byte(code)] = r
			}
			code++
		}
	}
	return out
}

func glyphRune(glyph string) (rune, bool) {
	if r, ok := glyphNames[glyph]; ok {
		return r, true
	}
	if strings.HasPrefix(glyph, "uni") && len(glyph) >= 7 {
		if n, err := strconv.ParseUint(glyph[3:7], 16, 32); err == nil {
			return rune(n), true
		}
	}
	if len(glyph) == 1 && glyph[0] < 128 {
		return rune(glyph[0]), true
	}
	return 0, false
}

// decode turns a shown string into text, and stops once it has made room bytes of it (one destination more at most): the
// string and the map are a file's, and a string of a million codes that each stand for a long text would make far more than
// the writer can take.
func (f *font) decode(b []byte, room int) string {
	var out strings.Builder
	if f == nil {
		for _, c := range b {
			if out.Len() >= room {
				break
			}
			out.WriteRune(winAnsi[c])
		}
		return out.String()
	}
	if f.toUni != nil || f.composite {
		for i := 0; i+f.codeLen <= len(b) && out.Len() < room; i += f.codeLen {
			var code uint32
			for _, c := range b[i : i+f.codeLen] {
				code = code<<8 | uint32(c)
			}
			if s, ok := f.lookup(code); ok {
				out.WriteString(s)
				continue
			}
			if !f.composite && f.codeLen == 1 {
				out.WriteRune(f.simpleRune(byte(code)))
			}
		}
		return out.String()
	}
	for _, c := range b {
		if out.Len() >= room {
			break
		}
		out.WriteRune(f.simpleRune(c))
	}
	return out.String()
}

// lookup is what a code of the map stands for: its own entry, else the range that holds it.
func (f *font) lookup(code uint32) (string, bool) {
	if s, ok := f.toUni[code]; ok {
		return s, true
	}
	i := sort.Search(len(f.ranges), func(i int) bool { return f.ranges[i].first > code }) - 1
	if i < 0 || code > f.ranges[i].last {
		return "", false
	}
	return f.ranges[i].at(code)
}

func (f *font) simpleRune(c byte) rune {
	if r, ok := f.diff[c]; ok {
		return r
	}
	return f.base[c]
}

// readCMap reads the bfchar and bfrange entries of a ToUnicode map and its code space. bud is the work its values may cost,
// entries what the maps of the file may hold together.
func (f *font) readCMap(data []byte, bud *budget, entries *budget) {
	f.toUni = map[uint32]string{}
	defer f.settleRanges()
	p := newParser(data, 0, bud)
	for {
		p.skipSpace()
		if p.i >= len(p.b) {
			return
		}
		v, err := p.value()
		if err != nil {
			continue
		}
		switch v {
		case keyword("begincodespacerange"):
			f.codeSpace(p)
		case keyword("beginbfchar"):
			f.bfChars(p, entries)
		case keyword("beginbfrange"):
			f.bfRanges(p, entries)
		}
	}
}

func (f *font) codeSpace(p *parser) {
	for n := 0; n < maxCMapRange; n++ {
		v, err := p.value()
		if err != nil {
			return
		}
		if kw, ok := v.(keyword); ok {
			if kw == "endcodespacerange" {
				return
			}
			continue
		}
		if lo, ok := v.(str); ok && len(lo) >= 1 && len(lo) <= 4 {
			f.codeLen = len(lo)
		}
	}
}

func codeOf(s str) (uint32, bool) {
	if len(s) == 0 || len(s) > 4 {
		return 0, false
	}
	var code uint32
	for _, c := range s {
		code = code<<8 | uint32(c)
	}
	return code, true
}

// unicodeOf is a destination of the map: UTF-16 big endian, cut at maxDestUnits units (a destination is at most 512 bytes
// in a PDF): a code stands for a few characters, and a file that makes it stand for a book would have each show of it
// cost the reader the book.
func unicodeOf(s str) []uint16 {
	if len(s) == 1 {
		return []uint16{uint16(s[0])}
	}
	if len(s) > 2*maxDestUnits {
		s = s[:2*maxDestUnits]
	}
	out := make([]uint16, 0, len(s)/2)
	for i := 0; i+1 < len(s); i += 2 {
		out = append(out, uint16(s[i])<<8|uint16(s[i+1]))
	}
	return out
}

func (f *font) bfChars(p *parser, entries *budget) {
	for n := 0; n < maxCMapRange; n++ {
		v, err := p.value()
		if err != nil {
			return
		}
		if kw, ok := v.(keyword); ok {
			if kw == "endbfchar" {
				return
			}
			continue
		}
		src, ok := v.(str)
		if !ok {
			continue
		}
		dst, err := p.value()
		if err != nil {
			return
		}
		if d, ok := dst.(str); ok {
			if code, ok := codeOf(src); ok {
				entries.spend(1)
				if entries.spent() {
					return
				}
				f.toUni[code] = string(utf16.Decode(unicodeOf(d)))
			}
		}
	}
}

func (f *font) bfRanges(p *parser, entries *budget) {
	for n := 0; n < maxCMapRange; n++ {
		v, err := p.value()
		if err != nil {
			return
		}
		if kw, ok := v.(keyword); ok {
			if kw == "endbfrange" {
				return
			}
			continue
		}
		lo, ok := v.(str)
		if !ok {
			continue
		}
		hiValue, err1 := p.value()
		dst, err2 := p.value()
		if err1 != nil || err2 != nil {
			return
		}
		hi, _ := hiValue.(str)
		first, ok1 := codeOf(lo)
		last, ok2 := codeOf(hi)
		if !ok1 || !ok2 || last < first || last-first >= maxCMapRange {
			continue
		}
		rng := cmapRange{first: first, last: last}
		switch t := dst.(type) {
		case str:
			rng.units = unicodeOf(t)
			if len(rng.units) == 0 {
				continue
			}
		case array:
			rng.listed = true
			room := min(uint64(len(t)), uint64(last-first)+1)
			entries.spend(int(room))
			if entries.spent() {
				return
			}
			rng.list = make([]string, 0, room)
			for _, e := range t[:room] {
				s, _ := e.(str)
				rng.list = append(rng.list, string(utf16.Decode(unicodeOf(s))))
			}
		default:
			continue
		}
		entries.spend(1)
		if entries.spent() {
			return
		}
		f.ranges = append(f.ranges, rng)
	}
}

// settleRanges makes the ranges what lookup needs: sorted by their first code and disjoint. The ranges of a map do not
// overlap; one that does is not a range of this map (the one that starts first is kept), which keeps a lookup to a binary
// search whatever the file makes of it.
func (f *font) settleRanges() {
	sort.SliceStable(f.ranges, func(i, j int) bool { return f.ranges[i].first < f.ranges[j].first })
	kept := f.ranges[:0]
	for _, r := range f.ranges {
		if len(kept) > 0 && r.first <= kept[len(kept)-1].last {
			continue
		}
		kept = append(kept, r)
	}
	f.ranges = kept
}

// winAnsi is Windows-1252, macRoman the Mac OS Roman set: the first 128 codes are ASCII in both. The codes a table does not
// define stay as the control character they are in Latin-1.
var winAnsi, macRoman [256]rune

func init() {
	for i := 0; i < 256; i++ {
		winAnsi[i], macRoman[i] = rune(i), rune(i)
	}
	for i, r := range []rune("€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ") {
		winAnsi[0x80+i] = r
	}
	for i, r := range []rune("ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ") {
		macRoman[0x80+i] = r
	}
}

var glyphNames = map[string]rune{
	"space": ' ', "exclam": '!', "quotedbl": '"', "numbersign": '#', "dollar": '$', "percent": '%', "ampersand": '&',
	"quotesingle": '\'', "parenleft": '(', "parenright": ')', "asterisk": '*', "plus": '+', "comma": ',', "hyphen": '-',
	"period": '.', "slash": '/', "zero": '0', "one": '1', "two": '2', "three": '3', "four": '4', "five": '5', "six": '6',
	"seven": '7', "eight": '8', "nine": '9', "colon": ':', "semicolon": ';', "less": '<', "equal": '=', "greater": '>',
	"question": '?', "at": '@', "bracketleft": '[', "backslash": '\\', "bracketright": ']', "underscore": '_',
	"grave": '`', "braceleft": '{', "bar": '|', "braceright": '}', "asciitilde": '~', "quoteleft": '‘', "quoteright": '’',
	"quotedblleft": '“', "quotedblright": '”', "quotesinglbase": '‚', "quotedblbase": '„', "endash": '–', "emdash": '—',
	"bullet": '•', "ellipsis": '…', "fi": 'ﬁ', "fl": 'ﬂ', "ff": 'ﬀ', "ffi": 'ﬃ', "ffl": 'ﬄ', "Euro": '€',
	"nbspace": ' ', "nonbreakingspace": ' ', "guillemotleft": '«', "guillemotright": '»', "degree": '°',
	"copyright": '©', "registered": '®', "trademark": '™', "section": '§', "paragraph": '¶', "multiply": '×', "divide": '÷',
	"agrave": 'à', "aacute": 'á', "acircumflex": 'â', "atilde": 'ã', "adieresis": 'ä', "aring": 'å', "ae": 'æ',
	"ccedilla": 'ç', "egrave": 'è', "eacute": 'é', "ecircumflex": 'ê', "edieresis": 'ë', "igrave": 'ì', "iacute": 'í',
	"icircumflex": 'î', "idieresis": 'ï', "ntilde": 'ñ', "ograve": 'ò', "oacute": 'ó', "ocircumflex": 'ô', "otilde": 'õ',
	"odieresis": 'ö', "oslash": 'ø', "oe": 'œ', "ugrave": 'ù', "uacute": 'ú', "ucircumflex": 'û', "udieresis": 'ü',
	"germandbls": 'ß', "ydieresis": 'ÿ', "Agrave": 'À', "Aacute": 'Á', "Acircumflex": 'Â', "Adieresis": 'Ä', "Aring": 'Å',
	"AE": 'Æ', "Ccedilla": 'Ç', "Egrave": 'È', "Eacute": 'É', "Ecircumflex": 'Ê', "Edieresis": 'Ë', "Icircumflex": 'Î',
	"Idieresis": 'Ï', "Ntilde": 'Ñ', "Ocircumflex": 'Ô', "Odieresis": 'Ö', "OE": 'Œ', "Ugrave": 'Ù', "Ucircumflex": 'Û',
	"Udieresis": 'Ü',
}
