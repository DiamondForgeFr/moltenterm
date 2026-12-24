// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package termtext cleans text that was printed for a terminal before another surface shows or reads it: a tool's
// output in a transcript, the screen of an agent. A terminal escape sequence moves a cursor, sets a title or colours a
// line; shown as text it is noise, and typed back into a terminal it would act.
package termtext

import (
	"strings"
	"unicode/utf8"
)

const (
	esc = 0x1b
	bel = 0x07
)

// StripEscapes drops terminal escape sequences (CSI, OSC, two-byte escapes), keeping the text.
func StripEscapes(data []byte) []byte {
	rtn := make([]byte, 0, len(data))
	for i := 0; i < len(data); i++ {
		c := data[i]
		if c != esc {
			rtn = append(rtn, c)
			continue
		}
		if i+1 >= len(data) {
			break
		}
		switch data[i+1] {
		case '[':
			j := i + 2
			for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
				j++
			}
			i = j
		case ']':
			j := i + 2
			for j < len(data) && data[j] != bel && !(data[j] == esc && j+1 < len(data) && data[j+1] == '\\') {
				j++
			}
			if j < len(data) && data[j] == esc {
				j++
			}
			i = j
		default:
			i++
		}
	}
	return rtn
}

// Plain is text fit to be shown in a plain block: the escape sequences gone (the string forms of a device control, an
// application command and a privacy message too, which end with ESC \), the carriage returns dropped, and every
// control character but the line feed and the tab dropped, the C1 controls and DEL included.
func Plain(text string) string {
	if !needsCleaning(text) {
		return text
	}
	var b strings.Builder
	b.Grow(len(text))
	for i := 0; i < len(text); {
		c := text[i]
		if c == esc {
			i = skipSequence(text, i)
			continue
		}
		if c == '\r' {
			i++
			continue
		}
		if c < utf8.RuneSelf {
			if c == '\n' || c == '\t' || (c >= 0x20 && c != 0x7f) {
				b.WriteByte(c)
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(text[i:])
		i += size
		if r == utf8.RuneError && size == 1 {
			continue
		}
		if r >= 0x80 && r <= 0x9f {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func needsCleaning(text string) bool {
	for i := 0; i < len(text); {
		c := text[i]
		if c < utf8.RuneSelf {
			if c < 0x20 && c != '\n' && c != '\t' || c == 0x7f {
				return true
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(text[i:])
		if r == utf8.RuneError && size == 1 || r >= 0x80 && r <= 0x9f {
			return true
		}
		i += size
	}
	return false
}

// skipSequence returns the index after the escape sequence that starts at i.
func skipSequence(text string, i int) int {
	if i+1 >= len(text) {
		return len(text)
	}
	switch text[i+1] {
	case '[':
		j := i + 2
		for j < len(text) && (text[j] < 0x40 || text[j] > 0x7e) {
			j++
		}
		return min(j+1, len(text))
	case ']', 'P', '_', '^', 'X':
		// OSC ends with BEL or ST; the other string forms end with ST.
		osc := text[i+1] == ']'
		j := i + 2
		for j < len(text) {
			if osc && text[j] == bel {
				return j + 1
			}
			if text[j] == esc && j+1 < len(text) && text[j+1] == '\\' {
				return j + 2
			}
			j++
		}
		return len(text)
	}
	// ESC, intermediate bytes (0x20-0x2f), then one final byte.
	j := i + 1
	for j < len(text) && text[j] >= 0x20 && text[j] <= 0x2f {
		j++
	}
	return min(j+1, len(text))
}
