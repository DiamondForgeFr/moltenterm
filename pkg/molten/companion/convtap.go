// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import "strings"

// What an adapter tells the session's timeline besides what the companion reads (timeline.go). Each call does nothing
// when no conversation view holds the session, so a transcript nobody reads as a conversation pays nothing for them. Three of
// them also tell the Context block a name or a count (contextfacts.go), whoever reads the session.

// Timeline is the session's conversation, nil while no conversation view holds it.
func (s *Session) Timeline() *Timeline {
	return s.tl
}

// keepTimeline starts the session's timeline. A session already read must be read again from its start for the
// timeline to hold its past (transcript.go does).
func (s *Session) keepTimeline() {
	if s.tl == nil {
		s.tl = makeTimeline()
	}
}

func (s *Session) dropTimeline() {
	s.tl = nil
}

// SetRecordOffset starts the record that begins at off in the transcript: the keys of its items are made of it.
func (s *Session) SetRecordOffset(off int64) {
	if s.tl != nil {
		s.tl.beginRecord(off)
	}
}

// NoteRecordId tells the id of the record being parsed: a record the timeline showed already is not shown twice (a
// transcript that carries over the records of the one it resumes).
func (s *Session) NoteRecordId(id string) {
	if s.tl != nil {
		s.tl.seen(id)
	}
}

// NoteRecordPart tells the id of one part of the record being parsed, within its kind ("call", "out"): a transcript that
// carries over the records of another (a forked or resumed Codex session) shows each call once. The key is made here, once a
// timeline wants it.
func (s *Session) NoteRecordPart(kind string, id string) {
	if s.tl != nil && id != "" {
		s.tl.seen(kind + ":" + id)
	}
}

// NoteUserMessage shows a message of the developer, with the images it holds; viaQueue: it reached the agent in the
// middle of its turn.
func (s *Session) NoteUserMessage(text string, images []ConvImage, at int64, viaQueue bool) {
	if s.tl != nil {
		s.tl.userMessage(text, images, at, viaQueue)
	}
}

// NoteTaskStart: a task of the agent begins, in a transcript that records where its tasks begin and end (Codex's turns).
// turnId is the task's own id: a task already shown is read again as a copy of history and shown once.
func (s *Session) NoteTaskStart(turnId string, at int64) {
	if s.tl != nil {
		s.tl.taskStart(turnId, at)
	}
}

// NoteTaskEnd: the record that ends a task has been read.
func (s *Session) NoteTaskEnd() {
	if s.tl != nil {
		s.tl.taskEnd()
	}
}

// NoteTaskMessage shows a message of the developer that a task of the agent records: the first one of the task opens its
// turn, another one in a task still at work reached the agent in the middle of it.
func (s *Session) NoteTaskMessage(text string, images []ConvImage, at int64) {
	if s.tl != nil {
		s.tl.taskMessage(text, images, at)
	}
}

// NoteEditCall tells that the file edits of this record are the ones of the call id.
func (s *Session) NoteEditCall(id string, at int64) {
	if s.tl != nil {
		s.tl.editCall(id, at)
	}
}

// NoteClear: the developer cleared the conversation here (/clear).
func (s *Session) NoteClear(at int64) {
	if s.tl != nil {
		s.tl.clear(at)
	}
}

// notePlan gives the timeline the agent's task list as it stands after a change; full: the record gave the whole list.
func (s *Session) notePlan(full bool) {
	if s.tl != nil {
		s.tl.plan(s.todos, s.recordAt, full)
	}
}

// noteUnknownTask: the record changes a task this read never saw created, and gives no text for it.
func (s *Session) noteUnknownTask() {
	if s.tl != nil && !s.tl.skip {
		s.tl.noteUnresolved()
	}
}

// NoteQueue follows the CLI's queue of the developer's messages (enqueue, remove, popAll).
func (s *Session) NoteQueue(op string, text string, at int64) {
	if s.tl != nil {
		s.tl.queue(op, text, at)
	}
}

// NoteInterrupted: the developer stopped the agent.
func (s *Session) NoteInterrupted(at int64) {
	if s.tl != nil {
		s.tl.interrupt(at)
	}
}

// NoteToolInput gives a call its exact input.
func (s *Session) NoteToolInput(id string, input map[string]any) {
	if s.tl != nil {
		s.tl.toolInput(id, input)
	}
}

// NoteToolResult gives a call its result: the tool's output (a string, or blocks), and whether it failed.
func (s *Session) NoteToolResult(id string, content any, isError bool) {
	s.noteContextReadDone(id, isError)
	if s.tl != nil {
		s.tl.toolResult(id, content, isError)
	}
}

// NoteShownCall shows a call the transcript records as one finished record, with no call of the session to match it
// (Codex's web search): its name, its input and its target, done.
func (s *Session) NoteShownCall(name string, input map[string]any, at int64) {
	if s.tl != nil {
		s.tl.shownCall(name, input, at)
	}
}

// NoteToolAnswers gives a call of the question tool the developer's answers its result record holds, keyed by the exact text
// of each question.
func (s *Session) NoteToolAnswers(id string, answers map[string]any) {
	if s.tl != nil && answers != nil {
		s.tl.toolAnswers(id, answers)
	}
}

// NoteToolAnswersById gives a call of the question tool the answers its result record keys by each question's id.
func (s *Session) NoteToolAnswersById(id string, answers map[string]string) {
	if s.tl != nil && answers != nil {
		s.tl.toolAnswersById(id, answers)
	}
}

// NoteToolTooLarge ends a call whose result record was too large to be read.
func (s *Session) NoteToolTooLarge(id string) {
	s.noteContextReadDone(id, false)
	if s.tl != nil {
		s.tl.toolTooLarge(id)
	}
}

// NoteCompact: the CLI compacted its context here.
func (s *Session) NoteCompact(at int64) {
	s.noteContextCompact()
	if s.tl != nil {
		s.tl.compact(at)
	}
}

// NoteUnknown: the record being parsed is one the adapter does not know; kind and name say what it is (a record's type
// and subtype, a block's type), for the developer. They are joined here, once a timeline wants them: a session nobody
// reads as a conversation builds no string for a record it only counts.
func (s *Session) NoteUnknown(kind string, name string, at int64) {
	if s.tl != nil {
		s.tl.unknown(strings.TrimSpace(kind+" "+name), at)
	}
}

// NoteAgentTurn: the record being parsed tells the agent something while it is not working (a background agent ended):
// its work starts a turn of its own, which no message of the developer opens.
func (s *Session) NoteAgentTurn(at int64) {
	if s.tl != nil {
		s.tl.agentTurn(at)
	}
}
