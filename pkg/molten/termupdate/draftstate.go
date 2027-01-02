// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"fmt"
	"slices"
	"strings"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// What MoltenTerm knows of a terminal's draft (#3197). There is one draft per terminal, and the agent's prompt and the message
// fields of the windows show it. The prompt is read only now and then, so the state also holds what it held the last time: what
// changed there since is told from that, never from the draft, which the windows change meanwhile.
//
// The rule behind each step: a word goes away only where it is known that the developer took it out, or that it was sent. On a
// doubt it stays, and what both places hold is there once.

const (
	// Where the draft is being handed.
	// must match frontend/moltenterm-shell/conversation/composer/composer-wire.ts
	DraftToPrompt = "terminal"
	DraftToField  = "conversation"
)

// draftState is what the private file of a terminal's draft holds.
type draftState struct {
	Draft draftText `json:"draft"`
	// Prompt: what the agent's prompt held at LookedAt (Unix milliseconds). All of it is accounted for in Draft: it is there, or the
	// developer took it out.
	Prompt   draftText `json:"prompt"`
	LookedAt int64     `json:"lookedat,omitempty"`
	// Raw: the same to the letter, as the agent's editor gave it or was given it. Only that text says for sure that the prompt did
	// not change: Prompt has an image once where the prompt names it twice. Litter: it holds the path of an image that MoltenTerm
	// pasted and the agent did not take.
	Raw    string `json:"raw,omitempty"`
	Litter bool   `json:"litter,omitempty"`
	// Next: what MoltenTerm was putting in the prompt when it lost sight of it. Emptied: a person emptied the prompt meanwhile.
	Next    *draftText `json:"next,omitempty"`
	Emptied bool       `json:"emptied,omitempty"`
	// Pasted: the images MoltenTerm pasted in the prompt since LookedAt. N is 0 for one whose number was not seen.
	Pasted []DraftImage `json:"pasted,omitempty"`
	// Out: the message that is leaving. It is in Draft no more, and comes back unless it is known to have left.
	// OutAt: since when, in Unix milliseconds. Doubt: one that came back, and may leave from the prompt yet (draftsent.go).
	Out   *draftText  `json:"out,omitempty"`
	OutAt int64       `json:"outat,omitempty"`
	Doubt *draftDoubt `json:"doubt,omitempty"`
	// Agent: the process whose prompt Prompt, Next and Pasted are about. Numbered: the highest number it is known to have given to
	// an image. An image that was in the prompt and never sent is in no message, so after a restart nothing else tells of it.
	Agent    draftAgent `json:"agent"`
	Numbered int        `json:"numbered,omitempty"`
	Dir      string     `json:"dir,omitempty"`
	// Refused: why the agent did not take an image, by its id (draftcheck.go).
	Refused map[string]string `json:"refused,omitempty"`
	// Folder: where the copies are that MoltenTerm pasted last, as their paths are typed.
	Folder string `json:"folder,omitempty"`
	// Outbox: the messages that wait for the agent, in their order (outbox.go). OutId: Out is this one of them. Renewed: the agent's
	// conversation that a command of the outbox ended (inSession).
	Outbox  []outMessage `json:"outbox,omitempty"`
	OutId   string       `json:"outid,omitempty"`
	Renewed string       `json:"renewed,omitempty"`
}

type draftAgent struct {
	Pid     int32 `json:"pid,omitempty"`
	StartMs int64 `json:"startms,omitempty"`
}

func draftAgentOf(agent molten.AgentProcess) draftAgent {
	return draftAgent{Pid: agent.Pid, StartMs: agent.StartMs}
}

// bare: there is nothing to keep.
func (s draftState) bare() bool {
	return s.Draft.empty() && s.Prompt.empty() && s.Next == nil && s.Out == nil && len(s.Outbox) == 0
}

// agentIs: another process has another prompt, with nothing of the draft in it. The images that only the old one held are gone.
func (s *draftState) agentIs(agent draftAgent) {
	if s.Agent == agent {
		return
	}
	s.Agent, s.Numbered, s.Doubt, s.Refused = agent, 0, nil, nil
	s.promptHolds(draftText{}, "", 0)
	s.promptImagesAre(nil)
}

func (s *draftState) numbered(images []DraftImage) {
	for _, image := range images {
		s.Numbered = max(s.Numbered, image.N)
	}
}

// promptImagesAre marks the images that only the prompt held, and holds no more.
func (s *draftState) promptImagesAre(held []DraftImage) {
	lost := func(image DraftImage) bool {
		return image.inPromptOnly() && !slices.ContainsFunc(held, func(h DraftImage) bool { return sameImage(h, image) })
	}
	marked := func(text draftText) draftText {
		images := slices.Clone(text.Images)
		for i := range images {
			images[i].Gone = images[i].Gone || lost(images[i])
		}
		return makeDraftText(text.Text, images)
	}
	s.Draft = marked(s.Draft)
	for _, m := range s.Outbox {
		// One whose Enter was pressed took its images along.
		if m.Phase != outPhaseEntered && slices.ContainsFunc(m.Message.Images, lost) {
			s.editOut(m.Id, func(m *outMessage) { m.Message = marked(m.Message) })
		}
	}
}

// read makes a text of what the agent's prompt holds (fromPrompt), with the images whose numbers are known. quiet: nobody typed
// in the terminal since MoltenTerm pasted images there, so the marks nobody knows are theirs, in order. paths: what was pasted
// for them.
func (s *draftState) read(raw string, shell bool, quiet bool, paths []string) draftText {
	known := slices.Clone(s.Prompt.Images)
	var unseen []DraftImage
	for _, image := range s.Pasted {
		// In a turn, the agent may write a number that is no image's, and it was taken for this one's: the prompt tells.
		if image.N > 0 && strings.Contains(raw, fmt.Sprintf("[Image #%d]", image.N)) {
			known = append(known, image)
		} else {
			unseen = append(unseen, image)
		}
	}
	if quiet && len(unseen) > 0 {
		var numbers []int
		for _, image := range fromPrompt(raw, shell, known, paths).Images {
			// An image of the prompt's own that was there before is none of those pasted.
			if image.inPromptOnly() && !s.Prompt.holds(image) {
				numbers = append(numbers, image.N)
			}
		}
		slices.Sort(numbers)
		numbers = slices.Compact(numbers)
		for i := 0; i < min(len(numbers), len(unseen)); i++ {
			unseen[i].N = numbers[i]
			known = append(known, unseen[i])
		}
	}
	return fromPrompt(raw, shell, known, paths)
}

// promptIs: the prompt holds now, raw to the letter. typed: a person typed in the terminal since LookedAt; without it, what is
// missing there was taken out by nobody. promptFirst: the prompt is the side being left, whose words come first.
func (s *draftState) promptIs(now draftText, raw string, typed bool, promptFirst bool, at int64) {
	base := s.Prompt
	goesOn := !s.Prompt.empty() && now.goesOn(s.Prompt)
	switch {
	case s.Next != nil && now.alike(*s.Next), now.alike(s.Prompt):
		base = now
	case s.Next != nil || (!typed && !goesOn):
		base = s.startOf(now)
		if goesOn || (s.Next != nil && !s.Next.empty() && now.goesOn(*s.Next)) {
			break
		}
		whole := s.Draft
		if away, ok := s.away(); ok {
			whole = joinDrafts(away, whole)
		}
		if common := commonDraft(now, whole); len(common.words()) > len(base.words()) {
			base = common
		}
	}
	before, read := s.Draft, now
	if _, ok := s.away(); ok {
		read = now.partedAfter(base)
	}
	base, read = lessCrossed(base, read, s.Draft)
	if promptFirst {
		s.Draft = mergeDrafts(base, read, s.Draft)
	} else {
		s.Draft = mergeDrafts(base, s.Draft, read)
	}
	for _, image := range eachOnce(now.Images) {
		if before.holds(image) && !s.Draft.holds(image) {
			// One of its marks was taken out there, and another one stays.
			s.Draft = joinDrafts(s.Draft, draftText{Text: imageMark, Images: []DraftImage{image}})
		}
	}
	s.promptImagesAre(now.Images)
	s.promptHolds(now, raw, at)
}

// lessCrossed takes the images out of base and read when nobody changed them in the prompt and they stand there on another side
// of the words than in draft: an image is laid behind what was typed, wherever the field has it. Paired by the image, the word
// would be one that draft took out and wrote again, and what goes on with it in the prompt would be there beside it.
func lessCrossed(base draftText, read draftText, draft draftText) (draftText, draftText) {
	if len(base.Images) == 0 || !slices.EqualFunc(base.Images, read.Images, sameImage) {
		return base, read
	}
	wordsOf := func(d draftText) draftText {
		return textOf(spaced(slices.DeleteFunc(tokensOf(d), func(t draftToken) bool { return t.image != nil })))
	}
	words := wordsOf(base)
	wordsGone := func(from draftText) (n int) {
		b := tokensOf(from)
		for i := range erasedBy(changesOf(b, tokensOf(draft))) {
			if b[i].image == nil && !b[i].blank() {
				n++
			}
		}
		return n
	}
	if wordsGone(base) <= wordsGone(words) {
		return base, read
	}
	return words, wordsOf(read)
}

// partedAfter is d with the word that goes on with the last one of base made two. That last word is a message's, on its way: what
// somebody typed against it stays in the draft alone, or the word would be there twice when the message comes back.
func (d draftText) partedAfter(base draftText) draftText {
	first := base.words()
	if len(first) == 0 {
		return d
	}
	var out []draftToken
	last, at := first[len(first)-1], 0
	for _, t := range tokensOf(d) {
		if t.image == nil && !t.blank() {
			if at++; at == len(first) && t.text != last && strings.HasPrefix(t.text, last) {
				out = append(out, draftToken{text: last}, draftToken{text: " "})
				t.text = t.text[len(last):]
			}
		}
		out = append(out, t)
	}
	return textOf(out)
}

// startOf is now less what somebody added to the text the prompt held before: the one it was to take, or the one it had, the one
// that now starts with more of. People type and take out at the end of a prompt. The images are those of that text, and those
// MoltenTerm pasted.
func (s *draftState) startOf(now draftText) (rtn draftText) {
	for _, before := range []*draftText{s.Next, &s.Prompt} {
		if before == nil || before.empty() {
			continue
		}
		words, added := before.words(), false
		var kept []draftToken
		for _, t := range tokensOf(now) {
			switch {
			case t.image != nil:
				if !before.holds(*t.image) && !slices.ContainsFunc(s.Pasted, func(p DraftImage) bool { return sameImage(p, *t.image) }) {
					continue
				}
			case t.blank():
			case added || len(words) == 0:
				continue
			case words[0] == t.text:
				words = words[1:]
			case strings.HasPrefix(t.text, words[0]):
				// Somebody went on with that word, which is there once.
				t.text, added = words[0], true
			default:
				added = true
				continue
			}
			kept = append(kept, t)
		}
		start := textOf(kept)
		if rtn.empty() || len(start.words()) > len(rtn.words()) {
			rtn = start
		}
	}
	return rtn
}

// promptHolds: text is in the prompt, raw to the letter, and Draft accounts for it already.
func (s *draftState) promptHolds(text draftText, raw string, at int64) {
	s.Prompt, s.Raw, s.Litter, s.LookedAt, s.Next, s.Emptied, s.Pasted = text, raw, false, at, nil, false, nil
}

// promptGone: the prompt holds nothing any more, as far as a key tells.
func (s *draftState) promptGone() {
	s.Prompt, s.Raw, s.Litter = draftText{}, "", false
}

// written: the prompt took Next. The agent reads no key meanwhile: what a person pressed to empty the prompt came after it.
func (s *draftState) written(text draftText, raw string, at int64) {
	emptied := s.Emptied
	s.promptHolds(text, raw, at)
	if emptied {
		s.promptEmptied()
	}
}

// promptEmptied: a person pressed a key that sends what the prompt holds, or takes it out. It is believed at once, so that no
// field goes on showing a text that left. A key that did something else leaves the text in the prompt, where the next reading
// finds it.
func (s *draftState) promptEmptied() {
	if s.Next != nil {
		// The prompt held Prompt or Next: what both hold left, and nobody knows of the rest. The numbers of its images are no help
		// any more.
		both, rest := splitText(*s.Next, s.Prompt)
		s.Draft = lessDraft(s.Draft, both)
		s.Next, s.Pasted, s.Emptied = &rest, nil, true
		s.promptGone()
		return
	}
	s.Draft = lessDraft(s.Draft, s.Prompt)
	s.promptGone()
}

// promptCleared: MoltenTerm emptied the prompt, for something else than the draft. Nobody took its words out: they stay in Draft,
// and the next key of a person takes none of them along. The prompt holds them still if the key did something else.
func (s *draftState) promptCleared() {
	was := s.Prompt
	if s.Next != nil {
		// The numbers of its images tell whether the agent recorded them (draftsent.go).
		was = s.Next.withNumbers(s.Pasted)
	}
	s.Next, s.Pasted = &was, nil
	s.promptGone()
}

// edited: a window changed was, the text it showed, into text.
func (s *draftState) edited(was draftText, text draftText) {
	s.Draft = mergeDrafts(was, s.Draft, text)
	if s.Doubt == nil {
		return
	}
	// What the developer took out meanwhile is not looked for in the draft any more.
	doubt := *s.Doubt
	doubt.Texts = slices.Clone(doubt.Texts)
	for i := range doubt.Texts {
		doubt.Texts[i].Rest, _ = splitText(doubt.Texts[i].Rest, s.Draft)
	}
	s.Doubt = &doubt
}

// leaving: message is on its way to the prompt. What is typed of it there is Next. It gives this very Out, by which its send
// knows it again.
func (s *draftState) leaving(message draftText, at int64) *draftText {
	s.Draft = lessDraft(s.Draft, message)
	return s.leaves(message, "", at)
}

// leavesFrom is leaving for a message of the outbox, which the draft has no more (box), or of the draft (nil). It gives nil for one
// that its writer took back.
func (s *draftState) leavesFrom(box *boxed, message draftText, at int64) *draftText {
	if box == nil {
		return s.leaving(message, at)
	}
	if m, ok := s.outOf(box.id); !ok || m.Cancel {
		return nil
	}
	s.editOut(box.id, func(m *outMessage) { m.Phase, m.Process = outPhaseTyping, s.Agent })
	return s.leaves(message, box.id, at)
}

func (s *draftState) leaves(message draftText, id string, at int64) *draftText {
	s.Out, s.OutAt, s.OutId = &message, at, id
	if s.Doubt != nil {
		// The same words leave now: the record of this send says nothing of the one before.
		left := slices.ContainsFunc(s.Doubt.Texts, func(t doubtText) bool {
			_, rest := splitText(t.Rest, message)
			return !t.Rest.empty() && rest.empty()
		})
		if left {
			s.Doubt = nil
		}
	}
	return s.Out
}

// promptKeyed is promptEmptied for a key pressed at. After an Enter that may have sent what MoltenTerm was putting there, the
// agent's record tells: only the first key says anything of it.
func (s *draftState) promptKeyed(enter bool, at int64) {
	next, prompt, before, doubt := s.Next, s.Prompt, s.Draft, s.Doubt
	numbered := slices.Concat(s.Pasted, s.Prompt.Images)
	s.promptEmptied()
	keyed := doubt != nil && (doubt.Entered > 0 || doubt.Cut)
	if keyed && next != nil && s.LookedAt > max(doubt.Entered, doubt.At) {
		// The prompt was read since: this key is the first on what it held then.
		doubt, keyed = nil, false
	}
	switch {
	case keyed:
	case enter && next != nil:
		kept := draftDoubt{At: at, Entered: at, Id: s.OutId}
		if doubt != nil {
			kept.At, kept.Whole = doubt.At, doubt.Whole && doubt.Texts[0].Text.alike(*next) && prompt.empty()
			if kept.Id == "" && doubt.Texts[0].Text.alike(*next) {
				kept.Id = doubt.Id
			}
		}
		// What was there for sure left the draft already, and so did what the developer took out of it meanwhile.
		_, gone := splitText(before, s.Draft)
		whole := s.Draft
		if s.Out != nil {
			whole = joinDrafts(*s.Out, whole)
		} else if m, ok := s.outOf(kept.Id); ok {
			whole = joinDrafts(m.Message, whole)
		}
		for _, text := range []draftText{*next, prompt} {
			if !text.empty() {
				_, rest := splitText(text, gone)
				rest, _ = splitText(rest, whole)
				kept.Texts = append(kept.Texts, doubtText{Text: text.withNumbers(numbered), Rest: rest})
			}
		}
		if next.empty() && len(kept.Texts) > 0 {
			// It was being emptied: the prompt held that one text, or nothing.
			kept.Whole = true
		}
		s.Doubt = &kept
	case doubt != nil:
		kept := *doubt
		if kept.Cut = !enter; enter {
			kept.Entered = at
		}
		s.Doubt = &kept
	}
}

// left: the agent took the message, and its prompt with it.
func (s *draftState) left(at int64) {
	s.Out, s.OutAt, s.OutId = nil, 0, ""
	s.promptHolds(draftText{}, "", at)
}

// cameBack: nothing says that the message left. touched: some of it may be in the prompt; whole: all of it is.
func (s *draftState) cameBack(touched bool, whole bool) {
	if s.Out == nil {
		return
	}
	if touched {
		numbered := slices.Concat(s.Pasted, s.Prompt.Images)
		if s.Next != nil {
			numbered = append(numbered, s.Next.Images...)
		}
		doubt := draftDoubt{Texts: []doubtText{{Text: s.Out.withNumbers(numbered), Rest: *s.Out}}, At: s.OutAt, Whole: whole, Id: s.OutId}
		if s.Doubt != nil && s.Doubt.At >= s.OutAt {
			// A person pressed their key while it was being typed.
			doubt.Entered, doubt.Cut = s.Doubt.Entered, s.Doubt.Cut
		}
		s.Doubt = &doubt
	} else {
		s.Next, s.Emptied, s.Pasted = nil, false, nil
	}
	boxed := s.editOut(s.OutId, func(m *outMessage) {
		// Enter may have been pressed: only the record tells.
		if m.Phase == outPhaseTyping {
			m.waitsAgain()
		}
	})
	if !boxed {
		s.Draft = joinDrafts(*s.Out, s.Draft)
	}
	s.Out, s.OutAt, s.OutId = nil, 0, ""
}

// wanted is the draft as the prompt can hold it: less the final line break it drops, less the images of missing, which are
// pasted first, and those that nothing brings there.
func (s *draftState) wanted(text draftText) (want draftText, missing []DraftImage) {
	want = text.without(func(i DraftImage) bool {
		if s.Prompt.holds(i) {
			return false
		}
		if i.Id != "" {
			missing = append(missing, i)
		}
		return true
	})
	want.Text = heldBack(want.Text)
	return want, eachOnce(missing)
}

// lessDraft takes gone, which left, out of d, and the line breaks that parted the two.
func lessDraft(d draftText, gone draftText) draftText {
	if gone.empty() {
		return d
	}
	rest, ok := cutWhole(d, gone)
	if !ok {
		_, rest = splitText(d, gone)
	}
	if rest.empty() {
		return draftText{}
	}
	rest.Text = strings.Trim(rest.Text, "\n")
	return rest
}

// cutWhole takes gone out of d where d holds it in one piece: a word that both texts have is then taken from the right one.
func cutWhole(d draftText, gone draftText) (rest draftText, ok bool) {
	all, piece := tokensOf(d), tokensOf(gone)
	for len(piece) > 0 && piece[0].blank() {
		piece = piece[1:]
	}
	for len(piece) > 0 && piece[len(piece)-1].blank() {
		piece = piece[:len(piece)-1]
	}
	for at := len(all) - len(piece); len(piece) > 0 && at >= 0; at-- {
		if !slices.EqualFunc(all[at:at+len(piece)], piece, draftToken.same) {
			continue
		}
		rest = textOf(spaced(slices.Concat(all[:at], all[at+len(piece):])))
		// An image leaves every place it stands in.
		return rest, !slices.ContainsFunc(gone.Images, rest.holds)
	}
	return draftText{}, false
}

// joinDrafts puts second under first, whatever they share.
func joinDrafts(first draftText, second draftText) draftText {
	if first.empty() {
		return second
	}
	if second.empty() {
		return first
	}
	return mergeDrafts(draftText{}, first, second)
}

// commonDraft is what two texts hold both, when nobody knows where they come from: a base from which neither took anything out.
// Two texts that share less than half of the shorter one's words are not versions of one another, and share only their images.
func commonDraft(a draftText, b draftText) draftText {
	common, _ := splitText(a, b)
	common = textOf(asOften(tokensOf(common), b))
	words := func(d draftText) int { return wordsIn(tokensOf(d)) - len(d.Images) }
	if 2*words(common) >= min(words(a), words(b)) {
		return common
	}
	return textOf(slices.DeleteFunc(tokensOf(common), func(t draftToken) bool { return t.image == nil }))
}
