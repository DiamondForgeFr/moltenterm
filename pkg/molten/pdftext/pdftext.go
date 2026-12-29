// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package pdftext reads the text of a PDF file (FR-MAT-020 AC3), for the Materials index. It works on bytes it is given and
// touches nothing else: no file, no network, no process (AC7). It is not a PDF viewer: it finds the pages, reads their
// content streams for the text-showing operators and decodes the strings with the fonts' own maps. What it cannot read
// (an encrypted file, a scanned page, a font without a map) gives no text, never an error that stops the index.
package pdftext

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// ErrEncrypted is a file whose text is behind a password: it is not read.
var ErrEncrypted = errors.New("the PDF is encrypted")

// Limits bound what a file may cost: a PDF is whatever its author made it.
type Limits struct {
	// MaxText: the text kept, in bytes; the rest of the file is not read.
	MaxText int
	// MaxStream: one stream, once decoded; MaxTotal: all of them.
	MaxStream  int
	MaxTotal   int
	MaxObjects int
	MaxPages   int
	// MaxWork bounds what the parsers of the file's objects may read, and what its font maps may expand (see budget):
	// each of the three kinds of reading has this much, and stops when it is spent. 0 is the default.
	MaxWork int
}

func DefaultLimits() Limits {
	return Limits{MaxText: 256 << 10, MaxStream: 16 << 20, MaxTotal: 96 << 20, MaxObjects: 200000, MaxPages: 2000, MaxWork: 64 << 20}
}

func (l Limits) work() budget {
	if l.MaxWork <= 0 {
		return budget{left: DefaultLimits().MaxWork}
	}
	return budget{left: l.MaxWork}
}

// Result is a file's text, the pages separated by a blank line.
type Result struct {
	Text  string
	Pages int
}

// Extract reads the text of a PDF. A file that cannot be read at all is an error; a file with no text gives an empty one.
func Extract(data []byte, limits Limits) (res Result, err error) {
	defer func() {
		if r := recover(); r != nil {
			res, err = Result{}, fmt.Errorf("the PDF cannot be read: %v", r)
		}
	}()
	d, err := readDoc(data, limits)
	if err != nil {
		return Result{}, err
	}
	pages := d.pages(limits.MaxPages)
	var out textWriter
	out.max = limits.MaxText
	for i, pg := range pages {
		if out.full() {
			break
		}
		if i > 0 {
			out.paragraph()
		}
		d.showPage(pg, &out)
	}
	return Result{Text: out.String(), Pages: len(pages)}, nil
}

// textWriter collects text with the spacing the page gave it. A space, a line or a paragraph break is held back until text
// follows it, so none is written twice or at the end; the largest of the breaks held wins.
type textWriter struct {
	b   strings.Builder
	max int
	gap int
}

const (
	gapSpace = iota + 1
	gapLine
	gapParagraph
)

func (w *textWriter) full() bool {
	return w.b.Len() >= w.max
}

// String is the text with each line's words one space apart, and no more than one blank line between paragraphs.
func (w *textWriter) String() string {
	text := strings.Map(func(r rune) rune {
		if r == '\n' {
			return r
		}
		if r < 32 || r == 127 || r == utf8.RuneError {
			return ' '
		}
		return r
	}, w.b.String())
	lines := strings.Split(text, "\n")
	out := make([]string, 0, len(lines))
	blank := 0
	for _, line := range lines {
		line = strings.Join(strings.Fields(line), " ")
		if line == "" {
			blank++
			if blank == 1 && len(out) > 0 {
				out = append(out, "")
			}
			continue
		}
		blank = 0
		out = append(out, line)
	}
	text = strings.TrimSpace(strings.Join(out, "\n"))
	if len(text) > w.max {
		text = text[:w.max]
		for len(text) > 0 && !utf8.ValidString(text) {
			text = text[:len(text)-1]
		}
	}
	return text
}

// room is how much text more the writer takes.
func (w *textWriter) room() int {
	return max(w.max-w.b.Len(), 0)
}

// put keeps no more than the room that is left, so the buffer never holds more than max: what a string says is a file's,
// and a string a font turned into a book must not make the buffer one.
func (w *textWriter) put(s string) {
	if s == "" || w.full() {
		return
	}
	gap := ""
	if w.b.Len() > 0 {
		switch w.gap {
		case gapSpace:
			gap = " "
		case gapLine:
			gap = "\n"
		case gapParagraph:
			gap = "\n\n"
		}
	}
	room := w.room() - len(gap)
	if len(s) > room {
		n := max(room, 0)
		for n > 0 && !utf8.RuneStart(s[n]) {
			n--
		}
		s = s[:n]
	}
	if s == "" {
		return
	}
	w.gap = 0
	w.b.WriteString(gap)
	w.b.WriteString(s)
}

func (w *textWriter) hold(gap int) {
	w.gap = max(w.gap, gap)
}

func (w *textWriter) space()     { w.hold(gapSpace) }
func (w *textWriter) line()      { w.hold(gapLine) }
func (w *textWriter) paragraph() { w.hold(gapParagraph) }

// maxPageFonts is how many fonts a page's choices are remembered for.
const maxPageFonts = 256

// showPage reads one page's content stream.
func (d *doc) showPage(pg page, out *textWriter) {
	content := d.contents(pg)
	p := &parser{b: content}
	var operands []any
	var current *font
	// A font of a page's resources that is not an object of its own is read again each time it is chosen: a page that
	// chooses one a million times would read its map a million times.
	fonts := map[name]*font{}
	var tmX, tmY float64
	haveTm := false
	for !out.full() {
		p.skipSpace()
		if p.i >= len(p.b) {
			return
		}
		v, err := p.value()
		if err != nil {
			continue
		}
		op, isOp := v.(keyword)
		if !isOp {
			operands = append(operands, v)
			if len(operands) > 32 {
				operands = operands[len(operands)-32:]
			}
			continue
		}
		switch op {
		case "BI":
			skipInlineImage(p)
		case "BT":
			haveTm = false
		case "ET":
			out.line()
		case "Tf":
			if len(operands) >= 2 {
				if n, ok := operands[len(operands)-2].(name); ok {
					f, seen := fonts[n]
					if !seen {
						f = d.fontNamed(pg.res, n)
						if len(fonts) < maxPageFonts {
							fonts[n] = f
						}
					}
					current = f
				}
			}
		case "Tj":
			if s, ok := lastOperand(operands).(str); ok {
				out.put(current.decode(s, out.room()))
			}
		case "'", "\"":
			out.line()
			if s, ok := lastOperand(operands).(str); ok {
				out.put(current.decode(s, out.room()))
			}
		case "TJ":
			if list, ok := lastOperand(operands).(array); ok {
				for _, e := range list {
					if out.full() {
						break
					}
					switch t := e.(type) {
					case str:
						out.put(current.decode(t, out.room()))
					case float64:
						if t < -180 {
							out.space()
						}
					}
				}
			}
		case "Td", "TD":
			if len(operands) >= 2 {
				tx, ty := asFloat(operands[len(operands)-2]), asFloat(operands[len(operands)-1])
				if ty != 0 {
					out.line()
				} else if tx != 0 {
					out.space()
				}
			}
		case "T*":
			out.line()
		case "Tm":
			if len(operands) >= 6 {
				x, y := asFloat(operands[len(operands)-2]), asFloat(operands[len(operands)-1])
				switch {
				case !haveTm:
				case y != tmY:
					out.line()
				case x != tmX:
					out.space()
				}
				tmX, tmY, haveTm = x, y, true
			}
		}
		operands = operands[:0]
	}
}

func lastOperand(operands []any) any {
	if len(operands) == 0 {
		return nil
	}
	return operands[len(operands)-1]
}

// skipInlineImage moves past the binary data of BI ... ID data EI, which is not made of tokens.
func skipInlineImage(p *parser) {
	for p.i < len(p.b) {
		v, err := p.value()
		if err != nil {
			continue
		}
		if kw, ok := v.(keyword); ok && kw == "ID" {
			break
		}
	}
	data := p.b[p.i:]
	for i := 0; i+2 <= len(data); i++ {
		if data[i] == 'E' && data[i+1] == 'I' && (i == 0 || isSpace(data[i-1])) && (i+2 == len(data) || isSpace(data[i+2])) {
			p.i += i + 2
			return
		}
	}
	p.i = len(p.b)
}
