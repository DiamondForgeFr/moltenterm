// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
)

// The timeline is what the conversation view shows of a session (FR-CONV-002): the developer's messages, the agent's
// text and its tool calls, in the order the transcript records them. It is built from the calls the adapters already
// make on a Session, plus the full message, the exact tool input and the tool result, and only while a conversation
// view holds the block (a Session has a timeline only then, transcript.go): a session nobody reads as a conversation
// pays nothing. Everything it holds is bounded, and the privacy rule of the package holds: it lives in memory, and the
// event that tells the window it changed carries no text.

// Item kinds. must match frontend/moltenterm-shell/conversation/conversation-model.ts
const (
	// ConvUser: a message of the developer.
	ConvUser = "user"
	// ConvText: the agent's text (Markdown).
	ConvText = "text"
	// ConvTool: one tool call with its input and its result.
	ConvTool = "tool"
	// ConvCompact: the CLI compacted its context here.
	ConvCompact = "compact"
	// ConvClear: the developer cleared the conversation here (/clear); the agent goes on in a session of its own.
	ConvClear = "clear"
	// ConvQueued: a message the developer typed while the agent worked, which the CLI holds until it takes it.
	ConvQueued = "queued"
	// ConvUnknown: records the adapter does not know, shown as "Shown in the terminal". Consecutive ones make one item.
	ConvUnknown = "unknown"
	// ConvPlan: a snapshot of the agent's own plan (its task list), which the view turns into steps. It is never a row.
	ConvPlan = "plan"
)

// The families of a tool call, for its icon. must match frontend/moltenterm-shell/conversation/conversation-model.ts
const (
	ConvFamilyRead    = "read"
	ConvFamilyEdit    = "edit"
	ConvFamilyCommand = "command"
	ConvFamilySearch  = "search"
	ConvFamilyWeb     = "web"
	ConvFamilyAgent   = "agent"
	ConvFamilyAsk     = "question"
	ConvFamilyOther   = "other"
)

// The caps of what a timeline keeps. Variables, so that tests lower them.
var (
	// The oldest turns leave the memory past these; the view then says earlier turns exist.
	convMaxTurns = 40
	convMaxBytes = 24 * 1024 * 1024
	// A turn keeps at most this many items, the oldest going first.
	convMaxTurnItems = 2000
	convMaxQueued    = 20
	// How many calls wait for their result, and how many records are remembered to be shown once.
	convMaxCalls = 4096
	convMaxIds   = 8192
)

const (
	convUserBytes   = 64 * 1024
	convInputBytes  = 16 * 1024
	convResultHead  = 12 * 1024
	convResultTail  = 4 * 1024
	convTargetRunes = 200
	convLabelRunes  = 60
	// convDiffBytes is the most one change of a file keeps of its diff, and convMaxEdits how many files one call keeps
	// a diff of: the counts of a call that changed more still add up.
	convDiffBytes = 16 * 1024
	convMaxEdits  = 8
	// convMaxImages is how many images of one message the view draws.
	convMaxImages = 24
	// convPlanText cuts a step of a plan snapshot, and convMaxPlans caps the snapshots one turn holds.
	convPlanText = 240
	convMaxPlans = 64
	// convMaxAsked is how many questions of one call the view draws, and the runes it keeps of a question and of an answer.
	convMaxAsked           = 4
	convAskedQuestionRunes = 480
	convAnswerRunes        = 2000
	// convOverhead is what an item costs besides its text.
	convOverhead = 160
)

// ConvImage names an image of a message of the developer: its number in the session (the one of its "[Image #N]"
// placeholder) and the time of the message that holds it. The window gives both back to read it (Manager.Image); it never
// holds a path or an address. must match frontend/moltenterm-shell/conversation/conversation-model.ts
type ConvImage struct {
	N  int   `json:"n"`
	At int64 `json:"at,omitempty"`
	// Pos: where its placeholder stood in the item's text (#3159), which holds none, in the UTF-16 units the window counts a
	// text in; 0 at its start, and for an image the text did not name.
	Pos int `json:"pos,omitempty"`
}

// placeConvImages takes the placeholders out of a message's text, and gives each image its place in what is left. A message
// written in the conversation view names an image twice, where its path was pasted and where the writer put it: the last one
// is its place. The text left is the one termtext.Message gives: a request is told from its message by it (pkg/molten/agentrequest).
func placeConvImages(text string, images []ConvImage) (string, []ConvImage) {
	var out strings.Builder
	places := map[int]int{}
	from := 0
	for _, m := range imagePlaceholderRegex.FindAllStringSubmatchIndex(text, -1) {
		out.WriteString(text[from:m[0]])
		places[atoiSafe(text[m[2]:m[3]])] = out.Len()
		from = m[1]
	}
	out.WriteString(text[from:])
	whole := out.String()
	rest := strings.TrimSpace(whole)
	lead := len(whole) - len(strings.TrimLeftFunc(whole, unicode.IsSpace))
	images = slices.Clone(images)
	for i := range images {
		at := min(max(places[images[i].N]-lead, 0), len(rest))
		images[i].Pos = len(utf16.Encode([]rune(rest[:at])))
	}
	return rest, images
}

// ConvEdit is what one call changed in one file, as the diff the transcript records. Hidden characters in it are shown as
// marks, as in the call's input. must match frontend/moltenterm-shell/conversation/conversation-model.ts
type ConvEdit struct {
	Path    string `json:"path"`
	Kind    string `json:"kind,omitempty"`
	Added   int    `json:"added,omitempty"`
	Removed int    `json:"removed,omitempty"`
	// Diff: unified hunks ("@@ ... @@", then lines that start with a space, + or -), cut to convDiffBytes at a line end.
	Diff string `json:"diff,omitempty"`
	Cut  bool   `json:"cut,omitempty"`
}

// ConvSubagent is a sub-agent the main agent started, for its line of the conversation. must match
// frontend/moltenterm-shell/conversation/conversation-model.ts
type ConvSubagent struct {
	Id string `json:"id"`
	// AgentId: its own id, the one AgentStateInfo.Asking names it by; absent while it is not known.
	AgentId     string `json:"agentid,omitempty"`
	Description string `json:"description,omitempty"`
	Kind        string `json:"kind,omitempty"`
	// State: running, done, failed, stopped or quiet, as the companion says it.
	State      string `json:"state"`
	Background bool   `json:"background,omitempty"`
	Started    int64  `json:"started,omitempty"`
	Ended      int64  `json:"ended,omitempty"`
	// Since: when its current turn began; absent when it is not at work.
	Since int64 `json:"since,omitempty"`
	// Waiting: its turn ended on background work of its own, and it runs on.
	Waiting  bool   `json:"waiting,omitempty"`
	ParentId string `json:"parentid,omitempty"`
}

// ConvAsked is one question of the agent's question tool and what the transcript says became of it (FR-CONV-003, AC-12). must
// match frontend/moltenterm-shell/conversation/conversation-model.ts
type ConvAsked struct {
	Question string `json:"question"`
	// Answer: what the developer answered, as the result's own record gives it; Answered says there is one.
	Answer   string `json:"answer,omitempty"`
	Answered bool   `json:"answered,omitempty"`
}

// ConvToolCall is one tool call. must match frontend/moltenterm-shell/conversation/conversation-model.ts
type ConvToolCall struct {
	Name   string `json:"name"`
	Family string `json:"family"`
	// Target: what the call works on, short: a file, a command's first line, a pattern, an address. The characters that
	// hide what it says (bidirectional overrides, zero-width ones) are shown as marks, <U+202E> (termtext.RevealHidden).
	Target string `json:"target,omitempty"`
	// Input: the call's input as compact JSON, exact up to convInputBytes, its hidden characters shown as marks as well.
	Input    string `json:"input,omitempty"`
	InputCut bool   `json:"inputcut,omitempty"`
	// Result: the tool's output as plain text, its head and its tail when long; terminal escapes are stripped.
	Result    string `json:"result,omitempty"`
	ResultCut bool   `json:"resultcut,omitempty"`
	// TooLarge: the output was too large to be read at all.
	TooLarge bool `json:"toolarge,omitempty"`
	Error    bool `json:"error,omitempty"`
	// Added, Removed, Path: what the file edits the call made changed, in all, and the first file.
	Added   int    `json:"added,omitempty"`
	Removed int    `json:"removed,omitempty"`
	Path    string `json:"path,omitempty"`
	// Edits: the change of each file, with its diff, the first convMaxEdits of them. Files: how many files the call
	// changed in all, which is more than Edits when it changed more than it keeps.
	Edits []ConvEdit `json:"edits,omitempty"`
	Files int        `json:"files,omitempty"`
	// Approval: the call waits for the developer's permission.
	Approval bool `json:"approval,omitempty"`
	// Done: the result was recorded.
	Done bool `json:"done,omitempty"`
	// Asked: the questions of a call of the question tool, with their answers once the result records them. The window
	// draws them from here, so they are the same in any window and after the view was closed.
	Asked []ConvAsked `json:"asked,omitempty"`

	// askedKeys: the exact texts of the questions, which the result's answers are keyed by (Asked holds them shown);
	// askedIds: the id each question has, which a result may key them by instead (Codex's request_user_input).
	askedKeys []string
	askedIds  []string
	// execCommand: the one command a Codex code-mode script runs, when the script is the simple shape that only runs it
	// (codexExecCommand); exitFailed: the command's own end said it exited with another code than 0.
	execCommand string
	exitSeen    bool
	exitFailed  bool
}

// ConvItem is one entry of a turn. Its Key is stable: "o" and the byte offset of its record in the transcript (which
// is only appended to), with ".n" for the n-th item of a record that makes several.
type ConvItem struct {
	Key  string `json:"key"`
	Rev  int64  `json:"rev"`
	Kind string `json:"kind"`
	At   int64  `json:"at,omitempty"`
	// Id: the call's id of a tool. MsgId: the id of the agent's message the call was made in, when the agent gives one: the calls
	// of one message run together, and each is a step of its own (#3097).
	Id    string        `json:"id,omitempty"`
	MsgId string        `json:"msgid,omitempty"`
	Text  string        `json:"text,omitempty"`
	Tool  *ConvToolCall `json:"tool,omitempty"`
	// Images: the images of a message of the developer, in the order of its text.
	Images []ConvImage `json:"images,omitempty"`
	// Plan: the agent's task list as it stood at this record (a plan item).
	Plan []Todo `json:"plan,omitempty"`
	// Count: how many records an unknown item stands for.
	Count int `json:"count,omitempty"`
	// Cut: the text was cut to its cap.
	Cut bool `json:"cut,omitempty"`

	turn  *convTurn
	bytes int
	// taken: a queued message the CLI dequeued, which waits no more and stays where it is until its own record comes.
	taken bool
}

// ConvTurn is a message of the developer and what the agent did until the next one. In a delta, Items holds the items
// that changed and ItemKeys all of them, in order.
type ConvTurn struct {
	Key         string `json:"key"`
	Rev         int64  `json:"rev"`
	Start       int64  `json:"start,omitempty"`
	End         int64  `json:"end,omitempty"`
	Ended       bool   `json:"ended,omitempty"`
	Interrupted bool   `json:"interrupted,omitempty"`
	// Cut: the oldest items of the turn were dropped to keep it bounded.
	Cut      bool       `json:"cut,omitempty"`
	Items    []ConvItem `json:"items,omitempty"`
	ItemKeys []string   `json:"itemkeys,omitempty"`
}

type convTurn struct {
	key         string
	rev         int64
	start, end  int64
	ended       bool
	interrupted bool
	cut         bool
	items       []*ConvItem
	// partial: the transcript was read from the middle of this turn, so its message and its first records are not
	// here. The window does not hold it: a page of earlier turns reads it whole.
	partial bool
}

var convRevCounter atomic.Int64

// nextConvRev is a number no timeline gave before, so a window that keeps the last one it saw is told of every
// change, a rebuilt timeline included.
func nextConvRev() int64 {
	return convRevCounter.Add(1)
}

// Timeline is the conversation of one session. The session's lock guards it.
type Timeline struct {
	turns []*convTurn
	rev   int64
	// earlier: turns exist before the first one held (dropped from the memory).
	earlier bool
	bytes   int
	// firstOff: where the first record read begins in the file. Past 0, the transcript was read from its tail only, and
	// its start is earlier.
	firstOff int64
	// userFrom: every message of the developer from this offset on is held; the ones before left the memory (requests.go).
	userFrom int64

	// The record being parsed.
	off         int64
	sub         int
	skip        bool
	callId      string
	msg         string
	unknownSeen bool

	// A transcript that records where each task of the agent begins and ends (Codex): fresh, a task began and the first
	// thing it records opens its turn; taskUser, the task has its message of the developer already; replay, a task this
	// read showed already is being read again, and every record of it is skipped until it ends.
	fresh    bool
	taskUser bool
	replay   bool

	calls     map[string]*ConvItem
	callOrder []string
	queued    []*ConvItem
	ids       map[string]struct{}
	idOrder   []string
	// lastUnknown: the last item added when it is an unknown record, which the next unknown one joins.
	lastUnknown *ConvItem

	// planPrev is the task list as the last plan call left it, and planTouched the tasks (planIds) this turn created or
	// changed against it: a turn's plan holds those only, so a task left open or done by an earlier turn is not in it.
	planPrev    []Todo
	planTouched []string
	// unresolved: the first turn where the plan could not be told from what was read (a list with nothing before it, or a
	// change of a task this read never saw created). A page of earlier turns reads further back for it.
	unresolved *convTurn
}

func makeTimeline() *Timeline {
	return &Timeline{calls: map[string]*ConvItem{}, ids: map[string]struct{}{}, rev: nextConvRev(), firstOff: -1}
}

// Rev changes with any change of the timeline.
func (tl *Timeline) Rev() int64 {
	return tl.rev
}

// Earlier tells whether turns exist before the first one held: some left the memory, or the transcript was read from
// its tail.
func (tl *Timeline) Earlier() bool {
	return tl.earlier || tl.firstOff > 0
}

// Len is how many turns are held.
func (tl *Timeline) Len() int {
	return len(tl.turns)
}

func (tl *Timeline) touch(turn *convTurn, item *ConvItem) {
	r := nextConvRev()
	tl.rev = r
	if turn != nil {
		turn.rev = r
	}
	if item != nil {
		item.Rev = r
	}
}

// beginRecord starts the record at off: its items are numbered from its offset.
func (tl *Timeline) beginRecord(off int64) {
	if tl.firstOff < 0 {
		tl.firstOff = off
	}
	tl.off = off
	tl.sub = 0
	tl.skip = tl.replay
	tl.callId = ""
	tl.msg = ""
	tl.unknownSeen = false
}

func (tl *Timeline) itemKey() string {
	n := tl.sub
	tl.sub++
	if n == 0 {
		return fmt.Sprintf("o%d", tl.off)
	}
	return fmt.Sprintf("o%d.%d", tl.off, n)
}

func (tl *Timeline) current() *convTurn {
	if len(tl.turns) == 0 {
		return nil
	}
	return tl.turns[len(tl.turns)-1]
}

func (tl *Timeline) lastItem() *ConvItem {
	cur := tl.current()
	if cur == nil || len(cur.items) == 0 {
		return nil
	}
	return cur.items[len(cur.items)-1]
}

// seen tells a record the timeline showed already by its id: a resumed or copied transcript repeats the records it
// carries over with their ids, and each one is shown once. The rest of the session reads them as before.
func (tl *Timeline) seen(id string) {
	if id == "" {
		return
	}
	if _, dup := tl.ids[id]; dup {
		tl.skip = true
		return
	}
	tl.ids[id] = struct{}{}
	tl.idOrder = append(tl.idOrder, id)
	if len(tl.idOrder) > convMaxIds {
		delete(tl.ids, tl.idOrder[0])
		tl.idOrder = tl.idOrder[1:]
	}
}

func (tl *Timeline) turnKey() string {
	key := fmt.Sprintf("o%d", tl.off)
	for n := 1; slices.ContainsFunc(tl.turns, func(t *convTurn) bool { return t.key == key }); n++ {
		key = fmt.Sprintf("o%d.t%d", tl.off, n)
	}
	return key
}

func (tl *Timeline) openTurn(at int64) *convTurn {
	turn := &convTurn{key: tl.turnKey(), start: at}
	tl.fresh = false
	tl.turns = append(tl.turns, turn)
	// An unknown record of the turn before is not joined by the first one of this.
	tl.lastUnknown = nil
	tl.planTouched = nil
	tl.touch(turn, nil)
	tl.trim()
	return turn
}

// agentTurn: a background agent ended and told the main agent, which goes back to work with no message of the developer.
// When the turn before is over, what it does is a turn of its own: filed under the one that ended, its running calls
// would read as finished. A notice that reaches an agent still at work belongs to the turn it works on.
func (tl *Timeline) agentTurn(at int64) {
	if tl.skip {
		return
	}
	if cur := tl.current(); cur != nil && !cur.ended {
		return
	}
	tl.openTurn(at)
}

// startTurn opens the turn of a message of the developer: the turn before it is over, ended or not (the agent's end of
// turn record is not in every version).
func (tl *Timeline) startTurn(at int64) {
	tl.fresh = false
	cur := tl.current()
	if cur != nil && len(cur.items) == 0 {
		if at > 0 {
			cur.start = at
		}
		tl.touch(cur, nil)
		return
	}
	if cur != nil && !cur.ended {
		cur.ended = true
		tl.touch(cur, nil)
	}
	tl.openTurn(at)
}

// endTurn: the transcript says the turn ended.
func (tl *Timeline) endTurn(at int64) {
	cur := tl.current()
	if tl.skip || cur == nil || cur.ended {
		return
	}
	cur.ended = true
	if at > 0 {
		cur.end = at
	}
	tl.touch(cur, nil)
}

// interrupt: the developer stopped the agent; the turn is over.
func (tl *Timeline) interrupt(at int64) {
	cur := tl.current()
	if tl.skip || cur == nil || cur.interrupted {
		return
	}
	cur.interrupted, cur.ended = true, true
	if at > 0 {
		cur.end = at
	}
	tl.touch(cur, nil)
}

// taskStart: a task of the agent begins, the turn before it is over, ended or not. The first thing the task records
// opens its turn (the message of the developer, or the agent's own work when nobody wrote one). turnId tells the task
// apart: a task this read showed already is a copy of history (a forked or resumed session, a transcript read twice) and
// is skipped to its end.
func (tl *Timeline) taskStart(turnId string, at int64) {
	// A copy cut short never reaches its end: the next task start is read afresh.
	tl.replay, tl.skip = false, false
	if turnId != "" {
		tl.seen("task:" + turnId)
	}
	if tl.skip {
		tl.replay = true
		return
	}
	if cur := tl.current(); cur != nil && !cur.ended && len(cur.items) > 0 {
		cur.ended = true
		tl.touch(cur, nil)
	}
	tl.fresh, tl.taskUser = true, false
}

// taskEnd: the record that ends a task is read. A skipped copy of a task ends here too: the records after it are read again.
func (tl *Timeline) taskEnd() {
	tl.replay = false
}

// taskMessage shows the message of the developer a task records. The first one of a task opens its turn; another one in
// a task still at work reached the agent in the middle of it, so it belongs to that turn.
func (tl *Timeline) taskMessage(text string, images []ConvImage, at int64) {
	cur := tl.current()
	viaQueue := tl.taskUser && cur != nil && !cur.ended
	tl.userMessage(text, images, at, viaQueue)
	if !tl.skip {
		tl.taskUser = true
	}
}

// editCall makes the file edits that follow the ones of the call id. A call this read never saw (it was before the
// read began, or its record was too large) is shown as the edit it made.
func (tl *Timeline) editCall(id string, at int64) {
	if tl.skip || id == "" {
		return
	}
	if tl.calls[id] == nil {
		item := tl.add(ConvTool, at)
		if item == nil {
			return
		}
		item.Id = cutString(id, 200)
		item.Tool = &ConvToolCall{Name: convEditCall, Family: ConvFamilyEdit, Done: true}
		tl.calls[item.Id] = item
		tl.callOrder = append(tl.callOrder, item.Id)
		tl.settle(item)
	}
	tl.callId = id
}

// add makes the next item of the record, in the current turn (an implicit one when the transcript starts without a
// message of the developer). nil for a record the timeline skips.
func (tl *Timeline) add(kind string, at int64) *ConvItem {
	if tl.skip {
		return nil
	}
	turn := tl.current()
	if turn == nil {
		turn = tl.openTurn(at)
		turn.partial = tl.firstOff > 0
	} else if tl.fresh && turn.ended && len(turn.items) > 0 {
		turn = tl.openTurn(at)
	}
	tl.fresh = false
	item := &ConvItem{Key: tl.itemKey(), Kind: kind, At: at, turn: turn}
	turn.items = append(turn.items, item)
	if kind != ConvUnknown {
		tl.lastUnknown = nil
	}
	if kind != ConvQueued {
		tl.keepQueuedLast(turn)
	}
	if at > turn.end && !turn.ended {
		turn.end = at
	}
	for len(turn.items) > convMaxTurnItems {
		tl.drop(turn.items[0])
		turn.cut = true
		tl.earlier = true
	}
	return item
}

// keepQueuedLast moves the messages the CLI still holds after the item just added: a queued message waits for the agent to
// take it, after everything it does meanwhile, so it stays the last thing of the conversation until then (#3097). They keep
// the order they were typed in; one that moves to another turn is changed, so the window gets it there.
func (tl *Timeline) keepQueuedLast(turn *convTurn) {
	for _, q := range tl.queued {
		if q.taken {
			continue
		}
		old := q.turn
		if i := slices.Index(old.items, q); i >= 0 {
			old.items = slices.Delete(old.items, i, i+1)
		}
		q.turn = turn
		turn.items = append(turn.items, q)
		if old != turn {
			tl.touch(old, nil)
			tl.touch(turn, q)
		}
	}
}

// drop removes an item from its turn and from everything that points at it.
func (tl *Timeline) drop(item *ConvItem) {
	turn := item.turn
	if i := slices.Index(turn.items, item); i >= 0 {
		turn.items = slices.Delete(turn.items, i, i+1)
	}
	tl.bytes -= item.bytes
	item.bytes = 0
	tl.noteUserDropped(item)
	if tl.lastUnknown == item {
		tl.lastUnknown = nil
	}
	if tl.calls[item.Id] == item {
		delete(tl.calls, item.Id)
	}
	if item.Kind == ConvQueued {
		tl.queued = slices.DeleteFunc(tl.queued, func(q *ConvItem) bool { return q == item })
	}
}

// settle updates what an item costs and tells the window its turn changed.
func (tl *Timeline) settle(item *ConvItem) {
	size := convOverhead + len(item.Text) + len(item.Key) + 24*len(item.Images)
	for _, todo := range item.Plan {
		size += len(todo.Text) + 32
	}
	if item.Tool != nil {
		size += len(item.Tool.Input) + len(item.Tool.Result) + len(item.Tool.Target) + len(item.Tool.Path)
		for _, asked := range item.Tool.Asked {
			size += len(asked.Question) + len(asked.Answer) + 16
		}
		for _, edit := range item.Tool.Edits {
			size += len(edit.Diff) + len(edit.Path) + 48
		}
	}
	tl.bytes += size - item.bytes
	item.bytes = size
	tl.touch(item.turn, item)
	tl.trim()
}

// trim keeps the timeline under its caps: the oldest turns leave first, then (one turn too big for the memory) the
// oldest items of the last one.
func (tl *Timeline) trim() {
	trimmed := false
	for len(tl.turns) > 1 && (len(tl.turns) > convMaxTurns || tl.bytes > convMaxBytes) {
		for _, item := range slices.Clone(tl.turns[0].items) {
			tl.drop(item)
		}
		tl.turns = tl.turns[1:]
		tl.earlier, trimmed = true, true
	}
	if cur := tl.current(); cur != nil {
		for tl.bytes > convMaxBytes && len(cur.items) > 1 {
			tl.drop(cur.items[0])
			cur.cut, tl.earlier, trimmed = true, true, true
		}
		if trimmed {
			tl.touch(cur, nil)
		}
	}
}

// userMessage shows a message of the developer. The queued messages the CLI took are in it (a record of its own, with
// their text, follows the queue operation; several queued messages may go as one), so their queued lines go;
// viaQueue: it reaches the agent in the middle of its turn, so it belongs to that turn, whereas any other message
// opens the next one.
func (tl *Timeline) userMessage(text string, images []ConvImage, at int64, viaQueue bool) {
	if len(images) > convMaxImages {
		images = images[:convMaxImages]
	}
	written := termtext.Plain(text)
	text, images = placeConvImages(written, images)
	if tl.skip || (text == "" && len(images) == 0) {
		return
	}
	taken := takenQueued(written, tl.queued, normalizeConvText)
	if len(taken) == 0 {
		// One of the two records may not name the images.
		taken = takenQueued(written, tl.queued, bareConvText)
	}
	for _, q := range taken {
		turn := q.turn
		tl.drop(q)
		tl.touch(turn, nil)
	}
	if !viaQueue {
		tl.startTurn(at)
	}
	item := tl.add(ConvUser, at)
	if item == nil {
		return
	}
	item.Text, item.Cut = cutConvText(text, convUserBytes)
	item.Images = images
	tl.settle(item)
}

// bareConvText is the words of a message without the placeholders of its images.
func bareConvText(text string) string {
	return normalizeConvText(imagePlaceholderRegex.ReplaceAllString(text, " "))
}

// takenQueued tells which queued messages a message is made of (norm gives the words that are compared). The CLI takes
// the whole queued messages, one by one or several as one record, in the order they were typed: the message is exactly
// those, one after the other. A message that only holds a queued text ("ok" in "ok then, go on") is another message,
// and takes none.
func takenQueued(text string, queued []*ConvItem, norm func(string) string) []*ConvItem {
	var walk func(rest string, from int) ([]*ConvItem, bool)
	walk = func(rest string, from int) ([]*ConvItem, bool) {
		if rest == "" {
			return nil, true
		}
		for i := from; i < len(queued); i++ {
			q := queued[i]
			text := norm(q.Text)
			switch {
			case text == "" || !strings.HasPrefix(rest, text):
			case q.Cut:
				// A message cut to its cap goes with the rest of the record: its end is not known.
				return []*ConvItem{q}, true
			case rest == text:
				return []*ConvItem{q}, true
			case strings.HasPrefix(rest, text+" "):
				if more, ok := walk(rest[len(text)+1:], i+1); ok {
					return append([]*ConvItem{q}, more...), true
				}
			}
		}
		return nil, false
	}
	taken, _ := walk(norm(text), 0)
	return taken
}

// queue follows the CLI's queue of the developer's messages: a message typed while the agent works waits there. The
// message itself comes as a record of its own when the CLI takes it (userMessage), which is why a dequeue keeps its line:
// a line that goes too early is one the developer would not find. A dequeued line waits no more, though, so it stays where
// it is (taken). A removal takes the message out of the queue without sending it: its line goes, or it would follow every
// later turn as waiting for the agent (point 5 of the review of #3102). Both act on the oldest message waiting, the CLI's
// queue being first in, first out; a removal that names its text takes that one.
func (tl *Timeline) queue(op string, text string, at int64) {
	if tl.skip {
		return
	}
	switch op {
	case "enqueue":
		text = strings.TrimSpace(termtext.Plain(text))
		if text == "" {
			return
		}
		item := tl.add(ConvQueued, at)
		if item == nil {
			return
		}
		item.Text, item.Cut = cutConvText(text, convUserBytes)
		tl.queued = append(tl.queued, item)
		for len(tl.queued) > convMaxQueued {
			old := tl.queued[0]
			turn := old.turn
			tl.drop(old)
			tl.touch(turn, nil)
		}
		tl.settle(item)
	case "popAll":
		// The developer took every queued message back into the CLI's input.
		for _, q := range slices.Clone(tl.queued) {
			turn := q.turn
			tl.drop(q)
			tl.touch(turn, nil)
		}
	case "dequeue":
		if q := tl.waitingQueued(""); q != nil {
			q.taken = true
		}
	case "remove":
		if q := tl.waitingQueued(normalizeConvText(termtext.Plain(text))); q != nil {
			turn := q.turn
			tl.drop(q)
			tl.touch(turn, nil)
		}
	}
}

// waitingQueued: the oldest queued message that still waits, the one whose words are norm when norm is not empty. A named text
// that matches none is no message of the timeline's (a background task's notice is queued too, and never shown): nothing is
// taken for it (third round of #3097).
func (tl *Timeline) waitingQueued(norm string) *ConvItem {
	for _, q := range tl.queued {
		if q.taken {
			continue
		}
		if norm == "" || normalizeConvText(q.Text) == norm {
			return q
		}
	}
	return nil
}

func (tl *Timeline) agentText(text string, at int64) {
	item := tl.add(ConvText, at)
	if item == nil {
		return
	}
	item.Text, item.Cut = cutConvText(termtext.Plain(text), MaxAnswerBytes)
	tl.settle(item)
}

func (tl *Timeline) toolCall(id string, name string, args string, at int64) {
	item := tl.add(ConvTool, at)
	if item == nil {
		return
	}
	name = cutString(termtext.RevealHidden(termtext.Plain(name)), 200)
	item.Id = cutString(id, 200)
	item.MsgId = cutString(tl.msg, 200)
	item.Tool = &ConvToolCall{Name: name, Family: convFamily(name), Input: cutString(termtext.RevealHidden(args), convInputBytes)}
	if id != "" {
		tl.calls[item.Id] = item
		tl.callOrder = append(tl.callOrder, item.Id)
		for len(tl.callOrder) > convMaxCalls {
			delete(tl.calls, tl.callOrder[0])
			tl.callOrder = tl.callOrder[1:]
		}
	}
	tl.settle(item)
}

// shownCall shows a call whose one record is also its result, which nothing else refers to.
func (tl *Timeline) shownCall(name string, input map[string]any, at int64) {
	item := tl.add(ConvTool, at)
	if item == nil {
		return
	}
	name = cutString(termtext.RevealHidden(termtext.Plain(name)), 200)
	item.Tool = &ConvToolCall{Name: name, Family: convFamily(name), Done: true}
	if input != nil {
		item.Tool.Input, item.Tool.InputCut = cutConvText(termtext.RevealHidden(compactJSON(input)), convInputBytes)
		item.Tool.Target = convTarget(name, input)
	}
	tl.settle(item)
}

// toolInput gives a call its exact input and its target: the call's own record cut the strings of its arguments to
// what the companion shows of them.
func (tl *Timeline) toolInput(id string, input map[string]any) {
	item := tl.calls[id]
	if item == nil || tl.skip {
		return
	}
	item.Tool.Input, item.Tool.InputCut = cutConvText(termtext.RevealHidden(compactJSON(input)), convInputBytes)
	item.Tool.Target = convTarget(item.Tool.Name, input)
	if item.Tool.Family == ConvFamilyAsk {
		item.Tool.Asked, item.Tool.askedKeys, item.Tool.askedIds = convAskedOf(input)
	}
	if item.Tool.Name == codexExecTool {
		item.Tool.execCommand = ""
		if script, ok := input["input"].(string); ok {
			if args, ok := codexExecCommand(script); ok {
				item.Tool.execCommand = shellLine(args)
			}
		}
	}
	tl.settle(item)
}

// convAskedOf reads the questions of a call of the question tool: each one shown (its hidden characters as marks, on one
// line), its exact text, which the result keys the answers by, and its id, which a result may key them by instead. A
// question with no text is not one.
func convAskedOf(input map[string]any) ([]ConvAsked, []string, []string) {
	var asked []ConvAsked
	var keys, ids []string
	for _, raw := range arr(input, "questions") {
		key := str(asObj(raw), "question")
		if strings.TrimSpace(key) == "" || len(asked) >= convMaxAsked {
			continue
		}
		shown := oneLine(termtext.RevealHidden(termtext.Plain(key)))
		asked = append(asked, ConvAsked{Question: cutRunes(shown, convAskedQuestionRunes)})
		keys = append(keys, key)
		ids = append(ids, str(asObj(raw), "id"))
	}
	return asked, keys, ids
}

// convAnswerText is an answer as the view shows it: one line, its hidden characters as marks, cut to its cap.
func convAnswerText(answer string) string {
	return cutRunes(oneLine(termtext.RevealHidden(termtext.Plain(answer))), convAnswerRunes)
}

// toolAnswers gives a call of the question tool the answers its result record holds (toolUseResult.answers), each read
// by the exact text of its question: no other match is made, so an answer is never given to a question it was not for.
// The record is the truth: a question it lists no answer for stays unanswered.
func (tl *Timeline) toolAnswers(id string, answers map[string]any) {
	item := tl.calls[id]
	if item == nil || tl.skip || len(item.Tool.askedKeys) == 0 {
		return
	}
	answerCall(item.Tool, answers)
	tl.settle(item)
}

// toolAnswersById gives a call of the question tool the answers its result keys by the questions' ids. Each is read for
// the question of that exact id only, and a question whose id the call did not give gets none.
func (tl *Timeline) toolAnswersById(id string, byId map[string]string) {
	item := tl.calls[id]
	if item == nil || tl.skip || len(item.Tool.askedKeys) == 0 {
		return
	}
	answers := map[string]any{}
	for i, qid := range item.Tool.askedIds {
		if answer, ok := byId[qid]; ok && qid != "" {
			answers[item.Tool.askedKeys[i]] = answer
		}
	}
	answerCall(item.Tool, answers)
	tl.settle(item)
}

// commandExit gives the end of a command Codex ran (its CommandExecution item) to the code-mode call that ran it: the
// oldest call still open whose script is the simple shape that runs that very command and nothing else. A call of
// another shape gets nothing: which of its commands ended is not known. Neither does one of two calls open at once on
// the same command (Codex may end them in any order): each is marked by its own output only, never by an exit code that
// may be the other's.
func (tl *Timeline) commandExit(command string, exitCode int) {
	if tl.skip || command == "" {
		return
	}
	var open []*ConvItem
	for _, id := range tl.callOrder {
		item := tl.calls[id]
		if item == nil || item.Tool.Done || item.Tool.exitSeen || item.Tool.execCommand != command {
			continue
		}
		open = append(open, item)
	}
	if len(open) == 0 {
		return
	}
	if len(open) > 1 {
		for _, item := range open {
			item.Tool.exitSeen = true
		}
		return
	}
	item := open[0]
	item.Tool.exitSeen = true
	if exitCode != 0 {
		item.Tool.exitFailed, item.Tool.Error = true, true
	}
	tl.settle(item)
}

// answerCall sets the answer of each question of a call from answers, keyed by the questions' exact texts. The slice is
// replaced, never changed in place: a snapshot of the call may share the old one.
func answerCall(call *ConvToolCall, answers map[string]any) {
	asked := slices.Clone(call.Asked)
	for i, key := range call.askedKeys {
		answer, ok := answers[key].(string)
		asked[i].Answer, asked[i].Answered = "", false
		if ok && strings.TrimSpace(answer) != "" {
			asked[i].Answer, asked[i].Answered = convAnswerText(answer), true
		}
	}
	call.Asked = asked
}

const (
	convAnsweredPrefix = "User has answered your questions: "
	convAnsweredSuffix = ". You can now continue with the user's answers in mind."
)

// convAnswersFromText reads the answers out of the words of a result that the question tool gave in the form
// `User has answered your questions: "<question>"="<answer>", ...`, when the record has no structured answers. Only the
// questions the call asked are looked for, by their exact text; an answer ends where the next question's mark begins.
func convAnswersFromText(keys []string, text string) map[string]any {
	body, ok := strings.CutPrefix(text, convAnsweredPrefix)
	if !ok {
		return nil
	}
	body = strings.TrimSuffix(strings.TrimSpace(body), strings.TrimSpace(convAnsweredSuffix))
	body = strings.TrimSuffix(body, ".")
	type found struct {
		key        string
		start, end int
	}
	var marks []found
	for _, key := range keys {
		mark := `"` + key + `"="`
		at := strings.Index(body, mark)
		if at >= 0 {
			marks = append(marks, found{key, at, at + len(mark)})
		}
	}
	slices.SortFunc(marks, func(a, b found) int { return a.start - b.start })
	answers := map[string]any{}
	for i, mark := range marks {
		end := len(body)
		if i+1 < len(marks) {
			end = marks[i+1].start
		}
		if end < mark.end {
			continue
		}
		answer := strings.TrimSuffix(strings.TrimSuffix(body[mark.end:end], " "), ",")
		answers[mark.key] = strings.TrimSuffix(answer, `"`)
	}
	return answers
}

func (tl *Timeline) approval(id string) {
	item := tl.calls[id]
	if item == nil || tl.skip {
		return
	}
	item.Tool.Approval = true
	tl.settle(item)
}

func (tl *Timeline) toolResult(id string, content any, isError bool) {
	item := tl.calls[id]
	if item == nil || tl.skip {
		return
	}
	tl.callId = id
	item.Tool.Done, item.Tool.Approval, item.Tool.Error = true, false, isError || item.Tool.exitFailed
	item.Tool.Result, item.Tool.ResultCut = headTail(termtext.Plain(convResultText(content)), convResultHead, convResultTail)
	if len(item.Tool.askedKeys) > 0 && !isError {
		if answers := convAnswersFromText(item.Tool.askedKeys, convResultText(content)); len(answers) > 0 {
			answerCall(item.Tool, answers)
		}
	}
	tl.settle(item)
}

// toolTooLarge: a result record too large to be decoded; only the call it ends is known.
func (tl *Timeline) toolTooLarge(id string) {
	item := tl.calls[id]
	if item == nil || tl.skip {
		return
	}
	item.Tool.Done, item.Tool.Approval, item.Tool.TooLarge = true, false, true
	tl.settle(item)
}

// fileEdit counts what the call whose result is being read changed in a file, and keeps the diff the transcript gives.
func (tl *Timeline) fileEdit(path string, kind string, diff string) {
	item := tl.calls[tl.callId]
	if item == nil || tl.skip {
		return
	}
	added, removed := countDiff(diff)
	item.Tool.Added += added
	item.Tool.Removed += removed
	item.Tool.Files++
	path = cutString(termtext.RevealHidden(termtext.Plain(path)), MaxPathBytes)
	if item.Tool.Path == "" {
		item.Tool.Path = path
	}
	if len(item.Tool.Edits) < convMaxEdits {
		edit := ConvEdit{Path: path, Kind: kind, Added: added, Removed: removed}
		edit.Diff, edit.Cut = cutDiff(termtext.RevealHidden(termtext.Plain(diff)), convDiffBytes)
		item.Tool.Edits = append(item.Tool.Edits, edit)
	}
	tl.settle(item)
}

// cutDiff keeps the start of a diff up to max bytes, ending on a whole line.
func cutDiff(diff string, max int) (string, bool) {
	if len(diff) <= max {
		return diff, false
	}
	cut := diff[:max]
	if i := strings.LastIndexByte(cut, '\n'); i >= 0 {
		cut = cut[:i+1]
	}
	return strings.ToValidUTF8(cut, ""), true
}

func (tl *Timeline) compact(at int64) {
	if last := tl.lastItem(); last != nil && last.Kind == ConvCompact {
		return
	}
	if item := tl.add(ConvCompact, at); item != nil {
		tl.settle(item)
	}
}

// clear marks where the developer cleared the conversation: a turn of its own, which holds the mark alone.
func (tl *Timeline) clear(at int64) {
	if tl.skip {
		return
	}
	tl.startTurn(at)
	item := tl.add(ConvClear, at)
	if item == nil {
		return
	}
	tl.settle(item)
	tl.endTurn(at)
}

// plan keeps the agent's plan as this record leaves it, as the tasks the turn created or changed: the list the agent
// holds carries tasks over from earlier turns, and a turn that listed them again would show other steps read from a
// transcript's tail or from a page than read whole. A task is the turn's once it is new, or its status differs, against
// the list the record before left (a task is told by its text, so a task that is only renamed is a new one). full: the
// record gave the whole list (TodoWrite, a task list read back) rather than one task. A list that did not change since
// the last snapshot is kept once, so a turn that rewrites its list on every call holds a snapshot per change.
func (tl *Timeline) plan(todos []Todo, at int64, full bool) {
	if tl.skip {
		return
	}
	if len(todos) > MaxTodos {
		todos = todos[:MaxTodos]
	}
	all := make([]Todo, len(todos))
	for i, todo := range todos {
		all[i] = Todo{Text: cutString(termtext.RevealHidden(termtext.Plain(todo.Text)), convPlanText), Status: todo.Status, At: todo.At}
	}
	prev := tl.planPrev
	tl.planPrev = all
	if len(all) == 0 {
		return
	}
	if full && len(prev) == 0 {
		tl.noteUnresolved()
	}
	ids := planIds(all)
	before := map[string]string{}
	for i, id := range planIds(prev) {
		before[id] = prev[i].Status
	}
	for i, id := range ids {
		if status, had := before[id]; (!had || status != all[i].Status) && !slices.Contains(tl.planTouched, id) {
			tl.planTouched = append(tl.planTouched, id)
		}
	}
	var snapshot []Todo
	for i, id := range ids {
		if slices.Contains(tl.planTouched, id) {
			snapshot = append(snapshot, all[i])
		}
	}
	if len(snapshot) == 0 {
		return
	}
	last, count := tl.lastPlan()
	if last != nil && samePlan(last.Plan, snapshot) {
		return
	}
	// A turn that keeps changing a long list would hold a copy of it for every change: past the cap the last snapshot
	// is the one that moves on.
	if last != nil && count >= convMaxPlans {
		last.Plan, last.At = snapshot, at
		tl.settle(last)
		return
	}
	item := tl.add(ConvPlan, at)
	if item == nil {
		return
	}
	item.Plan = snapshot
	tl.settle(item)
}

// planIds tells the tasks of a list apart by their text, the n-th task of the same text getting its own.
func planIds(todos []Todo) []string {
	seen := map[string]int{}
	ids := make([]string, len(todos))
	for i, todo := range todos {
		n := seen[todo.Text]
		seen[todo.Text] = n + 1
		ids[i] = todo.Text
		if n > 0 {
			ids[i] = fmt.Sprintf("%s\x00%d", todo.Text, n)
		}
	}
	return ids
}

// noteUnresolved: the plan of the turn being read could not be told from what this read holds. A turn the read began in
// the middle of is not counted: a page leaves it out.
func (tl *Timeline) noteUnresolved() {
	if cur := tl.current(); tl.unresolved == nil && cur != nil && !cur.partial {
		tl.unresolved = cur
	}
}

// PlanUnresolved tells whether a turn this read holds whole has a plan that needs what comes before the read.
func (tl *Timeline) PlanUnresolved() bool {
	return tl.unresolved != nil && slices.Contains(tl.turns, tl.unresolved)
}

// lastPlan is the latest plan snapshot of the current turn, and how many the turn holds.
func (tl *Timeline) lastPlan() (*ConvItem, int) {
	cur := tl.current()
	if cur == nil {
		return nil, 0
	}
	var last *ConvItem
	count := 0
	for _, item := range cur.items {
		if item.Kind == ConvPlan {
			last = item
			count++
		}
	}
	return last, count
}

func samePlan(a []Todo, b []Todo) bool {
	return slices.EqualFunc(a, b, func(x Todo, y Todo) bool { return x.Text == y.Text && x.Status == y.Status })
}

// unknown notes a record the adapter does not know, once per record; consecutive ones are one item.
func (tl *Timeline) unknown(label string, at int64) {
	if tl.skip || tl.unknownSeen {
		return
	}
	tl.unknownSeen = true
	if last := tl.lastUnknown; last != nil {
		last.Count++
		tl.settle(last)
		return
	}
	item := tl.add(ConvUnknown, at)
	if item == nil {
		return
	}
	item.Count = 1
	item.Text = cutRunes(termtext.RevealHidden(oneLine(termtext.Plain(label))), convLabelRunes)
	tl.lastUnknown = item
	tl.settle(item)
}

func (t *convTurn) size() int {
	size := convOverhead
	for _, item := range t.items {
		size += item.bytes
	}
	return size
}

// keepFrom is the first item an answer of budget bytes holds of the turn: the newest items that fit, the newest one
// always.
func (t *convTurn) keepFrom(budget int) int {
	used, from := convOverhead, len(t.items)
	for from > 0 {
		used += t.items[from-1].bytes
		if used > budget && from < len(t.items) {
			break
		}
		from--
	}
	return from
}

// snapshot copies an item for an answer. The route encodes the answer after the locks are let go, while the transcript
// goes on being read: a pointer to the timeline's own tool call would be read there as the next result changes it.
func (item *ConvItem) snapshot() ConvItem {
	out := *item
	out.turn = nil
	if item.Tool != nil {
		tool := *item.Tool
		tool.Edits = slices.Clone(item.Tool.Edits)
		tool.Asked = slices.Clone(item.Tool.Asked)
		out.Tool = &tool
	}
	return out
}

// Turns lists what changed since a revision, oldest first: a turn that changed carries its changed items and the keys
// of all of them. keys lists the turns the window holds, so it drops the others: the newest turns that fit budget bytes
// (the newest one always, its oldest items cut when it alone is over), the older ones being left to the terminal until
// the view pages them (cut). since 0 gives everything. The answer shares nothing with the timeline.
//
// A turn the transcript was read from the middle of is not one of them while a later turn exists (Earlier says there
// is more before): the page before the oldest turn the window holds reads it whole, and its records shown here without
// their message would be shown twice and in two shapes.
func (tl *Timeline) Turns(since int64, budget int) (turns []ConvTurn, keys []string, cut bool) {
	if since > tl.rev {
		since = 0
	}
	list := tl.turns
	if len(list) > 1 && list[0].partial {
		list = list[1:]
	}
	return turnsOf(list, since, budget)
}

// Page lists the turns of a transcript read on its own, oldest first, for the window that pages back: the turn the
// read began in the middle of is left out (the page before this one reads it whole), then the newest maxTurns, then the
// newest that fit budget bytes. The newest turn is always there, its oldest items cut (and said to be) when it alone is
// over the budget. more: turns were left out, or exist before the read.
func (tl *Timeline) Page(maxTurns int, budget int) (turns []ConvTurn, more bool) {
	list := tl.turns
	if len(list) > 0 && list[0].partial {
		list, more = list[1:], true
	}
	if len(list) > maxTurns {
		list, more = list[len(list)-maxTurns:], true
	}
	turns, _, cut := turnsOf(list, 0, budget)
	return turns, more || cut || tl.Earlier()
}

func turnsOf(list []*convTurn, since int64, budget int) (turns []ConvTurn, keys []string, cut bool) {
	first, used := len(list), 0
	for first > 0 {
		used += list[first-1].size()
		if used > budget && first < len(list) {
			break
		}
		first--
	}
	cut = first > 0
	keys = make([]string, 0, len(list)-first)
	for i, turn := range list[first:] {
		keys = append(keys, turn.key)
		from := 0
		if first+i == len(list)-1 {
			from = turn.keepFrom(budget)
			cut = cut || from > 0
		}
		if turn.rev <= since {
			continue
		}
		out := ConvTurn{Key: turn.key, Rev: turn.rev, Start: turn.start, End: turn.end, Ended: turn.ended, Interrupted: turn.interrupted, Cut: turn.cut || from > 0}
		out.ItemKeys = make([]string, 0, len(turn.items)-from)
		for _, item := range turn.items[from:] {
			out.ItemKeys = append(out.ItemKeys, item.Key)
			if item.Rev > since {
				out.Items = append(out.Items, item.snapshot())
			}
		}
		turns = append(turns, out)
	}
	return turns, keys, cut
}

func normalizeConvText(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

// cutConvText keeps at most max bytes of text; cut tells it was shortened.
func cutConvText(text string, max int) (string, bool) {
	if len(text) <= max {
		return text, false
	}
	return cutString(text, max), true
}

// headTail keeps the start and the end of a long output: what a command printed first and what it ended with.
func headTail(text string, head int, tail int) (string, bool) {
	if len(text) <= head+tail {
		return text, false
	}
	start := head
	for start > 0 && !utf8.RuneStart(text[start]) {
		start--
	}
	end := len(text) - tail
	for end < len(text) && !utf8.RuneStart(text[end]) {
		end++
	}
	return text[:start] + "\n…\n" + text[end:], true
}

// convResultText reads a tool result's content: a string, or a list of blocks whose texts are joined (Claude Code's
// text and image blocks, Codex's input_text and input_image ones).
func convResultText(content any) string {
	switch v := content.(type) {
	case string:
		return v
	case []any:
		var parts []string
		for _, item := range v {
			block := asObj(item)
			switch str(block, "type") {
			case "text", "input_text", "output_text":
				parts = append(parts, str(block, "text"))
			case "image", "input_image":
				parts = append(parts, "[image]")
			}
		}
		return strings.Join(parts, "\n")
	}
	return ""
}

// convEditCall names an edit the timeline shows with no call of its own: the call that made it was not read.
const convEditCall = "apply_patch"

// convFamily groups a tool by what it does, for its icon. The names are the agents' own tools: Claude Code's, then
// Codex's (shell commands, apply_patch, the sub-agent tools and the question tool).
func convFamily(name string) string {
	switch name {
	case "Read", "NotebookRead", "view_image", "read_file":
		return ConvFamilyRead
	case "Edit", "MultiEdit", "Write", "NotebookEdit", convEditCall:
		return ConvFamilyEdit
	case "Bash", "BashOutput", "KillShell", "KillBash", "shell", "shell_command", "exec_command", "container.exec", "local_shell", "write_stdin", "exec":
		return ConvFamilyCommand
	case "Grep", "Glob", "LS", "grep_files", "list_dir":
		return ConvFamilySearch
	case "WebFetch", "WebSearch", "web_search":
		return ConvFamilyWeb
	case "Task", "Agent", "spawn_agent", "wait_agent", "send_input", "close_agent", "resume_agent":
		return ConvFamilyAgent
	case "AskUserQuestion", "request_user_input":
		return ConvFamilyAsk
	}
	return ConvFamilyOther
}

// convTarget is what a call works on, in one short line: the file, the command's first line, the pattern.
func convTarget(name string, input map[string]any) string {
	keys := []string{"file_path", "notebook_path", "pattern", "url", "query", "path", "description", "command", "prompt", "task_name"}
	switch convFamily(name) {
	case ConvFamilyCommand:
		if line := shellLine(input); strings.TrimSpace(line) != "" {
			return convTargetLine(line)
		}
		if script, ok := input["input"].(string); ok && strings.TrimSpace(script) != "" {
			return codexExecTarget(script)
		}
		keys = []string{"description"}
	case ConvFamilyEdit:
		for _, key := range []string{"input", "patch"} {
			if path := patchTarget(str(input, key)); path != "" {
				return convTargetLine(path)
			}
		}
	}
	for _, key := range keys {
		if text, ok := input[key].(string); ok && strings.TrimSpace(text) != "" {
			return convTargetLine(text)
		}
	}
	return ""
}

func convTargetLine(text string) string {
	line, _, _ := strings.Cut(strings.TrimSpace(termtext.Plain(text)), "\n")
	return cutRunes(termtext.RevealHidden(line), convTargetRunes)
}

// patchTarget is the first file an apply_patch text names ("*** Update File: path", Add or Delete as well).
func patchTarget(patch string) string {
	for _, line := range strings.Split(patch, "\n") {
		for _, mark := range []string{"*** Add File: ", "*** Update File: ", "*** Delete File: "} {
			if path, ok := strings.CutPrefix(strings.TrimRight(line, "\r"), mark); ok && strings.TrimSpace(path) != "" {
				return strings.TrimSpace(path)
			}
		}
	}
	return ""
}
