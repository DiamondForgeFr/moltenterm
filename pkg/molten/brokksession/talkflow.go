// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// The way of a message (FR-BOSS-009, AC15, AC23, #2028, #2033, #2257, #2284): it goes to his session, waits for him
// while his prompt is taken, and his answer is read from his transcript until his agent is done with it. A message sent
// while he is still answering never loses the first answer: when his agent cannot take it, the first answer keeps
// coming in; when it takes it, the first answer is read to its end, by its turn, before the second is followed.
//
// Each conversation has a session of its own (FR-BOSS-017, #3108): a message goes to the session of the conversation it
// was written in, and its answer is followed there. A session left is read to the end of its last answer, which never
// lands in the conversation that follows.

// leftState is what a message does not reach: the session it was written for was left since.
var leftState = TalkState{Phase: PhaseFailed, Reason: ReasonLeft}

// Say gives the message to his session, starting it when it does not exist, then follows his answer. Returns what came
// of the message. The calls use a context of their own: a window that closes meanwhile never cuts a message short.
func (t *Talk) Say(req TalkSayRequest) TalkState {
	typed := strings.TrimSpace(req.Text)
	origin := cleanOrigin(req.Origin)
	tag := cleanTag(req.Tag)
	var (
		gen          int
		lead         string
		resume       string
		conversation string
		epoch        int64
		state        TalkState
		joined       bool
		refused      bool
	)
	t.update(func() bool {
		conversation = t.shown
		known := t.laneLocked(conversation).epoch
		// The message was written for a conversation, and a session of it: when the talk moved on or the session was
		// left since, it goes nowhere and stays in its field (#3108).
		if (req.Conversation != "" && req.Conversation != conversation) || (req.Epoch != 0 && known != 0 && req.Epoch != known) {
			refused, state = true, leftState
			return false
		}
		// The epoch just checked is the one the message is given with: a leave that comes after the check must make the
		// session refuse it, never have it start the session that follows.
		epoch = known
		if epoch == 0 {
			epoch = req.Epoch
		}
		// A message already waits for him (#2284): this one joins the one of its own conversation, and both go together
		// once he is free; in the other conversation it waits after it (#2285).
		if len(t.waiting) > 0 {
			joined = true
			for _, w := range t.waiting {
				if w.Conversation == conversation {
					w.Text = joinQueued(w.Text, typed)
					state = t.state
					return true
				}
			}
			t.waiting = append(t.waiting, &TalkWaiting{Text: typed, Since: t.nowMs(), Conversation: conversation, lead: t.lead, resume: t.leadResume, origin: origin, tag: tag})
			state = t.state
			return true
		}
		lead, resume = t.lead, t.leadResume
		t.sendGen++
		gen = t.sendGen
		t.stateOwner = ""
		t.stateKind = conversation
		t.state = TalkState{Phase: PhaseSending}
		return true
	})
	if refused || joined {
		return state
	}
	text := withLead(lead, typed)
	var existing Result
	if t.env.Lookup != nil {
		existing = t.env.Lookup(context.Background(), conversation)
	}
	stale := false
	t.update(func() bool {
		t.learnLocked(conversation, existing.Epoch, existing.BlockId)
		if epoch == 0 {
			epoch = existing.Epoch
		}
		if gen != t.sendGen {
			stale, state = true, t.state
			return false
		}
		if existing.Status != StatusNone {
			return false
		}
		t.state = TalkState{Phase: PhaseStarting}
		return true
	})
	if stale {
		return state
	}
	sentAt := t.nowMs() - sentSlack.Milliseconds()
	// From before his agent is asked until the message is followed or known untaken: a session left is not closed over it.
	tried := t.trying()
	defer tried()
	state, result := t.give(req, text, conversation, epoch, resume)
	var (
		takeGen int
		take    bool
		drain   bool
	)
	t.update(func() bool {
		if gen != t.sendGen {
			// Another message started, or the session was left, while this try was on its way, and his agent took this one:
			// it went, so it shows, followed as the message of the session that took it. Not taken, it stays in its field.
			take, takeGen = state.Phase == PhaseAnswering, t.sendGen
			return false
		}
		switch state.Phase {
		case PhaseBusy:
			// His agent was busy: the message waits in his talk window, and goes by itself once he is free (#2257,
			// #2284). The lead stays for the try that is taken.
			t.waiting = append(t.waiting, &TalkWaiting{Text: typed, Since: t.nowMs(), Conversation: conversation, lead: lead, resume: resume, origin: origin, tag: tag})
			state = queuedOf(state)
			t.state = state
			drain = true
		case PhaseAnswering:
			if t.lead == lead {
				t.lead, t.leadResume = "", ""
			}
			take, takeGen = true, gen
		default:
			// The first answer, if one is still coming, keeps coming: nothing was taken.
			t.state = state
		}
		return true
	})
	if drain {
		go t.drain(gen, req.ClearPrompt)
	}
	if take {
		t.takeOver(typed, text, sentAt, state, takeGen, conversation, origin, tag, result)
	}
	return state
}

func cleanTag(tag string) string {
	if len(tag) > maxTagLen {
		return ""
	}
	return tag
}

// give is one try at giving the message to the session of its kind, of the epoch the caller checked: it is never read
// again here, so that a leave since the check makes the session refuse the message. The result tells which terminal and
// which epoch of the session took it.
func (t *Talk) give(req TalkSayRequest, text string, kind string, epoch int64, resume string) (TalkState, Result) {
	if t.env.Say == nil {
		return talkStateOf(nil), Result{}
	}
	ctx, cancel := context.WithTimeout(context.Background(), sayTimeout)
	defer cancel()
	result := t.env.Say(ctx, Request{WorkspaceId: req.WorkspaceId, Name: req.Name, Text: text, Kind: kind, Epoch: epoch, ClearPrompt: req.ClearPrompt, Resume: resume})
	t.read(func() { t.learnLocked(kind, result.Epoch, result.BlockId) })
	return talkStateOf(&result), result
}

// drain tries the waiting messages again, oldest first, until his agent takes each. While his own prompt is taken it
// only waits, with no limit; the time he seems free and still refuses one is bounded (queueBound), and a failure gives
// the texts back to their fields with a note that says what happened. A message keeps its conversation (#2285).
func (t *Talk) drain(gen int, clearPrompt bool) {
	defer func() {
		panichandler.PanicHandler("molten:brokksession:drain", recover())
	}()
	var refused int64
	for {
		live := true
		t.read(func() { live = gen == t.sendGen && len(t.waiting) > 0 })
		if !live {
			return
		}
		t.env.Wait(QueueEvery)
		t.read(func() { live = gen == t.sendGen && len(t.waiting) > 0 })
		if !live {
			return
		}
		var (
			head  *TalkWaiting
			kind  string
			epoch int64
			typed bool
		)
		t.read(func() {
			// A try of an older drain still types a message: the next waits for its outcome.
			for _, w := range t.waiting {
				typed = typed || w.typing
			}
			if typed || len(t.waiting) == 0 {
				return
			}
			head = t.waiting[0]
			kind = head.Conversation
			epoch = t.laneLocked(kind).epoch
		})
		if head == nil || t.facts(kind).PromptBusy {
			continue
		}
		if !t.drainOnce(gen, head, kind, epoch, clearPrompt, &refused) {
			return
		}
	}
}

// drainOnce is one try at the oldest waiting message. It reports whether the drain goes on: not after a failure, nor once
// a restart of the wait took over.
//
// The message is marked as being typed before his agent is asked, and what the developer does meanwhile (a leave, a
// Cancel, a move to another brainstorm) recalls it without giving its text back: the outcome decides. Taken, it is
// followed as the message of the session that took it, saved with its answer where it was written; not taken, its text
// goes back to its field. A message never is both lost and typed (#3108).
func (t *Talk) drainOnce(gen int, head *TalkWaiting, kind string, epoch int64, clearPrompt bool, refused *int64) bool {
	tried := t.trying()
	defer tried()
	var (
		sent    string
		lead    string
		resume  string
		sentAt  int64
		tag     string
		origin  string
		started bool
	)
	t.update(func() bool {
		if gen != t.sendGen || head.typing || !t.waitsLocked(head) {
			return false
		}
		head.typing, started = true, true
		sent, tag, origin = head.Text, head.tag, head.origin
		lead, resume = head.lead, head.resume
		if head.Conversation == t.shown {
			lead, resume = t.lead, t.leadResume
		}
		sentAt = t.nowMs() - sentSlack.Milliseconds()
		return false
	})
	if !started {
		return true
	}
	text := withLead(lead, sent)
	state, result := t.give(TalkSayRequest{ClearPrompt: clearPrompt}, text, kind, epoch, resume)
	goOn, take := true, false
	t.update(func() bool {
		head.typing = false
		queued := t.waitsLocked(head)
		later := laterThan(head.Text, sent)
		if state.Phase == PhaseAnswering {
			// What the developer added while this try was on its way waits for the next turn, or goes back to its field
			// when the message was recalled meanwhile.
			switch {
			case queued && later != "":
				head.Text, head.Since = later, t.nowMs()
			case queued:
				t.removeWaitingLocked(head)
			case later != "":
				t.giveBackTextLocked(head.Conversation, later)
			}
			if head.Conversation == t.shown && t.lead == lead {
				t.lead, t.leadResume = "", ""
			}
			*refused = 0
			take = true
			goOn = gen == t.sendGen
			return true
		}
		if !queued {
			t.giveBackTextLocked(head.Conversation, head.Text)
			goOn = false
			return true
		}
		if gen != t.sendGen {
			goOn = false
			return false
		}
		if state.Phase == PhaseBusy {
			*refused += QueueEvery.Milliseconds()
			if *refused < queueBound(state).Milliseconds() {
				t.state = queuedOf(state)
				return true
			}
		}
		// A real failure: the texts go back to their fields, and the note says what happened.
		for _, w := range t.waiting {
			t.giveBackLocked(w)
		}
		t.waiting = nil
		t.state = state
		goOn = false
		return true
	})
	if take {
		t.takeOver(sent, text, sentAt, state, gen, head.Conversation, origin, tag, result)
	}
	return goOn
}

func (t *Talk) waitsLocked(w *TalkWaiting) bool {
	return slices.Contains(t.waiting, w)
}

func (t *Talk) removeWaitingLocked(w *TalkWaiting) {
	for i, other := range t.waiting {
		if other == w {
			t.waiting = append(t.waiting[:i:i], t.waiting[i+1:]...)
			return
		}
	}
}

// takeOver: his agent has the message. The answer before it, of the same session, is read to its end, the message joins
// the exchange, and its answer is followed. The session that took it was left meanwhile (a new talk, a brainstorm closed)
// when its epoch is older than the one the talk knows: its answer is followed all the same, as one of a session left.
func (t *Talk) takeOver(typed string, text string, sentAt int64, state TalkState, gen int, conversation string, origin string, tag string, result Result) {
	kind := conversation
	var prior *tracked
	afterTurn, afterReused := result.AfterTurn, result.AfterReused
	t.read(func() {
		if prior = t.priorLocked(kind, result); prior != nil {
			prior.stopped = true
			afterTurn, afterReused = prior.countOfTheNext(result.TurnSource, afterTurn, afterReused)
		}
	})
	if prior != nil {
		t.readToItsEnd(prior)
		// A message that was taken and never answered, whose agent stopped, is told so, whatever came after it.
		t.update(func() bool {
			if prior.markdown != "" || prior.final || !(prior.block != "" && t.factsOf(prior.block).Ended) {
				return false
			}
			return t.cutLocked(prior)
		})
		// Its answer is read to its end: a session left ends once it is saved, as for any message of it.
		t.read(func() { prior.final = true })
		if prior.left {
			t.afterFollow(prior)
		}
	}
	// A message his agent took is never dropped for what happened since it was given: the exchange shows, and the answer is
	// followed. Only the state of the talk is left to the message that owns it now.
	var tr *tracked
	t.update(func() bool {
		tr = &tracked{id: t.nextId("m"), kind: kind, block: result.BlockId, conversation: conversation, written: conversation, tag: tag, epoch: result.Epoch, origin: origin, text: typed, sent: givenBeyond(typed, text), sentAt: sentAt, afterTurn: afterTurn, turnSource: result.TurnSource, afterReused: afterReused}
		t.appendLocked(conversation, TalkEntry{Id: tr.id, Role: RoleYou, Text: typed, Sent: tr.sent, At: t.nowMs(), Taken: true, Origin: origin, Tag: tag})
		if result.Epoch != 0 && result.Epoch < t.laneLocked(kind).epoch {
			tr.left = true
			t.lefts[tr.id] = tr
			t.detachLocked(tr)
			return true
		}
		t.tracks[kind] = tr
		if gen == t.sendGen {
			t.stateOwner = tr.id
			t.stateKind = kind
			t.state = state
		}
		t.learnLocked(kind, result.Epoch, result.BlockId)
		return true
	})
	go t.follow(tr, state)
}

// priorLocked is the message before the one just taken, of the same session, whose answer is read to its end first: the
// kind's current one, or, for a session left, the one of the same terminal among the sessions left.
func (t *Talk) priorLocked(kind string, result Result) *tracked {
	if result.Epoch != 0 && result.Epoch < t.laneLocked(kind).epoch {
		for _, tr := range t.lefts {
			if tr.kind == kind && !tr.stopped && result.BlockId != "" && tr.block == result.BlockId {
				return tr
			}
		}
		return nil
	}
	if tr := t.tracks[kind]; tr != nil && !tr.stopped {
		return tr
	}
	return nil
}

func blockOfWhere(where *TalkWhere) string {
	if where == nil {
		return ""
	}
	return where.BlockId
}

// readReply reads the answer of the session tr belongs to: its kind's current one, or, once it was left, its own
// terminal.
func (t *Talk) readReply(tr *tracked, after int64, index int) *Reply {
	if t.env.Reply == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), findTimeout)
	defer cancel()
	req := ReplyRequest{After: after, Index: index, Kind: tr.kind}
	t.read(func() {
		req.AfterTurn, req.TurnSource, req.AfterReused = tr.afterTurn, tr.turnSource, tr.afterReused
		if t.ownsBlockLocked(tr) {
			req.Block = tr.block
		}
	})
	reply, ok := t.env.Reply(ctx, req)
	if !ok {
		return nil
	}
	return &reply
}

// readToItsEnd reads the answer of an earlier message once more, by its turn: a newer turn does not change it.
func (t *Talk) readToItsEnd(tr *tracked) {
	var after int64
	var turn int
	t.read(func() { after, turn = tr.sentAt, tr.turn })
	reply := t.readReply(tr, after, turn)
	t.update(func() bool {
		if reply != nil && reply.Status == ReplyAnswer {
			return t.keepAnswerLocked(tr, *reply, true)
		}
		return t.finishLocked(tr)
	})
}

// follow reads his answer until his agent is done with the message, or gives up and says where it is.
func (t *Talk) follow(tr *tracked, state TalkState) {
	defer func() {
		panichandler.PanicHandler("molten:brokksession:follow", recover())
	}()
	var f followState
	until := t.env.Now().Add(MaxFollow)
	for {
		t.env.Wait(FollowEvery)
		var (
			stopped bool
			after   int64
			turn    int
			blockId string
		)
		t.read(func() { stopped, after, turn, blockId = tr.stopped, tr.sentAt, tr.turn, t.followBlockLocked(tr) })
		if stopped {
			return
		}
		reply := t.readReply(tr, after, turn)
		if reply != nil && reply.BlockId != "" {
			t.read(func() {
				if !tr.left {
					t.learnLocked(tr.kind, reply.Epoch, reply.BlockId)
				}
				if tr.block == "" {
					tr.block = reply.BlockId
				}
			})
			blockId = reply.BlockId
		}
		facts := t.factsOf(blockId)
		pending := false
		if t.env.PendingOf != nil && blockId != "" {
			pending = t.env.PendingOf(blockId) != nil
		} else if t.env.Pending != nil {
			pending = t.env.Pending() != nil
		}
		done := false
		t.update(func() bool {
			changed := t.keepApprovalsLocked(reply)
			if tr.stopped {
				return changed
			}
			var next TalkState
			// A request or a question his window shows is a wait for the developer too, answered there (AC100, AC101).
			next, f, done = followStep(state, f, reply, facts.Working, facts.Waiting || pending)
			cut := false
			// His agent's own record says its sign-in was refused: said as that, never as silence or an agent that ended. A
			// message answered before the refusal keeps its answer. The text goes back to its field, so that signing in again
			// sends it once; the exchange keeps the line it was taken as.
			if facts.SignedOut && !(reply != nil && reply.Status == ReplyAnswer) {
				done = true
				next = signedOutState(next, facts.AgentName)
				t.giveBackTextLocked(tr.conversation, tr.text)
			}
			// His agent ended while the message was answered: nothing more comes. An answer read and not worked on any
			// more is whole; any other is cut, and the message says so.
			if !done && facts.Ended {
				done = true
				if reply != nil && reply.Status == ReplyAnswer && !facts.Working {
					next.Phase, next.Reply = PhaseAnswered, reply.Markdown
				} else {
					cut = true
					next = TalkState{Phase: PhaseFailed, Reason: ReasonCut, AgentName: next.AgentName, Started: next.Started, Restarted: next.Restarted, Where: next.Where}
				}
			}
			if !done && t.env.Now().After(until) {
				next.Phase = PhaseNoReply
				done = true
			}
			state = next
			if reply != nil && reply.Status == ReplyAnswer {
				if t.keepAnswerLocked(tr, *reply, done) {
					changed = true
				}
			} else if done && t.finishLocked(tr) {
				changed = true
			}
			if cut && t.cutLocked(tr) {
				changed = true
			}
			if t.stateOwner == tr.id && !sameState(t.state, state) {
				t.state = state
				changed = true
			}
			if done {
				tr.stopped = true
				tr.final = true
				changed = true
			}
			return changed
		})
		if done {
			t.afterFollow(tr)
			return
		}
	}
}

// ownsBlockLocked: the answer of tr is read from its own terminal, not from its kind's current one, because its session
// was left, or replaced by another that his agent's end made (#3106).
func (t *Talk) ownsBlockLocked(tr *tracked) bool {
	if tr.block == "" {
		return false
	}
	if tr.left {
		return true
	}
	l := t.lanes[tr.kind]
	return l != nil && l.blockId != "" && l.blockId != tr.block
}

// followBlockLocked is the terminal the answer of tr is read from now.
func (t *Talk) followBlockLocked(tr *tracked) string {
	if t.ownsBlockLocked(tr) {
		return tr.block
	}
	if l := t.lanes[tr.kind]; l != nil && l.blockId != "" {
		return l.blockId
	}
	return tr.block
}

// cutLocked says on the message that his agent stopped before it answered, or before it finished: the answer so far
// stays, and the window words the cut. Nothing sends the message again.
func (t *Talk) cutLocked(tr *tracked) bool {
	return t.upsertAnswerLocked(tr.conversation, TalkEntry{
		Id: tr.id, Role: RoleBrokk, Markdown: tr.markdown, Turn: tr.turn, At: t.nowMs(), Final: true, Cut: true, Origin: tr.origin, Conversation: tr.writtenIn(),
	})
}

func sameState(a TalkState, b TalkState) bool {
	if a.Phase != b.Phase || a.Reason != b.Reason || a.AgentName != b.AgentName || a.Started != b.Started || a.Restarted != b.Restarted || a.Reply != b.Reply {
		return false
	}
	if (a.Where == nil) != (b.Where == nil) {
		return false
	}
	return a.Where == nil || *a.Where == *b.Where
}
