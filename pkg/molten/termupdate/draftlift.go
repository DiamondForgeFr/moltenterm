// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

import (
	"context"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten"
)

// The images MoltenTerm laid in the agent's prompt by itself (draftcheck.go) are in nobody's way (#3197). The writer left nothing
// in the terminal: a command of the bar asks nothing about them, and a line of MoltenTerm's own is sent alone. They are taken out
// of the prompt first, by the rewrite that changes nothing when the prompt holds anything else, and laid again once the terminal is
// given back. The draft keeps them all along.

// laidAlone: what the prompt held last, or was being given, is images of the draft and no word.
func (s draftState) laidAlone() bool {
	var next draftText
	if s.Next != nil {
		next = *s.Next
	}
	only := func(d draftText) bool {
		return len(d.words()) == 0 && !slices.ContainsFunc(d.Images, DraftImage.inPromptOnly)
	}
	return only(s.Prompt) && only(next) && (s.Litter || len(s.Prompt.Images)+len(next.Images) > 0)
}

// holdsTyped is holdsDraft for a text somebody left there: images that MoltenTerm laid by itself are none.
func (u *Updater) holdsTyped(blockId string) bool {
	return u.holdsDraft(blockId) && !u.holdsLaidAlone(blockId)
}

// holdsLaidAlone: the prompt holds the images MoltenTerm laid and nothing else, as far as can be told with no key.
func (u *Updater) holdsLaidAlone(blockId string) bool {
	in, s := u.inputState(blockId), u.drafts.state(blockId)
	run, _ := u.agentRun(blockId)
	restored, _ := u.restoredText(blockId, in)
	return !restored && !in.Shell && s.Next == nil && s.Agent == draftAgent{Pid: run.Pid, StartMs: run.PidStartMs} && s.laidAlone() && u.promptAsLeft(blockId)
}

// liftLaid takes the images out of a prompt where MoltenTerm laid them alone. A text somebody typed there since stays, and the
// images stay with it, unless drops: the caller clears that text, and the field keeps its images. lifted: they are to be laid
// again. A refusal: nobody can tell what the prompt holds now. The caller has the terminal's turn.
func (u *Updater) liftLaid(ctx context.Context, blockId string, st shellState, drops bool) (lifted bool, rtn *AgentInputResult) {
	laid := func(i DraftImage) bool { return i.Id != "" }
	s := u.drafts.state(blockId)
	// The question about what somebody typed behind the images was asked after a look: they still are not that text. Words that
	// only the field has tell that the prompt does not hold the message itself.
	_, field := splitText(s.Draft, s.Prompt)
	behind := drops && len(field.words()) > 0 && slices.ContainsFunc(s.Prompt.Images, laid)
	if s.Agent != draftAgentOf(st.agent) || !(s.laidAlone() || behind) || u.promptHelper(blockId, st) != "" {
		return false, nil
	}
	name := molten.AgentDisplayName(st.agent.Agent)
	for range takeRounds {
		if u.drafts.state(blockId).Next != nil || !u.promptAsLeft(blockId) {
			if answer := u.lookAtPrompt(ctx, blockId, st, false, typingWait); answer.Result != PromptText {
				return false, promptRefusal(name, answer)
			}
		}
		s := u.drafts.state(blockId)
		want := s.Prompt.without(laid)
		typed := len(want.words()) > 0 || len(want.Images) > 0
		if !typed {
			want = draftText{}
		}
		if (typed && !drops) || (!s.Litter && !slices.ContainsFunc(s.Prompt.Images, laid)) {
			return false, nil
		}
		answer := u.rewritePrompt(ctx, blockId, st, want, typingWait)
		if answer.Result == PromptWritten {
			return true, nil
		}
		if answer.Result != PromptUnsure && answer.Reason != PromptReasonChanged {
			return false, promptRefusal(name, answer)
		}
	}
	return false, promptRefusal(name, PromptAnswer{Result: PromptNotNow, Reason: handReasonRounds})
}

// laysAgain starts the worker on the images that were lifted. The caller has given the terminal back.
func (u *Updater) laysAgain(blockId string) {
	u.spawnHand(blockId, u.drafts.laysImages(blockId))
}
