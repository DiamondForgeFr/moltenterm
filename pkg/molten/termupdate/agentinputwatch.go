// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"bytes"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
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

// clipboardReply starts the terminal's answer to a program that reads the clipboard (OSC 52).
const clipboardReply = "\x1b]52;"

// bringsClipboard: the chunk, with what earlier ones left of a string, holds a clipboard reply or a part of one.
func (p *paneInput) bringsClipboard(data []byte) bool {
	if p.strOpen {
		data = append(append([]byte("\x1b]"), p.str...), data...)
	}
	return bytes.Contains(data, []byte(clipboardReply))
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

// ScanDraft follows the input line through what is typed: printable text (a paste included) makes a draft; Enter (a
// carriage return) sends it, Ctrl+U and Ctrl+C clear it. A line feed (Shift+Enter), a newline inside a bracketed paste,
// or Alt+Enter, is part of the draft. Up, Down and the control keys the watch does not follow may put a line of the
// agent's history in the prompt (#3094): the watch cannot tell, so they count as a draft. A string the terminal sends
// back is no text (isStringStart, #3097).
func ScanDraft(data []byte, draft bool, inPaste bool) (bool, bool) {
	s := scanPrompt(data, promptScan{draft: draft, inPaste: inPaste}, scanContext{})
	return s.draft, s.inPaste
}

// The shell mode of an agent's prompt (#3094): Claude Code and Codex open it when "!" is the first character of the
// line, typed or at the start of a bracketed paste, and then run what is submitted as a shell command. Ctrl+C and
// Ctrl+U empty Claude Code's line but stay in that mode, so an emptied prompt is not a prompt that takes a message.
// What leaves it, as measured on Claude Code 2.1.358 and read in Codex's composer (rust-v0.180.0,
// codex-rs/tui/src/bottom_pane/chat_composer.rs):
//   - Enter that submits a line (both);
//   - Backspace on the emptied line (both; on an empty prompt in the normal mode it changes nothing), the watch
//     following Backspaces typed over the line's characters when it saw every one of them typed;
//   - Ctrl+C at the prompt (Codex only: it resets the composer with its mode; Claude Code keeps the mode).
// Ctrl+U empties one line: a draft of several lines (Shift+Enter, a paste) keeps the others, so it stays a draft.

// scanContext is what the scan needs to know of the agent and of the prompt besides the keys.
type scanContext struct {
	agent string
	// atPrompt: the agent is not working, so Ctrl+C acts on its line rather than interrupting a turn.
	atPrompt bool
	// known: the watch saw this prompt emptied, so a line it believes empty is empty.
	known bool
}

// promptScan is what the watch follows of an input line as keys come in.
type promptScan struct {
	draft   bool
	inPaste bool
	// first: the paste in progress started on a line believed empty, so its first character is the line's first.
	first bool
	// shell: a "!" typed first opened the shell mode, and no key seen since left it; shellKnown: the watch followed the
	// mode since a key that sets it for sure, so a shell mode it did not see open is ruled out.
	shell      bool
	shellKnown bool
	// recalled: the keys may have put a line of the agent's history in the prompt (Up, Down).
	recalled bool
	// counted: every key since the line was seen emptied was followed, the cursor stayed at the end and chars is the
	// number of characters after the shell mode's "!", so Backspaces can be followed back to an empty line.
	counted bool
	chars   int
	// lines: the draft holds a new line, so Ctrl+U, which empties one line, does not empty the prompt.
	lines bool
	// holds: text went in and no key seen since could have taken it all out: the proof Codex's Ctrl+C needs (#3152).
	// draft is weaker: it also stands for what the watch cannot tell.
	holds bool
	// escaped: the last chunk ended with a lone Escape, which may be the start of a sequence cut there.
	escaped bool
}

// hasShellMode: the agents whose shell mode the watch follows; another agent's keys never change the two flags.
func hasShellMode(agent string) bool {
	return agent == molten.AgentIdClaude || agent == molten.AgentIdCodex || agent == molten.AgentIdKimi
}

func scanPrompt(data []byte, s promptScan, ctx scanContext) promptScan {
	shellAgent := hasShellMode(ctx.agent)
	s.recalled = false
	emptied := func() {
		s.draft, s.lines, s.counted, s.chars, s.holds = false, false, true, 0, false
	}
	codex := ctx.agent == molten.AgentIdCodex
	// moved: the cursor of a draft may be anywhere: no key after it proves the line empty, Ctrl+U included, which leaves
	// what follows the cursor.
	moved := func() {
		s.counted, s.lines = false, s.lines || s.draft
	}
	if codex && s.escaped && bytes.HasPrefix(data, []byte("[")) {
		// The rest of a sequence cut after its Escape, a click maybe: what follows reads as text.
		moved()
	}
	s.escaped = bytes.HasSuffix(data, []byte("\x1b"))
	// unseen: a key put something in the line, or nothing, and the watch cannot tell. On Codex it may be several lines:
	// Ctrl+U then proves nothing, since text typed after it would go with what is left (#3152).
	unseen := func() {
		s.draft, s.recalled, s.shellKnown, s.counted, s.holds = true, true, false, false, false
		s.lines = s.lines || ctx.agent == molten.AgentIdCodex
	}
	printable := func(c byte) {
		opens := c == '!' && ((!s.inPaste && !s.draft) || (s.inPaste && s.first))
		s.first = false
		if opens && shellAgent {
			// The "!" turns into the mode's mark: it is not a character of the line.
			s.shell, s.shellKnown = true, true
		} else if c < 0x80 || c >= 0xc0 {
			s.chars++
		}
		if c == '\n' || c == '\r' {
			s.lines = true
		}
		if s.inPaste {
			s.counted = false
		}
		s.draft, s.holds = true, true
	}
	for i := 0; i < len(data); i++ {
		c := data[i]
		switch {
		case c == 0x1b:
			if i+1 >= len(data) {
				continue
			}
			next := data[i+1]
			if next == '\r' || next == '\n' {
				s.draft, s.lines, s.counted = true, true, false
				i++
				continue
			}
			if end := skipString(data, i); end > i && !s.inPaste {
				i = end
				continue
			}
			if next != '[' && next != 'O' {
				// Alt with a key: a word move or deletion the watch does not follow.
				s.counted, s.holds = false, false
				i++
				continue
			}
			j := i + 2
			for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
				j++
			}
			if j >= len(data) && codex {
				moved()
			}
			if j < len(data) {
				params := string(data[i+2 : j])
				switch {
				case codex && next == '[' && (data[j] == 'M' || data[j] == 'm'):
					s.counted = false
					button := mouseButton(params)
					if button != mouseNone {
						moved()
					}
					if button == mousePastes && codexPastesOnClick {
						unseen()
					}
				case next == '[' && data[j] == '~' && params == "200":
					s.inPaste = true
					s.first = !s.draft
					s.counted = false
				case next == '[' && data[j] == '~' && params == "201":
					s.inPaste = false
				case !s.inPaste && params == "" && (data[j] == 'A' || data[j] == 'B'):
					// A recalled "!…" line may also bring its shell mode back.
					unseen()
				case data[j] == 'Z' || data[j] == 'A' || data[j] == 'B':
					// Shift+Tab and the modified arrows (effort keys) leave the line as it is.
				case data[j] == 'C' || data[j] == 'D' || data[j] == 'H' || data[j] == 'F':
					// Left, Right, Home and End move the cursor in the text.
					s.counted = false
				default:
					s.counted, s.holds = false, false
				}
			}
			i = j
		case c == '\r':
			if s.inPaste {
				printable(c)
				continue
			}
			if s.draft && shellAgent {
				s.shell, s.shellKnown = false, true
			}
			emptied()
		case c == '\n' || s.inPaste && c < 0x20:
			// Only a carriage return submits: a line feed is a new line in the draft (Shift+Enter, #3094), and a
			// control character inside a paste is text.
			printable(c)
		case c == 0x15:
			if s.lines {
				// One line of several is gone: the others stay, and where the cursor is is not known.
				s.counted, s.holds = false, false
				continue
			}
			emptied()
		case c == 0x03:
			if ctx.agent == molten.AgentIdCodex && ctx.atPrompt {
				s.shell, s.shellKnown = false, true
			}
			emptied()
		case c == 0x7f || c == 0x08:
			s = backspace(s, ctx, shellAgent)
		case c >= 0x20:
			printable(c)
		case quietControl(c):
			if c != 0x0c && c != 0x0f {
				s.counted = false
			}
			if c == 0x04 || c == 0x0b || c == 0x17 {
				s.holds = false
			}
		default:
			// A control key the watch does not follow (Ctrl+Y, Ctrl+P, Ctrl+N, Ctrl+R, Ctrl+G, Tab...) may put text, or
			// a line of the history and its mode, in the prompt.
			unseen()
		}
	}
	return s
}

// backspace follows a Backspace: it deletes the character before the cursor, and on a line with no character left
// it takes Claude Code's and Codex's prompt out of the shell mode.
func backspace(s promptScan, ctx scanContext, shellAgent bool) promptScan {
	if s.inPaste {
		return s
	}
	switch {
	case s.counted && s.chars > 0:
		s.chars--
		if s.chars == 0 {
			// Back to the line as it was right after the "!", or to an empty one.
			s.draft, s.lines, s.holds = s.shell, false, s.shell
		}
	case s.counted && shellAgent && (s.shell || ctx.agent == molten.AgentIdCodex):
		// Codex's Ctrl+C may not go on an empty line, so this Backspace is what settles a mode the watch did not follow.
		s.shell, s.shellKnown, s.draft, s.holds = false, true, false, false
	case !s.counted && !s.draft && ctx.known && shellAgent:
		s.shell, s.shellKnown, s.holds = false, true, false
	case !s.counted:
		s.holds = false
	}
	return s
}

// quietControl: the control keys that put nothing in the line: cursor moves (Ctrl+A, B, E, F), the redraw (Ctrl+L),
// Claude Code's transcript (Ctrl+O), and the deletions of text already there (Ctrl+D, K, W), which never make a draft
// of an empty line.
func quietControl(c byte) bool {
	switch c {
	case 0x01, 0x02, 0x04, 0x05, 0x06, 0x0b, 0x0c, 0x0f, 0x17:
		return true
	}
	return false
}

// Whose text the draft is (#2257): what MoltenTerm types into its own session tells the watch the exact bytes first
// (expectOwn); any other input that writes text is someone else's: a human at the terminal, or a hand-off. A prompt is
// known only once the watch has seen it emptied (Enter, Ctrl+U, Ctrl+C): when the agent's run record started says
// nothing, since a hook can make that record after a restart, and what an earlier wavesrv saw is lost.

type paneInput struct {
	// run: the agent run these facts belong to (its start), so a new agent starts with nothing known.
	run        int64
	draft      bool
	inPaste    bool
	pasteFirst bool
	// shell, shellKnown: the prompt's shell mode as the keys and Claude Code's footer show it (#3094). The prompt
	// belongs to the agent's process: pid and pidStart carry it, its mode included, over a new run record of the same
	// process.
	shell      bool
	shellKnown bool
	pid        int32
	pidStart   int64
	// counted, chars, lines: see promptScan.
	counted bool
	chars   int
	lines   bool
	// holds: see promptScan.
	holds bool
	// escaped: see promptScan.
	escaped bool
	// sentInTurn: an Enter was typed while the agent worked (Codex, #3152).
	sentInTurn bool
	mode       string
	modes      []string
	// foreign: some of the draft was typed by someone other than MoltenTerm.
	foreign bool
	// known: the watch saw this prompt emptied; sentAt: when Enter or Ctrl+C last did (Unix ms).
	known  bool
	sentAt int64
	// emptied: a key emptied the prompt, and nobody was told yet (onEmptied). byHand: it was a person's. byEnter: it was Enter.
	emptied bool
	byHand  bool
	byEnter bool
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
	// imageDoubt: the highest number drawn since the prompt was last seen emptied that no paste waited for, 0 for none: it may
	// be content of the prompt. imagesHeld: the highest number the session's transcript was last seen to hold, which no doubt
	// comes from at or below (#3194).
	// sessionAt: the start of the session (AgentRunInfo.SessionStartAt) that imagesHeld and drawn are about. /clear starts
	// another one in the same run, which numbers its images its own way.
	imageDoubt int
	imagesHeld int
	sessionAt  int64
	// Other numbers the process may count on from (#3194). counter: the highest "[Pasted text #N]" drawn, which takes a number
	// of the images', or the highest image the prompt was read to hold (#3197). stray: the last image number drawn after a paste of MoltenTerm's that was too far above to answer it; kept
	// apart, since an agent may print any "[Pasted text #N]". carried: the highest number before the session that runs now.
	counter int
	stray   int
	carried int
	// strOpen: the last chunk started a string of the terminal's and did not end it (stringTail); str its content so far, and
	// strEsc: that chunk ended on the ESC of its ST. Until it ends, the prompt is not known.
	strOpen bool
	strEsc  bool
	str     []byte
	// strLater: the open string holds bytes that came in a later chunk than its start. A terminal's answer cut in two ends
	// within milliseconds; keys typed after Alt+], Alt+P, Alt+_, Alt+X or Alt+^ are a person's text until they end it (point 2
	// of the third independent review of #3102).
	strLater bool
	// strAt: when the last byte of the open string came (Unix ms).
	strAt int64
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
	// rewinds: the menu is the list of earlier messages, and the one Enter chooses goes back in the prompt. chose: an Enter
	// chose one, so what is typed and submitted until the prompt is seen back answers the list (#3194).
	rewinds bool
	chose   bool
	// supposedAt: when two fast Escapes may have opened that list (Unix milliseconds), 0 for a menu a command opened (#3253).
	supposedAt   int64
	text         bool
	textHooked   int64
	textAnswered int
	textAt       int64
	// openMove, keyMove, textMove: where the line that opened the menu, the last key of a person's and the last footer of a menu
	// stand among the terminal's events (promptseen.go).
	openMove int64
	keyMove  int64
	textMove int64
	// keyAt: when that key came (Unix milliseconds). drawnMove: where the last output stands. endMove: where the last key that wrote a text or left a menu stands. inPrompt: the last key wrote a text that may be in the
	// agent's prompt, and not the one letter that chose in the menu.
	keyAt     int64
	drawnMove int64
	endMove   int64
	inPrompt  bool
	// unread: a sign of the agent's own ended the menu, and nobody read since what the keys typed in it left in the prompt.
	unread bool
	// word: what a window's last word came to (promptseen.go).
	word string
}

// maxTrackedLine bounds what is kept of the line being typed: a command's name and a few arguments.
const maxTrackedLine = 64

// doubleEscWindow: two Escape keys typed this close are Claude Code's double Escape, which opens its list of earlier messages.
const doubleEscWindow = 1500 * time.Millisecond

// lineTracker follows the first characters of the input line, to tell the submitted line that opens a menu from any other.
// lastEsc: when the last lone Escape came, with nothing typed since. answered: an Escape answered the agent's request, since the
// last Enter.
type lineTracker struct {
	text     []byte
	inPaste  bool
	lastEsc  time.Time
	answered bool
}

// answers: the lone Escape just read answered a request that was open, so it is not the first of a double Escape (#3253). One
// Escape does: the request is known to be over only later, and the next ones are the prompt's.
func (t *lineTracker) answers() bool {
	if t.answered {
		return false
	}
	t.answered, t.lastEsc = true, time.Time{}
	return true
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

// writesMessage tells a submitted line that is a message from the keys that move in a list of the agent's, which are digits, j
// and k: Enter after those chose an entry of the list.
func writesMessage(line string) bool {
	return strings.Trim(line, "0123456789jk ") != ""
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
			// Only a carriage return submits, as ScanDraft reads it: a line feed is Shift+Enter, a new line of the draft.
			if t.inPaste || c == '\n' {
				t.add(' ')
				continue
			}
			if len(t.text) > 0 {
				submitted = append(submitted, string(t.text))
			}
			t.text = t.text[:0]
			closes, t.answered = true, false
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

// maxLaunchLine: what is kept of the line being typed, enough to recognise the command that starts an agent.
const maxLaunchLine = 256

type inputWatch struct {
	lock    sync.Mutex
	panes   map[string]*paneInput
	runOf   func(blockId string) (molten.AgentRunInfo, bool)
	precise func(blockId string) bool
	// own: per terminal, the chunks MoltenTerm is about to type, in order.
	own map[string][][]byte
	// ownWatch: the terminals whose owner is told when a human's text comes into, or leaves, their prompt.
	ownWatch map[string]func(foreign bool)
	// since: when the watch started (Unix ms); blind: per terminal, the last key it took while no agent run was known
	// there, which it could not follow. An agent process that started after both had every key it got followed, so it
	// is known to be in the normal mode until a key says otherwise (#3094). A run that began before since has input the
	// watch never saw.
	since int64
	blind map[string]int64
	// human: the terminals that took input other than MoltenTerm's own since the watch started, whatever the agent's
	// state there: the proof that nothing of a human is in a terminal is that it is not in this set while the watch
	// covered the terminal's whole life (noHumanInput).
	human map[string]bool
	// heard: when each terminal last got input that is more than the terminal's own chatter, kept from one run to the
	// next, so that a run is known to have none since it began. Unlike touched, it is noted before the input is read, and a
	// mouse report counts.
	heard map[string]int64
	// typed: when a person last typed in each terminal; drawn: when each last printed something, Unix ms (promptkeys.go).
	typed map[string]heardKeys
	drawn map[string]int64
	// moves: how many times each terminal printed something or took a key (promptseen.go).
	moves map[string]int64
	// touched: when each terminal last took a key or a paste, whatever ran there (Unix ms), the terminal's own answers
	// left out: Codex asks for them as it starts (followsCodexLocked).
	touched map[string]int64
	// launched: the terminals where the last such input is the Enter of a command line that starts Codex, so nothing was
	// typed ahead of it, which it would read once it runs. line: the start of the line typed there since the last Enter.
	launched map[string]bool
	line     map[string][]byte
	now      func() time.Time
	// holders: per terminal, the count of the placeholders an image paste waits for (placeholders.go).
	holders map[string]*placeholderHolder
	// tails: per terminal, the end of what the agent drew that may be the start of a placeholder the next chunk finishes.
	tails map[string][]byte
	// onEmptied is told when a key emptied an agent's prompt. A person's (byHand) takes the draft that the windows show with it,
	// and MoltenTerm's own does not (draftdesk.go, #3197). Set before the watch hears anything; nil: nobody is told.
	onEmptied func(blockId string, byHand bool, byEnter bool)
	// onSeenEmpty is told when a window read an agent's prompt on the screen and it holds nothing (promptseen.go).
	onSeenEmpty func(blockId string)
	// requestOpen tells whether a request of the agent may be on its screen (Env.RequestInFlight). The run's state does not: it
	// says that the agent works while a card of MoltenTerm holds the request. Set before the watch hears anything; nil: none is known.
	requestOpen func(blockId string) bool
}

func makeInputWatch(runOf func(string) (molten.AgentRunInfo, bool), precise func(string) bool) *inputWatch {
	w := &inputWatch{
		panes:    map[string]*paneInput{},
		runOf:    runOf,
		precise:  precise,
		own:      map[string][][]byte{},
		ownWatch: map[string]func(bool){},
		blind:    map[string]int64{},
		human:    map[string]bool{},
		touched:  map[string]int64{},
		launched: map[string]bool{},
		line:     map[string][]byte{},
		now:      time.Now,
		heard:    map[string]int64{},
		typed:    map[string]heardKeys{},
		drawn:    map[string]int64{},
		moves:    map[string]int64{},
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

// isTerminalChatter tells whether data is only that talk. A clipboard reply is not: a person's paste may bring it (#3152).
func isTerminalChatter(data []byte) bool {
	return len(data) == 0 || terminalChatter.Match(data) && !bytes.Contains(data, []byte(clipboardReply))
}

// noteHeard keeps when a terminal last got input that a person may have typed.
func (w *inputWatch) noteHeard(blockId string, data []byte) {
	if isTerminalChatter(data) {
		return
	}
	at := w.now().UnixMilli()
	w.lock.Lock()
	defer w.lock.Unlock()
	w.heard[blockId] = at
	w.moveLocked(blockId)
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
		k := w.typed[blockId]
		k.Seen = AgentListRead{}
		k.keys, k.upped = k.keys+1, string(data) == keyUp
		w.typed[blockId] = k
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
			if bytes.HasPrefix(data[i:], []byte(pasteStart)) && !bytes.HasPrefix(data[i+len(pasteStart):], []byte(pasteEnd)) {
				// Whatever a paste holds is text, what looks like a string of the terminal's included.
				return true
			}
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
		if c == '\r' || c == 0x15 || c == 0x03 {
			continue
		}
		return true
	}
	return false
}

// anotherSession forgets which numbers were an older message's: they were another transcript's, and the process may count from 1
// again, or go on. A compaction reports no start (agenthook.sessionStart): the numbers known before it stay. Old numbers that a
// resumed session draws again are a doubt that its transcript settles. A doubt already there stays, since the prompt does.
func (p *paneInput) anotherSession(run molten.AgentRunInfo) {
	p.carried = max(p.carried, p.imageMax, p.imagesHeld, p.counter)
	p.sessionAt, p.imagesHeld, p.drawn, p.own, p.counter, p.stray = run.SessionStartAt, 0, nil, 0, 0, 0
}

func (w *inputWatch) paneLocked(blockId string, run molten.AgentRunInfo) *paneInput {
	p := w.panes[blockId]
	codex := run.Agent == molten.AgentIdCodex
	if p != nil && p.run == run.Started {
		if p.pid == 0 && run.Pid != 0 {
			// The process tree found the agent after the watch made this record (300 ms to 1 s later, #3097): the proof
			// below is read with it now.
			p.pid, p.pidStart = run.Pid, run.PidStartMs
			if w.followedSince(blockId, run, true) {
				p.known, p.shellKnown = !w.typedAheadLocked(blockId), true
			} else if codex && p.sentAt <= run.PidStartMs {
				// An Enter typed ahead of the process emptied no composer: Codex reads that line once it runs.
				p.known, p.shellKnown, p.counted = false, false, false
			}
		}
		if p.sessionAt != run.SessionStartAt {
			p.anotherSession(run)
		}
		return p
	}
	if p != nil && run.Pid != 0 && p.pid == run.Pid && p.pidStart == run.PidStartMs {
		// A new run record of the same process (a new session in it): its prompt, its shell mode (#3094), its menus and its
		// queue are the ones the watch followed.
		next := *p
		next.run = run.Started
		next.anotherSession(run)
		w.panes[blockId] = &next
		return &next
	}
	next := &paneInput{run: run.Started, pid: run.Pid, pidStart: run.PidStartMs, sessionAt: run.SessionStartAt}
	// A process the watch saw start had every key followed: its prompt started empty and in the normal mode (#3094).
	followed := w.followedSince(blockId, run, p != nil)
	next.known, next.shellKnown = followed && !w.typedAheadLocked(blockId), followed
	if codex && !followed {
		// Its mode alone keeps the rule of #3094.
		next.shellKnown = run.PidStartMs > w.since && run.PidStartMs > w.blind[blockId]
	}
	w.panes[blockId] = next
	return next
}

// followsCodexLocked: the watch was running when this Codex process started, and the last thing typed before it was the
// command that started it: its composer started empty, which is what a command needs to go through (#3152). The state
// counts that only once a hook of the run reported (codexMayAskLocked).
func (w *inputWatch) followsCodexLocked(blockId string, run molten.AgentRunInfo) bool {
	return run.PidStartMs > w.since && run.PidStartMs > w.touched[blockId] && w.launched[blockId]
}

// codexMayAskLocked: this Codex started under the watch and nothing of its own reported since, so it may still show the
// questions it asks before its session ("update now?", "trust this folder?"), where Enter says yes. Its first hook runs in
// its first turn, after them (rust-v0.180.0, tui/src/lib.rs, core/src/session/turn.rs: read, not run).
func (w *inputWatch) codexMayAskLocked(run molten.AgentRunInfo) bool {
	started := run.PidStartMs
	if started == 0 {
		started = run.Started
	}
	return run.Agent == molten.AgentIdCodex && started > w.since && max(run.HookedAt, run.NotifiedAt) < started
}

// touch notes a key once it was read, so that the first key after a process started does not break the proof it is read
// with.
func (w *inputWatch) touch(blockId string, data []byte) {
	if onlyTerminalReplies(data) {
		return
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	w.touched[blockId] = w.now().UnixMilli()
	line := append(w.line[blockId], data...)
	sent, rest := []byte(nil), line
	if end := bytes.LastIndexByte(line, '\r'); end >= 0 {
		sent, rest = line[bytes.LastIndexByte(line[:end], '\r')+1:end], line[end+1:]
	}
	w.launched[blockId] = sent != nil && len(rest) == 0 && molten.MatchAgentCommand(string(sent)) == molten.AgentIdCodex
	w.line[blockId] = append([]byte(nil), rest[:min(len(rest), maxLaunchLine)]...)
}

// followedSince: the agent's process started while the watch saw every key of this terminal, so its prompt started empty and
// every key it got since is followed (point 11 of the review of #3102, the proof #3094 uses for the shell mode). other: the
// watch holds facts it could not tie to this process (a record with no pid then), which count only when no key came since it
// started. A Codex has its own proof, stricter, and no other (#3152): it asks questions as it starts, and a line typed ahead
// waits for it.
func (w *inputWatch) followedSince(blockId string, run molten.AgentRunInfo, other bool) bool {
	if run.Agent == molten.AgentIdCodex {
		return w.followsCodexLocked(blockId, run)
	}
	return run.PidStartMs > 0 && run.PidStartMs > w.since && run.PidStartMs > w.blind[blockId] &&
		(!other || w.heard[blockId] < run.PidStartMs)
}

// typedAheadLocked: something was typed after the last Enter of the terminal, so a process that starts now may read it into
// its prompt, which is then not known to be empty.
func (w *inputWatch) typedAheadLocked(blockId string) bool {
	return len(w.line[blockId]) > 0
}

// forget drops what the watch knew of a terminal where no agent runs; the key it took there is one it could not
// follow, should an agent process have started already.
func (w *inputWatch) forget(blockId string) {
	w.lock.Lock()
	defer w.lock.Unlock()
	delete(w.panes, blockId)
	delete(w.tails, blockId)
	w.blind[blockId] = w.now().UnixMilli()
}

func (w *inputWatch) input(blockId string, data []byte) {
	if string(data) == keyEditor && w.takeOwn(blockId, data) {
		// MoltenTerm's own editor key (prompteditor.go) leaves the prompt as it is, or as promptBecame says.
		return
	}
	defer w.touch(blockId, data)
	own := w.noteInput(blockId, data)
	// The terminal's own answers are no key at all: they neither make a key the watch could not follow (blind) nor change a
	// prompt (#3097). noteInput runs first all the same, as it does for every chunk (#3108).
	if isTerminalChatter(data) {
		return
	}
	// Before the run is looked at: what is typed before the agent's record exists still came after its process started.
	w.noteHeard(blockId, data)
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		w.forget(blockId)
		return
	}
	// Asked before the watch's lock is taken: the gate reads the run.
	request := string(data) == keyEscape && w.requestOpen != nil && w.requestOpen(blockId)
	tell, foreign := w.inputLocked(blockId, run, data, own, request)
	if tell != nil {
		tell(foreign)
	}
	if w.onEmptied == nil {
		return
	}
	if emptied, byHand, byEnter := w.takeEmptied(blockId); emptied {
		w.onEmptied(blockId, byHand, byEnter)
	}
}

func (w *inputWatch) takeEmptied(blockId string) (emptied bool, byHand bool, byEnter bool) {
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.panes[blockId]
	if p == nil || !p.emptied {
		return false, false, false
	}
	p.emptied = false
	return true, p.byHand, p.byEnter
}

// noteInput consumes the chunk when MoltenTerm said it would type it, and otherwise records that someone else wrote to
// the terminal, unless it only answers the terminal's own queries (focus, cursor position, colours, mouse): those carry
// no text and no command. It runs for every chunk, whether an agent runs in the terminal or not.
func (w *inputWatch) noteInput(blockId string, data []byte) bool {
	w.lock.Lock()
	defer w.lock.Unlock()
	if w.takeOwnLocked(blockId, data) {
		return true
	}
	if !onlyTerminalReplies(data) {
		w.human[blockId] = true
		w.noteTypedLocked(blockId, data)
	}
	return false
}

func (w *inputWatch) takeOwn(blockId string, data []byte) bool {
	w.lock.Lock()
	defer w.lock.Unlock()
	return w.takeOwnLocked(blockId, data)
}

// promptBecame: MoltenTerm put text in the prompt through the agent's editor, with a key pressed at since (#3197). The text is
// the developer's, so nothing of MoltenTerm's clears it. Keys heard since may have come before or after it: what the prompt
// holds is not known then, nor when since is 0.
func (w *inputWatch) promptBecame(blockId string, text string, since int64) {
	run, ok := w.runOf(blockId)
	if !ok || !run.Running {
		return
	}
	if tell, foreign := w.promptBecameLocked(blockId, run, text, since); tell != nil {
		tell(foreign)
	}
}

func (w *inputWatch) promptBecameLocked(blockId string, run molten.AgentRunInfo, text string, since int64) (func(bool), bool) {
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	was, typed, empty := p.foreign, w.heard[blockId] >= since, text == ""
	p.counted, p.chars, p.lines = empty && !typed, 0, strings.Contains(text, "\n")
	// The process gave the numbers of the images its prompt holds, though no message has them yet, and this watch may not have
	// seen them drawn: it counts on from there.
	for _, n := range placeholderNumbers(placeholderPattern, []byte(text)) {
		p.counter = max(p.counter, n)
		p.noteDrawn(n)
	}
	if typed {
		p.known, p.holds = false, false
		p.draft, p.foreign = p.draft || !empty, p.foreign || !empty
	} else {
		p.known, p.holds, p.draft, p.foreign = true, !empty, !empty, !empty
		// The prompt was read, or written whole: a window has nothing more to say of the keys a menu took (promptseen.go).
		p.menu.unread = false
		p.restored, p.restoredForeign, p.imageDoubt = false, false, 0
		p.line = lineTracker{}
		for i := 0; i < min(len(text), maxTrackedLine); i++ {
			p.line.add(text[i])
		}
	}
	switch {
	case p.foreign && !was:
		return w.ownWatch[blockId], true
	case empty && !typed:
		return w.ownWatch[blockId], false
	}
	return nil, false
}

// noHumanInput: the terminal opened at openedAt (Unix ms) took no input but MoltenTerm's own since it opened. It holds
// only when the watch was already running when the terminal opened, or when the last run said, as it stopped in order,
// that nothing a human wrote was in it (CarryNoHumanInput): a restart that was not in order loses what the watch saw, so
// the terminals of before it prove nothing.
func (w *inputWatch) noHumanInput(blockId string, openedAt int64) bool {
	w.lock.Lock()
	defer w.lock.Unlock()
	return openedAt > 0 && (openedAt >= w.since || carriedNoHumanInput(blockId)) && !w.human[blockId]
}

// humanTyped: the watch saw a key or a paste of a human in the terminal. Unlike the failure of noHumanInput, which a restart
// causes for every terminal opened before it, this is a fact: it is true only for an input the watch took (#3108).
func (w *inputWatch) humanTyped(blockId string) bool {
	w.lock.Lock()
	defer w.lock.Unlock()
	return w.human[blockId]
}

// onlyTerminalReplies tells whether data is made only of what a terminal sends back on its own: focus reports, cursor
// position and device reports, colour and capability replies, and mouse reports. Anything else is a key or a paste.
func onlyTerminalReplies(data []byte) bool {
	if len(data) == 0 {
		return true
	}
	for i := 0; i < len(data); i++ {
		if data[i] != 0x1b || i+1 >= len(data) {
			return false
		}
		switch data[i+1] {
		case ']', 'P':
			j := i + 2
			for j < len(data) && data[j] != 0x07 && !(data[j] == 0x1b && j+1 < len(data) && data[j+1] == '\\') {
				j++
			}
			if j >= len(data) {
				return false
			}
			if data[j] == 0x1b {
				j++
			}
			i = j
		case '[':
			j := i + 2
			for j < len(data) && (data[j] < 0x40 || data[j] > 0x7e) {
				j++
			}
			if j >= len(data) {
				return false
			}
			params := string(data[i+2 : j])
			final := data[j]
			switch {
			case params == "" && (final == 'I' || final == 'O'):
			case params == "" && final == 'M' && j+3 < len(data):
				j += 3
			case final == 'R' && isDigitsAndSemicolons(params):
			case final == 'n':
			case final == 'c' && (strings.HasPrefix(params, "?") || strings.HasPrefix(params, ">") || strings.HasPrefix(params, "=")):
			case final == 'y' && strings.HasSuffix(params, "$"):
			case (final == 'M' || final == 'm') && strings.HasPrefix(params, "<"):
			default:
				return false
			}
			i = j
		default:
			return false
		}
	}
	return true
}

// promptNeutral: the replies of a terminal that cannot move the cursor of a prompt nor change its text: focus, cursor
// position, status and device attributes, modes, colours, and the capabilities it reports (DCS).
var promptNeutral = regexp.MustCompile(`^(\x1b\[([IO]|\??[0-9]+(;[0-9]+)*R|\??[0-9;]*n|[?>=][0-9;]*c|\??[0-9;]*\$y)` +
	`|\x1b\](4|1[0-9]);[^\x07\x1b]*(\x07|\x1b\\)|\x1bP[^\x07\x1b]*\x1b\\)+$`)

// leavesPrompt tells whether data is made only of such replies. Unlike onlyTerminalReplies, a mouse report is not one: a
// click moves the cursor or pastes. Neither is a clipboard reply (OSC 52), a paste or a key report.
func leavesPrompt(data []byte) bool {
	return len(data) == 0 || promptNeutral.Match(data)
}

const (
	// mouseNone: the pointer moved with no button, or the wheel turned: Codex's composer never sees it.
	mouseNone = "none"
	// mouseMoves: a press, a drag or a release, which places the cursor or selects.
	mouseMoves = "moves"
	// mousePastes: a press of the right or the middle button.
	mousePastes = "pastes"
)

// codexPastesOnClick: Codex pastes the clipboard by itself on a right or a middle press, everywhere but on macOS
// (rust-v0.180.0, app/right_click_paste.rs, platform_default).
var codexPastesOnClick = runtime.GOOS != "darwin"

// mouseButton reads the parameters of a mouse report, "<button;x;y" in SGR, the encoding Codex asks for. The others (X10,
// urxvt) are read as a press.
func mouseButton(params string) string {
	sgr, isSgr := strings.CutPrefix(params, "<")
	button, _, _ := strings.Cut(sgr, ";")
	code, err := strconv.Atoi(button)
	switch {
	case !isSgr || err != nil:
		return mouseMoves
	case code&0x40 != 0 || code&0x23 == 0x23:
		return mouseNone
	case code&0x20 == 0 && (code&3 == 1 || code&3 == 2):
		return mousePastes
	}
	return mouseMoves
}

func isDigitsAndSemicolons(s string) bool {
	for _, c := range s {
		if (c < '0' || c > '9') && c != ';' && c != '?' {
			return false
		}
	}
	return s != ""
}

// inputLocked applies the input; it returns the owner to tell when a human's text came into or left the prompt. request: the
// input is a lone Escape, typed while a request of the agent may be on its screen.
func (w *inputWatch) inputLocked(blockId string, run molten.AgentRunInfo, data []byte, own bool, request bool) (func(bool), bool) {
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	codex := run.Agent == molten.AgentIdCodex
	// Codex pastes a clipboard reply in its composer: no text to the watch, but not nothing (#3152).
	clipboard := codex && p.bringsClipboard(data)
	// A string of the terminal's cut between two chunks is no text either: its end is taken off this chunk, and a chunk that
	// ends inside one leaves it for the next.
	data = p.stringTail(data)
	if content, esc, open := openString(data); open {
		p.strOpen, p.strEsc, p.str, p.strLater = true, esc, content, false
	}
	if p.strOpen {
		p.strAt = w.now().UnixMilli()
	}
	// Codex asks for the terminal's colours each time the focus comes back: read as text, the answer would refuse the
	// next command, and the focus leaving for the command panel would drop the proof of a draft (#3152).
	if !clipboard && (len(data) == 0 || codex && !p.inPaste && leavesPrompt(data)) {
		return nil, false
	}
	s := scanPrompt(data, promptScan{
		draft: p.draft, inPaste: p.inPaste, first: p.pasteFirst, shell: p.shell, shellKnown: p.shellKnown,
		counted: p.counted && p.known, chars: p.chars, lines: p.lines, holds: p.holds,
		escaped: p.escaped,
	}, scanContext{agent: run.Agent, atPrompt: run.State != molten.AgentStateWorking, known: p.known})
	switch {
	case clipboard:
		s.draft, s.recalled, s.lines, s.shellKnown, s.counted, s.holds = true, true, true, false, false, false
	case p.strOpen:
		// What starts like a string may be Alt+], and the text typed until Ctrl+G is then never counted: Backspaces after it
		// must not prove the prompt empty.
		s.counted, s.holds = false, false
	}
	p.inPaste, p.pasteFirst, p.escaped = s.inPaste, s.first, s.escaped
	// Keys typed while the agent waits answer its own question ("1", "y" pick a choice without Enter): they leave the
	// prompt as it was, so a handoff to an empty prompt is still sent with Enter (#790).
	if run.State == molten.AgentStateWaiting {
		return nil, false
	}
	if p.stopsQueueLocked(run, data, s) {
		s = promptScan{draft: true, recalled: true, lines: true}
		p.known = false
	}
	draft := s.draft
	p.draft, p.shell, p.shellKnown = draft, s.shell, s.shellKnown
	p.counted, p.chars, p.lines, p.holds = s.counted, s.chars, s.lines, s.holds
	was := p.foreign
	// Whose the line Enter submits is: the draft's, and what this very chunk wrote.
	lineForeign := was || (!own && writesText(data))
	submitted, closes, doubleEsc := p.line.feed(data, w.now())
	if request && p.line.answers() {
		doubleEsc = false
	}
	menuWasOpen := p.menu.isOpen
	rewound := menuWasOpen && p.menu.rewinds && bytes.ContainsRune(data, '\r') &&
		(p.menu.chose || !slices.ContainsFunc(submitted, writesMessage))
	p.menu.chose = p.menu.chose || rewound
	if !own && !onlyTerminalReplies(data) {
		// A key typed once the menu ended is for the prompt: what the prompt holds is then a person's, and no more the menu's.
		p.menu.hooked(run)
		p.menu.unread = p.menu.unread && (p.menu.isOpen || p.menu.text)
		p.menu.key(data, closes, w.moves[blockId], w.now().UnixMilli())
	}
	if closes {
		p.menu.close(run.HookedAt)
	}
	// Two Escape keys with a menu open leave it level by level: only at the prompt do they open the list of earlier messages.
	if doubleEsc && !menuWasOpen {
		p.menu.begin(menuDeep, run.HookedAt)
		p.menu.openMove = w.moves[blockId]
		p.menu.rewinds = true
		p.menu.supposedAt = w.now().UnixMilli()
	}
	for _, line := range submitted {
		if kind := menuOpening(run.Agent, line); kind != "" {
			p.menu.begin(kind, run.HookedAt)
			p.menu.openMove = w.moves[blockId]
			// A command that is not known may be /checkpoint, another name of /rewind, or a prefix Enter completed into it.
			p.menu.rewinds = kind == menuUnknown || strings.EqualFold(strings.TrimSpace(line), "/rewind")
		}
	}
	// A line submitted while the agent works is queued by it, and stopping it may put the queue back in the prompt, so that
	// what the watch followed of the prompt no longer holds (S4 of the review of #3088).
	stopping := false
	putsBack := stopPutsTurnBack(run.Agent)
	switch {
	case run.State != molten.AgentStateWorking:
		p.queued, p.queuedForeign = 0, false
		p.turnEnded(run)
		if isStopKey(data) && p.turnLine {
			// Stopped before the agent's hook said it works (D of the third round): the line may have started a turn all the
			// same, and the agent may put it back; the transcript decides (restoredText).
			p.turnLine = false
			if putsBack {
				p.restored, p.restoredForeign = true, p.turnForeign
				stopping = true
				if data[0] == 0x1b {
					// The message comes back with no key the watch followed (#3094). A Ctrl+C at the prompt may only have emptied
					// a line the watch followed: it keeps the mode, and clearLineKeys does not trust it while the message may be
					// there.
					p.shellKnown, p.counted = false, false
				}
			}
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
		if p.turnLine && putsBack {
			p.restored, p.restoredForeign = true, p.turnForeign
			stopping = true
		}
		p.queued, p.queuedForeign = 0, false
		// The text put back came with no key the watch followed, like a line of the history: its shell mode is not known
		// (#3094), and nothing proves that the prompt holds text (#3152).
		p.shellKnown, p.counted, p.holds = false, false, false
		p.turnLine = false
	case isStopKey(data) && p.turnLine && putsBack:
		// The draft and what the watch knows of it stay: the prompt is as it was unless the agent put the stopped message back,
		// which only its transcript tells (conversation.go, restoredText), whether its hook said the turn started or not yet (D
		// of the third round). The Ctrl+C that stops proves no empty prompt then.
		p.restored, p.restoredForeign = true, p.turnForeign
		p.turnLine = false
		stopping = true
		// A message the agent may put back comes with no key the watch followed either (#3094).
		p.shellKnown, p.counted, p.holds = false, false, false
	case isStopKey(data):
		p.turnLine = false
	}
	emptied := false
	switch {
	case !draft:
		p.foreign = false
		// Only a key that empties the line proves the prompt empty: a Backspace on a prompt not followed proves nothing.
		// Ctrl+U empties one line: it proves the prompt empty only where the watch followed every line of it.
		// A picture pasted there is no key the watch followed, and Ctrl+U leaves what follows the cursor (#3194).
		if bytes.ContainsAny(data, "\r\x03") || p.known && p.imageDoubt == 0 && bytes.ContainsRune(data, 0x15) {
			// The Enter that chose an earlier message puts it back in the prompt, with its images: it emptied nothing.
			p.known = !rewound
			p.imageDoubt = 0
			emptied, p.emptied, p.byHand, p.byEnter = true, true, !own, !bytes.ContainsAny(data, "\x03\x15")
			if !stopping {
				p.restored, p.restoredForeign = false, false
			}
		}
		if bytes.ContainsAny(data, "\r\x03") {
			p.sentAt = w.now().UnixMilli()
		}
	case !own && (s.recalled || writesText(data)):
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

// stopsQueueLocked: the key interrupts a turn of Codex during which a message was sent. Codex then puts that message
// back in its composer, or sends it by itself (rust-v0.180.0, chatwidget/input_restore.rs), and the watch cannot tell
// which (#3152).
func (p *paneInput) stopsQueueLocked(run molten.AgentRunInfo, data []byte, s promptScan) bool {
	if run.Agent != molten.AgentIdCodex || run.State != molten.AgentStateWorking {
		p.sentInTurn = false
		return false
	}
	if key := string(data); p.sentInTurn && (key == keyEscape || key == keyClearInput) {
		p.sentInTurn = false
		return true
	}
	if !s.draft && bytes.ContainsRune(data, '\r') {
		p.sentInTurn = true
	}
	return false
}

// stopPutsTurnBack tells whether an agent stopped before it answered may put the turn's own message back in its prompt.
// Claude Code does (#3097). Codex does not (rust-v0.180.0, tui/src/chatwidget/input_restore.rs, recover_interrupted_input):
// it puts back only what was queued or steered during the turn, so after a stop its composer is empty, where a Ctrl+C meant
// to clear a message would quit it. Kimi Code is not known, so its message is taken as put back until its transcript says
// otherwise (restoredText).
func stopPutsTurnBack(agent string) bool {
	return agent != molten.AgentIdCodex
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
	m.isOpen, m.kind, m.closed, m.openedHooked, m.closedHooked, m.rewinds = true, kind, false, hookedAt, 0, false
	m.chose, m.unread, m.supposedAt = false, false, 0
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
		m.isOpen, m.unread = false, true
	}
}

func (w *inputWatch) output(blockId string, data []byte) {
	w.noteDrawn(blockId, data)
	w.notePlaceholders(blockId, data)
	mode, modeAt, menuAt, strongAt := scanClaudeScreen(data)
	shell := ShowsClaudeShellMode(data)
	if modeAt < 0 && menuAt < 0 && !shell {
		return
	}
	run, ok := w.runOf(blockId)
	if !ok || !run.Running || run.Agent != molten.AgentIdClaude {
		return
	}
	w.lock.Lock()
	defer w.lock.Unlock()
	p := w.paneLocked(blockId, run)
	if shell {
		// Only ever a sign that the mode is on: a footer drawn late, or in pieces, never proves it off.
		p.shell, p.shellKnown = true, true
	}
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
		p.menu.textMove = w.moves[blockId]
	case strongAt >= 0:
		// The agent drew its prompt's footer after anything of a menu: the prompt is back, once the key that closed the menu
		// was seen.
		p.menu.unread = p.menu.unread || p.menu.text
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
	// A Codex has its own proof, stricter, which makes its prompt known (followsCodexLocked): without it, nothing else does.
	return run.Agent != molten.AgentIdCodex &&
		run.StartKnown && run.Started > 0 && run.Started >= w.since && w.heard[blockId] < run.Started
}

// Claude Code's footer while its prompt is in the shell mode ("! for shell mode"; "bash mode" in older versions).
var claudeShellMarks = [][]byte{[]byte("for shell mode"), []byte("for bash mode")}

// ShowsClaudeShellMode tells whether a chunk of Claude Code's output draws the footer of its shell mode.
func ShowsClaudeShellMode(data []byte) bool {
	if !bytes.Contains(data, []byte(" mode")) {
		return false
	}
	text := bytes.ToLower(stripEscapes(data))
	for _, mark := range claudeShellMarks {
		if bytes.Contains(text, mark) {
			return true
		}
	}
	return false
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
	// Keys given to the questions of a starting Codex prove nothing of its composer.
	mayAsk := w.codexMayAskLocked(run)
	known := p.known && !mayAsk && !p.strOpen
	doubt := 0
	if known {
		doubt = p.imageDoubt
	}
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
		Known:           known && doubt == 0,
		ImageDoubt:      doubt,
		Precise:         precise,
		Shell:           p.shell,
		ShellKnown:      p.shellKnown && !mayAsk,
		Holds:           p.holds && !mayAsk,
		Pasting:         p.inPaste || (p.strOpen && w.now().UnixMilli()-p.strAt < typingQuiet.Milliseconds()),
		MayAsk:          mayAsk,
		Menu:            p.menu.isOpen || p.menu.text,
		MenuShown:       p.menu.text && !p.menu.isOpen,
		MenuShownAt:     p.menu.textAt,
		Restored:        p.restored,
		RestoredForeign: p.restored && p.restoredForeign,
	}
}
