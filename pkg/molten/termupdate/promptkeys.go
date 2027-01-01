// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"regexp"
	"strconv"
	"unicode"
)

// What the input watch keeps for the editor key MoltenTerm presses (prompteditor.go, #3197): the key must not come in the
// middle of what a person types, and their own editor key always wins over it.

// PromptKeys tells when a person last typed in a terminal and when it last printed something, in Unix milliseconds, 0 for
// never seen.
type PromptKeys struct {
	// Typed: any key or paste. Control: a control key, which may be an editor key the agent's settings chose. Editor: a key
	// that opens Claude Code's editor by default.
	Typed   int64
	Control int64
	Editor  int64
	Drawn   int64
}

type heardKeys struct {
	PromptKeys
	// chord: the last input ended with the first key of Ctrl+X Ctrl+E.
	chord bool
}

const (
	ctrlE = 0x05
	ctrlG = 0x07
	ctrlX = 0x18

	// The modifiers of a key report, one less than the number it holds. The locks change nothing.
	reportCtrl  = 4
	reportLocks = 64 | 128
)

// A key in the two forms a program may ask the terminal for: kitty's, its release (":3") left out, and modifyOtherKeys'.
var keyReport = regexp.MustCompile(`^\x1b\[(?:([0-9]+)(?::[0-9]*)*;([0-9]+)(?::[12])?(?:;[0-9:]*)?u|27;([0-9]+);([0-9]+)~)`)

// typesEditorKey tells whether data holds Ctrl+G or Ctrl+X Ctrl+E, outside a paste and a terminal's answer. chord: the input
// before it ended with Ctrl+X; the second answer is the same of this one.
func typesEditorKey(data []byte, chord bool) (bool, bool) {
	typed := false
	for len(data) > 0 {
		key, n := nextKey(data)
		typed = typed || key == ctrlG || (chord && key == ctrlE)
		chord = key == ctrlX
		data = data[n:]
	}
	return typed, chord
}

// nextKey reads the first key of data as the control character it stands for, 0 for what is none, and its length.
func nextKey(data []byte) (byte, int) {
	if data[0] != 0x1b || len(data) == 1 {
		return data[0], 1
	}
	switch {
	case bytes.HasPrefix(data, []byte(pasteStart)):
		return 0, upTo(data, pasteEnd)
	case bytes.IndexByte([]byte("]P_^X"), data[1]) >= 0:
		return 0, min(upTo(data, "\x07"), upTo(data, "\x1b\\"))
	}
	m := keyReport.FindSubmatch(data)
	if m == nil {
		return 0, 1
	}
	code, mods := string(m[1])+string(m[4]), string(m[2])+string(m[3])
	letter, _ := strconv.Atoi(code)
	mod, _ := strconv.Atoi(mods)
	if letter < 'a' || letter > 'z' || (mod-1)&^reportLocks != reportCtrl {
		return 0, len(m[0])
	}
	return byte(letter - 'a' + 1), len(m[0])
}

// upTo is the length of data up to the end of mark, all of it without one.
func upTo(data []byte, mark string) int {
	if at := bytes.Index(data, []byte(mark)); at >= 0 {
		return at + len(mark)
	}
	return len(data)
}

// noteTypedLocked keeps when a person typed. data is not MoltenTerm's own, nor an answer of the terminal (noteInput).
func (w *inputWatch) noteTypedLocked(blockId string, data []byte) {
	if isTerminalChatter(data) {
		return
	}
	now, k := w.now().UnixMilli(), w.typed[blockId]
	k.Typed = now
	if bytes.ContainsFunc(data, unicode.IsControl) {
		k.Control = now
	}
	editor := false
	if editor, k.chord = typesEditorKey(data, k.chord); editor {
		k.Editor = now
	}
	w.typed[blockId] = k
}

func (w *inputWatch) noteDrawn(blockId string) {
	w.lock.Lock()
	defer w.lock.Unlock()
	w.drawn[blockId] = w.now().UnixMilli()
	w.moveLocked(blockId)
	if p := w.panes[blockId]; p != nil {
		p.menu.drawnMove = w.moves[blockId]
	}
}

func (w *inputWatch) promptKeys(blockId string) PromptKeys {
	w.lock.Lock()
	defer w.lock.Unlock()
	k := w.typed[blockId].PromptKeys
	k.Drawn = w.drawn[blockId]
	return k
}
