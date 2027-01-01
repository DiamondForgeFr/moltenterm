// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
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
	Out *draftText `json:"out,omitempty"`
	// Agent: the process whose prompt Prompt, Next and Pasted are about. Numbered: the highest number it is known to have given to
	// an image. An image that was in the prompt and never sent is in no message, so after a restart nothing else tells of it.
	Agent    draftAgent `json:"agent"`
	Numbered int        `json:"numbered,omitempty"`
	Dir      string     `json:"dir,omitempty"`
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
	return s.Draft.empty() && s.Prompt.empty() && s.Next == nil && s.Out == nil
}

// agentIs: another process has another prompt, with nothing of the draft in it. The images that only the old one held are gone.
func (s *draftState) agentIs(agent draftAgent) {
	if s.Agent == agent {
		return
	}
	s.Agent, s.Numbered = agent, 0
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
	images := slices.Clone(s.Draft.Images)
	for i := range images {
		if images[i].inPromptOnly() && !slices.ContainsFunc(held, func(h DraftImage) bool { return sameImage(h, images[i]) }) {
			images[i].Gone = true
		}
	}
	s.Draft = makeDraftText(s.Draft.Text, images)
}

// read makes a text of what the agent's prompt holds (fromPrompt), with the images whose numbers are known. quiet: nobody typed
// in the terminal since MoltenTerm pasted images there, so the marks nobody knows are theirs, in order. paths: what was pasted
// for them.
func (s *draftState) read(raw string, shell bool, quiet bool, paths []string) draftText {
	known := slices.Clone(s.Prompt.Images)
	var unseen []DraftImage
	for _, image := range s.Pasted {
		if image.N > 0 {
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
		if s.Out != nil {
			whole = joinDrafts(*s.Out, whole)
		}
		if common := commonDraft(now, whole); len(common.words()) > len(base.words()) {
			base = common
		}
	}
	if promptFirst {
		s.Draft = mergeDrafts(base, now, s.Draft)
	} else {
		s.Draft = mergeDrafts(base, s.Draft, now)
	}
	s.promptImagesAre(now.Images)
	s.promptHolds(now, raw, at)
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
		start := textOf(slices.DeleteFunc(tokensOf(now), func(t draftToken) bool {
			if t.image != nil {
				return !before.holds(*t.image) && !slices.ContainsFunc(s.Pasted, func(p DraftImage) bool { return sameImage(p, *t.image) })
			}
			if t.blank() {
				return false
			}
			added = added || len(words) == 0 || words[0] != t.text
			if !added {
				words = words[1:]
			}
			return added
		}))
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
	if s.Next == nil {
		was := s.Prompt
		s.Next = &was
	}
	s.Pasted = nil
	s.promptGone()
}

// edited: a window changed was, the text it showed, into text.
func (s *draftState) edited(was draftText, text draftText) {
	s.Draft = mergeDrafts(was, s.Draft, text)
}

// leaving: message is on its way to the prompt. What is typed of it there is Next. It gives this very Out, by which its send
// knows it again.
func (s *draftState) leaving(message draftText) *draftText {
	s.Draft = lessDraft(s.Draft, message)
	s.Out = &message
	return s.Out
}

// left: the agent took the message, and its prompt with it.
func (s *draftState) left(at int64) {
	s.Out = nil
	s.promptHolds(draftText{}, "", at)
}

// cameBack: the message did not leave. touched: some of it may be in the prompt.
func (s *draftState) cameBack(touched bool) {
	if s.Out == nil {
		return
	}
	s.Draft, s.Out = joinDrafts(*s.Out, s.Draft), nil
	if !touched {
		s.Next, s.Emptied, s.Pasted = nil, false, nil
	}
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
	return want, missing
}

// lessDraft takes gone, which left, out of d, and the line breaks that parted the two.
func lessDraft(d draftText, gone draftText) draftText {
	if gone.empty() {
		return d
	}
	_, rest := splitText(d, gone)
	if rest.empty() {
		return draftText{}
	}
	rest.Text = strings.Trim(rest.Text, "\n")
	return rest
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
	words := func(d draftText) int { return wordsIn(tokensOf(d)) - len(d.Images) }
	if 2*words(common) >= min(words(a), words(b)) {
		return common
	}
	return textOf(slices.DeleteFunc(tokensOf(common), func(t draftToken) bool { return t.image == nil }))
}
