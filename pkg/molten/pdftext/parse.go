// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package pdftext

import (
	"errors"
	"strconv"
)

// The PDF syntax (ISO 32000-1, 7.3): the values of an object, and the tokens of a content stream, which share it. Nothing
// here is trusted: a file is read by whoever wrote it, so every loop moves forward and every nesting is bounded.

type name string

type keyword string

type ref struct{ num, gen int }

type str []byte

type dict map[string]any

type array []any

type stream struct {
	dict dict
	raw  []byte
}

const (
	maxNesting = 64
	// maxElems is the most an array or a dictionary keeps: what is read past it is parsed and dropped.
	maxElems = 1 << 20
	// valueCost is what a parsed value is billed, about what it takes in memory (an interface and what it points to).
	valueCost = 16
)

var (
	errSyntax = errors.New("pdf syntax")
	errBudget = errors.New("pdf work budget spent")
)

// A budget is the work a file may make the readers do, shared by every parser that draws on it: a value read costs
// valueCost and each byte gone over costs one, so the units follow the memory a file can make the reader hold. Without
// it a file could make the same bytes be read again and again (an object stream whose objects share an offset), each time
// keeping what it read. Once the budget is spent every parser that draws on it stops, with what it had.
type budget struct{ left int }

func (b *budget) spend(n int) {
	if b != nil {
		b.left -= n
	}
}

func (b *budget) spent() bool {
	return b != nil && b.left < 0
}

type parser struct {
	b   []byte
	i   int
	bud *budget
	// seen is how far the budget was billed for bytes: a parser that goes back (a reference that is not one) is not billed twice.
	seen int
}

func newParser(b []byte, i int, bud *budget) *parser {
	return &parser{b: b, i: i, seen: i, bud: bud}
}

// settle bills the bytes read since the last time.
func (p *parser) settle() {
	if p.bud != nil && p.i > p.seen {
		p.bud.left -= p.i - p.seen
		p.seen = p.i
	}
}

// charge bills the bytes read and the value about to be read; false when the budget is spent.
func (p *parser) charge() bool {
	if p.bud == nil {
		return true
	}
	p.settle()
	p.bud.left -= valueCost
	return p.bud.left >= 0
}

func isSpace(c byte) bool {
	return c == 0 || c == 9 || c == 10 || c == 12 || c == 13 || c == 32
}

func isDelim(c byte) bool {
	switch c {
	case '(', ')', '<', '>', '[', ']', '{', '}', '/', '%':
		return true
	}
	return false
}

func (p *parser) skipSpace() {
	for p.i < len(p.b) {
		c := p.b[p.i]
		if isSpace(c) {
			p.i++
			continue
		}
		if c == '%' {
			for p.i < len(p.b) && p.b[p.i] != '\n' && p.b[p.i] != '\r' {
				p.i++
			}
			continue
		}
		return
	}
}

func (p *parser) value() (any, error) {
	v, err := p.valueAt(0)
	p.settle()
	return v, err
}

func (p *parser) valueAt(depth int) (any, error) {
	if depth > maxNesting {
		p.i++
		return nil, errSyntax
	}
	if !p.charge() {
		p.i = len(p.b)
		return nil, errBudget
	}
	p.skipSpace()
	if p.i >= len(p.b) {
		return nil, errSyntax
	}
	c := p.b[p.i]
	switch {
	case c == '/':
		return p.name(), nil
	case c == '(':
		return p.literal(), nil
	case c == '<':
		if p.i+1 < len(p.b) && p.b[p.i+1] == '<' {
			return p.dict(depth)
		}
		return p.hex(), nil
	case c == '[':
		return p.array(depth)
	case c == '+' || c == '-' || c == '.' || (c >= '0' && c <= '9'):
		return p.number(), nil
	case c == ')' || c == '>' || c == ']' || c == '{' || c == '}':
		p.i++
		return nil, errSyntax
	}
	start := p.i
	for p.i < len(p.b) && !isSpace(p.b[p.i]) && !isDelim(p.b[p.i]) {
		p.i++
	}
	if p.i == start {
		p.i++
		return nil, errSyntax
	}
	switch word := string(p.b[start:p.i]); word {
	case "true":
		return true, nil
	case "false":
		return false, nil
	case "null":
		return nil, nil
	default:
		return keyword(word), nil
	}
}

func hexValue(c byte) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'a' && c <= 'f':
		return int(c-'a') + 10
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10
	}
	return -1
}

func (p *parser) name() name {
	p.i++
	var out []byte
	for p.i < len(p.b) && !isSpace(p.b[p.i]) && !isDelim(p.b[p.i]) {
		c := p.b[p.i]
		if c == '#' && p.i+2 < len(p.b) && hexValue(p.b[p.i+1]) >= 0 && hexValue(p.b[p.i+2]) >= 0 {
			out = append(out, byte(hexValue(p.b[p.i+1])<<4|hexValue(p.b[p.i+2])))
			p.i += 3
			continue
		}
		out = append(out, c)
		p.i++
	}
	return name(out)
}

// literal reads (text): balanced parentheses, backslash escapes, an end of line inside is one line feed.
func (p *parser) literal() str {
	p.i++
	var out []byte
	level := 1
	for p.i < len(p.b) {
		c := p.b[p.i]
		p.i++
		switch c {
		case '(':
			level++
			out = append(out, c)
		case ')':
			level--
			if level == 0 {
				return out
			}
			out = append(out, c)
		case '\\':
			if p.i >= len(p.b) {
				return out
			}
			e := p.b[p.i]
			p.i++
			switch e {
			case 'n':
				out = append(out, '\n')
			case 'r':
				out = append(out, '\r')
			case 't':
				out = append(out, '\t')
			case 'b':
				out = append(out, '\b')
			case 'f':
				out = append(out, '\f')
			case '\r':
				if p.i < len(p.b) && p.b[p.i] == '\n' {
					p.i++
				}
			case '\n':
			default:
				if e >= '0' && e <= '7' {
					v := int(e - '0')
					for n := 0; n < 2 && p.i < len(p.b) && p.b[p.i] >= '0' && p.b[p.i] <= '7'; n++ {
						v = v*8 + int(p.b[p.i]-'0')
						p.i++
					}
					out = append(out, byte(v))
					continue
				}
				out = append(out, e)
			}
		case '\r':
			if p.i < len(p.b) && p.b[p.i] == '\n' {
				p.i++
			}
			out = append(out, '\n')
		default:
			out = append(out, c)
		}
	}
	return out
}

// hex reads <48656C6C6F>: pairs of digits, spaces ignored, an odd last digit is followed by a zero.
func (p *parser) hex() str {
	p.i++
	var out []byte
	high := -1
	for p.i < len(p.b) {
		c := p.b[p.i]
		p.i++
		if c == '>' {
			break
		}
		v := hexValue(c)
		if v < 0 {
			continue
		}
		if high < 0 {
			high = v
			continue
		}
		out = append(out, byte(high<<4|v))
		high = -1
	}
	if high >= 0 {
		out = append(out, byte(high<<4))
	}
	return out
}

func (p *parser) array(depth int) (any, error) {
	p.i++
	out := array{}
	for {
		p.skipSpace()
		if p.i >= len(p.b) {
			return out, errSyntax
		}
		if p.b[p.i] == ']' {
			p.i++
			return out, nil
		}
		v, err := p.valueAt(depth + 1)
		if err != nil {
			if p.i >= len(p.b) {
				return out, err
			}
			continue
		}
		if len(out) < maxElems {
			out = append(out, v)
		}
	}
}

func (p *parser) dict(depth int) (any, error) {
	p.i += 2
	out := dict{}
	for {
		p.skipSpace()
		if p.i >= len(p.b) {
			return out, errSyntax
		}
		if p.b[p.i] == '>' {
			p.i++
			if p.i < len(p.b) && p.b[p.i] == '>' {
				p.i++
			}
			return out, nil
		}
		if p.b[p.i] != '/' {
			p.i++
			continue
		}
		key := p.name()
		v, err := p.valueAt(depth + 1)
		if err != nil {
			if p.i >= len(p.b) {
				return out, err
			}
			continue
		}
		if _, known := out[string(key)]; known || len(out) < maxElems {
			out[string(key)] = v
		}
	}
}

// number reads an integer or a real; an integer followed by another and R is a reference.
func (p *parser) number() any {
	start := p.i
	real := false
	if p.b[p.i] == '+' || p.b[p.i] == '-' {
		p.i++
	}
	for p.i < len(p.b) {
		c := p.b[p.i]
		if c == '.' {
			real = true
			p.i++
			continue
		}
		if c < '0' || c > '9' {
			break
		}
		p.i++
	}
	text := string(p.b[start:p.i])
	if real {
		f, _ := strconv.ParseFloat(text, 64)
		return f
	}
	n, err := strconv.Atoi(text)
	if err != nil {
		return float64(0)
	}
	if n >= 0 {
		if r, ok := p.reference(n); ok {
			return r
		}
	}
	return float64(n)
}

func (p *parser) reference(num int) (ref, bool) {
	save := p.i
	p.skipSpace()
	gstart := p.i
	for p.i < len(p.b) && p.b[p.i] >= '0' && p.b[p.i] <= '9' {
		p.i++
	}
	if p.i == gstart || p.i-gstart > 5 {
		p.i = save
		return ref{}, false
	}
	gen, _ := strconv.Atoi(string(p.b[gstart:p.i]))
	p.skipSpace()
	if p.i < len(p.b) && p.b[p.i] == 'R' && (p.i+1 >= len(p.b) || isSpace(p.b[p.i+1]) || isDelim(p.b[p.i+1])) {
		p.i++
		return ref{num: num, gen: gen}, true
	}
	p.i = save
	return ref{}, false
}

func asInt(v any) (int, bool) {
	f, ok := v.(float64)
	if !ok || f != f || f > 1<<40 || f < -(1<<40) {
		return 0, false
	}
	return int(f), true
}

func asFloat(v any) float64 {
	f, _ := v.(float64)
	return f
}
