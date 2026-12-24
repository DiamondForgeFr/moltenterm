// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

// The images of a message written in the conversation view (FR-CONV-003, AC-7, #3070). The window hands wavesrv the bytes
// (pkg/molten/convimage keeps a private copy and gives an id); to attach one, MoltenTerm pastes the copy's path into the
// agent's prompt, as a terminal does when a file is dropped on it, and Claude Code turns the path into a placeholder,
// "[Image #N]". Enter is pressed only once the placeholders are on the agent's screen, because a path that stayed text would
// send the agent a path and no image.
//
// What may allow that Enter is narrow: only the numbers drawn after MoltenTerm's own paste was written (the watch is armed
// right before it and let go before anything else is typed), only numbers above every one the session has had (a screen
// redrawn, or an older message printed again, shows the old ones), and as many as there are images. Text of the agent that
// looks like a placeholder but is not new, and anything typed in the message, which follows the wait, never counts.

const (
	// placeholderWait is how long the agent has to show a pasted image's placeholder. Claude Code reads the file first, so
	// a large one takes a moment.
	placeholderWait = 5 * time.Second
	// placeholderPoll is the pause between two looks at the placeholders, each of which reads every check again.
	placeholderPoll = 50 * time.Millisecond
	// MaxConversationImages is how many images one message holds.
	MaxConversationImages = 10

	// placeholderTail is how much of the last chunk is kept to find a placeholder that two chunks split.
	placeholderTail = 48

	// The reasons an image keeps a message from being typed.
	InputReasonImageMissing = "imagemissing"
	InputReasonImageGone    = "imagegone"
	InputReasonImageUnsafe  = "imageunsafe"
	InputReasonImageCommand = "imagecommand"
	InputReasonImageBase    = "imagebase"
	InputReasonImageTooMany = "imagetoomany"
)

var placeholderHint = []byte("Image #")
var placeholderPattern = regexp.MustCompile(`\[Image #(\d{1,7})\]`)

// Placeholders is what the input watch tells of the "[Image #N]" placeholders the agent draws.
type Placeholders struct {
	// Highest: the highest number the watch saw drawn in the run of the terminal's agent, and whether it heard the run from
	// its start (a number it did not hear may be higher).
	Highest func(blockId string) (int, bool)
	// Watch counts, from now on, the distinct numbers above base that the terminal's agent draws; release lets go.
	Watch func(blockId string, base int) (seen func() int, release func())
}

type placeholderHolder struct {
	base int
	seen map[int]struct{}
	tail []byte
}

// placeholderNumbers reads the numbers of the placeholders a text holds, in order.
func placeholderNumbers(text []byte) []int {
	var rtn []int
	for _, m := range placeholderPattern.FindAllSubmatch(text, -1) {
		if n, err := strconv.Atoi(string(m[1])); err == nil && n > 0 {
			rtn = append(rtn, n)
		}
	}
	return rtn
}

// notePlaceholders reads what the agent drew: it keeps the highest number of the run, and counts the new ones for the image
// paste that waits for them.
func (w *inputWatch) notePlaceholders(blockId string, data []byte) {
	if w.armed.Load() == 0 && !bytes.Contains(data, placeholderHint) {
		return
	}
	run, ok := w.runOf(blockId)
	w.lock.Lock()
	defer w.lock.Unlock()
	h := w.holders[blockId]
	text := data
	if h != nil {
		text = append(append([]byte(nil), h.tail...), data...)
		h.tail = append(h.tail[:0], data[max(0, len(data)-placeholderTail):]...)
	}
	if !bytes.Contains(text, placeholderHint) {
		return
	}
	var p *paneInput
	if ok && run.Running {
		p = w.paneLocked(blockId, run.Started)
	}
	for _, n := range placeholderNumbers(stripEscapes(text)) {
		if p != nil && n > p.imageMax {
			p.imageMax = n
		}
		if h != nil && n > h.base {
			h.seen[n] = struct{}{}
		}
	}
}

// highestPlaceholder is the highest placeholder number the watch saw in the terminal's run, and whether it heard the run
// from its start.
func (w *inputWatch) highestPlaceholder(blockId string) (int, bool) {
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		return 0, false
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run.Started)
	return p.imageMax, run.StartKnown && run.Started > 0 && run.Started >= w.since
}

// watchPlaceholders arms the count right before MoltenTerm pastes an image's path: seen is how many distinct numbers above
// base were drawn since, release lets go of the watch.
func (w *inputWatch) watchPlaceholders(blockId string, base int) (func() int, func()) {
	h := &placeholderHolder{base: base, seen: map[int]struct{}{}}
	w.lock.Lock()
	w.holders[blockId] = h
	w.armed.Store(int32(len(w.holders)))
	w.lock.Unlock()
	seen := func() int {
		w.lock.Lock()
		defer w.lock.Unlock()
		return len(h.seen)
	}
	var once sync.Once
	release := func() {
		once.Do(func() {
			w.lock.Lock()
			defer w.lock.Unlock()
			if w.holders[blockId] == h {
				delete(w.holders, blockId)
			}
			w.armed.Store(int32(len(w.holders)))
		})
	}
	return seen, release
}

// typedImagePath is how a copy's path is typed: letters, digits and a few separators as they are, a space with the
// backslash a terminal puts before it when a file is dropped on it. Anything else (a quote, a backslash, a shell
// character, a control character, an escape, a line feed) could act as a key or as shell text, so the path is not typed.
func typedImagePath(path string) (string, bool) {
	var b strings.Builder
	for _, r := range path {
		switch {
		case r == ' ':
			b.WriteString(`\ `)
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
		case strings.ContainsRune("_./-:+,@=~", r):
			b.WriteRune(r)
		default:
			return "", false
		}
	}
	return b.String(), b.Len() > 0
}
