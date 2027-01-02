// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"slices"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
)

// How the messages of an outbox go (#3212): one worker per terminal, and the first message only. The next one is looked at once the
// agent took the first, so the agent never holds two of them: they arrive in their order, and taking one back concerns that one.
//
// A message is typed by the conversation's one path (conversation.go), with its checks before each key. That path refuses, and this
// one waits: outReasons says for what. Nothing here answers a dialog: the keys it presses itself (the editor's, Up in
// pullsBack, and Up in the list of background agents, agentlist.go) go behind the same checks.
//
// What was written to the file before a key tells what to do after a stop. A message is typed again only where Enter was not pressed
// for sure, or where the prompt still holds it. Otherwise the agent's own record tells, and where it tells nothing, the writer does.

const (
	// heldPoll: how often the record is read while the agent holds a message.
	heldPoll = time.Second
	// proofLook: how long after Enter the prompt is read, when the agent recorded nothing.
	proofLook = 2 * time.Second
	// turnFollows: a turn that began this soon after Enter is the message's.
	turnFollows = 5 * time.Second

	// keyUp takes what Claude Code's queue holds back in its empty prompt (2.1.358).
	keyUp = "\x1b[A"
)

// boxed is the message of the outbox that a ConversationRequest types.
type boxed struct {
	id      string
	message draftText
	process draftAgent
	session string
	// atRest: see outMessage.AtRest.
	atRest   bool
	agreed   string
	agreedAt int64
}

// boxFollow is what the worker knows of the message whose Enter it pressed, and no file keeps: a restart looks again.
type boxFollow struct {
	id string
	// at: since when it looks for the record. looked: it read the prompt since. pulled: it pressed Up, and when.
	at     time.Time
	looked bool
	pulled time.Time
}

// runsOutbox starts the worker of a terminal whose outbox holds something, and wakes the one there is.
func (u *Updater) runsOutbox(blockId string) {
	if !u.drafts.startsBox(blockId) {
		u.drafts.wakesBox(blockId)
		return
	}
	u.background("outbox", func() {
		ended := false
		defer func() {
			if !ended {
				u.drafts.stopsBox(blockId)
			}
		}()
		u.worksOutbox(blockId)
		ended = true
	})
}

func (u *Updater) worksOutbox(blockId string) {
	for try := 0; ; try++ {
		done, wait := u.outStep(blockId, try)
		if done {
			return
		}
		if u.restsBox(blockId, wait) || wait < 0 {
			try = -1
		}
	}
}

// restsBox waits for wait to pass, however long it takes when it is 0, or for something to change, which it tells.
func (u *Updater) restsBox(blockId string, wait time.Duration) (poked bool) {
	if wait < 0 {
		return false
	}
	var over <-chan time.Time
	if wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		over = timer.C
	}
	select {
	case <-u.drafts.pane(blockId).boxPoke:
		return true
	case <-over:
		return false
	}
}

// outStep is one look at the first message. wait: how long until the next one, 0 until something changes, below 0 for at once.
func (u *Updater) outStep(blockId string, try int) (done bool, wait time.Duration) {
	m, ok := u.drafts.firstOut(blockId)
	if !ok {
		return u.drafts.endsBox(blockId), -1
	}
	u.provesSent(blockId)
	if m, ok = u.drafts.firstOut(blockId); !ok {
		return false, -1
	}
	switch {
	case m.Phase == outPhaseEntered:
		return false, u.followsEntered(blockId, m)
	case m.Cancel:
		u.drafts.update(blockId, func(s *draftState) { s.givesBack(m.Id) })
		return false, -1
	case m.Phase == outPhaseAsking && m.Reason == InputReasonUnproven:
		// The record may come late, and then it tells.
		if fate, rec := u.fateOf(blockId, m); fate == companion.QueueTaken || fate == companion.QueueHeld {
			u.provedOut(blockId, m, rec)
			return false, -1
		}
		return false, handWaitMax
	case m.Phase == outPhaseAsking:
		return false, 0
	}
	return false, u.typesOut(blockId, m, try)
}

// typesOut gives the message to the agent, or keeps why it waits.
func (u *Updater) typesOut(blockId string, m outMessage, try int) time.Duration {
	later := min(handWaitMin<<min(try, 8), handWaitMax)
	if u.env.Now().UnixMilli()-u.promptKeys(blockId).Typed < lateQuiet.Milliseconds() {
		// The prompt is brought to the field before a message is typed: never under the hands of somebody who writes there.
		u.outWaits(blockId, m.Id, InputReasonTyping, "")
		return min(later, time.Second)
	}
	if u.drafts.keeps(blockId) != nil {
		// What is typed now could not be told after a stop. The write that works wakes the worker (keepsTrying).
		u.outWaits(blockId, m.Id, InputReasonNotKept, "")
		return handSeldom
	}
	if run, ok := u.agentRun(blockId); ok && run.Running && run.SessionId != "" {
		u.drafts.update(blockId, func(s *draftState) { s.inSession(run.SessionId) })
	}
	if m.Agreed == InputReasonPromptImage {
		u.drafts.update(blockId, func(s *draftState) { s.losesOnlyThere(m.Id) })
	}
	if now, ok := u.drafts.state(blockId).outOf(m.Id); ok {
		m.Session = now.Session
	}
	pressed := u.prompts.pressed(blockId)
	ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
	defer cancel()
	res := u.typeConversation(ctx, ConversationRequest{
		BlockId: blockId, Agent: m.Agent, Text: m.Message.Text, Images: imageKeys(m.Message), ClearConfirmed: clearsPrompt(m.Agreed),
		box: &boxed{id: m.Id, message: m.Message, process: m.Process, session: m.Session, atRest: m.AtRest, agreed: m.Agreed, agreedAt: m.AgreedAt},
	})
	switch {
	case res.Submitted:
		u.follows(blockId, func(f *boxFollow) { *f = boxFollow{} })
		if res.Kind != KindMessage {
			// The agent runs a command at once, and records none as a message.
			u.tookOut(blockId, m.Id, res.Kind)
		}
		u.laysDraftAgain(blockId)
		return -1
	case res.Reason == outCancelled:
		return -1
	}
	if now, ok := u.drafts.firstOut(blockId); ok && now.Id == m.Id && now.Phase == outPhaseEntered {
		// The terminal failed with Enter in its hands.
		u.follows(blockId, func(f *boxFollow) { *f = boxFollow{} })
		return recordPollMin
	}
	if res.Reason == InputReasonPromptBusy && u.pressedInVain(blockId, m.Id, pressed) {
		res.Reason = InputReasonNoAnswer
	}
	u.outWaits(blockId, m.Id, res.Reason, res.Program)
	if res.Reason == InputReasonAgentList {
		u.leavesAgentList(blockId)
	}
	switch {
	case outReasonOf(res.Reason).Way == OutAsks:
		return 0
	case res.Reason == InputReasonPromptBusy || res.Reason == InputReasonAgentList || res.Reason == InputReasonPromptStuck:
		// A key that nothing answered may still be read.
		return handSeldom
	}
	return later
}

// pressedInVain counts the keys that read the prompt since pressed, and that nothing answered. true: something that no sign tells of
// may hold the screen, and no more keys go there for this message before its writer looked.
func (u *Updater) pressedInVain(blockId string, id string, pressed int) bool {
	if u.prompts.pressed(blockId) <= pressed {
		return false
	}
	vain := 0
	u.drafts.update(blockId, func(s *draftState) {
		s.editOut(id, func(m *outMessage) { m.Vain++; vain = m.Vain })
	})
	return vain >= handTriesInAll
}

// outWaits keeps why the message did not leave.
func (u *Updater) outWaits(blockId string, id string, reason string, program string) {
	if m, ok := u.drafts.state(blockId).outOf(id); !ok || (m.Reason == reason && m.Program == program && m.Phase != outPhaseTyping) {
		return
	}
	u.drafts.update(blockId, func(s *draftState) {
		asked, _ := s.outOf(id)
		only := s.onlyThere(asked)
		s.editOut(id, func(m *outMessage) {
			m.Reason, m.Program = reason, program
			m.AtRest = m.AtRest || reason == InputReasonImageTurn
			if reason == InputReasonPromptImage {
				m.Only = only
			}
			if outReasonOf(reason).Way == OutAsks {
				m.Phase, m.Agreed, m.AgreedAt = outPhaseAsking, "", 0
				return
			}
			m.Phase = outPhaseWaiting
		})
	})
}

// laysDraftAgain: a message emptied the prompt of somebody who looks at the terminal, where their text was.
func (u *Updater) laysDraftAgain(blockId string) {
	shown := ""
	u.drafts.with(blockId, func(p *draftPane) { shown = p.shown })
	if shown == DraftToPrompt && !u.drafts.state(blockId).Draft.empty() {
		u.headDraft(blockId, DraftToPrompt)
	}
}

func (u *Updater) tookOut(blockId string, id string, kind string) {
	m, ok := u.drafts.took(blockId, id, kind)
	if !ok || u.env.ImagesSent == nil {
		return
	}
	var ids []string
	for _, image := range m.Message.Images {
		if image.Id != "" {
			ids = append(ids, image.Id)
		}
	}
	if len(ids) > 0 {
		u.env.ImagesSent(blockId, ids)
	}
}

// provedOut: the agent's record has the message, whoever pressed Enter.
func (u *Updater) provedOut(blockId string, m outMessage, rec companion.SentMessage) {
	if rec.Queue == companion.QueueHeld {
		u.drafts.update(blockId, func(s *draftState) {
			s.editOut(m.Id, func(m *outMessage) { m.Phase, m.Reason, m.Queued = outPhaseEntered, InputReasonHeld, true })
		})
		return
	}
	u.tookOut(blockId, m.Id, KindMessage)
}

// fateOf is where the message stands for the agent since its Enter (companion.Queue*). "" and no record: nothing tells.
func (u *Updater) fateOf(blockId string, m outMessage) (fate string, rec companion.SentMessage) {
	if u.env.SentMessages == nil || m.EnteredAt == 0 {
		return "", rec
	}
	recorded, _ := u.env.SentMessages(blockId, m.EnteredAt)
	written, found := m.written(), false
	for _, r := range recorded {
		if sameWords(written, r.Text) {
			found, rec = true, r
		}
	}
	if !found && len(recorded) == 1 && u.isAlone(blockId, m, recorded[0]) {
		// The agent wrote other words: nobody else could have sent it (draftsent.go says so to the writer).
		found, rec = true, recorded[0]
	}
	switch {
	case !found:
		return "", rec
	case rec.Queue == companion.QueueNone:
		return companion.QueueTaken, rec
	}
	return rec.Queue, rec
}

// isAlone: the one record since Enter can only be the message's.
func (u *Updater) isAlone(blockId string, m outMessage, rec companion.SentMessage) bool {
	line := -1
	u.drafts.with(blockId, func(p *draftPane) {
		if p.sentId == m.Id {
			line = p.sentLine
		}
	})
	return line == u.drafts.lines(blockId) && rec.At <= m.EnteredAt+recordLate.Milliseconds() && u.promptKeys(blockId).Typed <= m.EnteredAt
}

// followsEntered looks at what became of the message whose Enter was pressed, or was about to be.
func (u *Updater) followsEntered(blockId string, m outMessage) time.Duration {
	f := u.followOf(blockId, m.Id)
	fate, rec := u.fateOf(blockId, m)
	switch fate {
	case companion.QueueTaken:
		u.tookOut(blockId, m.Id, KindMessage)
		return -1
	case companion.QueueBack:
		if m.Cancel {
			// It goes to the field at the next step.
			at := u.env.Now().UnixMilli()
			u.drafts.update(blockId, func(s *draftState) { s.popped(m.Id, at) })
			return -1
		}
		return u.followsBack(blockId, m)
	case companion.QueueHeld:
		if !f.pulled.IsZero() {
			break
		}
		if m.Cancel {
			return u.pullsBack(blockId, m)
		}
		if m.Reason != InputReasonHeld && m.Reason != InputReasonShared {
			u.provedOut(blockId, m, rec)
		}
		return heldPoll
	}
	waited := u.env.Now().Sub(f.at)
	switch {
	case u.turnTells(blockId, m, waited):
		u.tookOut(blockId, m.Id, KindMessage)
		return -1
	case waited < proofLook:
		return recordPollMin
	case !f.looked && fate == "":
		if there, looked := u.stillThere(blockId, m); there {
			return -1
		} else if looked {
			u.follows(blockId, func(f *boxFollow) { f.looked = true })
		}
	}
	if waited < recordWait {
		return heldPoll
	}
	u.drafts.update(blockId, func(s *draftState) {
		s.editOut(m.Id, func(m *outMessage) { m.Phase, m.Reason, m.Cancel = outPhaseAsking, InputReasonUnproven, false })
	})
	return -1
}

// quietSinceEnter: no person typed in the terminal since the message's Enter. A wavesrv knows nothing of the keys before its start.
func (u *Updater) quietSinceEnter(blockId string, m outMessage) bool {
	return m.EnteredAt >= u.drafts.since && u.promptKeys(blockId).Typed <= m.EnteredAt
}

// followsBack: the agent's queue put the message back in its prompt. Where a person typed since, they may have taken it back to
// change it, or stopped the agent for it not to go: it is their text from then on, in the draft, and nothing sends it but them.
// Otherwise MoltenTerm stopped the turn: it goes again, if the prompt holds that message and nothing else. Where the prompt cannot be
// read, it waits as one that did not leave, and its writer is asked.
func (u *Updater) followsBack(blockId string, m outMessage) time.Duration {
	there, looked, pressed := false, false, u.prompts.pressed(blockId)
	if u.quietSinceEnter(blockId, m) {
		unread := u.withPrompt(blockId, m, func(ctx context.Context, st shellState) {
			message, at := m.numbered(), u.env.Now().UnixMilli()
			u.drafts.update(blockId, func(s *draftState) { s.maybeBack(m, at) })
			if looked = u.lookAtPrompt(ctx, blockId, st, true, 0).Result == PromptText; looked {
				there = u.quietSinceEnter(blockId, m) && u.drafts.state(blockId).Prompt.alike(message)
			}
		})
		switch {
		case looked:
		case unread:
			if run, ok := u.agentRun(blockId); ok && u.env.PromptBecame != nil && m.wentTo(draftAgent{Pid: run.Pid, StartMs: run.PidStartMs}) {
				// It lies in the prompt, which the watch may take for empty: nothing is typed after it before the writer agrees.
				u.env.PromptBecame(blockId, m.written(), 0)
			}
			u.drafts.update(blockId, func(s *draftState) { s.editOut(m.Id, (*outMessage).waitsAgain) })
			return -1
		case u.pressedInVain(blockId, m.Id, pressed):
			u.drafts.update(blockId, func(s *draftState) { s.editOut(m.Id, (*outMessage).waitsAgain) })
			u.outWaits(blockId, m.Id, InputReasonNoAnswer, "")
			return -1
		default:
			return heldPoll
		}
	}
	if there {
		u.drafts.update(blockId, func(s *draftState) { s.editOut(m.Id, (*outMessage).waitsAgain) })
		return -1
	}
	shown := ""
	u.drafts.change(blockId, func(p *draftPane) {
		p.state.backToPerson(m.Id, looked)
		shown = p.shown
	})
	if shown == DraftToField {
		// The field shows what they make of it, once they typed it.
		u.headDraft(blockId, DraftToField)
	}
	return -1
}

func (u *Updater) followOf(blockId string, id string) (f boxFollow) {
	u.follows(blockId, func(now *boxFollow) {
		if now.id != id {
			*now = boxFollow{id: id, at: u.env.Now()}
		}
		f = *now
	})
	return f
}

func (u *Updater) follows(blockId string, fn func(f *boxFollow)) {
	u.drafts.with(blockId, func(p *draftPane) { fn(&p.follow) })
}

// turnTells: no record has the message, and the agent's own hooks say that it took it. A transcript that can be read is waited for.
func (u *Updater) turnTells(blockId string, m outMessage, waited time.Duration) bool {
	run, ok := u.agentRun(blockId)
	if !ok || !run.Running || !m.wentTo(draftAgent{Pid: run.Pid, StartMs: run.PidStartMs}) || u.promptKeys(blockId).Typed > m.EnteredAt {
		return false
	}
	readable := false
	if u.env.SentMessages != nil {
		_, readable = u.env.SentMessages(blockId, m.EnteredAt)
	}
	if readable && waited < recordWait {
		return false
	}
	if m.Queued {
		return !readable && run.EndedAt > m.EnteredAt
	}
	began := run.StateByHook && run.State == molten.AgentStateWorking && run.StateSince >= m.EnteredAt && run.StateSince <= m.EnteredAt+turnFollows.Milliseconds()
	return began
}

// withPrompt runs does in the terminal's turn, when its agent is the one the message went to and its prompt can be read now.
// unread: that agent is gone, or its prompt is one that MoltenTerm never reads.
func (u *Updater) withPrompt(blockId string, m outMessage, does func(ctx context.Context, st shellState)) (unread bool) {
	if u.promptKeys(blockId).inAgentList() {
		u.leavesAgentList(blockId)
		return false
	}
	if !u.begin(blockId) {
		return false
	}
	defer u.end(blockId)
	ctx, cancel := context.WithTimeout(context.Background(), runTimeout)
	defer cancel()
	st, out := u.inspect(ctx, blockId)
	if out != nil || st.adapter == nil {
		return false
	}
	if !m.wentTo(draftAgentOf(st.agent)) || u.promptHelper(blockId, st) != "" {
		return true
	}
	if u.promptHeld(blockId, st) != "" {
		return false
	}
	does(ctx, st)
	return false
}

// stillThere reads the prompt for a message with no record. there: its Enter did nothing, and it is typed again.
func (u *Updater) stillThere(blockId string, m outMessage) (there bool, looked bool) {
	u.withPrompt(blockId, m, func(ctx context.Context, st shellState) {
		message := m.numbered()
		u.drafts.update(blockId, func(s *draftState) { s.holdsMaybe(message) })
		if u.lookAtPrompt(ctx, blockId, st, true, 0).Result != PromptText {
			return
		}
		looked = true
		// A person's Up brings an earlier message back too.
		typed := u.promptKeys(blockId).Typed > m.EnteredAt
		if there = !typed && u.drafts.state(blockId).Prompt.alike(message); there {
			u.drafts.update(blockId, func(s *draftState) { s.editOut(m.Id, (*outMessage).waitsAgain) })
		}
	})
	return there, looked
}

// pullsBack takes the message out of the agent's queue: Up, in an empty prompt, brings back all that the queue holds. So it is
// pressed only where the queue holds this message alone, and once. The agent may read the message at that very moment: what its
// record says after the key tells which, and Up then brought its history's copy.
func (u *Updater) pullsBack(blockId string, m outMessage) time.Duration {
	pressed := false
	u.withPrompt(blockId, m, func(ctx context.Context, st shellState) {
		if !u.queueIsOurs(blockId, m, st) {
			u.drafts.update(blockId, func(s *draftState) {
				s.editOut(m.Id, func(m *outMessage) { m.Cancel, m.Reason = false, InputReasonShared })
			})
			return
		}
		if u.lookAtPrompt(ctx, blockId, st, true, 0).Result != PromptText {
			return
		}
		if u.drafts.state(blockId).Raw != "" && u.rewritePrompt(ctx, blockId, st, draftText{}, 0).Result != PromptWritten {
			return
		}
		message := m.numbered()
		u.drafts.update(blockId, func(s *draftState) { s.holdsMaybe(message) })
		looked := u.env.Now().UnixMilli()
		before := func() bool {
			fate, _ := u.fateOf(blockId, m)
			return fate == companion.QueueHeld && u.agentWorking(blockId) && u.promptHeld(blockId, st) == "" && u.promptKeys(blockId).Typed <= looked
		}
		sent, err := u.sendCheckedSteps(ctx, blockId, st.agent, st.shell.Pid, []string{keyUp}, sendOptions{own: true, before: before})
		if (err != nil && !IsInputUnsure(err)) || (err == nil && !sent) {
			return
		}
		pressed = true
		u.follows(blockId, func(f *boxFollow) { f.pulled, f.at = u.env.Now(), u.env.Now() })
		u.lookAtPrompt(ctx, blockId, st, true, typingWait)
		for end := u.env.Now().Add(provesWait); u.env.Now().Before(end); u.env.Sleep(recordPollMin) {
			fate, _ := u.fateOf(blockId, m)
			if fate == companion.QueueHeld {
				continue
			}
			if fate == companion.QueueTaken || fate == companion.QueueLeft {
				u.dropsCopy(ctx, blockId, st, message)
			}
			return
		}
	})
	if pressed {
		return -1
	}
	return heldPoll
}

// dropsCopy empties a prompt that holds the copy of a message the agent has already.
func (u *Updater) dropsCopy(ctx context.Context, blockId string, st shellState, message draftText) {
	if s := u.drafts.state(blockId); s.Next == nil && s.Raw != "" && s.Prompt.alike(message) {
		u.rewritePrompt(ctx, blockId, st, draftText{}, typingWait)
	}
}

// queueIsOurs: the agent's queue holds the message, and nothing else of a person's or of another agent's.
func (u *Updater) queueIsOurs(blockId string, m outMessage, st shellState) bool {
	recorded, ok := u.env.SentMessages(blockId, st.agent.StartMs)
	held := slices.DeleteFunc(slices.Clone(recorded), func(r companion.SentMessage) bool { return r.Queue != companion.QueueHeld })
	return ok && len(held) == 1 && held[0].At >= m.EnteredAt
}
