// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import "testing"

const (
	leadOfAResume = "Brainstorm resumed: “Pets”. Its brief is the file brainstorm-resume-pets-0123456789abcdef.md in your folder."
	resumeBrief   = "brainstorm-resume-pets-0123456789abcdef.md"
)

// #3108 (round 4 of the trial): a message of the developer shows, and is saved, as what he typed. The words a brainstorm
// puts before it (its lead, the file of its resume brief, the note of his graph changes) are for his agent alone: it is
// given the whole text, and the entry keeps it apart as Sent, for the page that tells which note went with a message.
func TestAMessageShowsOnlyWhatTheDeveloperTypedWhateverHisAgentWasGiven(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	talk.Op(TalkOpRequest{Op: TalkOpLead, Text: leadOfAResume, Resume: resumeBrief})
	talk.Say(TalkSayRequest{Text: "  and the cats?  "})
	view := talk.View()
	if len(view.Main) != 1 {
		t.Fatalf("the exchange %+v", view.Main)
	}
	if got := view.Main[0]; got.Text != "and the cats?" || got.Sent != leadOfAResume+" and the cats?" {
		t.Errorf("the message shows %q and keeps %q as given to his agent", got.Text, got.Sent)
	}
	if said := f.firstSaid(); said.Text != leadOfAResume+" and the cats?" || said.Resume != resumeBrief {
		t.Errorf("his agent was given %q (brief %q): it must get the whole text and the file it names", said.Text, said.Resume)
	}

	talk.Say(TalkSayRequest{Text: "and the dogs?"})
	view = talk.View()
	if len(view.Main) != 2 || view.Main[1].Text != "and the dogs?" || view.Main[1].Sent != "" {
		t.Errorf("a message with no lead before it shows as it is and keeps nothing apart: %+v", view.Main)
	}
}

// The same when his agent is busy: the message waits, and the try that is taken gives the whole text and shows his words.
func TestAMessageThatWaitedShowsOnlyWhatTheDeveloperTyped(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.set(func() {
		f.says = []Result{{Status: StatusBusy, Reason: ReasonInProgress}, {Status: StatusSent, BlockId: "block-9", TabId: "tab-9"}}
		f.facts = TalkFacts{PromptBusy: true}
	})
	talk.Op(TalkOpRequest{Op: TalkOpLead, Text: "[brainstorm]"})
	if state := talk.Say(TalkSayRequest{Text: "a video app for kids", Origin: "tab-a"}); state.Phase != PhaseQueued {
		t.Fatalf("state %+v", state)
	}
	if view := talk.View(); len(view.Waiting) != 1 || view.Waiting[0].Text != "a video app for kids" {
		t.Fatalf("what waits is what he typed: %+v", view.Waiting)
	}
	f.set(func() { f.facts = TalkFacts{} })
	f.retry(t)
	eventually(t, "the waiting message goes", func() bool { return len(talk.View().Main) == 1 })
	got := talk.View().Main[0]
	if got.Text != "a video app for kids" || got.Sent != "[brainstorm] a video app for kids" {
		t.Errorf("the message shows %q and keeps %q as given to his agent", got.Text, got.Sent)
	}
	f.set(func() {
		if said := f.said[len(f.said)-1]; said.Text != "[brainstorm] a video app for kids" {
			t.Errorf("his agent was given %q", said.Text)
		}
	})
}

// A conversation shown again (a window that opens, a brainstorm resumed) rebuilds its entries: the message still followed
// keeps its words and what was given apart.
func TestAConversationShownAgainKeepsTheWordsOfAMessageStillFollowed(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	talk.Op(TalkOpRequest{Op: TalkOpLead, Text: "[brainstorm]"})
	talk.Say(TalkSayRequest{Text: "an idea"})
	shown, _ := talk.Op(TalkOpRequest{Op: TalkOpShow, Turns: []KeptTurn{{Role: RoleYou, Text: "kept", At: 1}}})
	var got *TalkEntry
	for i := range shown.View.Main {
		if shown.View.Main[i].Taken {
			got = &shown.View.Main[i]
		}
	}
	if got == nil {
		t.Fatalf("the message still followed is gone: %+v", shown.View.Main)
	}
	if got.Text != "an idea" || got.Sent != "[brainstorm] an idea" {
		t.Errorf("shown again as %q, given as %q", got.Text, got.Sent)
	}
}
