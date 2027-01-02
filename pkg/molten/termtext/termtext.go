// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package termtext cleans text that was printed for a terminal before another surface shows or reads it: a tool's
// output in a transcript, the screen of an agent. A terminal escape sequence moves a cursor, sets a title or colours a
// line; shown as text it is noise, and typed back into a terminal it would act.
package termtext

import (
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// ImagePlaceholder is what an agent's CLI writes in a message where the developer pasted an image, its number in it.
var ImagePlaceholder = regexp.MustCompile(`\[Image #(\d{1,7})\]`)

// Message is the text of a message as the conversation shows it: plain, without the placeholders of its images. The
// matching of a request with its message compares texts made by this one function (pkg/molten/agentrequest).
func Message(text string) string {
	return strings.TrimSpace(ImagePlaceholder.ReplaceAllString(Plain(text), ""))
}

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

// zwj joins the parts of an emoji sequence (a family, a person with a profession).
const zwj = 0x200d

// isHiddenRune is a character that draws nothing or changes how the text around it reads: the bidirectional marks and
// overrides (a file name that reads "txt.exe" reversed), the zero-width spaces and joiners, the soft hyphen, the invisible
// operators, the Hangul fillers, the variation selectors, the tag characters (the flags of England, Scotland and Wales are
// made of them: theirs are marked too, since a hidden text is written the same way), everything else Unicode says to ignore
// when a font draws nothing for it (Default_Ignorable_Code_Point), the blanks that are no space (the empty Braille pattern, the
// null notehead, the Egyptian blanks and the controls before them, the Khitan filler, the place of an object), the line and
// paragraph separators (no end of line to a shell) and the control characters but the tab and the line feed. A space of any
// width is a space: ordinary texts are written with them.
func isHiddenRune(r rune) bool {
	switch {
	case r >= 0x0000 && r <= 0x0008, r >= 0x000b && r <= 0x001f, r >= 0x007f && r <= 0x009f:
		return true
	case r == 0x00ad, r == 0x034f, r == 0x061c, r == 0x3164, r == 0xfeff, r == 0xffa0:
		return true
	case r >= 0x115f && r <= 0x1160, r >= 0x17b4 && r <= 0x17b5, r >= 0x180b && r <= 0x180f:
		return true
	case r == 0x2800, r == 0x16fe4, r == 0x1d159, r >= 0x13430 && r <= 0x13442:
		return true
	case r >= 0xfe00 && r <= 0xfe0f, r >= 0xfff0 && r <= 0xfffc:
		return true
	case r >= 0x1bca0 && r <= 0x1bca3, r >= 0x1d173 && r <= 0x1d17a, r >= 0xe0000 && r <= 0xe0fff:
		return true
	case r >= 0x200b && r <= 0x200f:
		return true
	case r >= 0x2028 && r <= 0x202e:
		return true
	case r >= 0x2060 && r <= 0x206f:
		return true
	}
	return false
}

// isPictograph tells the characters an emoji sequence is made of (the sequence's variation selector included).
func isPictograph(r rune) bool {
	return r >= 0x1f000 && r <= 0x1faff || r >= 0x2190 && r <= 0x21ff || r >= 0x2300 && r <= 0x23ff ||
		r >= 0x2600 && r <= 0x27bf || r >= 0x2b00 && r <= 0x2bff || r == 0xfe0f
}

// emojiSigns are the signs that are drawn as a text or as an emoji, by the selector after them, outside of the ranges of
// isPictograph.
const emojiSigns = "\u00a9\u00ae\u203c\u2049\u2122\u2139\u24c2\u25aa\u25ab\u25b6\u25c0\u25fb\u25fc\u25fd\u25fe\u2934\u2935\u3030\u303d\u3297\u3299"

// isEmojiStyle: the selector that says how a sign is drawn is part of the emoji, after one, and between a digit and the key
// drawn round it.
func isEmojiStyle(prev rune, r rune, next rune) bool {
	if r != 0xfe0e && r != 0xfe0f || prev < 0 || prev == 0xfe0f {
		return false
	}
	return isPictograph(prev) || strings.ContainsRune(emojiSigns, prev) || next == 0x20e3 && strings.ContainsRune("0123456789#*", prev)
}

// RevealHidden shows the characters that hide what a text says as visible marks, <U+202E> for a right-to-left override:
// the bidirectional controls, the zero-width spaces and joiners, the soft hyphen and the invisible operators. For text
// the developer reads to decide something, such as the command or the file a tool call works on or a command to
// approve, where a name that looks like another is a way to deceive. A joiner or a selector inside an emoji is part of the
// emoji and stays, and so does a carriage return before a line feed, an ordinary end of line. Not for the text of a message,
// which is the author's own writing: ordinary text and emoji go through untouched there.
func RevealHidden(text string) string {
	if !strings.ContainsFunc(text, isHiddenRune) {
		return text
	}
	var b strings.Builder
	b.Grow(len(text) + 16)
	prev := rune(-1)
	for i := 0; i < len(text); {
		r, size := utf8.DecodeRuneInString(text[i:])
		if r == utf8.RuneError && size == 1 {
			b.WriteByte(text[i])
			prev = -1
			i++
			continue
		}
		next, _ := utf8.DecodeRuneInString(text[i+size:])
		switch {
		case !isHiddenRune(r), r == zwj && isPictograph(prev) && isPictograph(next), isEmojiStyle(prev, r, next), r == '\r' && next == '\n':
			b.WriteRune(r)
		default:
			fmt.Fprintf(&b, "<U+%04X>", r)
		}
		prev = r
		i += size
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
