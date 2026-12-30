// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentrequest

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/termtext"
)

// The matching rule (FR-CONV-007, AC-4). A message of a transcript shows as a request only when it is the message a
// record of MoltenTerm's stands for. A record is written by the typing path alone, once the line went in (typed.go); the
// words of a message never make one. A record stands for one message at most, the one that meets all of this:
//
//  1. SAME TERMINAL. The conversation is the one of the terminal the line was typed in, and of the same agent CLI.
//  2. SAME SESSION. The transcript is the one the agent wrote when the line was typed. When no transcript was known then,
//     it must be the one of the very run the line was typed in, linked for sure (not a guess, not a session the developer
//     picked). For the first prompt of an agent MoltenTerm started, it is the first session that terminal's agent reported
//     afterwards, or the one of a run that started right after the command was typed.
//  3. THE FIRST MESSAGE AFTER THE TYPING. The transcript's size is taken just before the paste: only the first message of
//     the developer recorded past it can be the line. The read must hold every message from there on, else nothing is
//     proved. Without a known transcript, the message times stand for the size. For the first prompt of an agent, only
//     the very first message of the whole transcript can be it.
//  4. IN TIME. The message is recorded after the typing, and within a bound: 2 minutes when MoltenTerm pressed Enter, a
//     day when the line waited in the prompt for the developer's Enter, 30 minutes for an agent that starts.
//  5. SAME TEXT. When MoltenTerm pressed Enter, the message is the line, whole, with no picture. When the developer
//     pressed Enter, the message starts with the line, and what follows is the developer's own words, shown as such.
//
// The message found is written in the record (Tie), so later reads and older pages know it again: 1, 2 and 5 are checked
// each time, and the tie replaces 3 and 4. A record already tied never moves to another message.
//
// Whatever fails, the message stays an ordinary one. So a forged "[From MoltenTerm] …", a pasted copy of a real request,
// the same text sent again, the record of another session or terminal, and a second message for one record all stay
// ordinary messages.
//
// Limits, all on the side of the ordinary message but the last two:
//   - A session resumed in another terminal, or copied to another file by its CLI, shows its past requests as messages.
//   - A line typed after a draft the developer had in the prompt stays part of the developer's message.
//   - A message the CLI recorded more than the bound after the typing (a queue, a clock that was set) stays a message.
//   - When the CLI never recorded the line (it lost it), the developer's own copy of that very line, sent as the next
//     message and within the bound, takes its place: nothing in a transcript tells the two apart.
//   - The records are files of the user's account, in MoltenTerm's data folder. A program that runs as the user and
//     writes there could make one, as it could write the transcript itself. An entry gives no right, so all it would win
//     is a wrong drawing.
const (
	clockSlack      = time.Second
	submittedWindow = 2 * time.Minute
	waitingWindow   = 24 * time.Hour
	openingWindow   = 30 * time.Minute
)

// Message is one message of the developer, as a transcript holds it. Text: as the conversation shows it
// (termtext.Message). Offset: where its record begins in the transcript, which is only appended to.
type Message struct {
	Key    string
	Offset int64
	At     int64
	Text   string
	Images int
}

// Read is what was read of the session a terminal's conversation shows.
type Read struct {
	BlockId string
	Agent   string
	// Session: the transcript's own id.
	Session string
	// Run: when the run of the agent that the session is followed for started; Sure: the session is that run's for sure.
	Run  int64
	Sure bool
	// From: Messages holds every message of the developer recorded from this offset on, oldest first.
	From     int64
	Messages []Message
}

// Tie is the message a record stands for.
type Tie struct {
	Key string `json:"key"`
	At  int64  `json:"at"`
}

// Found is what a message shows: the requests it is made of, and the developer's own words after them. More than one
// only when several lines waited in the prompt for one Enter.
type Found struct {
	Records []Record
	Rest    string
}

func textSum(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// setLine keeps the line, and the length and sum of what a transcript shows of it: they outlive the line itself.
func (rec *Record) setLine(line string) {
	shown := termtext.Message(line)
	rec.Line, rec.LineLen, rec.LineSum = line, len(shown), textSum(shown)
}

// startsText tells whether text starts with the record's line; the rest follows it.
func (rec *Record) startsText(text string) (string, bool) {
	if rec.LineLen <= 0 || len(text) < rec.LineLen || textSum(text[:rec.LineLen]) != rec.LineSum {
		return "", false
	}
	return text[rec.LineLen:], true
}

// ofSession is rules 1 and 2.
func (rec *Record) ofSession(read Read) bool {
	if rec.Agent == "" || rec.Agent != read.Agent || read.Session == "" {
		return false
	}
	if rec.Session != "" {
		return rec.Session == read.Session
	}
	if !read.Sure || read.Run <= 0 {
		return false
	}
	if rec.Opening {
		return read.Run >= rec.At-clockSlack.Milliseconds() && read.Run <= rec.At+openingWindow.Milliseconds()
	}
	return rec.Run == read.Run
}

func (rec *Record) window() time.Duration {
	switch {
	case rec.Opening:
		return openingWindow
	case rec.Submitted:
		return submittedWindow
	}
	return waitingWindow
}

// messageOf is the index of the one message of the read the record can stand for: the one it is tied to, else rules 3
// and 4.
func (rec *Record) messageOf(read Read) (int, bool) {
	if !rec.ofSession(read) {
		return 0, false
	}
	if rec.Tie != nil {
		for i, msg := range read.Messages {
			if msg.Key == rec.Tie.Key {
				return i, msg.At == rec.Tie.At
			}
		}
		return 0, false
	}
	i, ok := rec.firstAfter(read)
	if !ok {
		return 0, false
	}
	at := read.Messages[i].At
	return i, at > 0 && at >= rec.At-clockSlack.Milliseconds() && at <= rec.At+rec.window().Milliseconds()
}

// firstAfter is rule 3: the first message after the typing, when the read proves which one it is.
func (rec *Record) firstAfter(read Read) (int, bool) {
	if len(read.Messages) == 0 {
		return 0, false
	}
	if rec.Opening {
		return 0, read.From <= 0
	}
	if rec.Offset >= 0 {
		if read.From > rec.Offset {
			return 0, false
		}
		for i, msg := range read.Messages {
			if msg.Offset >= rec.Offset {
				return i, true
			}
		}
		return 0, false
	}
	before := rec.At - clockSlack.Milliseconds()
	if first := read.Messages[0].At; read.From > 0 && (first <= 0 || first >= before) {
		return 0, false
	}
	for i, msg := range read.Messages {
		if msg.At >= before {
			return i, true
		}
	}
	return 0, false
}

// matchMessages gives each message of the read the records it is made of, by its index. records: in the order they were
// typed.
func matchMessages(records []*Record, read Read) map[int][]*Record {
	candidates := map[int][]*Record{}
	for _, rec := range records {
		if i, ok := rec.messageOf(read); ok {
			candidates[i] = append(candidates[i], rec)
		}
	}
	found := map[int][]*Record{}
	for i, recs := range candidates {
		if of, _ := madeOf(read.Messages[i], recs); len(of) > 0 {
			found[i] = of
		}
	}
	return found
}

// madeOf is rule 5: the records whose lines the message is made of, and the developer's own words after them.
func madeOf(msg Message, recs []*Record) ([]*Record, string) {
	for _, rec := range recs {
		if !rec.Submitted && !rec.Opening {
			continue
		}
		if rest, ok := rec.startsText(msg.Text); ok && rest == "" && msg.Images == 0 {
			return []*Record{rec}, ""
		}
	}
	var of []*Record
	rest := msg.Text
	for _, rec := range recs {
		if rec.Submitted || rec.Opening {
			continue
		}
		if after, ok := rec.startsText(rest); ok {
			of, rest = append(of, rec), strings.TrimSpace(after)
		}
	}
	return of, rest
}
