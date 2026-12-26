// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

const (
	brainstormBlock = "block-b"
	mainBlock       = "block-9"
)

func (f *fakeTalk) saidKinds() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	rtn := make([]string, len(f.said))
	for i, req := range f.said {
		rtn[i] = req.Kind
	}
	return rtn
}

func (f *fakeTalk) lastSaid() Request {
	f.lock.Lock()
	defer f.lock.Unlock()
	return f.said[len(f.said)-1]
}

func (f *fakeTalk) leftKinds() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]string{}, f.leaves...)
}

func (f *fakeTalk) endedBlocks() []string {
	f.lock.Lock()
	defer f.lock.Unlock()
	return append([]string{}, f.ended...)
}

// brainstormSession makes the fake answer for a brainstorm session apart from the ordinary one.
func (f *fakeTalk) brainstormSession() {
	f.set(func() {
		f.foundBy[ConversationBrainstorm] = Result{Status: StatusReady, BlockId: brainstormBlock, TabId: "tab-b", WorkspaceId: "ws-9", Epoch: 1}
		f.saysBy[ConversationBrainstorm] = []Result{{Status: StatusSent, BlockId: brainstormBlock, TabId: "tab-b", WorkspaceId: "ws-9", Epoch: 1}}
	})
}

// answers makes every reading of his answer say this, for the terminal asked (the kind's current one, or a block).
func (f *fakeTalk) answers(markdown string, index int) {
	f.set(func() {
		f.reply = func(req ReplyRequest) (Reply, bool) {
			block := mainBlock
			if req.Block != "" {
				block = req.Block
			} else if req.Kind == ConversationBrainstorm {
				block = brainstormBlock
			}
			return Reply{Status: ReplyAnswer, Index: index, Markdown: markdown, BlockId: block, Epoch: 1}, true
		}
	})
}

// #3108 (AC-1): each conversation talks to the session of its own kind; the window knows both terminals.
func TestEachConversationTalksToItsOwnSession(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.brainstormSession()
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	talk.Say(TalkSayRequest{Text: "an idea", Origin: "tab-a"})
	if got := f.saidKinds(); fmt.Sprint(got) != "[main brainstorm]" {
		t.Fatalf("kinds %v, want one message for each session", got)
	}
	view := talk.View()
	if view.BlockId != brainstormBlock || !slices.Contains(view.Blocks, mainBlock) || !slices.Contains(view.Blocks, brainstormBlock) {
		t.Errorf("blocks %v, shown %q: want both terminals known and the brainstorm's shown", view.Blocks, view.BlockId)
	}
	if shape(view.Main) != "you:hello" || shape(view.Brainstorm) != "you:an idea" {
		t.Errorf("main %q, brainstorm %q: the exchange of one kind showed in the other", shape(view.Main), shape(view.Brainstorm))
	}
}

// #3108 (AC-4, AC-7): the answer still coming of a brainstorm left is read to its end from its own terminal, shows
// nowhere in the new brainstorm, and its session ends only once the page has saved it.
func TestTheAnswerOfASessionLeftNeverLandsInTheNewTalk(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.brainstormSession()
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	f.set(func() { f.factsBy[brainstormBlock] = TalkFacts{Working: true} })
	f.answers("Let's map it", 1)
	talk.Say(TalkSayRequest{Text: "idea one", Origin: "tab-a"})
	f.reading(t)
	eventually(t, "the first words come in", func() bool { return shape(talk.View().Brainstorm) == "you:idea one | brokk:Let's map it" })
	id := talk.View().Brainstorm[0].Id

	talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationBrainstorm, Detach: true})
	view := talk.View()
	if len(view.Brainstorm) != 0 || len(view.Left) != 2 || view.Left[0].Id != id || view.Left[0].Conversation != ConversationBrainstorm {
		t.Fatalf("after the leave: brainstorm %v, left %v: the exchange of the session left must leave the conversation on screen", view.Brainstorm, view.Left)
	}
	if got := f.leftKinds(); fmt.Sprint(got) != "[brainstorm]" || len(f.endedBlocks()) != 0 {
		t.Fatalf("left %v, ended %v: the session ends once its answer is read and saved, not at the leave", got, f.endedBlocks())
	}
	if !slices.Contains(view.Blocks, brainstormBlock) {
		t.Errorf("blocks %v: the terminal of the session left is still followed", view.Blocks)
	}

	f.answers("Let's map it, whole.", 1)
	f.set(func() { f.factsBy[brainstormBlock] = TalkFacts{} })
	f.reading(t)
	f.reading(t)
	eventually(t, "the answer is read to its end", func() bool {
		left := talk.View().Left
		return len(left) == 2 && left[1].Final && left[1].Markdown == "Let's map it, whole."
	})
	if read := f.readAt(-1); read.Block != brainstormBlock || read.Kind != ConversationBrainstorm {
		t.Errorf("read %+v: the answer of a session left is read from its own terminal", read)
	}
	if len(talk.View().Brainstorm) != 0 || len(f.endedBlocks()) != 0 {
		t.Fatalf("brainstorm %v, ended %v: the answer landed in the new talk, or its session ended unsaved", talk.View().Brainstorm, f.endedBlocks())
	}
	talk.Op(TalkOpRequest{Op: TalkOpSaved, Key: id})
	eventually(t, "the session ends once its answer is saved", func() bool { return fmt.Sprint(f.endedBlocks()) == "[brainstorm:block-b]" })
	if left := talk.View().Left; len(left) != 0 {
		t.Errorf("left %v, want the saved exchange gone", left)
	}
}

// #3108 (AC-6, AC-7): resume A, then B, then A. Each move leaves the brainstorm's session, so each brainstorm talks to a
// session of its own, started clean at its first message, and a message written for a brainstorm left goes nowhere.
func TestResumeABThenAGivesEachResumeASessionOfItsOwn(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.brainstormSession()
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	first := talk.Say(TalkSayRequest{Text: "A: where were we", Origin: "tab-a"})
	staleEpoch := talk.View().Epoch
	if first.Phase != PhaseAnswering {
		t.Fatalf("the first message of A: %+v", first)
	}
	for _, name := range []string{"B", "A"} {
		talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationBrainstorm, Detach: true})
		talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
		view := talk.View()
		if len(view.Brainstorm) != 0 || view.Epoch == staleEpoch {
			t.Fatalf("after moving to %s: brainstorm %v, epoch %d (was %d): its talk must be a new one", name, view.Brainstorm, view.Epoch, staleEpoch)
		}
		if state := talk.Say(TalkSayRequest{Text: name + ": the next message", Origin: "tab-a", Conversation: ConversationBrainstorm, Epoch: staleEpoch}); state.Reason != ReasonLeft {
			t.Fatalf("a message written for the session of the brainstorm before %s: %+v, want it refused", name, state)
		}
		sent := f.sayCount()
		state := talk.Say(TalkSayRequest{Text: name + ": first", Origin: "tab-a", Conversation: ConversationBrainstorm, Epoch: view.Epoch})
		if state.Phase != PhaseAnswering || f.sayCount() != sent+1 {
			t.Fatalf("the first message of %s: %+v after %d sent (was %d)", name, state, f.sayCount(), sent)
		}
		staleEpoch = view.Epoch
	}
	if got := f.leftKinds(); fmt.Sprint(got) != "[brainstorm brainstorm]" {
		t.Errorf("left %v, want the brainstorm's session left at each move and the ordinary one never", got)
	}
}

// #3108 (AC-7): a session left with no answer coming ends at once.
func TestASessionLeftWithNoAnswerComingEndsAtOnce(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	f.answers("Hi.", 1)
	f.reading(t)
	f.reading(t)
	eventually(t, "his answer is whole", phaseIs(talk, PhaseAnswered))
	talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationMain})
	eventually(t, "his session ends", func() bool { return fmt.Sprint(f.endedBlocks()) == "[main:block-9]" })
}

// #3108 (AC-2): a message is bound to the session it was written for. After the talk left that session, a message
// written for it goes nowhere and sends nothing; the one written for the new epoch goes.
func TestAMessageWrittenForASessionLeftIsNeverSent(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.set(func() { f.found.Epoch = 1 })
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a", Epoch: 0})
	epoch := talk.View().Epoch
	if epoch != 1 && epoch != 0 {
		t.Fatalf("epoch %d", epoch)
	}
	talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationMain})
	view := talk.View()
	if view.Epoch != 2 {
		t.Fatalf("epoch %d after the leave, want 2", view.Epoch)
	}
	sent := f.sayCount()
	state := talk.Say(TalkSayRequest{Text: "late", Origin: "tab-a", Epoch: 1})
	if state.Phase != PhaseFailed || state.Reason != ReasonLeft || f.sayCount() != sent {
		t.Fatalf("state %+v, sent %d to %d: a message for a session left was sent", state, f.sayCount(), sent)
	}
	if state := talk.Say(TalkSayRequest{Text: "now", Origin: "tab-a", Epoch: 2}); state.Phase != PhaseAnswering || f.sayCount() != sent+1 {
		t.Errorf("state %+v: a message for the new epoch must go", state)
	}
}

// #3108 (AC-2, AC-3): the developer's gesture opening the window begins a new ordinary talk, once, and only when
// nothing is in progress: a second page opening at the same moment, a window already open, a waiting message, an answer
// nobody read or one still coming all keep the talk as it is.
func TestANewTalkBeginsOnlyOnTheDevelopersGestureAndOnlyWhenNothingIsInProgress(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.answers("Hi.", 1)
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	f.reading(t)
	f.reading(t)
	eventually(t, "his answer is whole", phaseIs(talk, PhaseAnswered))

	// His answer was not read: it stays, whatever opens the window.
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	if len(talk.View().Main) != 2 || len(f.leftKinds()) != 0 {
		t.Fatalf("main %v, left %v: an unread answer must stay on screen", talk.View().Main, f.leftKinds())
	}
	// A page that shows the talk without the gesture (a tab switch, a refocus) begins nothing.
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false})
	if len(talk.View().Main) != 2 || len(f.leftKinds()) != 0 {
		t.Fatalf("main %v, left %v: no gesture, no new talk", talk.View().Main, f.leftKinds())
	}
	// Two pages open it at once on the gesture: one new talk, one session left.
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-b", Open: true, Begin: true})
	view := talk.View()
	if len(view.Main) != 0 || view.State.Phase != PhaseIdle {
		t.Fatalf("main %v, state %+v: the gesture must show an empty talk", view.Main, view.State)
	}
	if got := f.leftKinds(); fmt.Sprint(got) != "[main]" {
		t.Errorf("left %v, want the ordinary session left once", got)
	}
	eventually(t, "his earlier session ends", func() bool { return fmt.Sprint(f.endedBlocks()) == "[main:block-9]" })

	// The first message of the new talk starts its own session: the ordinary Say path, with the new epoch.
	sent := talk.Say(TalkSayRequest{Text: "again", Origin: "tab-a", Epoch: view.Epoch})
	if sent.Phase != PhaseAnswering {
		t.Errorf("the first message of the new talk got %+v", sent)
	}
}

// #3108 (review): an ordinary answer nobody read is the ordinary talk's. A brainstorm opened from the search field, a
// window that opens on the brainstorm and one that folds again do not read it, so the developer's next gesture on the
// ordinary talk finds it and begins nothing; only a window that shows the ordinary talk takes its line away, and the gesture
// after that begins a new talk.
func TestAnOrdinaryAnswerNobodyReadSurvivesAMoveToABrainstorm(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.answers("Hi.", 1)
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	f.reading(t)
	f.reading(t)
	eventually(t, "his answer is whole", phaseIs(talk, PhaseAnswered))
	if talk.View().Unseen == "" {
		t.Fatalf("his answer arrived while no window was open: it is the unread one")
	}

	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true})
	if view := talk.View(); view.Unseen != "" {
		t.Fatalf("unseen %q: the window shows the brainstorm, whose answer nobody left unread", view.Unseen)
	}
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain})
	if view := talk.View(); view.Unseen == "" || view.Conversation != ConversationMain {
		t.Fatalf("conversation %q, unseen %q: the ordinary answer must still be the unread one", view.Conversation, view.Unseen)
	}

	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	if len(talk.View().Main) != 2 || len(f.leftKinds()) != 0 {
		t.Fatalf("main %v, left %v: an answer nobody read was thrown away by a new talk", talk.View().Main, f.leftKinds())
	}
	if view := talk.View(); view.Unseen != "" {
		t.Errorf("unseen %q: the window shows the ordinary talk now, so its line goes", view.Unseen)
	}
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	if view := talk.View(); len(view.Main) != 0 || fmt.Sprint(f.leftKinds()) != "[main]" {
		t.Errorf("main %v, left %v: once read, the next gesture begins a new talk", view.Main, f.leftKinds())
	}
}

// #3108 (review): the page saves the final answer of a brainstorm left, and its next message goes at once: the session's
// close, which can wait for his agent, runs aside and never holds up the call that told the talk the answer was saved.
func TestSavingTheAnswerOfASessionLeftDoesNotWaitForItsClose(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.brainstormSession()
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	f.set(func() { f.factsBy[brainstormBlock] = TalkFacts{Working: true} })
	f.answers("Let's map it", 1)
	talk.Say(TalkSayRequest{Text: "idea one", Origin: "tab-a"})
	f.reading(t)
	eventually(t, "the first words come in", func() bool { return shape(talk.View().Brainstorm) == "you:idea one | brokk:Let's map it" })
	id := talk.View().Brainstorm[0].Id
	talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationBrainstorm, Detach: true})
	f.set(func() { f.factsBy[brainstormBlock] = TalkFacts{} })
	f.reading(t)
	f.reading(t)
	eventually(t, "the answer is read to its end", func() bool {
		left := talk.View().Left
		return len(left) == 2 && left[1].Final
	})

	closing, letGo := make(chan struct{}), make(chan struct{})
	f.set(func() {
		f.onEnd = func() {
			close(closing)
			<-letGo
		}
	})
	t.Cleanup(func() {
		select {
		case <-letGo:
		default:
			close(letGo)
		}
	})
	saved := make(chan struct{})
	go func() {
		talk.Op(TalkOpRequest{Op: TalkOpSaved, Key: id})
		close(saved)
	}()
	select {
	case <-closing:
	case <-time.After(time.Minute):
		t.Fatal("the session was never asked to end")
	}
	select {
	case <-saved:
	case <-time.After(time.Minute):
		t.Fatal("the call that saves the answer waits for the close of its session")
	}
	close(letGo)
	eventually(t, "the session ends once its close is let go", func() bool { return fmt.Sprint(f.endedBlocks()) == "[brainstorm:block-b]" })
}

// #3108 (review): a message goes with the epoch that was checked for it. A session left between the check and the
// delivery makes the session refuse the message, where reading the epoch again would have sent it to the session that
// follows.
func TestAMessageGoesWithTheEpochCheckedForItEvenIfTheSessionIsLeftMeanwhile(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.set(func() { f.found.Epoch = 1 })
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	checked := talk.View().Epoch
	if checked != 1 {
		t.Fatalf("epoch %d, want the session's 1 learned", checked)
	}
	f.set(func() {
		f.onLookup = func(string) {
			f.set(func() { f.onLookup = nil })
			talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationMain})
		}
	})
	talk.Say(TalkSayRequest{Text: "written for the first session", Origin: "tab-a", Epoch: checked})
	said := f.sayCount()
	last := f.lastSaid()
	if last.Epoch != checked {
		t.Fatalf("said %d messages, the last with epoch %d: want the epoch checked for it, %d", said, last.Epoch, checked)
	}
	if got := talk.View().Epoch; got <= checked {
		t.Errorf("epoch %d after the leave: the leave did not happen between the check and the delivery", got)
	}
}

// #3108 (AC-3): nothing begins while a message is answered or waits, whatever the gesture.
func TestNothingBeginsWhileAMessageIsInProgress(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.set(func() { f.facts = TalkFacts{Working: true} })
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	if len(talk.View().Main) != 1 || len(f.leftKinds()) != 0 {
		t.Fatalf("main %v, left %v: a talk with an answer coming is the talk shown again", talk.View().Main, f.leftKinds())
	}
	g := makeFakeTalk()
	other := g.talk(t)
	g.set(func() { g.says = []Result{{Status: StatusBusy, Reason: ReasonInProgress}} })
	other.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	other.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	if len(other.View().Waiting) != 1 || len(g.leftKinds()) != 0 {
		t.Fatalf("waiting %v, left %v: a message that waits for him is the talk shown again", other.View().Waiting, g.leftKinds())
	}
}

// #3108 (the coordinator's first request): his agent stopped in the middle of an answer. The message says its answer was
// cut, whatever came of the answer so far, and nothing sends it again.
func TestHisAgentEndingMidAnswerSaysSoOnTheMessage(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.set(func() { f.facts = TalkFacts{Working: true} })
	talk.Say(TalkSayRequest{Text: "clean the old branches", Origin: "tab-a"})
	// The follow reads the terminal's facts after the reading it was let through, so they are set before it.
	f.set(func() { f.facts = TalkFacts{Ended: true} })
	f.reading(t)
	eventually(t, "the message is cut", func() bool { return talk.View().State.Reason == ReasonCut })
	view := talk.View()
	if view.State.Phase != PhaseFailed || len(view.Main) != 2 || !view.Main[1].Cut || !view.Main[1].Final || view.Main[1].Markdown != "" {
		t.Fatalf("state %+v, main %+v: want the cut said on the message, with no answer", view.State, view.Main)
	}
	if f.sayCount() != 1 {
		t.Errorf("%d messages sent: a cut message is never sent again by itself", f.sayCount())
	}

	// An answer begun and cut keeps what was read, and says it was cut.
	g := makeFakeTalk()
	other := g.talk(t)
	g.set(func() { g.facts = TalkFacts{Working: true} })
	g.answers("Let me look", 1)
	other.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	g.set(func() { g.facts = TalkFacts{Working: true, Ended: true} })
	g.reading(t)
	eventually(t, "the answer is cut", func() bool { return other.View().State.Reason == ReasonCut })
	if got := other.View().Main; len(got) != 2 || !got[1].Cut || got[1].Markdown != "Let me look" {
		t.Errorf("main %+v, want the words read kept and the cut said", got)
	}

	// An answer whole, whose agent was then quit, is whole: nothing is cut.
	h := makeFakeTalk()
	third := h.talk(t)
	h.answers("Done.", 1)
	third.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	h.set(func() { h.facts = TalkFacts{Ended: true} })
	h.reading(t)
	eventually(t, "the answer is whole", phaseIs(third, PhaseAnswered))
	if got := third.View().Main; len(got) != 2 || got[1].Cut || !got[1].Final {
		t.Errorf("main %+v, want a whole answer", got)
	}
}

// #3108 (the coordinator's first request): a message queued while his agent is killed goes to the agent started again,
// and the message that was cut says so, without waiting for its own follow.
func TestAMessageCutByARestartKeepsItsWord(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.set(func() { f.facts = TalkFacts{Working: true} })
	talk.Say(TalkSayRequest{Text: "first", Origin: "tab-a"})
	f.set(func() {
		f.factsBy[mainBlock] = TalkFacts{Ended: true}
		f.says = []Result{{Status: StatusSent, BlockId: "block-10", TabId: "tab-10", WorkspaceId: "ws-9", Restarted: true}}
	})
	talk.Say(TalkSayRequest{Text: "second", Origin: "tab-a"})
	eventually(t, "the first message is cut", func() bool {
		main := talk.View().Main
		return len(main) >= 2 && main[1].Cut
	})
	main := talk.View().Main
	if shape(main) != "you:first | brokk: | you:second" || main[1].Id != main[0].Id {
		t.Fatalf("main %s: the cut belongs to the first message, before the second", shape(main))
	}
	if f.sayCount() != 2 {
		t.Errorf("%d messages sent, want the two the developer wrote", f.sayCount())
	}
}
