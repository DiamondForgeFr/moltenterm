// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"bytes"
	"encoding/json"
	"slices"
)

// Where a message of the developer stands for the agent (#3212). A message sent while Claude Code works waits in the CLI's queue: it
// writes an "enqueue", then a "dequeue" and the message, or a "remove" and the message as a "queued_command". When the queue goes
// back to the prompt (a stop, the Up key), it writes a "popAll". Background agents' ends wait in the same queue.
const (
	// QueueNone: the agent read it at once.
	QueueNone = ""
	QueueHeld = "held"
	// QueueLeft: it left the queue, and no record shows that the agent read it yet.
	QueueLeft  = "left"
	QueueTaken = "taken"
	// QueueBack: it is in the prompt again.
	QueueBack = "back"
)

// sentLog follows the messages through the records, in their order.
type sentLog struct {
	sent []SentMessage
	// waiting: what the CLI's queue holds, by the index in sent, notMessage for what is no message of the developer.
	waiting []int
	// dequeued: the next message comes from the queue. popped: what left it then.
	dequeued bool
	popped   int
}

const notMessage = -1

func (l *sentLog) clone() *sentLog {
	return &sentLog{sent: slices.Clone(l.sent), waiting: slices.Clone(l.waiting), dequeued: l.dequeued, popped: l.popped}
}

func (l *sentLog) follow(lines [][]byte) {
	for _, line := range lines {
		if !bytes.Contains(line, sentUserMarker) && !bytes.Contains(line, sentQueueMarker) && !bytes.Contains(line, sentQueuedMarker) {
			continue
		}
		var rec map[string]any
		if json.Unmarshal(line, &rec) != nil {
			continue
		}
		switch str(rec, "type") {
		case "queue-operation":
			l.queue(rec)
		case "attachment":
			if att := obj(rec, "attachment"); str(att, "type") == "queued_command" {
				text, images := claudeQueuedPrompt(att)
				if !l.taken(WithoutPasteTags(text), QueueHeld, QueueLeft) && images > 0 {
					// The queue wrote no words of a message with images.
					l.add(rec, WithoutPasteTags(text), QueueTaken)
				}
			}
		case "user":
			l.message(rec)
		}
	}
}

func (l *sentLog) add(rec map[string]any, text string, queue string) {
	l.sent = append(l.sent, SentMessage{At: parseTime(str(rec, "timestamp")), Text: text, Queue: queue})
}

func (l *sentLog) queue(rec map[string]any) {
	op := str(rec, "operation")
	text, ok := claudeSentText(rec)
	switch op {
	case "enqueue":
		at := notMessage
		if ok {
			at = len(l.sent)
			l.add(rec, text, QueueHeld)
		}
		l.waiting = append(l.waiting, at)
		return
	case "dequeue":
		known := len(l.waiting) > 0
		l.popped = l.leaves("")
		// The start of the queue may be before what was read.
		l.dequeued = !known || l.popped != notMessage
		return
	case "remove":
		l.leaves(WithoutPasteTags(str(rec, "content")))
	case "popAll":
		for _, at := range l.waiting {
			if at != notMessage {
				l.sent[at].Queue = QueueBack
			}
		}
		l.waiting = slices.DeleteFunc(l.waiting, func(at int) bool { return at != notMessage })
	}
	l.dequeued = false
}

// leaves takes the oldest entry out of the queue, or the message that has that text. It gives its index in sent.
func (l *sentLog) leaves(text string) int {
	norm := normalizeConvText(text)
	for i, at := range l.waiting {
		if norm != "" && (at == notMessage || normalizeConvText(l.sent[at].Text) != norm) {
			continue
		}
		l.waiting = slices.Delete(l.waiting, i, i+1)
		if at != notMessage {
			l.sent[at].Queue = QueueLeft
		}
		return at
	}
	return notMessage
}

// claudeQueuedPrompt reads the message of a queued_command, which may be made of blocks, and how many images it holds.
func claudeQueuedPrompt(att map[string]any) (text string, images int) {
	blocks := map[string]any{"content": att["prompt"]}
	for _, item := range arr(blocks, "content") {
		if str(asObj(item), "type") == "image" {
			images++
		}
	}
	return claudePromptText(blocks), max(images, len(arr(att, "imagePasteIds")))
}

// sameQueued: the same message, whose images one record may name and the other not.
func sameQueued(a string, b string) bool {
	if normalizeConvText(a) == normalizeConvText(b) {
		return true
	}
	return bareConvText(a) != "" && bareConvText(a) == bareConvText(b)
}

// taken: a record shows that the agent read this text, of a message that stands at one of from. false: none has it.
func (l *sentLog) taken(text string, from ...string) bool {
	at := slices.IndexFunc(l.sent, func(m SentMessage) bool {
		return slices.Contains(from, m.Queue) && sameQueued(m.Text, text)
	})
	if at < 0 {
		return false
	}
	l.sent[at].Queue = QueueTaken
	l.waiting = slices.DeleteFunc(l.waiting, func(i int) bool { return i == at })
	return true
}

func (l *sentLog) message(rec map[string]any) {
	text, ok := claudeSentText(rec)
	if !ok {
		if _, only := taskNotifications(claudePromptText(obj(rec, "message"))); only && l.dequeued {
			// It is the end of a background agent that left the queue.
			if l.popped != notMessage {
				l.sent[l.popped].Queue = QueueHeld
				l.waiting = slices.Insert(l.waiting, 0, l.popped)
			}
			l.dequeued = false
		}
		return
	}
	if l.dequeued {
		// Several messages of the queue may go as one.
		l.dequeued = false
		l.taken(text, QueueHeld)
		for i := range l.sent {
			if l.sent[i].Queue == QueueLeft {
				l.sent[i].Queue = QueueTaken
			}
		}
		return
	}
	// The words of a message that was taken out of the queue for good may be written again.
	if !l.taken(text, QueueHeld) {
		l.add(rec, text, QueueNone)
	}
}

// trim forgets what came before since, but for what the queue holds.
func (l *sentLog) trim(since int64) {
	cut := slices.IndexFunc(l.sent, func(m SentMessage) bool { return m.At >= since })
	if cut < 0 {
		cut = len(l.sent)
	}
	for _, at := range l.waiting {
		if at != notMessage {
			cut = min(cut, at)
		}
	}
	if l.dequeued && l.popped != notMessage {
		cut = min(cut, l.popped)
	}
	l.sent = slices.Clone(l.sent[cut:])
	for i, at := range l.waiting {
		if at != notMessage {
			l.waiting[i] = at - cut
		}
	}
	if l.popped != notMessage {
		l.popped = max(l.popped-cut, notMessage)
	}
}
