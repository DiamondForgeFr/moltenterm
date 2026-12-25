// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"regexp"
	"slices"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
)

// What moltenagentinput knows of a terminal's agent besides its process and state (DS-SHELL-087):
//   - a possible unsent draft: the user typed something since the last Enter, Ctrl+U or Ctrl+C. An agent without
//     precise states (no hooks) is always assumed to hold one, since its input line cannot be told apart from a
//     question it asks;
//   - Claude Code's permission mode, read from the footer it draws ("⏸ plan mode on (shift+tab to cycle)"). A mode
//     never drawn in this run is unknown.

// Claude Code's footer, by mode; "? for shortcuts" shows only in the default mode, which newer versions (2.1.358) name
// "manual mode on". Claude Code redraws only the cells that changed, so a footer may come cut by cursor moves and match none
// of these: a mode drawn that way is not seen, and the end of a menu is never read from them alone (menuTrack.hooked).
// weak: the mark tells the mode but never ends a menu's footer by itself (#3097): "manual mode on" is plain words, which a
// text the agent quotes may hold anywhere on the screen.
var claudeModeMarks = []struct {
	text []byte
	mode string
	weak bool
}{
	{[]byte("plan mode on"), ModePlan, false},
	{[]byte("accept edits on"), ModeAcceptEdits, false},
	{[]byte("bypass permissions on"), ModeBypassPermissions, false},
	{[]byte("auto mode on"), ModeAuto, false},
	{[]byte("? for shortcuts"), ModeDefault, false},
	{[]byte("manual mode on"), ModeDefault, true},
}

// claudeFooterGlyph: the mark Claude Code draws before the words of its prompt's footer ("⏸ manual mode on"). The words with
// it, drawn as one, are the footer and nothing else: a text the agent quotes does not come with it, and a footer cut by cursor
// moves comes without it (C of the third round of #3097).
var claudeFooterGlyph = []byte("⏸")

// drawnWithGlyph: the weak mark words, at index at of the chunk's text, is drawn with the footer's glyph before it, as one: in
// the raw output the glyph is followed by the words with nothing but spaces and colours between (no cursor move).
func drawnWithGlyph(data []byte, text []byte, at int, words []byte) bool {
	before := bytes.TrimRight(text[:at], " \ufe0f")
	if !bytes.HasSuffix(before, claudeFooterGlyph) {
		return false
	}
	lower := bytes.ToLower(data)
	for from := 0; ; {
		g := bytes.Index(lower[from:], claudeFooterGlyph)
		if g < 0 {
			return false
		}
		j := skipBlanksAndColours(lower, from+g+len(claudeFooterGlyph))
		if bytes.HasPrefix(lower[j:], words) {
			return true
		}
		from = j
	}
}

// skipBlanksAndColours: the index of the first byte from j that is no space, variation selector or colour (SGR) sequence.
func skipBlanksAndColours(data []byte, j int) int {
	for j < len(data) {
		switch {
		case data[j] == ' ':
			j++
		case bytes.HasPrefix(data[j:], []byte("\ufe0f")):
			j += len("\ufe0f")
		case data[j] == 0x1b && j+1 < len(data) && data[j+1] == '[':
			k := j + 2
			for k < len(data) && (data[k] < 0x40 || data[k] > 0x7e) {
				k++
			}
			if k >= len(data) || data[k] != 'm' {
				return j
			}
			j = k + 1
		default:
			return j
		}
	}
	return j
}

// Cheap first test on the raw output: most chunks carry none of the marks.
var claudeModeHints = [][]byte{[]byte(" on"), []byte("shortcuts")}

// stripEscapes drops terminal escape sequences (CSI, OSC, two-byte escapes), keeping the text; the conversation view
// strips a tool's output with the same helper.
func stripEscapes(data []byte) []byte {
	return termtext.StripEscapes(data)
}

// The footer text of the screens that own the keys in Claude Code: a menu, a dialog, a question. Seen in what the agent
// drew and not followed by its prompt's own footer, it only ever makes the conversation view refuse (a text on the screen
// is never a reason to type).
var claudeMenuMarks = [][]byte{
	[]byte("esc to cancel"), []byte("enter to select"), []byte("to navigate"), []byte("esc to exit"), []byte("enter to confirm"),
}

// Cheap first test on the raw output for the menu footers (their first letter is a capital or not).
var claudeMenuHints = [][]byte{[]byte("sc to"), []byte("nter to"), []byte("to navigate")}

// ParseClaudeMode finds the permission mode a chunk of Claude Code's output draws last, "" for none.
func ParseClaudeMode(data []byte) string {
	mode, _, _, _ := scanClaudeScreen(data)
	return mode
}

// scanClaudeScreen reads what a chunk of Claude Code's output draws: the permission mode of its prompt's footer (the last
// one, "" for none) and where it stands in the text (-1 for none), and where the last footer of a menu stands (-1 for
// none). A footer of a menu after the prompt's means the screen ends with the menu. strongAt: where the last mark that may
// end a menu's footer stands (not a weak one), -1 for none.
func scanClaudeScreen(data []byte) (mode string, modeAt int, menuAt int, strongAt int) {
	hintedMode, hintedMenu := false, false
	for _, hint := range claudeModeHints {
		if bytes.Contains(data, hint) {
			hintedMode = true
			break
		}
	}
	for _, hint := range claudeMenuHints {
		if bytes.Contains(data, hint) {
			hintedMenu = true
			break
		}
	}
	if !hintedMode && !hintedMenu {
		return "", -1, -1, -1
	}
	text := bytes.ToLower(stripEscapes(data))
	modeAt, menuAt, strongAt = -1, -1, -1
	if hintedMode {
		for _, m := range claudeModeMarks {
			i := bytes.LastIndex(text, m.text)
			if i > modeAt {
				mode, modeAt = m.mode, i
			}
			if !m.weak && i > strongAt {
				strongAt = i
			}
			if m.weak && i > strongAt && drawnWithGlyph(data, text, i, m.text) {
				strongAt = i
			}
		}
	}
	if hintedMenu {
		for _, mark := range claudeMenuMarks {
			if i := bytes.LastIndex(text, mark); i > menuAt {
				menuAt = i
			}
		}
	}
	return mode, modeAt, menuAt, strongAt
}

// The strings a terminal sends back on the input path when its program asks (#3097): an OSC (a colour, "ESC]11;rgb:…"), a
// DCS (a setting, a capability), an APC or a PM, each ended by BEL or ST (ESC \). Claude Code asks the window for its colours
// when a menu opens, and the answers come between the keys a person types: they are never text. A string holds no control
// character: one that comes before its end makes it no string, and what followed its start is read as input (Alt+] then
// text is text).
func isStringStart(c byte) bool {
	return c == ']' || c == 'P' || c == '_' || c == '^' || c == 'X'
}

const (
	escapeNone   = ""
	escapeString = "string"
	// escapeOpen: a string the chunk ends before its end; the next chunk may end it (inputWatch.input).
	escapeOpen = "open"
)

// stringEnd reads a terminal string whose content starts at data[from]: the index of its last byte, and whether it ended in
// the chunk (escapeString), runs to the chunk's end (escapeOpen), or is no string (escapeNone, a control character came
// first).
func stringEnd(data []byte, from int) (int, string) {
	for j := from; j < len(data); j++ {
		c := data[j]
		switch {
		case c == 0x07:
			return j, escapeString
		case c == 0x1b && j+1 >= len(data):
			return j, escapeOpen
		case c == 0x1b && data[j+1] == '\\':
			return j + 1, escapeString
		case c < 0x20 || c == 0x7f:
			return j, escapeNone
		}
	}
	return len(data) - 1, escapeOpen
}

// skipString: data[i] is an ESC that starts a terminal string; it returns the index of the string's last byte, or i when it is
// no string.
func skipString(data []byte, i int) int {
	if i+1 >= len(data) || !isStringStart(data[i+1]) {
		return i
	}
	end, kind := stringEnd(data, i+2)
	if kind == escapeNone {
		return i
	}
	return end
}

// openString: the content of a terminal string that the chunk starts and does not end, and whether its last byte is the ESC
// of a ST cut in two; ok false when the chunk ends no string.
func openString(data []byte) (content []byte, esc bool, ok bool) {
	for i := 0; i < len(data); i++ {
		if data[i] != 0x1b || i+1 >= len(data) || !isStringStart(data[i+1]) {
			continue
		}
		end, kind := stringEnd(data, i+2)
		switch kind {
		case escapeOpen:
			body := data[i+2:]
			esc = len(body) > 0 && body[len(body)-1] == 0x1b
			if esc {
				body = body[:len(body)-1]
			}
			return append([]byte(nil), body...), esc, true
		case escapeString:
			i = end
		}
	}
	return nil, false, false
}

// maxOpenString bounds what is kept of a terminal string a chunk did not end; a longer one is read as input.
const maxOpenString = 512

// stringTail: the end of a terminal string an earlier chunk started (paneInput.str). It returns the input after the string's
// end, nil when the chunk ends inside it still; a control character before the end makes it no string, and its content is read
// as input before the chunk.
func (p *paneInput) stringTail(data []byte) []byte {
	if !p.strOpen {
		return data
	}
	for j := 0; j < len(data); j++ {
		c := data[j]
		switch {
		case p.strEsc && c == '\\', !p.strEsc && c == 0x07:
			p.strOpen, p.strEsc, p.str, p.strLater = false, false, nil, false
			return data[j+1:]
		case p.strEsc:
			return p.dropString(append([]byte{0x1b}, data[j:]...))
		case c == 0x1b:
			p.strEsc = true
		case c < 0x20 || c == 0x7f || len(p.str) >= maxOpenString:
			return p.dropString(data[j:])
		default:
			p.str = append(p.str, c)
			p.strLater = true
		}
	}
	return nil
}

// dropString: what an earlier chunk started as a string was none; its content is input, followed by rest.
func (p *paneInput) dropString(rest []byte) []byte {
	replay := append(p.str, rest...)
	p.strOpen, p.strEsc, p.str, p.strLater = false, false, nil, false
	return replay
}

// ScanDraft follows the input line through what is typed: printable text (a paste included) makes a draft; Enter
// sends it, Ctrl+U and Ctrl+C clear it. A newline inside a bracketed paste, or Alt+Enter, is part of the draft. A string the
// terminal sends back is no text (isStringStart).
func ScanDraft(data []byte, draft bool, inPaste bool) (bool, bool) {
	for i := 0; i < len(data); i++ {
		c := data[i]
		switch {
		case c == 0x1b:
			if i+1 >= len(data) {
				continue
			}
			next := data[i+1]
			if next == '\r' || next == '\n' {
				draft = true
				i++
				continue
			}
			if end := skipString(data, i); end > i {
				i = end
				continue
			}
			if next != '[' && next != 'O' {
				i++
				continue
			}
			j := i + 2
			for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
				j++
			}
			if next == '[' && j < len(data) && data[j] == '~' {
				switch string(data[i+2 : j]) {
				case "200":
					inPaste = true
				case "201":
					inPaste = false
				}
			}
			i = j
		case c == '\r' || c == '\n':
			if !inPaste {
				draft = false
			}
		case c == 0x15 || c == 0x03:
			draft = false
		case c >= 0x20 && c != 0x7f:
			draft = true
		}
	}
	return draft, inPaste
}

// Whose text the draft is (#2257): what MoltenTerm types into its own session tells the watch the exact bytes first
// (expectOwn); any other input that writes text is someone else's: a human at the terminal, or a hand-off. A prompt is
// known only once the watch has seen it emptied (Enter, Ctrl+U, Ctrl+C): when the agent's run record started says
// nothing, since a hook can make that record after a restart, and what an earlier wavesrv saw is lost.

type paneInput struct {
	// run: the agent run these facts belong to (its start), so a new agent starts with nothing known. pid, pidStart: the
	// agent's process, which carries the prompt over a new run record of the same process.
	run      int64
	pid      int32
	pidStart int64
	draft    bool
	inPaste  bool
	mode     string
	modes    []string
	// foreign: some of the draft was typed by someone other than MoltenTerm.
	foreign bool
	// known: the watch saw this prompt emptied.
	known bool
	// line follows the first characters of the line being typed, and menu what is known of the agent's menus
	// (conversation.go).
	line lineTracker
	menu menuTrack
	// queued: the lines submitted while the agent worked, which it queues; queuedForeign: one of them was typed by someone
	// other than MoltenTerm. Stopping the agent may put them back in its prompt (S4 of the review of #3088).
	queued        int
	queuedForeign bool
	// turnLine: a line was submitted while the agent did not work, which is the message of the turn it works on now;
	// turnForeign: someone other than MoltenTerm typed some of it. restored: the agent was stopped while it worked on that
	// line, and Claude Code puts a message it was stopped on before it wrote anything back in its prompt (#3097), so the prompt
	// may hold it until it is seen emptied; restoredForeign: that message was a person's. turnHooked: the run's HookedAt when
	// the line was submitted.
	turnLine        bool
	turnForeign     bool
	turnHooked      int64
	restored        bool
	restoredForeign bool
	// imageMax: the highest "[Image #N]" the agent drew in this run, whatever it was (placeholders.go); own: the highest one
	// counted as the answer to a paste of MoltenTerm's; drawn: the numbers seen drawn.
	imageMax int
	own      int
	drawn    map[int]struct{}
	// strOpen: the last chunk started a string of the terminal's and did not end it (stringTail); str its content so far, and
	// strEsc: that chunk ended on the ESC of its ST. Until it ends, the prompt is not known.
	strOpen bool
	strEsc  bool
	str     []byte
	// strLater: the open string holds bytes that came in a later chunk than its start. A terminal's answer cut in two ends
	// within milliseconds; keys typed after Alt+], Alt+P, Alt+_, Alt+X or Alt+^ are a person's text until they end it (point 2
	// of the third independent review of #3102).
	strLater bool
}

// The kinds of menu a submitted line may open (menuOpening).
const (
	// menuSingle: a picker of one level, left by the key that closes it: Enter, Escape, Ctrl+C.
	menuSingle = "single"
	// menuDeep: a menu with levels, where Escape closes one level and Enter chooses an entry that opens the next. A key
	// that closes proves nothing about the prompt: it is left when such a key was seen and the prompt is seen back, by what
	// the agent drew (its footer) or by its own hook reporting after the key (AgentRunInfo.HookedAt).
	menuDeep = "deep"
	// menuUnknown: a command alone on a line that MoltenTerm does not know. It may be a prompt of the developer's own (the
	// agent's hook then reports at once, which ends it), or a prefix that Enter completed into a menu.
	menuUnknown = "unknown"
)

// menuTrack follows the agent's menus (M2, S5 of the review of #3088). A command that opens one was submitted, and the
// keys that follow go to the menu, not to the prompt, until the prompt is seen back. text: the last footer the agent drew
// is a menu's, not its prompt's (scanClaudeScreen); it only refuses. textHooked and textAnswered: the run's HookedAt and
// Answered when that footer was seen, which a sign that the dialog closed after it ends (menuTrack.hooked, #3097); textAt:
// when it was seen (Unix milliseconds), which the transcript written after it may end (conversation.go).
type menuTrack struct {
	isOpen bool
	kind   string
	// closed: a key that closes was seen since the menu opened. openedHooked, closedHooked: the run's HookedAt when it
	// opened and when that key was seen.
	closed       bool
	openedHooked int64
	closedHooked int64
	text         bool
	textHooked   int64
	textAnswered int
	textAt       int64
}

// maxTrackedLine bounds what is kept of the line being typed: a command's name and a few arguments.
const maxTrackedLine = 64

// doubleEscWindow: two Escape keys typed this close are Claude Code's double Escape, which opens its list of earlier messages.
const doubleEscWindow = 1500 * time.Millisecond

// lineTracker follows the first characters of the input line, to tell the submitted line that opens a menu from any other.
// lastEsc: when the last lone Escape came, with nothing typed since.
type lineTracker struct {
	text    []byte
	inPaste bool
	lastEsc time.Time
}

func (t *lineTracker) add(c byte) {
	if len(t.text) < maxTrackedLine {
		t.text = append(t.text, c)
	}
}

func (t *lineTracker) dropLast() {
	if len(t.text) == 0 {
		return
	}
	_, size := utf8.DecodeLastRune(t.text)
	t.text = t.text[:len(t.text)-size]
}

// feed applies the input: submitted holds each line Enter sent; closes: a key that leaves a menu, or one level of it, was
// seen (Escape alone, Enter, Ctrl+C), whatever the line was; doubleEsc: Escape alone twice within doubleEscWindow, with
// nothing typed between, which opens Claude Code's list of earlier messages.
func (t *lineTracker) feed(data []byte, now time.Time) (submitted []string, closes bool, doubleEsc bool) {
	for i := 0; i < len(data); i++ {
		c := data[i]
		if lone := c == 0x1b && i+1 >= len(data); !lone {
			t.lastEsc = time.Time{}
		}
		switch {
		case c == 0x1b:
			if i+1 >= len(data) {
				closes = true
				if !t.lastEsc.IsZero() && now.Sub(t.lastEsc) <= doubleEscWindow {
					doubleEsc = true
					t.lastEsc = time.Time{}
				} else {
					t.lastEsc = now
				}
				continue
			}
			next := data[i+1]
			if next == '\r' || next == '\n' {
				t.add(' ')
				i++
				continue
			}
			if end := skipString(data, i); end > i {
				i = end
				continue
			}
			if next != '[' && next != 'O' {
				i++
				continue
			}
			j := i + 2
			for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
				j++
			}
			if next == '[' && j < len(data) && data[j] == '~' {
				switch string(data[i+2 : j]) {
				case "200":
					t.inPaste = true
				case "201":
					t.inPaste = false
				}
			}
			i = j
		case c == '\r' || c == '\n':
			if t.inPaste {
				t.add(' ')
				continue
			}
			if len(t.text) > 0 {
				submitted = append(submitted, string(t.text))
			}
			t.text = t.text[:0]
			closes = true
		case c == 0x15:
			t.text = t.text[:0]
		case c == 0x03:
			t.text = t.text[:0]
			closes = true
		case c == 0x7f || c == 0x08:
			t.dropLast()
		case c >= 0x20:
			t.add(c)
		}
	}
	return submitted, closes, doubleEsc
}

// maxOwnPending bounds the chunks MoltenTerm said it would type into one terminal and that did not come through yet.
const maxOwnPending = 16

type inputWatch struct {
	lock    sync.Mutex
	panes   map[string]*paneInput
	runOf   func(blockId string) (molten.AgentRunInfo, bool)
	precise func(blockId string) bool
	// own: per terminal, the chunks MoltenTerm is about to type, in order.
	own map[string][][]byte
	// ownWatch: the terminals whose owner is told when a human's text comes into, or leaves, their prompt.
	ownWatch map[string]func(foreign bool)
	// now and since: the clock, and when the watch began to hear the terminals' input (Unix milliseconds). A run that began
	// before has input the watch never saw. touched: when each terminal last got input that is more than the terminal's
	// own chatter, kept from one run to the next, so that a run is known to have none since it began.
	now     func() time.Time
	since   int64
	touched map[string]int64
	// blind: per terminal, the last key the watch took while no agent run was known there, which it could not follow. An
	// agent process that started after since and after it had every key it got followed (#3094, #3102).
	blind map[string]int64
	// holders: per terminal, the count of the placeholders an image paste waits for (placeholders.go).
	holders map[string]*placeholderHolder
	// tails: per terminal, the end of what the agent drew that may be the start of a placeholder the next chunk finishes.
	tails map[string][]byte
}

func makeInputWatch(runOf func(string) (molten.AgentRunInfo, bool), precise func(string) bool) *inputWatch {
	w := &inputWatch{
		panes:    map[string]*paneInput{},
		runOf:    runOf,
		precise:  precise,
		own:      map[string][][]byte{},
		ownWatch: map[string]func(bool){},
		now:      time.Now,
		touched:  map[string]int64{},
		blind:    map[string]int64{},
		holders:  map[string]*placeholderHolder{},
		tails:    map[string][]byte{},
	}
	w.since = w.now().UnixMilli()
	return w
}

// terminalChatter is the terminal's own talk, which a person did not type: focus reports, answers to the agent's queries
// of the terminal (cursor position, device attributes), a colour answer or another string (OSC, DCS, APC, PM). It writes
// nothing in a prompt.
var terminalChatter = regexp.MustCompile(`^(\x1b\[(I|O|\?[0-9;]*c|>[0-9;]*c|[0-9]+;[0-9]+R|\?[0-9;]*\$y)|\x1b[\]P_^X][^\x00-\x1f\x7f]*(\x07|\x1b\\))+$`)

// noteTouched keeps when a terminal last got input that a person may have typed.
func (w *inputWatch) noteTouched(blockId string, data []byte) {
	if len(data) == 0 || terminalChatter.Match(data) {
		return
	}
	at := w.now().UnixMilli()
	w.lock.Lock()
	defer w.lock.Unlock()
	w.touched[blockId] = at
}

// expectOwn says MoltenTerm types data into the terminal next; the returned func takes it back when it was not sent.
func (w *inputWatch) expectOwn(blockId string, data []byte) func() {
	chunk := append([]byte(nil), data...)
	w.lock.Lock()
	defer w.lock.Unlock()
	list := append(w.own[blockId], chunk)
	if len(list) > maxOwnPending {
		list = list[len(list)-maxOwnPending:]
	}
	w.own[blockId] = list
	return func() { w.dropOwn(blockId, chunk) }
}

func (w *inputWatch) dropOwn(blockId string, chunk []byte) {
	w.lock.Lock()
	defer w.lock.Unlock()
	list := w.own[blockId]
	for i, c := range list {
		if bytes.Equal(c, chunk) {
			w.own[blockId] = append(list[:i:i], list[i+1:]...)
			break
		}
	}
	if len(w.own[blockId]) == 0 {
		delete(w.own, blockId)
	}
}

// takeOwnLocked tells whether data is the next chunk MoltenTerm said it would type, and consumes it.
func (w *inputWatch) takeOwnLocked(blockId string, data []byte) bool {
	list := w.own[blockId]
	for i, c := range list {
		if !bytes.Equal(c, data) {
			continue
		}
		w.own[blockId] = append(list[:i:i], list[i+1:]...)
		if len(w.own[blockId]) == 0 {
			delete(w.own, blockId)
		}
		return true
	}
	return false
}

// watchOwn tells onForeign each time a human's text comes into the terminal's prompt (true), and each time the prompt
// is seen emptied (false). A human's text the watch already saw is told at once, so text typed before the owner
// registered is not lost.
func (w *inputWatch) watchOwn(blockId string, onForeign func(foreign bool)) {
	if seed := w.registerOwn(blockId, onForeign); seed {
		onForeign(true)
	}
}

func (w *inputWatch) registerOwn(blockId string, onForeign func(foreign bool)) bool {
	w.lock.Lock()
	defer w.lock.Unlock()
	if onForeign == nil {
		delete(w.ownWatch, blockId)
		return false
	}
	if _, already := w.ownWatch[blockId]; already {
		w.ownWatch[blockId] = onForeign
		return false
	}
	w.ownWatch[blockId] = onForeign
	p := w.panes[blockId]
	return p != nil && p.draft && p.foreign
}

// writesText: the input puts or removes text in the line (printable characters, Backspace, Ctrl+W, Ctrl+K...), not
// only moves or answers the terminal (escape sequences).
func writesText(data []byte) bool {
	for i := 0; i < len(data); i++ {
		c := data[i]
		if c == 0x1b {
			if end := skipString(data, i); end > i {
				i = end
				continue
			}
			if i+1 < len(data) && (data[i+1] == '[' || data[i+1] == 'O') {
				j := i + 2
				for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
					j++
				}
				i = j
			} else {
				i++
			}
			continue
		}
		if c == '\r' || c == '\n' || c == 0x15 || c == 0x03 {
			continue
		}
		return true
	}
	return false
}

func (w *inputWatch) paneLocked(blockId string, run molten.AgentRunInfo) *paneInput {
	p := w.panes[blockId]
	if p != nil && p.run == run.Started {
		if p.pid == 0 && run.Pid != 0 {
			// The process tree found the agent after the watch made this record (300 ms to 1 s later, #3097): the proof
			// below is read with it now.
			p.pid, p.pidStart = run.Pid, run.PidStartMs
			if w.followedSince(blockId, run, true) {
				p.known = true
			}
		}
		return p
	}
	if p != nil && run.Pid != 0 && p.pid == run.Pid && p.pidStart == run.PidStartMs {
		// A new run record of the same process (a new session in it): its prompt, its menus and its queue are the ones the
		// watch followed.
		next := *p
		next.run = run.Started
		w.panes[blockId] = &next
		return &next
	}
	next := &paneInput{run: run.Started, pid: run.Pid, pidStart: run.PidStartMs}
	next.known = w.followedSince(blockId, run, p != nil)
	w.panes[blockId] = next
	return next
}

// followedSince: the agent's process started while the watch saw every key of this terminal, so its prompt started empty and
// every key it got since is followed (point 11 of the review of #3102, the proof #3094 uses for the shell mode). other: the
// watch holds facts it could not tie to this process (a record with no pid then), which count only when no key came since it
// started.
func (w *inputWatch) followedSince(blockId string, run molten.AgentRunInfo, other bool) bool {
	return run.PidStartMs > 0 && run.PidStartMs > w.since && run.PidStartMs > w.blind[blockId] &&
		(!other || w.touched[blockId] < run.PidStartMs)
}

// forget drops what the watch knew of a terminal where no agent runs; the key it took there is one it could not follow,
// should an agent process have started already.
func (w *inputWatch) forget(blockId string) {
	w.lock.Lock()
	defer w.lock.Unlock()
	delete(w.panes, blockId)
	delete(w.tails, blockId)
	w.blind[blockId] = w.now().UnixMilli()
}

func (w *inputWatch) input(blockId string, data []byte) {
	// The terminal's own answers are no key at all: they neither make a key the watch could not follow (blind) nor change a
	// prompt (#3097).
	if len(data) == 0 || terminalChatter.Match(data) {
		return
	}
	// Before the run is looked at: what is typed before the agent's record exists still came after its process started.
	w.noteTouched(blockId, data)
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		w.forget(blockId)
		return
	}
	tell, foreign := w.inputLocked(blockId, run, data)
	if tell != nil {
		tell(foreign)
	}
}

// inputLocked applies the input; it returns the owner to tell when a human's text came into or left the prompt.
func (w *inputWatch) inputLocked(blockId string, run molten.AgentRunInfo, data []byte) (func(bool), bool) {
	w.lock.Lock()
	defer w.lock.Unlock()
	own := w.takeOwnLocked(blockId, data)
	p := w.paneLocked(blockId, run)
	// A string of the terminal's cut between two chunks is no text either: its end is taken off this chunk, and a chunk that
	// ends inside one leaves it for the next.
	data = p.stringTail(data)
	if content, esc, open := openString(data); open {
		p.strOpen, p.strEsc, p.str, p.strLater = true, esc, content, false
	}
	if len(data) == 0 {
		return nil, false
	}
	draft, inPaste := ScanDraft(data, p.draft, p.inPaste)
	p.inPaste = inPaste
	// Keys typed while the agent waits answer its own question ("1", "y" pick a choice without Enter): they leave the
	// prompt as it was, so a handoff to an empty prompt is still sent with Enter (#790).
	if run.State == molten.AgentStateWaiting {
		return nil, false
	}
	p.draft = draft
	was := p.foreign
	// Whose the line Enter submits is: the draft's, and what this very chunk wrote.
	lineForeign := was || (!own && writesText(data))
	submitted, closes, doubleEsc := p.line.feed(data, w.now())
	menuWasOpen := p.menu.isOpen
	if closes {
		p.menu.close(run.HookedAt)
	}
	// Two Escape keys with a menu open leave it level by level: only at the prompt do they open the list of earlier messages.
	if doubleEsc && !menuWasOpen {
		p.menu.begin(menuDeep, run.HookedAt)
	}
	for _, line := range submitted {
		if kind := menuOpening(run.Agent, line); kind != "" {
			p.menu.begin(kind, run.HookedAt)
		}
	}
	// A line submitted while the agent works is queued by it, and stopping it may put the queue back in the prompt, so that
	// what the watch followed of the prompt no longer holds (S4 of the review of #3088).
	stopping := false
	switch {
	case run.State != molten.AgentStateWorking:
		p.queued, p.queuedForeign = 0, false
		p.turnEnded(run)
		if isStopKey(data) && p.turnLine {
			// Stopped before the agent's hook said it works (D of the third round): the line may have started a turn all the
			// same, and the agent may put it back; the transcript decides (restoredText).
			p.restored, p.restoredForeign = true, p.turnForeign
			p.turnLine = false
			stopping = true
		}
		if len(submitted) > 0 && bytes.ContainsAny(data, "\r\n") {
			// A command known to open a menu starts no turn: the key that closes the menu puts nothing back (point 10 of the
			// review of #3102), and neither does one that answers at once (/clear, /context: point 1 of the third independent
			// review). A command MoltenTerm does not know may be a prompt of the developer's own: the hook tells.
			last := submitted[len(submitted)-1]
			kind := menuOpening(run.Agent, last)
			turn := kind != menuSingle && kind != menuDeep && !startsNoTurn(run.Agent, last)
			p.turnLine, p.turnForeign, p.turnHooked = turn, lineForeign, hookMark(run)
		}
	case len(submitted) > 0 && bytes.ContainsAny(data, "\r\n"):
		p.queued += len(submitted)
		p.queuedForeign = p.queuedForeign || !own
	case isStopKey(data) && p.queued > 0:
		// The queue comes back in the prompt, after the turn's own message when the agent had not answered it yet: whose the
		// prompt is counts that message too (point 2 of the review of #3102), so a person's is never cleared.
		draft = true
		p.draft, p.known, p.foreign = true, false, p.queuedForeign || (p.turnLine && p.turnForeign)
		if p.turnLine {
			p.restored, p.restoredForeign = true, p.turnForeign
			stopping = true
		}
		p.queued, p.queuedForeign = 0, false
		p.turnLine = false
	case isStopKey(data) && p.turnLine:
		// The draft and what the watch knows of it stay: the prompt is as it was unless the agent put the stopped message back,
		// which only its transcript tells (conversation.go, restoredText), whether its hook said the turn started or not yet (D
		// of the third round). The Ctrl+C that stops proves no empty prompt then.
		p.restored, p.restoredForeign = true, p.turnForeign
		p.turnLine = false
		stopping = true
	case isStopKey(data):
		p.turnLine = false
	}
	emptied := false
	switch {
	case !draft:
		p.foreign = false
		// Only a key that empties the line proves the prompt empty: a Backspace on a prompt not followed proves nothing.
		if bytes.ContainsAny(data, "\r\n\x15\x03") {
			p.known = true
			emptied = true
			if !stopping {
				p.restored, p.restoredForeign = false, false
			}
		}
	case !own && writesText(data):
		p.foreign = true
	}
	tell := w.ownWatch[blockId]
	switch {
	case p.foreign && !was:
		return tell, true
	case emptied:
		// The owner forgets a human's text only when the prompt was seen emptied, never because the watch knows nothing.
		return tell, false
	}
	return nil, false
}

// turnEnded: the agent's hook said, after the line was submitted, that the turn of that line ended, and a stop after this is
// on a turn of its own: its Stop hook (EndedAt, which stays the hook's fact when a window's look turns its done into idle, A of
// the third round), or a state of the hook's own that is not working. The transcript still decides when this is not seen
// (restoredText).
func (p *paneInput) turnEnded(run molten.AgentRunInfo) {
	if !p.turnLine || run.State == molten.AgentStateWorking {
		return
	}
	if run.EndedAt > p.turnHooked || (run.StateByHook && run.HookedAt > p.turnHooked) {
		p.turnLine = false
	}
}

// hookMark is what a sign seen now is later compared with: the run's last hook, or the end of its turn when that came later.
// A cancellation read in the transcript ends the turn with no hook (EndedAt, #3101), so a mark of HookedAt alone would take
// that earlier end for a sign that came after (points 1 and 2 of the fourth review of #3102).
func hookMark(run molten.AgentRunInfo) int64 {
	return max(run.HookedAt, run.EndedAt)
}

// isStopKey: the keys that stop an agent's turn, typed alone (an arrow key also starts with Escape).
func isStopKey(data []byte) bool {
	return len(data) == 1 && (data[0] == 0x1b || data[0] == 0x03)
}

// begin: a command that opens a menu was submitted; hookedAt: the run's HookedAt then.
func (m *menuTrack) begin(kind string, hookedAt int64) {
	m.isOpen, m.kind, m.closed, m.openedHooked, m.closedHooked = true, kind, false, hookedAt, 0
}

// close: a key that closes a menu, or one level of it, was seen. A menu of one level is closed by it; any other waits for the
// prompt to be seen back.
func (m *menuTrack) close(hookedAt int64) {
	if !m.isOpen {
		return
	}
	if m.kind == menuSingle {
		m.isOpen = false
		return
	}
	m.closed, m.closedHooked = true, hookedAt
}

// hooked: the run's hook reported (HookedAt). After the key that closed a menu, it says the agent is back at its prompt; a
// command MoltenTerm does not know needs no such key, since a prompt of the developer's own is answered by the hook at once.
//
// A menu's footer seen on the screen is ended by a sign, after it, that the dialog closed (#3097): the agent's own hook ended
// the turn (EndedAt), or confirmed an answer a person typed in a dialog (Answered), while the agent does not wait. The footer
// of its prompt may never come whole again, Claude Code redrawing only the cells that changed, so the hook is the sign; a hook
// that only says the agent works is none, since a parallel call reports while a dialog is still open. Both are facts of the
// hook by themselves: the state they left may since be another's (a window's look turns done into idle, the states' own), so
// the state is not asked to be the hook's (A of the third round). Answered says that a dialog closed, not which: one drawn
// right after it (an MCP request after a permission) is not told apart. It ends only what the screen showed: a menu a
// submitted command opened stays open under its own rule.
func (m *menuTrack) hooked(run molten.AgentRunInfo) {
	closedAfter := run.EndedAt > m.textHooked || run.Answered > m.textAnswered
	if m.text && closedAfter && run.State != molten.AgentStateWaiting {
		m.text = false
	}
	if !m.isOpen {
		return
	}
	if (m.closed && run.HookedAt > m.closedHooked) || (m.kind == menuUnknown && run.HookedAt > m.openedHooked) {
		m.isOpen = false
	}
}

func (w *inputWatch) output(blockId string, data []byte) {
	w.notePlaceholders(blockId, data)
	mode, modeAt, menuAt, strongAt := scanClaudeScreen(data)
	if modeAt < 0 && menuAt < 0 {
		return
	}
	run, ok := w.runOf(blockId)
	if !ok || !run.Running || run.Agent != molten.AgentIdClaude {
		return
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	if modeAt >= 0 {
		p.mode = mode
		if !slices.Contains(p.modes, mode) {
			p.modes = append(p.modes, mode)
		}
	}
	// A weak mark (strongAt) tells the mode and nothing of a menu: a menu's footer after it is still the screen's end.
	switch {
	case menuAt > strongAt:
		p.menu.text, p.menu.textHooked, p.menu.textAnswered = true, hookMark(run), run.Answered
		p.menu.textAt = w.now().UnixMilli()
	case strongAt >= 0:
		// The agent drew its prompt's footer after anything of a menu: the prompt is back, once the key that closed the menu
		// was seen.
		p.menu.text = false
		if p.menu.isOpen && p.menu.closed {
			p.menu.isOpen = false
		}
	}
}

// freshRun tells whether the watch can take the prompt of this run as empty without ever having seen it emptied (the first
// message of a fresh run): the run began while the watch listened to the terminals, its start is the run's own, and nothing
// was typed in the terminal since. The other conditions are the agent's own (conversation.go).
func (w *inputWatch) freshRun(blockId string, run molten.AgentRunInfo) bool {
	return run.StartKnown && run.Started > 0 && run.Started >= w.since && w.touched[blockId] < run.Started
}

func (w *inputWatch) state(blockId string) AgentInputState {
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		return AgentInputState{Draft: true}
	}
	precise := w.precise(blockId)
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	p.menu.hooked(run)
	if run.State != molten.AgentStateWorking {
		p.queued, p.queuedForeign = 0, false
		p.turnEnded(run)
	}
	return AgentInputState{
		Fresh:           w.freshRun(blockId, run),
		Mode:            p.mode,
		Modes:           append([]string(nil), p.modes...),
		Draft:           p.draft || !precise || p.strOpen,
		Foreign:         (p.draft && p.foreign) || (p.strOpen && p.strLater),
		Own:             p.draft && !p.foreign && !(p.strOpen && p.strLater),
		Known:           p.known && !p.strOpen,
		Precise:         precise,
		Menu:            p.menu.isOpen || p.menu.text,
		MenuShown:       p.menu.text && !p.menu.isOpen,
		MenuShownAt:     p.menu.textAt,
		Restored:        p.restored,
		RestoredForeign: p.restored && p.restoredForeign,
	}
}
