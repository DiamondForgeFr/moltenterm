// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"slices"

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
	// Next: what MoltenTerm was putting in the prompt when it lost sight of it. Emptied: a person emptied the prompt meanwhile.
	Next    *draftText `json:"next,omitempty"`
	Emptied bool       `json:"emptied,omitempty"`
	// Pasted: the images MoltenTerm pasted in the prompt since LookedAt. N is 0 for one whose number was not seen.
	Pasted []DraftImage `json:"pasted,omitempty"`
	// Out: the message that is leaving. It is in Draft no more, and comes back unless it is known to have left.
	Out *draftText `json:"out,omitempty"`
	// Agent: the process whose prompt Prompt, Next and Pasted are about.
	Agent draftAgent `json:"agent"`
	Dir   string     `json:"dir,omitempty"`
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
	s.Agent = agent
	s.promptHolds(draftText{}, 0)
	s.promptImagesAre(nil)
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
			if image.inPromptOnly() {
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

// promptIs: the prompt holds now. typed: a person typed in the terminal since LookedAt; without it, what is missing there was
// taken out by nobody. promptFirst: the prompt is the side being left, whose words come first.
func (s *draftState) promptIs(now draftText, typed bool, promptFirst bool, at int64) {
	base := s.Prompt
	switch {
	case s.Next != nil && now.alike(*s.Next), now.alike(s.Prompt):
		base = now
	case s.Next != nil || !typed:
		whole := s.Draft
		if s.Out != nil {
			whole = joinDrafts(*s.Out, whole)
		}
		base = commonDraft(now, whole)
	}
	if promptFirst {
		s.Draft = mergeDrafts(base, now, s.Draft)
	} else {
		s.Draft = mergeDrafts(base, s.Draft, now)
	}
	s.promptImagesAre(now.Images)
	s.promptHolds(now, at)
}

// promptHolds: text is in the prompt, and Draft accounts for it already.
func (s *draftState) promptHolds(text draftText, at int64) {
	s.Prompt, s.LookedAt, s.Next, s.Emptied, s.Pasted = text, at, nil, false, nil
}

// written: the prompt took Next. The agent reads no key meanwhile: what a person pressed to empty the prompt came after it.
func (s *draftState) written(text draftText, at int64) {
	emptied := s.Emptied
	s.promptHolds(text, at)
	if emptied {
		s.promptEmptied()
	}
}

// promptEmptied: a person pressed a key that sends what the prompt holds, or takes it out. It is believed at once, so that no
// field goes on showing a text that left. A key that did something else leaves the text in the prompt, where the next reading
// finds it.
func (s *draftState) promptEmptied() {
	if s.Next != nil {
		// What the prompt held is not known. The numbers of its images are no help any more.
		s.Prompt, s.Pasted, s.Emptied = draftText{}, nil, true
		return
	}
	s.Draft = mergeDrafts(s.Prompt, draftText{}, s.Draft)
	s.Prompt = draftText{}
}

// edited: a window changed was, the text it showed, into text.
func (s *draftState) edited(was draftText, text draftText) {
	s.Draft = mergeDrafts(was, s.Draft, text)
}

// leaving: message is on its way to the prompt. What is typed of it there is Next.
func (s *draftState) leaving(message draftText) {
	s.Draft = mergeDrafts(message, draftText{}, s.Draft)
	if s.Draft.empty() {
		s.Draft = draftText{}
	}
	s.Out = &message
}

// left: the agent took the message, and its prompt with it.
func (s *draftState) left(at int64) {
	s.Out = nil
	s.promptHolds(draftText{}, at)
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
	common := sharedText(a, b)
	words := func(d draftText) int { return wordsIn(tokensOf(d)) - len(d.Images) }
	if 2*words(common) >= min(words(a), words(b)) {
		return common
	}
	return textOf(slices.DeleteFunc(tokensOf(common), func(t draftToken) bool { return t.image == nil }))
}
