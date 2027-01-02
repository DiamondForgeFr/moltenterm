// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"log"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/wavetermdev/waveterm/pkg/molten/companion"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// What the agent recorded of the messages (#3197). A message whose Enter was refused stays in the prompt and in the draft. When a
// person then presses Enter in the terminal, or when the app stopped right after it pressed it, no key says that this very message
// left: the agent's own transcript does, and it takes the message out of the draft. The same record, after a send that went well,
// tells whether the agent was given what was written.

const (
	// provesWait: how long a hand-over or a send waits for the record of an Enter pressed just before it.
	provesWait = 2 * time.Second
	// recordWait: how long the record of a message is looked for in the background.
	recordWait    = 30 * time.Second
	recordPollMin = 250 * time.Millisecond
	recordPollMax = 4 * time.Second
	// recordSettles: how long a record that is not the message stands alone before it is taken for it. recordLate: one that came
	// later after Enter may be another's.
	recordSettles = 3 * time.Second
	recordLate    = 15 * time.Second
)

// draftDoubt is a text that is in the draft and may be in the agent's prompt, whence it may still leave: a message whose Enter was
// refused, or what a hand-over was putting there when it lost sight of it.
type draftDoubt struct {
	// Texts: those that may have been in the prompt, one of them. At: since when (Unix milliseconds).
	// Whole: the one text there is was typed there to its end.
	Texts []doubtText `json:"texts"`
	At    int64       `json:"at"`
	Whole bool        `json:"whole,omitempty"`
	// Entered: when a person pressed Enter on it. Cut: they emptied the prompt otherwise first.
	Entered int64 `json:"entered,omitempty"`
	Cut     bool  `json:"cut,omitempty"`
	// Id: it is a message of the outbox, which has it in the draft's place (#3212).
	Id string `json:"id,omitempty"`
}

// doubtText: Rest is what the draft still has of Text.
type doubtText struct {
	Text draftText `json:"text"`
	Rest draftText `json:"rest"`
}

// left gives what the agent recorded of it that the draft still has, and when: one of the texts to the letter, but for what Claude
// Code changes (the marks of the images, the blanks at both ends). The first message after a person pressed Enter on it is what the
// prompt held then: the text with what they typed after it, or less what they took out at its end. An image left only if the record
// has its very number: another one may be a person's.
func (d draftDoubt) left(recorded []companion.SentMessage, folder string) (rest draftText, at int64, ok bool) {
	entered := false
	for _, m := range recorded {
		// The path of an image the agent did not take went with the message: it is no word of anybody.
		paths := litterOf(folder, m.Text)
		refused := func(i DraftImage) bool {
			return i.Id != "" && slices.ContainsFunc(paths, func(path string) bool { return strings.Contains(path, i.Id) })
		}
		sent := fromPrompt(m.Text, false, nil, paths)
		numbered := func(t doubtText) draftText {
			return t.Rest.without(func(i DraftImage) bool { return refused(i) || !sent.hasNumberOf(i, t.Text) })
		}
		for _, t := range d.Texts {
			if t.Text.recordedAs(sent) || t.Text.withoutTags().recordedAs(sent) || (len(paths) > 0 && len(sent.words()) > 0 && slices.Equal(sent.words(), t.Text.words())) {
				return numbered(t), m.At, true
			}
		}
		if entered || d.Entered == 0 || m.At < d.Entered {
			continue
		}
		entered = true
		most := 0
		for _, t := range d.Texts {
			if words := len(t.Text.words()); words > most && sent.goesOn(t.Text.wordsAlone()) {
				rest, at, ok, most = numbered(t), m.At, true, words
			}
		}
		if ok {
			return rest, at, true
		}
		if start := d.startIn(sent); start != "" {
			rest = numbered(d.Texts[0])
			_, out := splitText(rest.wordsAlone(), draftText{Text: start})
			_, rest = splitText(rest, out)
			return rest, m.At, true
		}
		// The number says by itself that an image left, with whatever words.
		for _, t := range d.Texts {
			if images := numbered(t).Images; len(images) > 0 {
				return makeDraftText(strings.Repeat(imageMark+" ", len(images)), images), m.At, true
			}
		}
	}
	return draftText{}, 0, false
}

// startIn is the start of the text that sent opens with, when a person changed its end before they sent it: all that sent has, or
// half of the text at least. Less than that may be another message.
func (d draftDoubt) startIn(sent draftText) string {
	words := sent.words()
	if !d.Whole || len(words) == 0 {
		return ""
	}
	if d.Texts[0].Text.wordsAlone().goesOn(sent.wordsAlone()) {
		return sent.wordsAlone().Text
	}
	text, same := d.Texts[0].Text.words(), 0
	for same < min(len(text), len(words)) && text[same] == words[same] {
		same++
	}
	if 2*same < len(text) {
		return ""
	}
	return strings.Join(words[:same], " ")
}

func (d draftText) wordsAlone() draftText { return draftText{Text: d.Text} }

// withoutTags: d as its record reads when d quotes a pair of Claude Code's own paste tags.
func (d draftText) withoutTags() draftText {
	return draftText{Text: companion.WithoutPasteTags(d.Text), Images: d.Images}
}

// hasNumberOf: image, whose number text knows, is in d.
func (d draftText) hasNumberOf(image DraftImage, text draftText) bool {
	at := slices.IndexFunc(text.Images, func(i DraftImage) bool { return sameImage(i, image) && i.N > 0 })
	return at >= 0 && slices.ContainsFunc(d.Images, func(i DraftImage) bool { return i.N == text.Images[at].N })
}

func (d draftText) recordedAs(sent draftText) bool {
	switch {
	case len(d.Images) == 0 && len(sent.Images) == 0:
		return sameText(sent.Text, d.Text)
	case len(d.words()) == 0:
		return len(sent.words()) == 0 && slices.ContainsFunc(d.Images, func(i DraftImage) bool { return sent.hasNumberOf(i, d) })
	}
	return slices.Equal(sent.words(), d.words())
}

// withNumbers gives its images the numbers of those MoltenTerm pasted.
func (d draftText) withNumbers(pasted []DraftImage) draftText {
	d.Images = slices.Clone(d.Images)
	for i := range d.Images {
		if at := slices.IndexFunc(pasted, func(p DraftImage) bool { return sameImage(p, d.Images[i]) && p.N > 0 }); at >= 0 {
			d.Images[i].N = pasted[at].N
		}
	}
	return d
}

// notTaken: the agent did not take images, whose paths lie in the prompt. The numbers it drew meanwhile are a person's images', and
// prove nothing of the text that may leave from there.
func (s *draftState) notTaken(images []DraftImage) {
	if s.Doubt == nil || s.Doubt.Entered > 0 || len(images) == 0 {
		return
	}
	doubt := *s.Doubt
	doubt.Texts = slices.Clone(doubt.Texts)
	for i := range doubt.Texts {
		text := &doubt.Texts[i].Text
		text.Images = slices.Clone(text.Images)
		for at := range text.Images {
			if slices.ContainsFunc(images, func(o DraftImage) bool { return sameImage(o, text.Images[at]) }) {
				text.Images[at].N = 0
			}
		}
	}
	s.Doubt = &doubt
}

// wasSent: the agent recorded the text at. A draft that has it no more as it was is another text.
func (s *draftState) wasSent(sent draftText, at int64) {
	boxed := s.Doubt != nil && s.editOut(s.Doubt.Id, func(m *outMessage) {
		// Its worker reads where it stands from the same record.
		m.Phase, m.Reason, m.EnteredAt = outPhaseEntered, "", at
	})
	if _, missing := splitText(sent, s.Draft); missing.empty() && !boxed {
		s.Draft = lessDraft(s.Draft, sent)
	}
	if s.Doubt != nil && s.Doubt.Entered > 0 {
		// The record is dated by when the agent read the key, which may be after MoltenTerm pressed its own behind it.
		at = min(at, s.Doubt.Entered)
	}
	s.Doubt = nil
	if s.LookedAt <= at {
		s.promptGone()
	}
}

// provesSent takes out of the draft the message that the agent recorded since. open: nothing tells of it yet.
func (u *Updater) provesSent(blockId string) (open bool) {
	doubt := u.drafts.state(blockId).Doubt
	if doubt == nil || u.env.SentMessages == nil {
		return false
	}
	recorded, _ := u.env.SentMessages(blockId, doubt.At)
	// One that came back from the agent's queue is in the prompt, and has not left.
	recorded = slices.DeleteFunc(recorded, func(m companion.SentMessage) bool { return m.Queue == companion.QueueBack })
	sent, at, ok := doubt.left(recorded, u.drafts.state(blockId).Folder)
	if !ok {
		return true
	}
	u.drafts.update(blockId, func(s *draftState) {
		if s.Doubt == doubt {
			s.wasSent(sent, at)
		}
	})
	return false
}

// awaitsProof is provesSent for an Enter pressed a moment ago, whose record may be on its way. read: when the agent had read its keys
// for sure, which may be long after the Enter.
func (u *Updater) awaitsProof(blockId string, read int64) {
	for u.provesSent(blockId) {
		doubt := u.drafts.state(blockId).Doubt
		if doubt == nil || doubt.Entered == 0 || u.env.Now().UnixMilli()-max(doubt.Entered, read) >= provesWait.Milliseconds() {
			return
		}
		u.env.Sleep(recordPollMin)
	}
}

// followsDoubt looks for the proof in the background, so that the windows hear of it with no one asking.
func (u *Updater) followsDoubt(blockId string) {
	if u.env.SentMessages == nil || u.drafts.state(blockId).Doubt == nil || !u.drafts.proves(blockId, true) {
		return
	}
	u.background("provesSent", func() {
		defer u.drafts.proves(blockId, false)
		u.pollsRecord(func() bool { return !u.provesSent(blockId) })
	})
}

func (u *Updater) background(name string, does func()) {
	if u.spawn != nil {
		u.spawn(func() { runsRecovered(name, does) })
		return
	}
	go runsRecovered(name, does)
}

func runsRecovered(name string, does func()) {
	defer func() { panichandler.PanicHandler("molten:termupdate:"+name, recover()) }()
	does()
}

func (u *Updater) pollsRecord(found func() bool) bool {
	end, wait := u.env.Now().Add(recordWait), recordPollMin
	for !found() {
		if !u.env.Now().Before(end) {
			return false
		}
		u.env.Sleep(wait)
		wait = min(2*wait, recordPollMax)
	}
	return true
}

// sentMessage is a message that was sent. written: as its reader should find it, each image named once at its place. line: the
// message's place among what MoltenTerm typed there. alone: the agent rested, and read it at once.
type sentMessage struct {
	written string
	at      int64
	started int64
	line    int
	alone   bool
}

// comparesSent looks at what the agent recorded of a message that was sent. One that is not what was written is logged, in numbers
// only, and the windows are told when it has other words for sure.
func (u *Updater) comparesSent(blockId string, sent sentMessage) {
	var recorded []companion.SentMessage
	same := func() bool {
		recorded, _ = u.env.SentMessages(blockId, sent.at)
		return slices.ContainsFunc(recorded, func(m companion.SentMessage) bool { return sameMessage(sent.written, m.Text) })
	}
	var seen time.Time
	found, differs := false, false
	u.pollsRecord(func() bool {
		if found = same(); found || len(recorded) == 0 {
			return found
		}
		if seen.IsZero() {
			seen = u.env.Now()
		}
		// Only its own record proves something: nobody else typed there since, and nothing came to stand beside it.
		if !u.isRecordOf(blockId, sent, recorded) {
			return false
		}
		differs = u.env.Now().Sub(seen) >= recordSettles
		return differs
	})
	if found || len(recorded) == 0 {
		return
	}
	if differs {
		u.drafts.change(blockId, func(p *draftPane) { p.differs = sent.at })
	}
	u.logLine(differsLine(sent.written, recorded))
}

// isRecordOf: recorded is the record of the message sent, for sure, and has other words.
func (u *Updater) isRecordOf(blockId string, sent sentMessage, recorded []companion.SentMessage) bool {
	if !sent.alone || len(recorded) != 1 || recorded[0].At > sent.at+recordLate.Milliseconds() || u.drafts.lines(blockId) != sent.line {
		return false
	}
	if run, ok := u.agentRun(blockId); !ok || run.Started != sent.started || u.promptKeys(blockId).Typed > sent.at {
		return false
	}
	return !hidesText(recorded[0].Text) &&
		!slices.Equal(wordsToProve(companion.WithoutPasteTags(sent.written)), wordsToProve(companion.WithoutPasteTags(recorded[0].Text)))
}

// hidesText: a mark stands in a record for words that are elsewhere, as Claude Code does with a long text.
func hidesText(record string) bool {
	return slices.ContainsFunc(promptMark.FindAllStringSubmatch(record, -1), func(m []string) bool { return m[1] != "Image" })
}

// wordsToProve are the words of a message but for what a reader cannot see: how its letters are encoded, the characters without a
// shape, the blanks and the marks of its images.
func wordsToProve(text string) []string {
	text = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Cf, r) || (unicode.IsControl(r) && !unicode.IsSpace(r)) {
			return -1
		}
		return r
	}, norm.NFC.String(promptImage.ReplaceAllString(text, " ")))
	return strings.Fields(text)
}

// numbersOf gives the number of each of ids, which may name an image more than once: numbers has one for each image.
func numbersOf(ids []string, numbers []int) (rtn []int) {
	var seen []string
	for _, id := range ids {
		at := slices.Index(seen, id)
		if at < 0 {
			at, seen = len(seen), append(seen, id)
		}
		if at < len(numbers) {
			rtn = append(rtn, numbers[at])
		}
	}
	return rtn
}

func differsLine(written string, recorded []companion.SentMessage) string {
	marks := func(text string) int { return len(promptImage.FindAllString(text, -1)) }
	text := recorded[0].Text
	return fmt.Sprintf("molten: conversation message recorded otherwise than written: messages=%d chars=%d recorded=%d images=%d marks=%d samewords=%t",
		len(recorded), utf8.RuneCountInString(written), utf8.RuneCountInString(text), marks(written), marks(text),
		slices.Equal(fromPrompt(written, false, nil, nil).words(), fromPrompt(text, false, nil, nil).words()))
}

var lineBlanks = regexp.MustCompile(`[ \t]+`)

// sameText: the same text, but for the blanks at both ends, and the spaces that Claude Code records for a tab.
func sameText(a string, b string) bool {
	if strings.Contains(a+b, "\t") {
		a, b = lineBlanks.ReplaceAllString(a, " "), lineBlanks.ReplaceAllString(b, " ")
	}
	return strings.TrimSpace(a) == strings.TrimSpace(b)
}

// sameMessage: the same text, but for the blanks at both ends. Where images are, Claude Code adds blanks of its own beside them. A
// message may itself hold a pair of Claude Code's paste tags, which the record was read without (companion): both lose theirs.
func sameMessage(written string, recorded string) bool {
	written, recorded = companion.WithoutPasteTags(written), companion.WithoutPasteTags(recorded)
	if !promptImage.MatchString(written) {
		return sameText(written, plainText(recorded))
	}
	words := func(text string) []string { return strings.Fields(promptImage.ReplaceAllString(text, " $0 ")) }
	return slices.Equal(words(written), words(recorded))
}

// sameWords: the same message for a reader. One of images alone has as many.
func sameWords(written string, recorded string) bool {
	words := func(text string) []string { return wordsToProve(companion.WithoutPasteTags(plainText(text))) }
	marks := func(text string) int { return len(promptImage.FindAllString(text, -1)) }
	first := words(written)
	return slices.Equal(first, words(recorded)) && (len(first) > 0 || marks(written) == marks(recorded))
}

func (u *Updater) logLine(line string) {
	if u.env.Logf != nil {
		u.env.Logf("%s\n", line)
		return
	}
	log.Printf("%s\n", line)
}
