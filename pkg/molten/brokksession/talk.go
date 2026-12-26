// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// Brokk's talk, kept by wavesrv (FR-BOSS-009, AC99, DS-BOSS-015, #2382): there is one Brokk, so one conversation. Each
// tab of MoltenTerm is a page of its own, and the talk used to live in the page that showed it: another workspace showed
// another conversation, another state, another face, and an answer was followed by the timers of a page that a switch
// had hidden. The talk is now here, next to his session: the exchange of each conversation (his ordinary one and the
// brainstorm's, FR-BOSS-010 AC24), the state of the last message, the messages waiting for him, the text a Cancel gave
// back, the lead of the next message and the line under his square. The follow of an answer and the queue run here,
// against his transcript and his agent's state. The windows read the talk after each TalkEvent, which carries a
// revision number only, and act on it through the route; every page shows the same one.

const (
	// must match frontend/moltenterm-shell/boss/brokk-session.ts
	TalkCommand    = "moltenbrokktalk"
	TalkSayCommand = "moltenbrokktalksay"
	TalkOpCommand  = "moltenbrokktalkop"
	TalkEvent      = "molten:brokktalk"

	ConversationMain       = "main"
	ConversationBrainstorm = "brainstorm"
	// ConversationLeft holds the answers of sessions left that are still read to their end (#3108): never shown, and
	// kept for the page that sent the message to save them.
	ConversationLeft = "left"

	RoleYou   = "you"
	RoleBrokk = "brokk"

	// Ops of TalkOpCommand.
	TalkOpCancel = "cancel"
	TalkOpClear  = "clearnote"
	TalkOpTake   = "take"
	TalkOpSwitch = "switch"
	TalkOpShow   = "show"
	TalkOpLocal  = "local"
	TalkOpStop   = "stop"
	TalkOpReturn = "return"
	TalkOpReplay = "replay"
	TalkOpLead   = "lead"
	TalkOpWindow = "window"
	// TalkOpLeave: the developer is done with the session of a conversation's kind (the brainstorm closed, or another
	// one opened): it is left, its last answer is read to its end, and it ends (#3108). TalkOpSaved: the page that
	// sent a message of a session left has saved its answer, so that session can end.
	TalkOpLeave = "leave"
	TalkOpSaved = "saved"
	// TalkOpAttach: the page saved the answer of a session left in the brainstorm on screen (it was opened again meanwhile),
	// so its exchange shows in that conversation.
	TalkOpAttach = "attach"

	// A window's open talk counts for this long after it said so: a page that went away while open does not keep his
	// line from showing for ever. The windows say it again while they stay open.
	windowOpenFor = 5 * time.Minute

	// A session left is asked to end for this long: the call waits for the message being typed to its kind.
	endTimeout = 10 * time.Second

	maxKeptTurns    = 400
	maxEntries      = 400
	maxOriginLen    = 128
	maxTagLen       = 512
	maxClaims       = 32
	maxLeadLength   = 4 * MaxTextLength
	maxAnsweredAsks = 16
)

// TalkEntry is one line of a conversation: a message of the developer (Text) or an answer of his (Markdown, as his agent
// wrote it: the window reads its replies and its tone). An answer has the id of the message it answers.
type TalkEntry struct {
	Id       string `json:"id"`
	Role     string `json:"role"`
	Text     string `json:"text,omitempty"`
	Markdown string `json:"markdown,omitempty"`
	Turn     int    `json:"turn,omitempty"`
	At       int64  `json:"at"`
	Final    bool   `json:"final,omitempty"`
	// Still: a line that offers nothing (a turn kept by a brainstorm, a line MoltenTerm says for him).
	Still bool `json:"still,omitempty"`
	// Taken: a message his agent took; Origin: the page that sent it, whose listeners alone hear it and its answer.
	Taken  bool   `json:"taken,omitempty"`
	Origin string `json:"origin,omitempty"`
	// Conversation: with the answers of a session left (ConversationLeft), the conversation the message was written in.
	Conversation string `json:"conversation,omitempty"`
	// Cut: his agent stopped before it answered this message, or before it finished (#3108). The window says so on the
	// message; nothing sends it again.
	Cut bool `json:"cut,omitempty"`
	// Tag: what the page that sent the message said of what it was written for (TalkSayRequest.Tag), given back with the
	// message and its answer so that the page saves them where they were written, whatever it shows by then (#3108).
	Tag string `json:"tag,omitempty"`
	// Sent: with a message of his, what his agent was given when that is more than he typed (the words a brainstorm puts
	// before his message: its lead, the file of its resume brief, the note of his graph changes, #3108). Text is what he
	// typed, and only that is shown and saved as his words; the page that tells which note went with a message reads Sent.
	Sent string `json:"sent,omitempty"`
}

// TalkWaiting is a message waiting for him while his prompt is taken (#2284), in the conversation it was written in.
// typing: the drain began typing it, so its outcome is not known; recalled: the developer's move (a leave, a Cancel, a move
// to another brainstorm) asked for it back while it was typed, so its outcome decides: taken, it is followed as the
// message of the session it was typed into; not taken, its text goes back to the field.
type TalkWaiting struct {
	Text         string `json:"text"`
	Since        int64  `json:"since"`
	Conversation string `json:"conversation"`
	lead         string
	resume       string
	origin       string
	tag          string
	typing       bool
	recalled     bool
}

// TalkView is the talk as every window shows it.
type TalkView struct {
	Rev int64 `json:"rev"`
	// Instance tells one wavesrv from the next: a restarted one counts its revisions from 0 again.
	Instance     string            `json:"instance"`
	Conversation string            `json:"conversation"`
	Main         []TalkEntry       `json:"main"`
	Brainstorm   []TalkEntry       `json:"brainstorm"`
	State        TalkState         `json:"state"`
	Waiting      []TalkWaiting     `json:"waiting,omitempty"`
	Returned     map[string]string `json:"returned,omitempty"`
	Lead         string            `json:"lead,omitempty"`
	// LeadResume: the file of his folder the lead names (TalkOpRequest.Resume), kept with it.
	LeadResume string `json:"leadresume,omitempty"`
	// Permission: what his agent asks the developer now (a permission or a question, AC100, AC101).
	Permission     *PermissionAsk `json:"permission,omitempty"`
	PermissionGone bool           `json:"permissiongone,omitempty"`
	Approved       []AutoApproval `json:"approved,omitempty"`
	// Unseen: his answer that changed while no window had the talk open, his line under the square (AC25).
	Unseen string `json:"unseen,omitempty"`
	// BlockId: the terminal of the session of the conversation on screen; Blocks: the terminals of every session of his
	// that works or may work (each kind's, and a session left whose answer is still read), for the ring.
	BlockId string   `json:"blockid,omitempty"`
	Blocks  []string `json:"blocks,omitempty"`
	// Epoch: the epoch of the session of the conversation on screen, which a message written there carries back.
	Epoch int64 `json:"epoch,omitempty"`
	// Left: the answers of sessions left that are still read, or not saved yet, for the page that sent their message.
	Left []TalkEntry `json:"left,omitempty"`
	// InFlight: the conversations a message waits in, or is still answered in.
	InFlight []string `json:"inflight,omitempty"`
}

// TalkSayRequest is a message from a window: the text, the workspace where his tab goes if his session has to start,
// his name for that tab, and the page that sends it. Conversation and Epoch say which session the page wrote it for
// (what it read of the talk): when that session was left since, the message does not go (#3108).
type TalkSayRequest struct {
	Text         string `json:"text"`
	ClearPrompt  bool   `json:"clearprompt,omitempty"`
	WorkspaceId  string `json:"workspaceid,omitempty"`
	Name         string `json:"name,omitempty"`
	Origin       string `json:"origin,omitempty"`
	Conversation string `json:"conversation,omitempty"`
	Epoch        int64  `json:"epoch,omitempty"`
	// Tag: what the page says the message was written for, kept with it and its answer (TalkEntry.Tag); never read here.
	Tag string `json:"tag,omitempty"`
}

// KeptTurn is a line a brainstorm kept (conversation.jsonl), shown again when the developer moves to it (#2248).
type KeptTurn struct {
	Role string `json:"role"`
	Text string `json:"text"`
	At   int64  `json:"at"`
}

// TalkOpRequest is one of the window's moves on the talk; each op reads the fields it names.
type TalkOpRequest struct {
	Op           string     `json:"op"`
	Conversation string     `json:"conversation,omitempty"`
	Carry        string     `json:"carry,omitempty"`
	Fresh        bool       `json:"fresh,omitempty"`
	Turns        []KeptTurn `json:"turns,omitempty"`
	Text         string     `json:"text,omitempty"`
	Key          string     `json:"key,omitempty"`
	You          string     `json:"you,omitempty"`
	Markdown     string     `json:"markdown,omitempty"`
	Turn         int        `json:"turn,omitempty"`
	Final        bool       `json:"final,omitempty"`
	Open         bool       `json:"open,omitempty"`
	Origin       string     `json:"origin,omitempty"`
	// Begin: the window opened by the developer's own gesture (a click in his field), which begins a new talk when his
	// ordinary one has nothing in progress (#3108). Detach: the session left was the one of a brainstorm replaced on
	// screen, so its answer still coming is not shown in the next conversation.
	Begin  bool `json:"begin,omitempty"`
	Detach bool `json:"detach,omitempty"`
	// Epoch: with a leave, the epoch of the session the window means to leave; another window's leave moved it on.
	Epoch int64 `json:"epoch,omitempty"`
	// Resume: with a lead, the file of his folder it tells his agent to read (a resumed brainstorm's brief, #3108): the
	// message that carries the lead carries the file, which goes when the session that was told to read it has ended.
	Resume string `json:"resume,omitempty"`
}

// TalkOpResult is the talk after the op, and the text a take gave back.
type TalkOpResult struct {
	Text string   `json:"text,omitempty"`
	View TalkView `json:"view"`
}

// TalkFacts is what his agent's state says now: it works (the ring, background work included), it waits for the
// developer, his prompt is taken (his turn runs or he waits; work he handed to the background leaves it free).
type TalkFacts struct {
	Working    bool
	Waiting    bool
	PromptBusy bool
	// Ended: an agent ran in his terminal and its run is over (it was quit, it crashed, it was killed).
	Ended bool
	// SignedOut: his agent's own error record says its sign-in was refused (FR-BOSS-018); AgentName is the name to say.
	SignedOut bool
	AgentName string
}

// TalkEnv is what the talk reaches outside itself; the tests give fakes.
type TalkEnv struct {
	// Lookup, Say and Reply reach the session of a kind: each conversation has one (#3108).
	Lookup func(ctx context.Context, kind string) Result
	Say    func(ctx context.Context, req Request) Result
	// Reply reads his answer; false: the reading failed (counted as one, never "none").
	Reply func(ctx context.Context, req ReplyRequest) (Reply, bool)
	// Leave retires the session of a kind and moves its epoch on; End closes the terminal of a session left, once its
	// last answer is read and saved, when MoltenTerm can prove that is safe (Env.End).
	Leave func(ctx context.Context, kind string) LeaveResult
	End   func(ctx context.Context, kind string, blockId string) bool
	// Typing tells whether a message is being typed into the terminal, or its outcome is not known (Service.typingBlock).
	Typing func(blockId string) bool
	Facts  func(blockId string) TalkFacts
	// Pending is the newest request of any of his terminals; PendingOf is the one of a terminal.
	Pending   func() *PermissionAsk
	PendingOf func(blockId string) *PermissionAsk
	Answer    func(req PermitRequest) PermitResult
	Wait      func(d time.Duration)
	Now       func() time.Time
	Publish   func(rev int64)
	// Instance is this wavesrv's, for the revisions.
	Instance string
}

// tracked is a message whose answer is followed. kind is the session the answer comes from, and conversation where it
// shows: they differ for the answer that opens a brainstorm (AC-5), which the ordinary session wrote and the
// brainstorm's conversation shows. left: its session was left, so the answer is read to its end from block all the same
// and the session ends after it.
type tracked struct {
	id           string
	kind         string
	block        string
	conversation string
	// written: the conversation the message was written in, which the answer of a session left keeps for the page that
	// saves it.
	written string
	// tag: what the page said the message was written for; epoch: the session that took it (the epoch the service told).
	tag    string
	epoch  int64
	origin string
	// text: what the developer typed; sent: what his agent was given when that is more (TalkEntry.Sent).
	text   string
	sent   string
	sentAt int64
	turn   int
	// afterTurn and turnSource: the turns of the session that came before this message (TurnMark): its answer is a turn after
	// afterTurn, or afterTurn itself when afterReused says that turn held nothing yet. turn is the index of the answer once
	// one was read.
	afterTurn   int
	turnSource  string
	afterReused bool
	markdown    string
	stopped     bool
	left        bool
	// saved: the page saved the answer of a session left (or none needs to), so the session can end once it is final.
	saved bool
	final bool
}

// turnBeforeNext is the newest turn the answer of a message sent after this one cannot be, as the transcript's count of the
// reading named source puts it: the turn of this message's answer when that was read, else the turn it opens, the one after
// the count it was sent at, or that count's own turn when it held nothing yet and the message is written into it. A message
// typed while the one before has not opened its turn yet (his agent's stop hooks still run) would count that turn as its
// own otherwise. A turn that opens later is never taken for one the next message is written into: its answer is written
// after that message went too, and the clock cannot tell the two apart. 0: the count is not of that reading, or was not
// told.
func (tr *tracked) turnBeforeNext(source string) int {
	if source == "" || tr.turnSource != source {
		return 0
	}
	if tr.turn > 0 {
		return tr.turn
	}
	if tr.afterReused {
		return tr.afterTurn
	}
	return tr.afterTurn + 1
}

// countOfTheNext is the count of turns, and whether its newest turn is one the prompt is written into, that a message sent
// after tr is held to, given the count its own reading gave (afterTurn, afterReused) of the reading named source. It is
// raised to the turn tr's answer cannot be past. Two messages typed before the first one's prompt reached the transcript
// both read the count while its newest turn held nothing: the first is written into that turn, so when tr is unanswered, is
// itself marked as written into the count's own turn and the count has not moved, the next one loses the reuse and takes
// only the answer of a later turn, never tr's.
func (tr *tracked) countOfTheNext(source string, afterTurn int, afterReused bool) (int, bool) {
	turn := tr.turnBeforeNext(source)
	if turn > afterTurn || (turn == afterTurn && tr.afterReused && tr.turn == 0) {
		return turn, false
	}
	return afterTurn, afterReused
}

func (tr *tracked) writtenIn() string {
	if tr.conversation != ConversationLeft {
		return ""
	}
	return tr.written
}

// lane is the session of one kind as the talk knows it: the epoch the service last told, and its terminal.
type lane struct {
	epoch   int64
	blockId string
}

type Talk struct {
	env TalkEnv

	lock    sync.Mutex
	rev     int64
	convs   map[string][]TalkEntry
	shown   string
	state   TalkState
	counter int
	// A new message ends the wait of a message that did not leave yet.
	sendGen int
	// giving: the tries to give a message to his agent that are on their way, from before it is asked until the message is
	// followed or known untaken (trying). Nothing of a session left ends while one is; its requests are judged by what
	// the talk holds of their own terminal (FollowsBlock).
	giving int
	// lanes and tracks: the session of each kind, and the message of it whose answer is followed now (#3108).
	lanes  map[string]*lane
	tracks map[string]*tracked
	// lefts: the sessions left whose answer is still read, or not saved yet, by the id of the message.
	lefts map[string]*tracked
	// The message whose answer writes the state: after a failure nothing does, so its note stays until the developer
	// writes again. stateKind: the kind of the session of the last message, whose state it is.
	stateOwner string
	stateKind  string
	replayed   map[string]*tracked
	waiting    []*TalkWaiting
	returned   map[string]string
	// claimed: the text each claim of a field took (takeReturned), oldest first in claimOrder.
	claimed    map[string]string
	claimOrder []string
	lead       string
	leadResume string
	gone       bool
	lastAsk    string
	// The requests a window answered last: a late click on one of them is no news.
	answeredAsks []string
	approved     []AutoApproval
	// unseen: for each conversation, its answer that changed while no window showed that conversation. It is the
	// conversation's own: a window that shows another one never reads it, so it never takes it away (#3108).
	unseen  map[string]string
	windows map[string]time.Time
}

func MakeTalk(env TalkEnv) *Talk {
	if env.Now == nil {
		env.Now = time.Now
	}
	if env.Wait == nil {
		env.Wait = time.Sleep
	}
	return &Talk{
		env:      env,
		convs:    map[string][]TalkEntry{ConversationMain: {}, ConversationBrainstorm: {}, ConversationLeft: {}},
		shown:    ConversationMain,
		state:    IdleTalk,
		lanes:    map[string]*lane{},
		tracks:   map[string]*tracked{},
		lefts:    map[string]*tracked{},
		replayed: map[string]*tracked{},
		returned: map[string]string{},
		claimed:  map[string]string{},
		unseen:   map[string]string{},
		windows:  map[string]time.Time{},
	}
}

func (t *Talk) laneLocked(kind string) *lane {
	l := t.lanes[kind]
	if l == nil {
		l = &lane{}
		t.lanes[kind] = l
	}
	return l
}

// learnLocked keeps what a call of the service told of a kind's session: its epoch, and its terminal when it has one.
func (t *Talk) learnLocked(kind string, epoch int64, blockId string) {
	l := t.laneLocked(kind)
	if epoch > l.epoch {
		l.epoch = epoch
	}
	if blockId != "" && epoch >= l.epoch {
		l.blockId = blockId
	}
}

func (t *Talk) nowMs() int64 {
	return t.env.Now().UnixMilli()
}

// update runs fn under the lock and publishes the new revision when fn changed the talk.
func (t *Talk) update(fn func() bool) {
	rev, changed := t.updateLocked(fn)
	if changed && t.env.Publish != nil {
		t.env.Publish(rev)
	}
}

func (t *Talk) updateLocked(fn func() bool) (int64, bool) {
	t.lock.Lock()
	defer t.lock.Unlock()
	if !fn() {
		return t.rev, false
	}
	t.rev++
	return t.rev, true
}

func (t *Talk) read(fn func()) {
	t.lock.Lock()
	defer t.lock.Unlock()
	fn()
}

// View is the talk as it is now. The request his agent waits on is read from the broker as it is now, so that a card
// shows and goes in every window at once.
func (t *Talk) View() TalkView {
	var view TalkView
	t.read(func() { view = t.viewLocked() })
	view.Permission = t.pendingAmong(view.Blocks)
	return view
}

// pendingAmong is the newest request of his agents whose sessions are his now: a session left alone, whose terminal a
// human uses, asks in its own terminal.
func (t *Talk) pendingAmong(blocks []string) *PermissionAsk {
	if t.env.PendingOf == nil {
		if t.env.Pending == nil {
			return nil
		}
		return t.env.Pending()
	}
	var newest *PermissionAsk
	for _, blockId := range blocks {
		ask := t.env.PendingOf(blockId)
		if ask != nil && (newest == nil || ask.At > newest.At) {
			newest = ask
		}
	}
	return newest
}

// blocksLocked: the terminals of his current sessions and of the sessions left whose answer is still read.
func (t *Talk) blocksLocked() []string {
	first := t.laneLocked(t.shown).blockId
	set := map[string]bool{}
	for _, l := range t.lanes {
		if l.blockId != "" {
			set[l.blockId] = true
		}
	}
	for _, tr := range t.lefts {
		if tr.block != "" {
			set[tr.block] = true
		}
	}
	delete(set, first)
	rest := make([]string, 0, len(set))
	for blockId := range set {
		rest = append(rest, blockId)
	}
	slices.Sort(rest)
	if first == "" {
		return rest
	}
	return append([]string{first}, rest...)
}

// Follows tells whether anything of the terminal is in flight for the talk, for the close and the release of a terminal
// left: a message is on its way to his agent (any try, since the terminal it takes is not known before its result), or
// FollowsBlock. A terminal that follows is never closed nor given back (#3108).
func (t *Talk) Follows(blockId string) bool {
	var giving bool
	t.read(func() { giving = t.giving > 0 })
	return giving || t.FollowsBlock(blockId)
}

// FollowsBlock tells whether the talk holds something of this very terminal: a message is being typed into it, the answer
// of a message of it is followed, or an answer of a session left is not saved yet. A message on its way to some other
// terminal is nothing of this one: the request of a terminal left that nobody follows is an orphan's, whatever else the
// talk is doing, and the ones that follow are still answered in his window, as before it was left (#3108).
func (t *Talk) FollowsBlock(blockId string) bool {
	var follows bool
	t.read(func() {
		for _, tr := range t.lefts {
			if tr.block == blockId {
				follows = true
				return
			}
		}
		for _, tr := range t.tracks {
			if tr.block == blockId && !tr.stopped {
				follows = true
				return
			}
		}
	})
	return follows || (t.env.Typing != nil && t.env.Typing(blockId))
}

// trying marks a try to give a message to his agent as on its way, until the returned func is called: it is called once
// the message is followed, or known untaken.
func (t *Talk) trying() func() {
	t.read(func() { t.giving++ })
	return func() { t.read(func() { t.giving-- }) }
}

func (t *Talk) viewLocked() TalkView {
	shown := t.laneLocked(t.shown)
	view := TalkView{
		Rev:            t.rev,
		Instance:       t.env.Instance,
		Conversation:   t.shown,
		Main:           append([]TalkEntry{}, t.convs[ConversationMain]...),
		Brainstorm:     append([]TalkEntry{}, t.convs[ConversationBrainstorm]...),
		Left:           append([]TalkEntry{}, t.convs[ConversationLeft]...),
		State:          t.state,
		Lead:           t.lead,
		LeadResume:     t.leadResume,
		PermissionGone: t.gone,
		Approved:       append([]AutoApproval{}, t.approved...),
		Unseen:         t.unseen[t.shown],
		BlockId:        shown.blockId,
		Blocks:         t.blocksLocked(),
		Epoch:          shown.epoch,
	}
	if t.state.Where != nil {
		where := *t.state.Where
		view.State.Where = &where
	}
	for _, w := range t.waiting {
		view.Waiting = append(view.Waiting, *w)
	}
	if len(t.returned) > 0 {
		view.Returned = map[string]string{}
		for k, v := range t.returned {
			view.Returned[k] = v
		}
	}
	for _, key := range []string{ConversationMain, ConversationBrainstorm} {
		if t.inFlightLocked(key) {
			view.InFlight = append(view.InFlight, key)
		}
	}
	return view
}

func (t *Talk) inFlightLocked(key string) bool {
	for _, w := range t.waiting {
		if w.Conversation == key {
			return true
		}
	}
	for _, tr := range t.tracks {
		if !tr.stopped && tr.conversation == key {
			return true
		}
	}
	return false
}

func (t *Talk) nextId(prefix string) string {
	t.counter++
	return fmt.Sprintf("%s%d", prefix, t.counter)
}

func validConversation(key string) bool {
	return key == ConversationMain || key == ConversationBrainstorm
}

func cleanOrigin(origin string) string {
	if len(origin) > maxOriginLen {
		return ""
	}
	return origin
}

func capEntries(entries []TalkEntry) []TalkEntry {
	if len(entries) <= maxEntries {
		return entries
	}
	return entries[len(entries)-maxEntries:]
}

func (t *Talk) appendLocked(key string, entry TalkEntry) {
	t.convs[key] = capEntries(append(t.convs[key], entry))
}

// upsertAnswerLocked puts what he has written so far of the answer to message id in conversation key; the first
// reading adds it after the message. False when nothing changed.
func (t *Talk) upsertAnswerLocked(key string, entry TalkEntry) bool {
	entries := t.convs[key]
	for i := range entries {
		if entries[i].Role != RoleBrokk || entries[i].Id != entry.Id {
			continue
		}
		same := entries[i]
		if same.Markdown == entry.Markdown && same.Final == entry.Final && same.Turn == entry.Turn && same.Cut == entry.Cut {
			return false
		}
		entries[i] = entry
		return true
	}
	t.appendLocked(key, entry)
	return true
}

// windowOpenLocked: a window shows the talk open now (AC25: his line under the square is for an answer nobody saw).
func (t *Talk) windowOpenLocked() bool {
	now := t.env.Now()
	for origin, at := range t.windows {
		if now.Sub(at) < windowOpenFor {
			return true
		}
		delete(t.windows, origin)
	}
	return false
}

// keepAnswerLocked writes a reading of his answer to the message tracked in its conversation.
func (t *Talk) keepAnswerLocked(tr *tracked, reply Reply, final bool) bool {
	changed := reply.Markdown != tr.markdown
	tr.markdown = reply.Markdown
	if reply.Index != 0 {
		tr.turn = reply.Index
	}
	at := reply.At
	if at == 0 {
		at = t.nowMs()
	}
	wrote := t.upsertAnswerLocked(tr.conversation, TalkEntry{
		Id: tr.id, Role: RoleBrokk, Markdown: tr.markdown, Turn: tr.turn, At: at, Final: final, Origin: tr.origin, Conversation: tr.writtenIn(),
	})
	// Nobody saw it when no window is open, and when the window shows the other conversation: it waits for the window
	// that shows this one, and a new talk does not begin over it.
	if changed && tr.conversation != ConversationLeft && (tr.conversation != t.shown || !t.windowOpenLocked()) {
		t.unseen[tr.conversation] = tr.id
	}
	return wrote
}

// finishLocked: his agent is done with the message; what was read of its answer will not change.
func (t *Talk) finishLocked(tr *tracked) bool {
	if tr.markdown == "" {
		return false
	}
	return t.upsertAnswerLocked(tr.conversation, TalkEntry{
		Id: tr.id, Role: RoleBrokk, Markdown: tr.markdown, Turn: tr.turn, At: t.nowMs(), Final: true, Origin: tr.origin, Conversation: tr.writtenIn(),
	})
}

// Op applies one of the window's moves and returns the talk after it.
func (t *Talk) Op(req TalkOpRequest) (TalkOpResult, error) {
	var text string
	switch req.Op {
	case TalkOpCancel:
		t.cancelQueued()
	case TalkOpClear:
		t.clearNote()
	case TalkOpTake:
		if len(req.Key) > maxOriginLen {
			return TalkOpResult{}, fmt.Errorf("the claim is too long")
		}
		text = t.takeReturned(req.Conversation, req.Key)
	case TalkOpSwitch:
		if !validConversation(req.Conversation) {
			return TalkOpResult{}, fmt.Errorf("unknown conversation %q", req.Conversation)
		}
		t.switchConversation(req.Conversation, req.Carry, req.Fresh)
	case TalkOpShow:
		if len(req.Turns) > maxKeptTurns {
			req.Turns = req.Turns[len(req.Turns)-maxKeptTurns:]
		}
		t.showConversation(req.Turns)
	case TalkOpLocal:
		t.addLocalLine(req.Text)
	case TalkOpStop:
		t.leaveKind(ConversationBrainstorm, true, req.Epoch)
	case TalkOpLeave:
		if !validConversation(req.Conversation) {
			return TalkOpResult{}, fmt.Errorf("unknown conversation %q", req.Conversation)
		}
		t.leaveKind(req.Conversation, req.Detach, req.Epoch)
	case TalkOpSaved:
		t.savedLeft(req.Key)
	case TalkOpAttach:
		t.attachLeft(req.Key)
	case TalkOpReturn:
		t.returnWaiting(req.Conversation)
	case TalkOpReplay:
		t.replayStep(req.Key, req.You, req.Markdown, req.Turn, req.Final, cleanOrigin(req.Origin))
	case TalkOpLead:
		if len(req.Text) > maxLeadLength {
			return TalkOpResult{}, fmt.Errorf("the lead is too long")
		}
		if len(req.Resume) > maxOriginLen {
			return TalkOpResult{}, fmt.Errorf("the file of the lead is too long")
		}
		t.update(func() bool {
			if t.lead == req.Text && t.leadResume == req.Resume {
				return false
			}
			t.lead, t.leadResume = req.Text, req.Resume
			return true
		})
	case TalkOpWindow:
		t.windowOpen(cleanOrigin(req.Origin), req.Open, req.Begin)
	default:
		return TalkOpResult{}, fmt.Errorf("unknown talk op %q", req.Op)
	}
	return TalkOpResult{Text: text, View: t.View()}, nil
}

// windowOpen: a page's talk window opened (and stays open) or folded. The developer looks: his line goes. begin: the
// window opened by the developer's own gesture, which begins a new talk when the ordinary one has nothing in progress.
func (t *Talk) windowOpen(origin string, open bool, begin bool) {
	if origin == "" {
		return
	}
	began := false
	t.update(func() bool {
		if !open {
			delete(t.windows, origin)
			return false
		}
		changed := false
		// Decided before this window counts as open, and before it takes his line away: another window already open, or
		// an answer nobody saw, keeps the talk as it is.
		if begin && t.mayBeginLocked() {
			t.beginLocked()
			began, changed = true, true
		}
		t.windows[origin] = t.env.Now()
		// The window shows the conversation on screen: only its line goes, never another conversation's.
		if t.unseen[t.shown] == "" {
			return changed
		}
		delete(t.unseen, t.shown)
		return true
	})
	if began {
		t.leaveKind(ConversationMain, false, 0)
	}
}

// mayBeginLocked: a new ordinary talk may begin. Nothing begins while a message waits, goes, is answered, asks the
// developer something, has an answer nobody read, or while a window shows the talk open (#3108, AC-3). A talk with
// nothing in it has nothing to begin.
func (t *Talk) mayBeginLocked() bool {
	if t.shown != ConversationMain || t.windowOpenLocked() || len(t.waiting) > 0 || t.unseen[ConversationMain] != "" {
		return false
	}
	switch t.state.Phase {
	case PhaseIdle, PhaseAnswered, PhaseNoReply, PhaseFailed, PhaseNoAgent, PhaseAgentMissing:
	default:
		return false
	}
	if _, kept := t.returned[ConversationMain]; kept {
		return false
	}
	for _, tr := range t.tracks {
		if !tr.stopped && (tr.kind == ConversationMain || tr.conversation == ConversationMain) {
			return false
		}
	}
	main := t.laneLocked(ConversationMain)
	if main.blockId != "" && t.env.PendingOf != nil && t.env.PendingOf(main.blockId) != nil {
		return false
	}
	return len(t.convs[ConversationMain]) > 0 || main.blockId != ""
}

// beginLocked empties the ordinary talk: the window shows nothing of the one before.
func (t *Talk) beginLocked() {
	t.convs[ConversationMain] = nil
	t.state, t.stateOwner, t.stateKind = IdleTalk, "", ""
	t.approved = nil
	t.gone = false
	delete(t.unseen, ConversationMain)
}

// clearNote: the developer writes again, and the note of a failed message goes. An answer still coming is not touched,
// nor a message waiting for him (#2284).
func (t *Talk) clearNote() {
	t.update(func() bool {
		if len(t.waiting) > 0 || t.stateOwner != "" || t.state.Phase == PhaseIdle {
			return false
		}
		t.state = IdleTalk
		return true
	})
}

// giveBackLocked: the message w leaves the queue and its text goes back to its field. A message being typed is not given
// back: its outcome is not known, and the drain that types it decides when it knows (recalled).
func (t *Talk) giveBackLocked(w *TalkWaiting) {
	if w.typing {
		w.recalled = true
		return
	}
	t.giveBackTextLocked(w.Conversation, w.Text)
}

// giveBackTextLocked keeps a text for the field of a conversation until a field takes it (takeReturned): what a switch, a
// fresh conversation or a window that opens does never reaches it.
func (t *Talk) giveBackTextLocked(conversation string, text string) {
	if before, ok := t.returned[conversation]; ok {
		t.returned[conversation] = before + "\n" + text
		return
	}
	t.returned[conversation] = text
}

// restartWaitLocked: the waiting messages went or were given back, and a new wait starts for those left. Returns the
// drain to start, if any.
func (t *Talk) restartWaitLocked() func() {
	t.sendGen++
	if len(t.waiting) == 0 {
		if t.state.Phase == PhaseQueued {
			t.state = IdleTalk
		}
		return nil
	}
	gen := t.sendGen
	return func() { go t.drain(gen, false) }
}

// cancelQueued: the developer's Cancel on the waiting message of the conversation on screen; its text goes back to
// the field. A message waiting in the other conversation still goes (#2285).
func (t *Talk) cancelQueued() {
	var start func()
	t.update(func() bool {
		at := -1
		for i, w := range t.waiting {
			if w.Conversation == t.shown {
				at = i
				break
			}
		}
		if at < 0 {
			return false
		}
		mine := t.waiting[at]
		t.waiting = append(t.waiting[:at:at], t.waiting[at+1:]...)
		t.giveBackLocked(mine)
		start = t.restartWaitLocked()
		return true
	})
	if start != nil {
		start()
	}
}

// returnWaiting: the developer moved to another brainstorm (#2285); a message still waiting from the one left comes
// back to the field.
func (t *Talk) returnWaiting(key string) {
	var start func()
	t.update(func() bool {
		var kept []*TalkWaiting
		returned := false
		for _, w := range t.waiting {
			if w.Conversation == key {
				t.giveBackLocked(w)
				returned = true
				continue
			}
			kept = append(kept, w)
		}
		if !returned {
			return false
		}
		t.waiting = kept
		start = t.restartWaitLocked()
		return true
	})
	if start != nil {
		start()
	}
}

// takeReturned: a field takes the text given back to a conversation (the one on screen when none is named): it leaves the
// talk with the page that took it, and no other page gets it. The page names its claim: asked again with the same claim,
// which it does when the answer did not reach it (a call that timed out after wavesrv did its part), it gets the same text
// again, so a text given back is never lost on the way to a field (#3108).
func (t *Talk) takeReturned(conversation string, claim string) string {
	var text string
	t.update(func() bool {
		if claim != "" {
			if kept, ok := t.claimed[claim]; ok {
				text = kept
				return false
			}
		}
		if conversation == "" {
			conversation = t.shown
		}
		held, ok := t.returned[conversation]
		if !ok {
			return false
		}
		delete(t.returned, conversation)
		text = held
		if claim != "" {
			t.keepClaimLocked(claim, held)
		}
		return true
	})
	return text
}

// keepClaimLocked remembers the text a claim took, for the same claim asked again; the oldest claims are forgotten past
// maxClaims.
func (t *Talk) keepClaimLocked(claim string, text string) {
	if len(t.claimOrder) >= maxClaims {
		delete(t.claimed, t.claimOrder[0])
		t.claimOrder = t.claimOrder[1:]
	}
	t.claimed[claim] = text
	t.claimOrder = append(t.claimOrder, claim)
}

// attachLeft puts the exchange of a message of a session left, which the page just saved in the brainstorm on screen (the
// brainstorm it was written for was opened again meanwhile), in that brainstorm's conversation, at its place by time and
// once (#3108): the conversation the window shows was read from the brainstorm before the answer came, and holds nothing
// of it. What is still coming of the answer lands there from now on.
func (t *Talk) attachLeft(id string) {
	if id == "" {
		return
	}
	t.update(func() bool {
		if t.shown != ConversationBrainstorm {
			return false
		}
		var moved, rest []TalkEntry
		for _, entry := range t.convs[ConversationLeft] {
			if entry.Id == id && entry.Conversation == ConversationBrainstorm {
				moved = append(moved, entry)
				continue
			}
			rest = append(rest, entry)
		}
		if len(moved) == 0 {
			return false
		}
		t.convs[ConversationLeft] = rest
		for _, entry := range moved {
			entry.Conversation = ""
			t.insertByTimeLocked(ConversationBrainstorm, entry)
		}
		if tr := t.lefts[id]; tr != nil && tr.conversation == ConversationLeft {
			tr.conversation = ConversationBrainstorm
		}
		return true
	})
}

// insertByTimeLocked puts entry in the conversation after the last one that is not newer, unless one of the same message
// and role is there already.
func (t *Talk) insertByTimeLocked(key string, entry TalkEntry) {
	entries := t.convs[key]
	for _, held := range entries {
		if held.Id == entry.Id && held.Role == entry.Role {
			return
		}
	}
	at := len(entries)
	for at > 0 && entries[at-1].At > entry.At {
		at--
	}
	entries = append(entries[:at:at], append([]TalkEntry{entry}, entries[at:]...)...)
	t.convs[key] = capEntries(entries)
}

// switchConversation: the window moves to another conversation (FR-BOSS-010 AC24, #2285); `key`'s comes back as it was
// left, or empty with fresh. carry names a message whose exchange moves with it (his answer that opened the brainstorm).
func (t *Talk) switchConversation(key string, carry string, fresh bool) {
	t.update(func() bool {
		current := t.shown
		if key == current {
			return false
		}
		var carried, rest []TalkEntry
		for _, entry := range t.convs[current] {
			if carry != "" && entry.Id == carry {
				carried = append(carried, entry)
				continue
			}
			rest = append(rest, entry)
		}
		if len(carried) > 0 {
			for _, tr := range append(t.followedLocked(), t.replayedLocked()...) {
				if tr.id == carry {
					tr.conversation = key
				}
			}
		}
		next := t.convs[key]
		if fresh {
			// What is still answered in the conversation this one replaces is no part of the new one: it is the one
			// left's, and shows nowhere (#3108).
			for _, tr := range t.followedLocked() {
				if tr.conversation == key && tr.id != carry && !tr.stopped {
					t.detachLocked(tr)
				}
			}
			next = nil
		}
		t.convs[current] = append([]TalkEntry{}, rest...)
		t.convs[key] = capEntries(append(append([]TalkEntry{}, next...), carried...))
		t.shown = key
		// A fresh conversation holds nothing of the old. Otherwise the answer nobody read there stays unread until a window
		// says it shows that conversation (windowOpen): the window that moved here may be folding, and that is told after
		// the move, so a window counted as open now proves nothing about what it saw (#3108).
		if fresh {
			delete(t.unseen, key)
		}
		return true
	})
}

func (t *Talk) replayedLocked() []*tracked {
	rtn := make([]*tracked, 0, len(t.replayed))
	for _, tr := range t.replayed {
		rtn = append(rtn, tr)
	}
	return rtn
}

// showConversation: the conversation of a brainstorm the developer moved to (#2248) takes the place of the one on screen,
// each line as it was kept, complete and offering nothing. A message of this conversation still answered stays after it.
func (t *Talk) showConversation(turns []KeptTurn) {
	t.update(func() bool {
		var entries []TalkEntry
		id := ""
		answered := map[string]bool{}
		for _, turn := range turns {
			switch turn.Role {
			case RoleYou:
				id = t.nextId("saved")
				entries = append(entries, TalkEntry{Id: id, Role: RoleYou, Text: turn.Text, At: turn.At})
			case RoleBrokk:
				answerId := id
				if answerId == "" || answered[answerId] {
					answerId = t.nextId("saved")
				}
				answered[answerId] = true
				entries = append(entries, TalkEntry{Id: answerId, Role: RoleBrokk, Markdown: turn.Text, At: turn.At, Final: true, Still: true})
			}
		}
		for _, live := range t.followedLocked() {
			if live.stopped || live.conversation != t.shown {
				continue
			}
			entries = append(entries, TalkEntry{Id: live.id, Role: RoleYou, Text: live.text, Sent: live.sent, At: live.sentAt, Taken: true, Origin: live.origin})
			if live.markdown != "" {
				entries = append(entries, TalkEntry{Id: live.id, Role: RoleBrokk, Markdown: live.markdown, Turn: live.turn, At: t.nowMs(), Origin: live.origin})
			}
		}
		t.convs[t.shown] = capEntries(entries)
		delete(t.unseen, t.shown)
		return true
	})
}

// addLocalLine: a line of his that MoltenTerm says for him, with no message behind it (the brainstorm's opening, #2246).
func (t *Talk) addLocalLine(text string) {
	if text == "" || len(text) > maxLeadLength {
		return
	}
	t.update(func() bool {
		t.appendLocked(t.shown, TalkEntry{Id: t.nextId("local"), Role: RoleBrokk, Markdown: text, At: t.nowMs(), Final: true, Still: true})
		return true
	})
}

// followedLocked lists the messages whose answers are followed now: each kind's current one, and those of the sessions
// left that are still read.
func (t *Talk) followedLocked() []*tracked {
	rtn := make([]*tracked, 0, len(t.tracks)+len(t.lefts))
	for _, tr := range t.tracks {
		rtn = append(rtn, tr)
	}
	for _, tr := range t.lefts {
		if t.tracks[tr.kind] != tr {
			rtn = append(rtn, tr)
		}
	}
	return rtn
}

// detachLocked moves the exchange of a message into the conversation of the answers left: it shows in no window, and
// the page that sent the message still hears its answer there, to save it (#3108).
func (t *Talk) detachLocked(tr *tracked) {
	if tr.conversation == ConversationLeft {
		return
	}
	var moved []TalkEntry
	var rest []TalkEntry
	for _, entry := range t.convs[tr.conversation] {
		if entry.Id == tr.id {
			entry.Conversation = tr.written
			moved = append(moved, entry)
			continue
		}
		rest = append(rest, entry)
	}
	t.convs[tr.conversation] = rest
	t.convs[ConversationLeft] = capEntries(append(t.convs[ConversationLeft], moved...))
	tr.conversation = ConversationLeft
}

// savedLeft: the page that sent a message has saved its final answer (a brainstorm's turn). Once the answer is final and
// its session was left, the session ends (AC-7, AC-9); the exchange goes from the conversation of the answers left.
func (t *Talk) savedLeft(id string) {
	if id == "" {
		return
	}
	var end *tracked
	t.update(func() bool {
		tr := t.lefts[id]
		if tr == nil {
			for _, other := range t.tracks {
				if other.id == id {
					tr = other
				}
			}
		}
		changed := false
		if tr != nil {
			tr.saved = true
			if tr.left && tr.final {
				delete(t.lefts, id)
				end, changed = tr, true
			}
		}
		kept := t.convs[ConversationLeft][:0:0]
		for _, entry := range t.convs[ConversationLeft] {
			if entry.Id != id {
				kept = append(kept, entry)
			}
		}
		if len(kept) != len(t.convs[ConversationLeft]) {
			changed = true
		}
		t.convs[ConversationLeft] = kept
		return changed
	})
	// Aside, as leaveKind does: the close can wait for the agent, and the page's next message must not wait for it.
	if end != nil {
		go t.endLeft(end.kind, end.block)
	}
}

// staleLeave: a window says it leaves the session of epoch, which is no longer the one of the kind (another window
// left it already, and a message may have started the next): it leaves nothing. 0 names no epoch.
func (t *Talk) staleLeave(kind string, epoch int64) bool {
	if epoch == 0 {
		return false
	}
	stale := false
	t.read(func() {
		l := t.lanes[kind]
		stale = l != nil && l.epoch != 0 && l.epoch != epoch
	})
	return stale
}

// leaveKind: the developer is done with the session of a conversation's kind: the brainstorm closed, another opened, a
// new talk begun (#3108). It is no longer his, so no message reaches it and the next one starts another; a message
// still waiting for it goes back to its field. The answer still coming is read to its end, as one of a session left
// (detach: the conversation it was in is replaced on screen, so it shows nowhere), and the session ends after it. With
// no answer coming it ends at once.
func (t *Talk) leaveKind(kind string, detach bool, epoch int64) {
	if t.staleLeave(kind, epoch) {
		return
	}
	var followed, before *tracked
	t.update(func() bool {
		tr := t.tracks[kind]
		before = tr
		if tr == nil {
			return false
		}
		switch {
		case !tr.stopped:
			followed = tr
		case tr.final && kind == ConversationBrainstorm && !tr.saved:
			// Its answer is complete, but the page has not saved it yet: the session waits for that.
			followed = tr
		default:
			return false
		}
		tr.left = true
		t.lefts[tr.id] = tr
		return true
	})
	var result LeaveResult
	if t.env.Leave != nil {
		ctx, cancel := context.WithTimeout(context.Background(), findTimeout)
		result = t.env.Leave(ctx, kind)
		cancel()
	}
	if result.Failed {
		t.update(func() bool {
			if followed == nil {
				return false
			}
			followed.left = false
			delete(t.lefts, followed.id)
			return true
		})
		return
	}
	var (
		start   func()
		blockId string
	)
	t.update(func() bool {
		l := t.laneLocked(kind)
		if result.Epoch > l.epoch {
			l.epoch = result.Epoch
		}
		blockId = result.BlockId
		if blockId == "" {
			blockId = l.blockId
		}
		l.blockId = ""
		// A message taken by this very session while the leave was on its way was tracked as the kind's current one, the
		// talk not knowing yet that the session was left: it is a message of the session left all the same (#3108). A message
		// the talk followed before the leave began is no such message: it was settled above, or finished.
		if late := t.tracks[kind]; late != nil && late != before && late.epoch != 0 && late.epoch < result.Epoch {
			late.left = true
			t.lefts[late.id] = late
			delete(t.tracks, kind)
			if late.block == "" {
				late.block = blockId
			}
			t.detachLocked(late)
			if t.stateOwner == late.id {
				t.stateOwner = ""
			}
		}
		if followed != nil {
			if followed.block == "" {
				followed.block = blockId
			}
			if t.tracks[kind] == followed {
				delete(t.tracks, kind)
			}
			if detach {
				t.detachLocked(followed)
			}
			if t.stateOwner == followed.id {
				t.stateOwner = ""
			}
		}
		// The state of the last message was that session's: nothing of it stays on screen.
		if t.stateKind == kind {
			t.state, t.stateOwner, t.stateKind = IdleTalk, "", ""
		}
		var kept []*TalkWaiting
		for _, w := range t.waiting {
			if w.Conversation == kind {
				t.giveBackLocked(w)
				continue
			}
			kept = append(kept, w)
		}
		if len(kept) != len(t.waiting) {
			t.waiting = kept
			start = t.restartWaitLocked()
		}
		return true
	})
	if start != nil {
		start()
	}
	if followed == nil && blockId != "" {
		go t.endLeft(kind, blockId)
	}
}

// afterFollow: the answer of a message is complete. When its session was left, the session ends after it; a brainstorm's
// ends once its page has saved that answer (savedLeft), never before: the answer would be lost.
func (t *Talk) afterFollow(tr *tracked) {
	var end bool
	t.update(func() bool {
		if _, kept := t.lefts[tr.id]; !kept || !tr.left || (tr.kind == ConversationBrainstorm && !tr.saved) {
			return false
		}
		delete(t.lefts, tr.id)
		// Only a brainstorm's answer has a page that saves it: the others are kept for no one.
		if tr.kind != ConversationBrainstorm {
			t.dropLeftEntriesLocked(tr.id)
		}
		end = true
		return true
	})
	if end {
		t.endLeft(tr.kind, tr.block)
	}
}

func (t *Talk) dropLeftEntriesLocked(id string) {
	kept := t.convs[ConversationLeft][:0:0]
	for _, entry := range t.convs[ConversationLeft] {
		if entry.Id != id {
			kept = append(kept, entry)
		}
	}
	t.convs[ConversationLeft] = kept
}

// endLeft asks for the terminal of a session left to be closed: the service does it only when it can prove nothing of a
// human is in it and its agent is at rest.
func (t *Talk) endLeft(kind string, blockId string) {
	defer func() {
		panichandler.PanicHandler("molten:brokksession:endleft", recover())
	}()
	if t.env.End == nil || blockId == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), endTimeout)
	defer cancel()
	t.env.End(ctx, kind, blockId)
}

// replayStep: the scripted replay of a brainstorm (dev and local builds, #2246): a message and what he answers to it
// so far, read the way a real answer is. Nothing reaches his session.
func (t *Talk) replayStep(key string, you string, markdown string, turn int, final bool, origin string) {
	if key == "" {
		return
	}
	t.update(func() bool {
		tr := t.replayed[key]
		if tr == nil {
			tr = &tracked{id: t.nextId("replay"), conversation: t.shown, origin: origin, text: you, sentAt: t.nowMs(), turn: turn, stopped: true}
			t.replayed[key] = tr
			t.appendLocked(tr.conversation, TalkEntry{Id: tr.id, Role: RoleYou, Text: you, At: t.nowMs(), Origin: origin})
		}
		t.keepAnswerLocked(tr, Reply{Status: ReplyAnswer, Markdown: markdown, Index: turn, At: t.nowMs()}, final)
		return true
	})
}

// Permit gives the developer's answer to the request on screen, for that request alone; a request that was over says
// so in every window.
func (t *Talk) Permit(req PermitRequest) PermitResult {
	status := PermitResult{Status: PermitGone}
	if t.env.Answer != nil {
		status = t.env.Answer(req)
	}
	t.update(func() bool {
		switch status.Status {
		case PermitAnswered:
			t.answeredAsks = append(t.answeredAsks, req.Id)
			if len(t.answeredAsks) > maxAnsweredAsks {
				t.answeredAsks = t.answeredAsks[len(t.answeredAsks)-maxAnsweredAsks:]
			}
			t.gone = false
			return true
		case PermitGone:
			// A request a window just answered is over for the others too, not answered elsewhere: a second window's
			// click right after it says nothing.
			if slices.Contains(t.answeredAsks, req.Id) {
				return false
			}
			t.gone = true
			return true
		}
		// An answer that was not valid leaves the request waiting as it was.
		return false
	})
	return status
}

// AsksChanged: his agent's request came or went (the broker's own news): every window shows it at once.
func (t *Talk) AsksChanged() {
	var blocks []string
	t.read(func() { blocks = t.blocksLocked() })
	ask := t.pendingAmong(blocks)
	t.update(func() bool {
		if ask != nil && ask.Id != t.lastAsk {
			t.lastAsk = ask.Id
			t.gone = false
		}
		return true
	})
}

func (t *Talk) keepApprovalsLocked(reply *Reply) bool {
	if reply == nil {
		return false
	}
	before := t.approved
	t.approved = recentApprovals(withApprovals(t.approved, reply.Approved), t.env.Now())
	return !slices.Equal(before, t.approved)
}

// recentApprovals keeps the approvals of the last autoApprovalKeep, at most maxAutoApprovals, as the broker does.
func recentApprovals(approved []AutoApproval, now time.Time) []AutoApproval {
	since := now.Add(-autoApprovalKeep).UnixMilli()
	rtn := make([]AutoApproval, 0, len(approved))
	for _, a := range approved {
		if a.At >= since {
			rtn = append(rtn, a)
		}
	}
	if len(rtn) > maxAutoApprovals {
		rtn = rtn[len(rtn)-maxAutoApprovals:]
	}
	return rtn
}

// facts is what the agent of a kind's current session does now.
func (t *Talk) facts(kind string) TalkFacts {
	var blockId string
	t.read(func() { blockId = t.laneLocked(kind).blockId })
	return t.factsOf(blockId)
}

func (t *Talk) factsOf(blockId string) TalkFacts {
	if blockId == "" || t.env.Facts == nil {
		return TalkFacts{}
	}
	return t.env.Facts(blockId)
}
