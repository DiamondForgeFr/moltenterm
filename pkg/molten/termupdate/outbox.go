// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// The messages that wait (#3212). A message sent from the conversation is always taken: it leaves the field for the outbox of its
// terminal, and goes to the agent by itself, in its turn (outboxrun.go). Until the agent took it, the writer can take it back.
//
// The outbox is in the draft's own state and file (draftstate.go): a message leaves the field, and comes back to it, in one write.
// It is never in both places and never in neither, wherever the app stops.

const (
	// outPhaseWaiting: only MoltenTerm has the message.
	outPhaseWaiting = "waiting"
	// outPhaseTyping: some of it may be in the prompt, and MoltenTerm did not press Enter.
	outPhaseTyping = "typing"
	// outPhaseEntered: MoltenTerm pressed Enter on it, or was about to. The agent's record tells the rest.
	outPhaseEntered = "entered"
	// outPhaseAsking: it goes nowhere before the writer says so.
	outPhaseAsking = "asking"

	maxOutMessages = 50
	// maxOutBytes bounds the texts of an outbox, for the file to stay one that is read again.
	maxOutBytes = 4 * maxDraftBytes
	// maxOutRead: the messages that just left the outbox, which the windows still show until the conversation has them.
	maxOutRead = 20

	// InputReasonOutboxFull: more messages wait than an outbox holds.
	InputReasonOutboxFull = "outboxfull"
)

// outMessage is a message of the outbox. Id: the window's own, by which a send asked twice is one message.
type outMessage struct {
	Id      string    `json:"id"`
	Message draftText `json:"message"`
	Phase   string    `json:"phase"`
	// Reason: why it waits or asks (InputReason*). Program: what has the terminal instead of the agent.
	Reason  string `json:"reason,omitempty"`
	Program string `json:"program,omitempty"`
	// Agent, Process: whom it was written for. No process: no agent ran then, and it goes to the next one.
	Agent   string     `json:"agent,omitempty"`
	Process draftAgent `json:"process"`
	// Session: the agent's conversation it was written in, "" while it is not known.
	Session string `json:"session,omitempty"`
	// When it was sent from the field, and when Enter was pressed (Unix milliseconds).
	At        int64 `json:"at"`
	EnteredAt int64 `json:"enteredat,omitempty"`
	// Queued: the agent worked then. Numbers: its images', in their order.
	Queued  bool  `json:"queued,omitempty"`
	Numbers []int `json:"numbers,omitempty"`
	// Cancel: the writer wants it back.
	Cancel bool `json:"cancel,omitempty"`
	// Agreed: the question (its reason) that the writer answered with "send", and when. It is never kept: the keys typed since are
	// known to this wavesrv alone, and after a restart the message asks again.
	Agreed   string `json:"-"`
	AgreedAt int64  `json:"-"`
	// Only: the numbers of the images that only the prompt held when it asked about them: "send" loses those, and no later one.
	Only []int `json:"only,omitempty"`
	// AtRest: the agent did not take its images during a turn, so it goes between two.
	AtRest bool `json:"atrest,omitempty"`
	// Vain: how many keys of MoltenTerm's the agent answered none of, for this message.
	Vain int `json:"-"`
}

// numbered gives its images the numbers the agent drew for them.
func (m outMessage) numbered() draftText {
	images := eachOnce(m.Message.Images)
	for i := range images {
		if i < len(m.Numbers) {
			images[i].N = m.Numbers[i]
		}
	}
	return m.Message.withNumbers(images)
}

// written is the message as the agent's record should have it.
func (m outMessage) written() string {
	var ids []string
	for _, image := range m.Message.Images {
		ids = append(ids, image.key())
	}
	return nameImages(cleanMessage(m.Message.Text), numbersOf(ids, m.Numbers))
}

// OutboxSend sends what the field holds: the Now of the edit it comes with.
type OutboxSend struct {
	Id    string `json:"id"`
	Agent string `json:"agent,omitempty"`
}

// OutboxItem is a message of the outbox as the windows show it. Way and Act: see outReason. Cancelling: it is being taken back.
type OutboxItem struct {
	Id         string       `json:"id"`
	Text       string       `json:"text"`
	Images     []DraftImage `json:"images,omitempty"`
	At         int64        `json:"at"`
	Phase      string       `json:"phase"`
	Reason     string       `json:"reason,omitempty"`
	Program    string       `json:"program,omitempty"`
	Way        string       `json:"way,omitempty"`
	Act        string       `json:"act,omitempty"`
	Stuck      bool         `json:"stuck,omitempty"`
	Cancelling bool         `json:"cancelling,omitempty"`
	EnteredAt  int64        `json:"enteredat,omitempty"`
	// AgentName: what the words call an agent that does not run, and has no first name then.
	AgentName string `json:"agentname,omitempty"`
}

// OutboxRead is a message the agent took. Late: the writer asked for it back too late. Kind: see ConversationResult.
type OutboxRead struct {
	Id      string `json:"id"`
	SentAt  int64  `json:"sentat"`
	Numbers []int  `json:"numbers,omitempty"`
	Kind    string `json:"kind,omitempty"`
	Late    bool   `json:"late,omitempty"`
}

func itemOf(m outMessage) OutboxItem {
	item := OutboxItem{Id: m.Id, Text: m.Message.Text, Images: m.Message.Images, At: m.At, Phase: m.Phase, Reason: m.Reason,
		Program: m.Program, Cancelling: m.Cancel, EnteredAt: m.EnteredAt, AgentName: molten.AgentDisplayName(m.Agent)}
	if m.Reason != "" {
		why := outReasonOf(m.Reason)
		item.Way, item.Act, item.Stuck = why.Way, why.Act, why.Stuck
	}
	return item
}

func itemsOf(box []outMessage) (items []OutboxItem) {
	for _, m := range box {
		items = append(items, itemOf(m))
	}
	return items
}

// The state.

func (s draftState) outAt(id string) int {
	if id == "" {
		return -1
	}
	return slices.IndexFunc(s.Outbox, func(m outMessage) bool { return m.Id == id })
}

func (s draftState) outOf(id string) (outMessage, bool) {
	if at := s.outAt(id); at >= 0 {
		return s.Outbox[at], true
	}
	return outMessage{}, false
}

// editOut changes a message, in a copy: the states given out keep theirs. false: it is there no more.
func (s *draftState) editOut(id string, fn func(m *outMessage)) bool {
	at := s.outAt(id)
	if at < 0 {
		return false
	}
	s.Outbox = slices.Clone(s.Outbox)
	fn(&s.Outbox[at])
	return true
}

func (s *draftState) dropOut(id string) (m outMessage, ok bool) {
	if m, ok = s.outOf(id); !ok {
		return m, false
	}
	s.Outbox = slices.DeleteFunc(slices.Clone(s.Outbox), func(o outMessage) bool { return o.Id == id })
	if len(s.Outbox) == 0 {
		s.Outbox = nil
	}
	return m, true
}

// wentTo: the message was typed for this process, as far as is known: where no prompt is read, the process is not kept.
func (m outMessage) wentTo(agent draftAgent) bool {
	return m.Process == draftAgent{} || m.Process == agent
}

// waitsAgain: nothing of the message left.
func (m *outMessage) waitsAgain() {
	m.Phase, m.EnteredAt, m.Queued, m.Numbers = outPhaseWaiting, 0, false, nil
}

// givesBack puts a message in the draft, before what the field holds.
func (s *draftState) givesBack(id string) bool {
	m, ok := s.dropOut(id)
	if !ok {
		return false
	}
	s.Draft = joinDrafts(m.Message, s.Draft)
	if s.Doubt != nil && s.Doubt.Id == id {
		// It may be in the prompt yet, and leave from there: it is the draft's again.
		doubt := *s.Doubt
		doubt.Id = ""
		s.Doubt = &doubt
	}
	return true
}

// tookOut: the agent has the message for good.
func (s *draftState) tookOut(id string) (outMessage, bool) {
	m, ok := s.dropOut(id)
	if ok && s.Doubt != nil && s.Doubt.Id == id {
		s.Doubt = nil
	}
	return m, ok
}

// popped: the message that waited in the agent's queue is in its prompt again, whence it may leave.
func (s *draftState) popped(id string, at int64) {
	m, ok := s.outOf(id)
	if !ok {
		return
	}
	s.maybeBack(m, at)
	s.editOut(id, (*outMessage).waitsAgain)
}

// maybeBack: the prompt may hold the message, which the next reading tells.
func (s *draftState) maybeBack(m outMessage, at int64) {
	message := m.numbered()
	s.holdsMaybe(message)
	s.Doubt = &draftDoubt{Id: m.Id, Texts: []doubtText{{Text: message, Rest: m.Message}}, At: at, Whole: true}
}

// backToPerson: a person has the message in the agent's prompt, and it is the draft's from now on. looked: the prompt was read since,
// else it held the message when they took it back, and what they did since is told from that.
func (s *draftState) backToPerson(id string, looked bool) {
	m, ok := s.outOf(id)
	if !ok {
		return
	}
	s.givesBack(id)
	if !looked {
		message := m.numbered()
		s.promptHolds(message, inPrompt(message, message.Images, false), m.EnteredAt)
	}
	s.Doubt = nil
}

// holdsMaybe: the prompt may hold message, which its next reading tells.
func (s *draftState) holdsMaybe(message draftText) {
	if s.Next != nil || s.Prompt.alike(message) {
		return
	}
	s.Next, s.Pasted = &message, eachOnce(message.Images)
}

// away is the message whose words may be in the prompt and are not in the draft.
func (s draftState) away() (draftText, bool) {
	if s.Out != nil {
		return *s.Out, true
	}
	if s.Doubt != nil {
		if m, ok := s.outOf(s.Doubt.Id); ok {
			return m.Message, true
		}
	}
	return draftText{}, false
}

// claims: an image of the draft, of the message that leaves or of one that waits.
func (s draftState) claims(image DraftImage) bool {
	return s.Draft.holds(image) || (s.Out != nil && s.Out.holds(image)) ||
		slices.ContainsFunc(s.Outbox, func(m outMessage) bool { return m.Message.holds(image) })
}

// onlyThere are the numbers of the images that only the prompt holds, but for those of the message.
func (s draftState) onlyThere(m outMessage) (numbers []int) {
	for _, i := range s.Prompt.Images {
		if i.inPromptOnly() && !m.Message.holds(i) {
			numbers = append(numbers, i.N)
		}
	}
	return numbers
}

// losesOnlyThere: the writer agreed to lose the images they were asked about, which only the prompt holds (Only). The draft shows
// them as gone, which an image of the prompt is not (DraftImage.key): nothing keeps the prompt for them any more.
func (s *draftState) losesOnlyThere(id string) {
	m, _ := s.outOf(id)
	held := slices.DeleteFunc(slices.Clone(s.Prompt.Images), func(i DraftImage) bool {
		return i.inPromptOnly() && !m.Message.holds(i) && slices.Contains(m.Only, i.N)
	})
	s.promptImagesAre(held)
}

// inSession: the agent's conversation is id now, "" for not known. A message written before it was known belongs to it, and so does
// one that waited behind a command of the outbox that began another one (Renewed).
func (s *draftState) inSession(id string) {
	if id == "" {
		return
	}
	for _, m := range s.Outbox {
		if m.Session == "" || (s.Renewed != "" && m.Session == s.Renewed) {
			s.editOut(m.Id, func(m *outMessage) { m.Session = id })
		}
	}
	if id != s.Renewed {
		s.Renewed = ""
	}
}

// renews: the command begins another conversation of the agent, in which the messages behind it are to go. /compact keeps the
// conversation, and its id.
func renews(text string) bool {
	command, _, _ := strings.Cut(strings.TrimSpace(text), " ")
	return command == "/clear"
}

// doubtsOutbox: the file came while MoltenTerm ran, and it is none of its own. What it holds goes nowhere before the developer says.
func (s *draftState) doubtsOutbox() {
	for _, m := range s.Outbox {
		if m.Phase != outPhaseEntered {
			s.editOut(m.Id, func(m *outMessage) { m.Phase, m.Reason = outPhaseAsking, InputReasonForeign })
		}
	}
}

// The desk.

func (d *draftDesk) firstOut(blockId string) (m outMessage, ok bool) {
	d.with(blockId, func(p *draftPane) {
		if ok = len(p.state.Outbox) > 0; ok {
			m = p.state.Outbox[0]
		}
	})
	return m, ok
}

// stands: the message is in the outbox, and its writer did not ask for it back.
func (d *draftDesk) stands(blockId string, id string) (yes bool) {
	d.with(blockId, func(p *draftPane) {
		m, ok := p.state.outOf(id)
		yes = ok && !m.Cancel
	})
	return yes
}

// enters is written before Enter is pressed: an app that stops right after never takes the message for one that did not leave.
// err: the file could not be told, and nothing changed.
func (d *draftDesk) enters(blockId string, id string, at int64, queued bool) (yes bool, err error) {
	_, err = d.changeKept(blockId, func(p *draftPane) {
		if m, ok := p.state.outOf(id); !ok || m.Cancel {
			return
		}
		yes = p.state.editOut(id, func(m *outMessage) { m.Phase, m.EnteredAt, m.Queued = outPhaseEntered, at, queued })
	})
	return yes && err == nil, err
}

// sentOut: Enter was pressed on the message, for sure. line: see isAlone.
func (d *draftDesk) sentOut(blockId string, id string, res ConversationResult, line int) {
	d.change(blockId, func(p *draftPane) {
		p.sentId, p.sentLine, p.refusal = id, line, ""
		p.state.editOut(id, func(m *outMessage) { m.Reason, m.Program, m.Numbers = "", "", res.ImageNumbers })
	})
}

// newRefusal: a message that waits is tried again and again, and the log has each reason once.
func (d *draftDesk) newRefusal(blockId string, reason string) (yes bool) {
	d.with(blockId, func(p *draftPane) { yes, p.refusal = p.refusal != reason, reason })
	return yes
}

// took: the agent has the message. It gives it, for its images to be dropped.
func (d *draftDesk) took(blockId string, id string, kind string) (m outMessage, ok bool) {
	d.change(blockId, func(p *draftPane) {
		if m, ok = p.state.tookOut(id); !ok {
			return
		}
		if kind != KindMessage && renews(m.Message.Text) {
			p.state.Renewed = m.Session
		}
		p.read = append(slices.Clone(p.read), OutboxRead{Id: id, SentAt: m.EnteredAt, Numbers: m.Numbers, Kind: kind, Late: m.Cancel})
		if over := len(p.read) - maxOutRead; over > 0 {
			p.read = p.read[over:]
		}
	})
	return m, ok
}

// startsBox: whether a worker is to be started for the outbox.
func (d *draftDesk) startsBox(blockId string) (start bool) {
	d.with(blockId, func(p *draftPane) {
		start = !p.boxing && len(p.state.Outbox) > 0
		p.boxing = p.boxing || start
	})
	return start
}

// stopsBox: the worker stopped in the middle of its work. The next event of the terminal starts another one.
func (d *draftDesk) stopsBox(blockId string) {
	d.with(blockId, func(p *draftPane) { p.boxing = false })
}

// endsBox: nothing waits any more, and the worker ends.
func (d *draftDesk) endsBox(blockId string) (ends bool) {
	d.with(blockId, func(p *draftPane) {
		ends = len(p.state.Outbox) == 0
		p.boxing = !ends
	})
	return ends
}

// wakesBox tells the worker that something changed.
func (d *draftDesk) wakesBox(blockId string) {
	if !d.knows(blockId) {
		return
	}
	select {
	case d.pane(blockId).boxPoke <- struct{}{}:
	default:
	}
}

// What the windows ask.

// sendOut takes what the field holds into the outbox. A refusal is about the message itself, which stays in the field.
func (u *Updater) sendOut(blockId string, send OutboxSend, edit DraftEdit) (*AgentInputResult, error) {
	message, ok := edit.Now.cleaned()
	if !draftBlockPattern.MatchString(send.Id) {
		return nil, fmt.Errorf("no message given")
	}
	if !ok {
		if len(edit.Now.Text) > maxDraftBytes {
			return refusedTooLong(maxDraftBytes), nil
		}
		return nil, fmt.Errorf("this is no message")
	}
	run, running := u.agentRun(blockId)
	running = running && run.Running
	agent := send.Agent
	if agent == "" && running {
		agent = run.Agent
	}
	if r := u.messageRefusal(blockId, agent, message, edit.Now.Text); r != nil {
		u.drafts.edit(blockId, edit)
		return r, nil
	}
	m := outMessage{Id: send.Id, Message: message, Phase: outPhaseWaiting, Agent: agent, At: u.env.Now().UnixMilli()}
	if running {
		m.Process, m.Session = draftAgent{Pid: run.Pid, StartMs: run.PidStartMs}, run.SessionId
	}
	var refusal *AgentInputResult
	fn, known := edits(edit, func(p *draftPane) {
		p.state.inSession(m.Session)
		refusal = p.takesOut(m)
	})
	if !known {
		return nil, fmt.Errorf("this is no message")
	}
	if _, err := u.drafts.changeKept(blockId, fn); err != nil {
		// It stays in the field, where the writer sees it.
		u.drafts.edit(blockId, edit)
		r := refusedNotKept()
		return &r, nil
	}
	return refusal, nil
}

func refusedNotKept() AgentInputResult {
	return refused(InputReasonNotKept, uimsg.Make("termupdate.conversation.notkept"),
		"MoltenTerm cannot write on the disk, so your message was not sent: it would be lost if the app stopped. Free some space, then send again.")
}

// takesOut moves the message from the draft to the outbox.
func (p *draftPane) takesOut(m outMessage) *AgentInputResult {
	if p.state.outAt(m.Id) >= 0 || slices.Contains(p.taken, m.Id) {
		// The answer to the same send never reached the window.
		return nil
	}
	if _, lost := splitText(m.Message, p.state.Draft); !lost.empty() {
		r := refused(InputReasonDraftChanged, uimsg.Make("termupdate.conversation.draftchanged"),
			"Your message was changed or sent from another window or from the terminal: look at it, then send again. Nothing was typed.")
		return &r
	}
	size := len(m.Message.Text)
	for _, o := range p.state.Outbox {
		size += len(o.Message.Text)
	}
	if len(p.state.Outbox) >= maxOutMessages || size > maxOutBytes {
		r := refused(InputReasonOutboxFull, uimsg.Make("termupdate.conversation.outboxfull"),
			"Too many messages wait for this agent: cancel one of them, or wait for the first to leave.")
		return &r
	}
	p.state.Draft = lessDraft(p.state.Draft, m.Message)
	p.state.Outbox = append(slices.Clone(p.state.Outbox), m)
	p.taken = append(p.taken, m.Id)
	if over := len(p.taken) - maxOutMessages; over > 0 {
		p.taken = slices.Clone(p.taken[over:])
	}
	return nil
}

func refusedTooLong(most int) *AgentInputResult {
	r := refused(InputReasonTooLong, uimsg.Make("termupdate.conversation.toolong", "max", fmt.Sprint(most)),
		fmt.Sprintf("This message is longer than %d characters: shorten it. Nothing was typed.", most))
	return &r
}

// messageRefusal is what is wrong with the message itself, wherever the agent is.
func (u *Updater) messageRefusal(blockId string, agent string, message draftText, raw string) *AgentInputResult {
	text, _ := placeImages(cleanMessage(raw), len(message.Images))
	if message.empty() {
		r := refused(InputReasonUnknownAction, uimsg.Make("termupdate.line.none"), "There is no line to type: nothing was typed.")
		return &r
	}
	name := molten.AgentDisplayName(agent)
	if writes, _ := u.conversationWrites(agent); agent != "" && !writes {
		r := refusedNotYet(name)
		return &r
	}
	copies, _ := splitImages(imageKeys(message))
	if _, refusal := u.imageRefusal(blockId, copies); refusal != nil {
		return refusal
	}
	if text != "" && strings.ContainsRune(modeStartChars, rune(text[0])) && !ModeStartWithSpace {
		r := refusedModeStart(name)
		return &r
	}
	if strings.HasPrefix(text, "/") && len(message.Images) > 0 {
		r := refusedImageCommand(name)
		return &r
	}
	return nil
}

// imageKeys names the images of a message as a ConversationRequest does.
func imageKeys(message draftText) (keys []string) {
	for _, image := range message.Images {
		keys = append(keys, image.key())
	}
	return keys
}

// cancelOut takes a message back: at once where the agent cannot have it, else as soon as its keys stopped or its queue gave it back.
func (u *Updater) cancelOut(blockId string, id string) {
	u.drafts.change(blockId, func(p *draftPane) {
		m, ok := p.state.outOf(id)
		if !ok {
			for i := range p.read {
				if p.read[i].Id == id {
					p.read = slices.Clone(p.read)
					p.read[i].Late = true
				}
			}
			return
		}
		if m.Phase == outPhaseWaiting || m.Phase == outPhaseAsking {
			p.state.givesBack(id)
			return
		}
		p.state.editOut(id, func(m *outMessage) { m.Cancel, m.Reason = true, "" })
	})
}

// sendOutAgain: the writer answered the question about a message with "send".
func (u *Updater) sendOutAgain(blockId string, id string) {
	now := u.env.Now().UnixMilli()
	if m, ok := u.drafts.state(blockId).outOf(id); !ok || m.Phase != outPhaseAsking {
		return
	} else if fate, rec := u.fateOf(blockId, m); m.Reason == InputReasonUnproven && (fate == companion.QueueTaken || fate == companion.QueueHeld) {
		// Its record came while the writer read the question.
		u.provedOut(blockId, m, rec)
		return
	}
	run, running := u.agentRun(blockId)
	u.drafts.update(blockId, func(s *draftState) {
		if m, ok := s.outOf(id); !ok || m.Phase != outPhaseAsking {
			return
		}
		s.editOut(id, func(m *outMessage) {
			m.Agreed, m.AgreedAt, m.Vain = m.Reason, now, 0
			// It was written for a run that is gone, or for this one: the writer sends it to the one they see.
			m.Process, m.Session, m.Reason, m.Program = draftAgent{}, "", "", ""
			if running && run.Running {
				m.Process, m.Session = draftAgent{Pid: run.Pid, StartMs: run.PidStartMs}, run.SessionId
			}
			m.waitsAgain()
		})
	})
}
