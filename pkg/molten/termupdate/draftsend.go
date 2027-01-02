// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// A message written in the conversation and the draft it comes from (#3197). A text in the agent's prompt refuses no message
// where the prompt can be read: what the message does not hold of it joins the draft, which the message field shows, and the
// prompt is emptied before the message is typed (conversation.go). A prompt that cannot be read keeps the refusals it had.
//
// A message that holds an image only the prompt has is the exception: an emptied prompt forgets its images, so the prompt is
// made to hold the message, and Enter follows.

const (
	// InputReasonTyping: a person types in the terminal. InputReasonEditorOpen: their editor is open on the prompt.
	// InputReasonPromptBusy: the prompt could not be read just now. Nothing was typed.
	InputReasonTyping     = "typing"
	InputReasonEditorOpen = "editoropen"
	InputReasonPromptBusy = "promptbusy"
	// InputReasonPromptStuck: whatever MoltenTerm did, the prompt held something else. Only the person at the terminal can empty it.
	InputReasonPromptStuck = "promptstuck"
	// InputReasonPromptImage: the prompt holds an image the writer had not seen, which is in the draft now.
	InputReasonPromptImage = "promptimage"
	// InputReasonDraftChanged: some of the message left the draft before the window heard of it: sent from another window or from
	// the terminal, or taken out there.
	InputReasonDraftChanged = "draftchanged"

	// takeRounds bounds how often a send reads the prompt and empties it, when something comes there each time.
	takeRounds = 4
)

// messageOf is the message as the draft holds it: what the field held, whole. No edit: the message comes from no draft.
func messageOf(req ConversationRequest) (draftText, bool) {
	if req.box != nil {
		return req.box.message, true
	}
	if req.Draft == nil {
		return draftText{}, false
	}
	message, ok := req.Draft.Now.cleaned()
	return message, ok && !message.empty()
}

// draftLost refuses a message some of which is in the draft no more: sent once more, it would leave twice.
func (u *Updater) draftLost(blockId string, message draftText, read int64) *AgentInputResult {
	u.awaitsProof(blockId, read)
	if _, lost := splitText(message, u.drafts.state(blockId).Draft); lost.empty() {
		return nil
	}
	r := refused(InputReasonDraftChanged, uimsg.Make("termupdate.conversation.draftchanged"),
		"Your message was changed or sent from another window or from the terminal: look at it, then send again. Nothing was typed.")
	return &r
}

// messageLost is draftLost, or the same for a message of the outbox: it went already if the record says so.
func (u *Updater) messageLost(blockId string, box *boxed, message draftText, read int64) *ConversationResult {
	if box == nil {
		if r := u.draftLost(blockId, message, read); r != nil {
			res := convRefusal(*r, false)
			return &res
		}
		return nil
	}
	u.awaitsProof(blockId, read)
	if m, ok := u.drafts.state(blockId).outOf(box.id); !ok || m.Cancel || m.Phase == outPhaseEntered {
		return refusedCancelled()
	}
	return nil
}

// entersBox: see draftDesk.enters. It gives why Enter is not to be pressed, nil where it is, as for any message of no outbox.
func (u *Updater) entersBox(blockId string, box *boxed, at int64) *ConversationResult {
	if box == nil {
		return nil
	}
	entered, err := u.drafts.enters(blockId, box.id, at, u.agentWorking(blockId))
	switch {
	case err != nil:
		res := convRefusal(refusedNotKept(), true)
		return &res
	case !entered:
		return refusedCancelled()
	}
	return nil
}

// otherSession: the message of the outbox was written in another conversation of the agent than the one it shows now.
func (u *Updater) otherSession(blockId string, box *boxed, run molten.AgentRunInfo) bool {
	return box != nil && box.session != "" && run.SessionId != "" && run.SessionId != box.session && u.drafts.state(blockId).Renewed != box.session
}

// isPressUnsure: err does not say that the key was kept from the terminal.
func isPressUnsure(err error) bool {
	var held heldError
	return err != nil && !errors.As(err, &held)
}

// splitImages parts the images MoltenTerm has a copy of from those that only the prompt holds (DraftImage.key).
func splitImages(ids []string) (copies []string, held []string) {
	for _, id := range ids {
		if strings.HasPrefix(id, "#") {
			held = append(held, id)
		} else {
			copies = append(copies, id)
		}
	}
	return copies, held
}

// takePrompt brings what the prompt holds into the draft, then empties it, unless the message is to be laid in it (lays).
// brought: the draft has words it had not.
func (u *Updater) takePrompt(ctx context.Context, blockId string, st shellState, message draftText, lays bool) (brought bool, rtn *AgentInputResult) {
	name := st.adapter.Name()
	u.drafts.update(blockId, func(s *draftState) { s.agentIs(draftAgentOf(st.agent)) })
	for range takeRounds {
		if ctx.Err() != nil {
			return brought, promptRefusal(name, PromptAnswer{Result: PromptNotNow, Reason: PromptReasonNoAnswer})
		}
		was := u.drafts.state(blockId)
		if answer := u.lookAtPrompt(ctx, blockId, st, true, typingWait); answer.Result != PromptText {
			return brought, promptRefusal(name, answer)
		}
		s := u.drafts.state(blockId)
		brought = brought || !s.Draft.same(was.Draft)
		unseen := func(i DraftImage) bool { return i.inPromptOnly() && s.Draft.holds(i) && !message.holds(i) }
		if slices.ContainsFunc(s.Prompt.Images, unseen) {
			return brought, promptRefusal(name, PromptAnswer{Result: PromptRefused, Reason: handReasonOnlyThere})
		}
		if lays || s.Raw == "" {
			return brought, nil
		}
		answer := u.rewritePrompt(ctx, blockId, st, draftText{}, typingWait)
		if answer.Result == PromptWritten {
			return brought, nil
		}
		if answer.Result != PromptUnsure && answer.Reason != PromptReasonChanged {
			return brought, promptRefusal(name, answer)
		}
	}
	return brought, promptRefusal(name, PromptAnswer{Result: PromptNotNow, Reason: handReasonRounds})
}

// promptRefusal says why the prompt could not be taken.
func promptRefusal(name string, answer PromptAnswer) *AgentInputResult {
	r := refused(InputReasonPromptBusy, uimsg.Make("termupdate.conversation.promptbusy", "agent", name),
		fmt.Sprintf("%s did not answer in its terminal just now: send again in a moment, or look there. Nothing was typed.", name))
	r.Offer = OfferGoto
	switch {
	case answer.Reason == InputReasonNotKept:
		r = refusedNotKept()
	case answer.Reason == handReasonRounds:
		r = refused(InputReasonPromptStuck, uimsg.Make("termupdate.conversation.promptstuck", "agent", name),
			fmt.Sprintf("MoltenTerm cannot empty the prompt of %s's terminal: empty it there, then send again. Nothing was sent.", name))
		r.Offer = OfferGoto
	case answer.Reason == handReasonOnlyThere:
		r = refused(InputReasonPromptImage, uimsg.Make("termupdate.conversation.promptimage", "agent", name),
			fmt.Sprintf("An image pasted in %s's terminal is now in your message: look at it, then send again. Nothing was typed.", name))
	case answer.Reason == PromptReasonTyping || answer.Reason == PromptReasonChanged:
		r = refused(InputReasonTyping, uimsg.Make("termupdate.conversation.typing", "agent", name),
			fmt.Sprintf("Someone is typing in %s's terminal: send again in a moment. Nothing was typed.", name))
	case answer.Reason == PromptReasonEditorOpen:
		r = refused(InputReasonEditorOpen, uimsg.Make("termupdate.conversation.editoropen", "agent", name),
			fmt.Sprintf("The message of %s's terminal is open in an editor: close it there first. Nothing was typed.", name))
		r.Offer = OfferGoto
	case answer.Result == PromptUnreadable || answer.Result == PromptRefused:
		r = refused(InputReasonHumanDraft, uimsg.Make("termupdate.conversation.humandraft", "agent", name),
			fmt.Sprintf("Text is waiting in %s's terminal prompt: send or clear it there. Nothing was typed.", name))
		r.Offer = OfferGoto
	}
	return &r
}

// layMessage makes the prompt hold the message, and gives the number of each of its images, in the order they come first in. Enter is not pressed here.
func (u *Updater) layMessage(ctx context.Context, blockId string, st shellState, m laidMessage) ([]int, *AgentInputResult) {
	message, prompt := m.message, u.drafts.state(blockId).Prompt
	if slices.ContainsFunc(message.Images, func(i DraftImage) bool { return i.Id == "" && !prompt.holds(i) }) {
		return nil, imageGone()
	}
	at := u.env.Now().UnixMilli()
	if m.trace.out == nil {
		u.drafts.update(blockId, func(s *draftState) { m.trace.out = s.leavesFrom(m.box, message, at) })
		if m.trace.out == nil {
			r := refusedCancelled().AgentInputResult
			return nil, &r
		}
	}
	target := makeDraftText(m.text, message.Images)
	takes := func() bool { return u.takesImages(blockId) || (m.inTurn && m.gate(true) == nil) }
	answer, left := u.lay(ctx, blockId, st, func(draftState) draftText { return target }, takes, false, typingWait)
	if answer.Reason == handReasonImages {
		r := refusedUntilRest(st.adapter.Name())
		return nil, &r
	}
	if answer.Result != PromptWritten {
		return nil, promptRefusal(st.adapter.Name(), answer)
	}
	s := u.drafts.state(blockId)
	held := s.Prompt.Images
	if slices.ContainsFunc(left, func(i DraftImage) bool { return s.Refused[i.Id] == InputReasonImageMissing }) {
		name := st.adapter.Name()
		r := refused(InputReasonImageMissing, uimsg.Make("termupdate.conversation.image.refused", "agent", name),
			fmt.Sprintf("%s did not take an image of this message, so nothing was sent: try that image again, or take it out.", name))
		return nil, &r
	}
	if len(left) > 0 && m.inTurn && !slices.ContainsFunc(left, func(i DraftImage) bool { return s.Refused[i.Id] != "" }) {
		// The images are still there: what came up in the turn kept them from being pasted.
		if r := m.gate(true); r != nil {
			return nil, &r.AgentInputResult
		}
		r := refusedBusy()
		return nil, &r
	}
	if len(left) > 0 || len(held) != len(message.Images) {
		return nil, imageGone()
	}
	var numbers []int
	for _, image := range eachOnce(held) {
		numbers = append(numbers, image.N)
	}
	return numbers, nil
}

// laidMessage is what sendLaid needs of a message (typeMessage's own names).
type laidMessage struct {
	message draftText
	text    string
	kind    string
	gate    func(typed bool) *ConversationResult
	wrap    func(AgentInputResult) AgentInputResult
	trace   *sendTrace
	box     *boxed
	// inTurn: its images may be pasted while the agent works.
	inTurn bool
}

// refusedUntilRest: the agent did not take the message's images during its turn.
func refusedUntilRest(name string) AgentInputResult {
	return refused(InputReasonImageTurn, uimsg.Make("termupdate.conversation.imageturn", "agent", name),
		fmt.Sprintf("%s did not take the image of this message during its turn: it is given again at the end of the turn. Enter was not pressed.", name))
}

// laidText puts back the marks that open a message, which placeImages took off: nothing is pasted before the text here.
func laidText(text string, lead int) string {
	return strings.TrimRight(strings.Repeat(imageMark+" ", lead)+text, "\n")
}

// sendLaid puts the message in the prompt whole, and presses Enter on it unless a person typed there since.
func (u *Updater) sendLaid(ctx context.Context, blockId string, st shellState, m laidMessage) ConversationResult {
	name := st.adapter.Name()
	m.trace.step = stepLay
	numbers, r := u.layMessage(ctx, blockId, st, m)
	if r != nil {
		return convRefusal(m.wrap(*r), m.trace.out != nil)
	}
	laidAt := u.drafts.state(blockId).LookedAt
	m.trace.step = stepEnter
	enterAt := u.env.Now().UnixMilli()
	var late *ConversationResult
	before := func() bool {
		if late = m.gate(true); late == nil && (u.typing(blockId) || u.promptKeys(blockId).Typed > laidAt) {
			res := convRefusal(m.wrap(*promptRefusal(name, PromptAnswer{Reason: PromptReasonTyping})), true)
			late = &res
		}
		return late == nil
	}
	if r := u.entersBox(blockId, m.box, enterAt); r != nil {
		return *r
	}
	sent, err := u.sendCheckedSteps(ctx, blockId, st.agent, st.shell.Pid, []string{"\r"}, sendOptions{own: true, before: before})
	m.trace.unsure = isPressUnsure(err)
	switch {
	case late != nil:
		return *late
	case err != nil:
		return convRefusal(m.wrap(refusedNotTaken(err)), true)
	case !sent:
		return convRefusal(m.wrap(refusedGone(name)), true)
	}
	rtn := sentResult(uimsg.Make("termupdate.line.sent", "agent", name), fmt.Sprintf("Sent to %s.", name))
	rtn.Submitted = true
	return ConversationResult{AgentInputResult: m.wrap(rtn), Kind: m.kind, SentAt: enterAt, ImageNumbers: numbers}
}

// typesMessage: the message is typed from here on, in a prompt that holds nothing. It gives why it is not to be: its writer took it
// back, or the disk does not take it. After a stop, the words of a message of the outbox would then be taken for a person's.
func (u *Updater) typesMessage(blockId string, box *boxed, message draftText, paths []string, trace *sendTrace) *ConversationResult {
	at := u.env.Now().UnixMilli()
	types := func(s *draftState) {
		if trace.out = s.leavesFrom(box, message, at); trace.out == nil {
			return
		}
		s.pastesFrom(paths)
		s.Next, s.Pasted = &message, eachOnce(message.Images)
		for i := range s.Pasted {
			s.Pasted[i].N = 0
		}
	}
	if box == nil {
		u.drafts.update(blockId, types)
	} else if _, err := u.drafts.changeKept(blockId, func(p *draftPane) { types(&p.state) }); err != nil {
		trace.out = nil
		res := convRefusal(refusedNotKept(), false)
		return &res
	}
	if trace.out == nil {
		return refusedCancelled()
	}
	return nil
}

// draftWent settles the draft once the message of this send left, or did not. It runs in the terminal's turn, and a send that took
// nothing out of the draft settles nothing: what is on its way then is another one's, which may be typed right now.
func (u *Updater) draftWent(blockId string, res ConversationResult, trace *sendTrace) {
	if trace.out == nil {
		return
	}
	u.drafts.update(blockId, func(s *draftState) {
		switch {
		case s.Out != trace.out:
		case res.Submitted:
			s.left(res.SentAt - 1)
		default:
			whole := trace.step == stepEnter
			if !trace.unsure {
				s.editOut(s.OutId, func(m *outMessage) { m.Phase = outPhaseTyping })
			}
			s.cameBack(whole || trace.step == stepImage || trace.step == stepText || trace.step == stepLay, whole)
		}
	})
}
