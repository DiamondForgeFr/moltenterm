// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// The images of a message written in the conversation view (FR-CONV-003, AC-7, #3070). The window hands wavesrv the bytes
// (pkg/molten/convimage keeps a private copy and gives an id); to attach one, MoltenTerm pastes the copy's path into the
// agent's prompt, as a terminal does when a file is dropped on it, and Claude Code turns the path into a placeholder,
// "[Image #N]". Enter is pressed only once the placeholders are on the agent's screen, because a path that stayed text would
// send the agent a path and no image.
//
// What may allow that Enter is narrow, and one number answers one paste:
//   - the watch is armed right before the first paste and let go before anything else is typed;
//   - for each image, only a number drawn after that image's own paste was written counts, and the first one only: a second
//     number drawn before the next paste counts for nothing;
//   - it is no number the agent's process may draw again (#3194): it is above every image the process loaded when it started or
//     recorded since, no text it holds names it, and it was not drawn before. A process that starts after a compaction may
//     number its images from 1 again, so what the transcript holds from before does not count;
//   - it is above the one before and at most placeholderReach above it: an agent that prints "[Image #400]" in an answer is
//     not drawing a placeholder. For the first image, the one before is any number the process may count on from: how it
//     chooses among them was seen, never documented, and the rule above does not rest on it.
// A number that could be both a new one and an old one drawn again refuses the image. A text of the agent that looks like a
// placeholder but is not that answer, and anything typed in the message, which follows the wait, never counts.
//
// A number that is drawn without a paste waiting for it may be content of the prompt that nobody typed: the prompt is then not
// known (a late placeholder of an image that was given up on, a picture a human pasted) until it is seen emptied. A number the
// session's transcript holds already is an older message drawn again (a resume, a resize, a scroll), and no such content
// (#3194): the prompt is known again once the transcript was asked (settleImages).

const (
	// placeholderWait is how long the agent has to show a pasted image's placeholder. Claude Code reads the file first, so
	// a large one takes a moment: placeholderWaitPerMiB more for each MiB of the copy, up to placeholderWaitMax.
	placeholderWait       = 5 * time.Second
	placeholderWaitPerMiB = time.Second
	placeholderWaitMax    = 15 * time.Second
	// placeholderPoll is the pause between two looks at the placeholders, each of which reads every check again.
	placeholderPoll = 50 * time.Millisecond
	// MaxConversationImages is how many images one message holds.
	MaxConversationImages = 10

	// imagesBudget is how long all the images of a message have to be taken, and imagesReserve how much of the route's
	// deadline is left for what follows a refusal (emptying the prompt, or saying what stays in it): the budget ends before
	// the deadline, so that no paste is left in the prompt by a deadline that came in the middle of a wait.
	imagesBudget  = 40 * time.Second
	imagesReserve = 15 * time.Second
	// imageBaseBudget is how long the session's transcript is read for its highest number before the first paste. A longer
	// one is read further by the next send (#3157).
	imageBaseBudget = 20 * time.Second

	// placeholderTail is how much of the end of what the agent drew is kept, from its last open bracket, to find a
	// placeholder that several chunks split (the styles inside it included).
	placeholderTail = 96
	// placeholderReach is how far above the number before it the number of a new placeholder may be.
	placeholderReach = 3
	// maxDrawnNumbers bounds the numbers a run remembers having seen drawn.
	maxDrawnNumbers = 512
	// echoKeep bounds the letters and digits kept to find the name of a pasted copy where the agent echoed it.
	echoKeep = 192

	// The reasons an image keeps a message from being typed.
	InputReasonImageMissing = "imagemissing"
	InputReasonImageGone    = "imagegone"
	InputReasonImageUnsafe  = "imageunsafe"
	InputReasonImageCommand = "imagecommand"
	InputReasonImageBase    = "imagebase"
	InputReasonImageReading = "imagereading"
	InputReasonImageTooMany = "imagetoomany"
)

var placeholderHint, pastedTextHint = []byte("Image"), []byte("Pasted")

// pastedTextPattern: a long paste, which the agent numbers with the images: "[Pasted text #414 +8 lines]" (#3194).
var pastedTextPattern = regexp.MustCompile(`\[Pasted text(?: | ?\n *)#(\d{1,7})[ \n\]]`)

// placeholderPattern: the space of a placeholder at the end of a line may be where the agent wraps it, with the blanks that
// indent the next line (#3194).
var placeholderPattern = regexp.MustCompile(`\[Image(?: | ?\n *)#(\d{1,7})\]`)

// elsewhere stands in placeholderText for a move to another place of the screen.
const elsewhere = 0x00

// Placeholders is what the input watch tells of the "[Image #N]" placeholders the agent draws.
type Placeholders struct {
	// Base: what the placeholder of a new image is told from, and whether it is known. numbers is what the transcript tells of
	// the agent's process, readable says whether it could be read. Not readable: the highest number the watch saw drawn, known
	// only if it heard the run from its start (a number it did not hear may be higher).
	Base func(blockId string, numbers companion.ImageNumbers, readable bool) (base PlaceholderBase, known bool)
	// Watch arms the count for the pastes that follow.
	Watch func(blockId string, base PlaceholderBase) PasteWatch
	// Unknown records that the prompt of the terminal's agent holds something nobody can tell the content of, until it is
	// seen emptied.
	Unknown func(blockId string)
	// Held records the highest number the session's transcript holds: a number drawn at or below it is an older message's.
	Held func(blockId string, transcript int)
	// Drawn is the highest number the watch saw drawn in the run, and whether it heard the run from its start.
	Drawn func(blockId string) (highest int, heard bool)
}

// PlaceholderBase tells the number of a new image from the others: it is above Above, not in Named, and at most placeholderReach
// above one of From.
//
// Step is the way out of a session whose texts name the very numbers its process is about to give (#3194), which would refuse
// each of them in turn: the only new number drawn while the last paste waited, 0 for none. The first named number is refused.
// The one right after it, drawn for the first time while the next paste waits, is taken: the agent counted both pastes, where
// an old text drawn again would have to come twice, one number at a time, each within the wait of a paste.
type PlaceholderBase struct {
	Above int
	Named map[int]struct{}
	From  []int
	Step  int
}

func (b PlaceholderBase) named(n int) bool {
	_, named := b.Named[n]
	return named
}

func (b PlaceholderBase) old(n int) bool {
	return n <= b.Above || b.named(n)
}

func (b PlaceholderBase) reaches(n int) bool {
	return slices.ContainsFunc(b.From, func(from int) bool { return n > from && n <= from+placeholderReach })
}

// PasteWatch follows the pastes of one message's images.
type PasteWatch struct {
	// Expect says that the paste of the next image is about to be written: name is the copy's file name without its folder
	// and its extension. Only a number drawn after it counts, and one.
	Expect func(name string)
	// Seen is how many numbers were counted since the watch was armed.
	Seen func() int
	// Numbers is what was counted, one number per image in the order they were pasted.
	Numbers func() []int
	// Landed tells whether what was pasted shows in the agent's output: its name echoed, a placeholder counted, or a number
	// above the base that is not the answer.
	Landed func() bool
	// Look is what the watch counted, for the log of a refusal.
	Look func() PasteLook
	// Release lets go of the watch.
	Release func()
}

// PasteLook is what a PasteWatch counted: how many images it waits for, how many it saw, the last number, whether a number
// above the base that is no answer was drawn (Stray), and whether the copy's name was, as text (Echoed).
type PasteLook struct {
	Wanted, Counted, Last int
	Stray, Echoed         bool
}

type placeholderHolder struct {
	base              PlaceholderBase
	last, count, want int
	numbers           []int
	name              []byte
	compact           []byte
	echoed, stray     bool
	// step: PlaceholderBase.Step, then the last number taken because it came next; refused: the new numbers drawn while a paste
	// waited that did not answer it; pane: the run they were drawn in.
	step    int
	refused []int
	pane    *paneInput
}

// nextStep is PlaceholderBase.Step for the message after this one.
func (h *placeholderHolder) nextStep() int {
	switch {
	case len(h.refused) == 1 && h.count == 0:
		return h.refused[0]
	case len(h.refused) == 0 && h.count > 0 && h.step == h.last:
		return h.step
	}
	return 0
}

// answers tells whether a number the process had not drawn yet is the placeholder of the paste that waits.
func (h *placeholderHolder) answers(n int) bool {
	if h.count >= h.want || n <= h.base.Above {
		return false
	}
	if h.step > 0 && n == h.step+1 && len(h.refused) == 0 && (h.count == 0 || h.step == h.last) {
		return true
	}
	if h.base.named(n) {
		return false
	}
	if h.count == 0 {
		return h.base.reaches(n)
	}
	return n > h.last && n <= h.last+placeholderReach
}

// placeholderNumbers reads the numbers of the placeholders a text holds, in order; pattern: placeholderPattern or
// pastedTextPattern.
func placeholderNumbers(pattern *regexp.Regexp, text []byte) []int {
	var rtn []int
	for _, m := range pattern.FindAllSubmatch(text, -1) {
		if n, err := strconv.Atoi(string(m[1])); err == nil && n > 0 {
			rtn = append(rtn, n)
		}
	}
	return rtn
}

// placeholderText is what a chunk of the agent's output reads as: the colours are dropped, and so is every other sequence,
// but a cursor move or an erase leaves elsewhere in its place, since the text on each side of it is not in the same place of
// the screen, and a placeholder cannot be made of the two. A move of one column to the right is how a space may be drawn, a
// carriage return with its line feed is a line feed, the end of a line, and the erase of what follows the cursor moves nothing.
func placeholderText(data []byte) []byte {
	out := make([]byte, 0, len(data))
	for i := 0; i < len(data); i++ {
		c := data[i]
		switch {
		case c == 0x1b:
			if i+1 >= len(data) {
				return out
			}
			switch data[i+1] {
			case '[':
				j := i + 2
				for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
					j++
				}
				if j >= len(data) {
					return out
				}
				switch params := string(data[i+2 : j]); {
				case data[j] == 'm':
				case data[j] == 'C' && (params == "" || params == "1"):
					out = append(out, ' ')
				case data[j] == 'K' && (params == "" || params == "0"):
				default:
					out = append(out, elsewhere)
				}
				i = j
			case ']':
				j := i + 2
				for j < len(data) && data[j] != 0x07 && !(data[j] == 0x1b && j+1 < len(data) && data[j+1] == '\\') {
					j++
				}
				if j < len(data) && data[j] == 0x1b {
					j++
				}
				i = j
			case '(', ')', '*', '+':
				i += 2
			default:
				out = append(out, elsewhere)
				i++
			}
		case c == '\r' && i+1 < len(data) && data[i+1] == '\n':
			out = append(out, '\n')
			i++
		case c == '\r' || c == '\n' || c == '\b' || c == 0x7f:
			out = append(out, elsewhere)
		default:
			out = append(out, c)
		}
	}
	return out
}

// openBracketAt finds where a placeholder that the end of data may have cut off would begin: the last bracket within
// placeholderTail bytes of the end that is not the start of a sequence and is not followed by a closing one. -1 for none.
func openBracketAt(data []byte) int {
	from := max(0, len(data)-placeholderTail)
	for i := len(data) - 1; i >= from; i-- {
		if i > 0 && data[i-1] == 0x1b {
			continue
		}
		switch data[i] {
		case ']':
			return -1
		case '[':
			return i
		}
	}
	return -1
}

// lettersOf keeps the letters and digits of text: where a long path wraps, what the screen puts between the two lines is
// not part of the name.
func lettersOf(text []byte) []byte {
	out := make([]byte, 0, len(text))
	for _, c := range text {
		if c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' {
			out = append(out, c)
		}
	}
	return out
}

func (h *placeholderHolder) echo(text []byte) {
	if len(h.name) == 0 {
		return
	}
	h.compact = append(h.compact, lettersOf(text)...)
	if len(h.compact) > echoKeep {
		h.compact = append(h.compact[:0], h.compact[len(h.compact)-echoKeep:]...)
	}
	if bytes.Contains(h.compact, h.name) {
		h.echoed = true
	}
}

// notePlaceholders reads what the agent drew: it keeps the numbers of the run, doubts the prompt when a number nobody waited
// for, and that the transcript is not known to hold, is drawn, and counts the answers of the image pastes that wait.
func (w *inputWatch) notePlaceholders(blockId string, data []byte) {
	w.lock.Lock()
	joined := data
	if prev := w.tails[blockId]; len(prev) > 0 {
		joined = append(append(make([]byte, 0, len(prev)+len(data)), prev...), data...)
	}
	if at := openBracketAt(joined); at >= 0 {
		w.tails[blockId] = append(w.tails[blockId][:0], joined[at:]...)
	} else {
		delete(w.tails, blockId)
	}
	waiting := w.holders[blockId] != nil
	w.lock.Unlock()
	hinted := bytes.Contains(joined, placeholderHint) || bytes.Contains(joined, pastedTextHint)
	if !hinted && !waiting {
		return
	}
	text := placeholderText(joined)
	run, ok := w.runOf(blockId)
	w.lock.Lock()
	defer w.lock.Unlock()
	h := w.holders[blockId]
	if h != nil {
		h.echo(text)
	}
	if !hinted {
		return
	}
	var p *paneInput
	if ok && run.Running {
		p = w.paneLocked(blockId, run)
	}
	if p != nil {
		for _, n := range placeholderNumbers(pastedTextPattern, text) {
			p.counter = max(p.counter, n)
			p.noteDrawn(n)
		}
	}
	for _, n := range placeholderNumbers(placeholderPattern, text) {
		drawn := p != nil && !p.noteDrawn(n)
		counted := h != nil && !drawn && h.answers(n)
		waited := h != nil && !drawn && h.count < h.want
		if waited {
			h.pane = p
		}
		if counted {
			if h.step > 0 && n == h.step+1 {
				h.step = n
			}
			h.last, h.count, h.numbers = n, h.count+1, append(h.numbers, n)
		} else if h != nil && !drawn && !h.base.old(n) {
			h.stray = true
			if p != nil && waited {
				p.stray = n
			}
		}
		if waited && !counted {
			h.refused = append(h.refused, n)
		}
		if p == nil {
			continue
		}
		p.imageMax = max(p.imageMax, n)
		if counted {
			p.own = max(p.own, n)
		} else if !drawn && n > p.imagesHeld {
			p.imageDoubt = max(p.imageDoubt, n)
		}
	}
}

// noteDrawn remembers that the agent drew a number, and tells whether it is the first time.
func (p *paneInput) noteDrawn(n int) bool {
	if _, drawn := p.drawn[n]; drawn {
		return false
	}
	if p.drawn == nil || len(p.drawn) >= maxDrawnNumbers {
		p.drawn = map[int]struct{}{}
	}
	p.drawn[n] = struct{}{}
	return true
}

// highestPlaceholder is the highest placeholder number the watch saw in the terminal's run, the highest it counted for a paste
// of MoltenTerm's own, and whether it heard the run from its start.
func (w *inputWatch) highestPlaceholder(blockId string) (int, int, bool) {
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		return 0, 0, false
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	return p.imageMax, p.own, run.StartKnown && run.Started > 0 && run.Started >= w.since
}

// drawnPlaceholders is Placeholders.Drawn.
func (w *inputWatch) drawnPlaceholders(blockId string) (int, bool) {
	highest, _, heard := w.highestPlaceholder(blockId)
	return highest, heard
}

// placeholdersHeld is Placeholders.Held. Only the highest doubted number counts: the transcript holds the others too when it
// holds that one.
func (w *inputWatch) placeholdersHeld(blockId string, transcript int) {
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		return
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	p.imagesHeld = transcript
	if p.imageDoubt <= transcript {
		p.imageDoubt = 0
	}
}

// placeholderBase is Placeholders.Base. A number the process may count on from is followed by those drawn one after the other
// above it: a picture a human pasted and removed took one.
func (w *inputWatch) placeholderBase(blockId string, numbers companion.ImageNumbers, readable bool) (PlaceholderBase, bool) {
	drawn, own, heard := w.highestPlaceholder(blockId)
	if !readable {
		return PlaceholderBase{Above: max(drawn, own), From: []int{max(drawn, own)}}, heard
	}
	base := PlaceholderBase{Above: max(numbers.Highest, own), Named: numbers.Named}
	from := append([]int{base.Above}, numbers.Counters...)
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		base.From = from
		return base, true
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	base.Step = p.step
	for _, n := range append(from, p.counter, p.stray, p.carried) {
		if n = p.chainFrom(n); !slices.Contains(base.From, n) && (n >= base.Above) {
			base.From = append(base.From, n)
		}
	}
	return base, true
}

// chainFrom follows the numbers drawn one after the other above from, each at most placeholderReach above the one before.
func (p *paneInput) chainFrom(from int) int {
	for {
		next := 0
		for n := from + 1; n <= from+placeholderReach; n++ {
			if _, drawn := p.drawn[n]; drawn {
				next = n
				break
			}
		}
		if next == 0 {
			return from
		}
		from = next
	}
}

// promptUnknown records that what the prompt of the terminal's agent holds cannot be told: it is known again once the watch
// sees it emptied.
func (w *inputWatch) promptUnknown(blockId string) {
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		return
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	w.paneLocked(blockId, run).known = false
}

// watchPlaceholders arms the count right before MoltenTerm pastes the first image's path.
func (w *inputWatch) watchPlaceholders(blockId string, base PlaceholderBase) PasteWatch {
	h := &placeholderHolder{base: base, last: base.Above, step: base.Step}
	w.lock.Lock()
	w.holders[blockId] = h
	w.lock.Unlock()
	locked := func(fn func()) {
		w.lock.Lock()
		defer w.lock.Unlock()
		fn()
	}
	var once sync.Once
	return PasteWatch{
		Expect: func(name string) {
			locked(func() {
				h.want++
				h.name = lettersOf([]byte(name))
				h.compact, h.echoed = nil, false
			})
		},
		Seen: func() (n int) {
			locked(func() { n = h.count })
			return n
		},
		Numbers: func() (numbers []int) {
			locked(func() { numbers = slices.Clone(h.numbers) })
			return numbers
		},
		Landed: func() (landed bool) {
			locked(func() { landed = h.count > 0 || h.echoed || h.stray })
			return landed
		},
		Look: func() (look PasteLook) {
			locked(func() {
				look = PasteLook{Wanted: h.want, Counted: h.count, Last: h.last, Stray: h.stray, Echoed: h.echoed}
			})
			return look
		},
		Release: func() {
			once.Do(func() {
				run, ok := w.runOf(blockId)
				locked(func() {
					if w.holders[blockId] != h {
						return
					}
					delete(w.holders, blockId)
					if !ok || !run.Running || h.want == 0 {
						return
					}
					// Another run of the agent meanwhile counts its own way.
					if p := w.paneLocked(blockId, run); h.pane == nil || h.pane == p {
						p.step = h.nextStep()
					}
				})
			})
		},
	}
}

// imageName is a pasted copy's file name without its folder and its extension.
func imageName(path string) string {
	name := path[strings.LastIndex(path, "/")+1:]
	if dot := strings.LastIndexByte(name, '.'); dot > 0 {
		name = name[:dot]
	}
	return name
}

// imageWait is how long the agent has to draw the placeholder of the copy at path (the form that is typed): the more the file
// weighs, the longer it takes to read it.
func imageWait(typed string) time.Duration {
	info, err := os.Lstat(strings.ReplaceAll(typed, `\ `, " "))
	if err != nil || !info.Mode().IsRegular() {
		return placeholderWait
	}
	return min(placeholderWait+time.Duration(info.Size()>>20)*placeholderWaitPerMiB, placeholderWaitMax)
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
