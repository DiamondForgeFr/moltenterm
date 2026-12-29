// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// #3108 (second trial): a message whose typing has begun is never given back while its outcome is unknown, and never lost.
// Taken, it is followed as a message of the session left and saved with its answer where it was written; not taken, its text
// goes back to its field. These tests hold his agent's answer to the typing with a hook of the fake, never a sleep.

type typedKind struct {
	kind  string
	block string
	// move: what the developer does that leaves the session while the message is typed.
	move func(talk *Talk)
	// taken: what his agent answers to a message that reaches it.
	taken Result
}

// sessionOfKind makes the fake answer for the session of a kind, and returns what a message taken by it looks like.
func (f *fakeTalk) sessionOfKind(kind string) typedKind {
	if kind == ConversationBrainstorm {
		f.brainstormSession()
		return typedKind{
			kind:  kind,
			block: brainstormBlock,
			taken: Result{Status: StatusSent, BlockId: brainstormBlock, TabId: "tab-b", WorkspaceId: "ws-9", Epoch: 1},
			// What the page's store sends for "New idea": the session of the brainstorm is left, its conversation replaced.
			move: func(talk *Talk) {
				talk.Op(TalkOpRequest{Op: TalkOpStop})
				talk.Op(TalkOpRequest{Op: TalkOpShow})
			},
		}
	}
	f.set(func() { f.found.Epoch = 1 })
	return typedKind{
		kind:  kind,
		block: mainBlock,
		taken: Result{Status: StatusSent, BlockId: mainBlock, TabId: "tab-9", WorkspaceId: "ws-9", Epoch: 1},
		move: func(talk *Talk) {
			talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationMain, Detach: true})
		},
	}
}

// snapshot says what the talk holds, for a failing test to print.
func (t *Talk) snapshot() string {
	var out []string
	t.read(func() {
		out = append(out, fmt.Sprintf("giving %d, sendGen %d, shown %s, waiting %d", t.giving, t.sendGen, t.shown, len(t.waiting)))
		for kind, tr := range t.tracks {
			out = append(out, fmt.Sprintf("track %s: %s block %s stopped %v final %v saved %v left %v", kind, tr.id, tr.block, tr.stopped, tr.final, tr.saved, tr.left))
		}
		for id, tr := range t.lefts {
			out = append(out, fmt.Sprintf("left %s: %s block %s stopped %v final %v saved %v", id, tr.kind, tr.block, tr.stopped, tr.final, tr.saved))
		}
		for kind, l := range t.lanes {
			out = append(out, fmt.Sprintf("lane %s: epoch %d block %s", kind, l.epoch, l.blockId))
		}
		for key, entries := range t.convs {
			out = append(out, fmt.Sprintf("conv %s: %s", key, shape(entries)))
		}
	})
	return strings.Join(out, "\n")
}

func entriesOf(view TalkView, kind string) []TalkEntry {
	if kind == ConversationBrainstorm {
		return view.Brainstorm
	}
	return view.Main
}

// holdTyping makes his agent hold the message whose text holds `what` until the test lets it go; the first return value tells
// the typing has begun.
func (f *fakeTalk) holdTyping(t *testing.T, kind string, what string, answer Result) (typing <-chan Request, release func()) {
	t.Helper()
	began, letGo := make(chan Request, 4), make(chan struct{})
	f.set(func() {
		f.saysBy[kind] = []Result{answer}
		f.onSay = func(req Request) {
			if strings.Contains(req.Text, what) {
				began <- req
				<-letGo
			}
		}
	})
	released := false
	release = func() {
		if !released {
			released = true
			close(letGo)
		}
	}
	t.Cleanup(release)
	return began, release
}

func awaitTyping(t *testing.T, typing <-chan Request) Request {
	t.Helper()
	select {
	case req := <-typing:
		return req
	case <-testDeadline():
		t.Fatal("his agent was never asked to take the message")
		return Request{}
	}
}

// answeredOnce makes a first message of the kind, taken by its session as the service does (with its epoch), and reads its
// whole answer, so that nothing is followed any more.
func answeredOnce(t *testing.T, f *fakeTalk, talk *Talk, session typedKind) {
	t.Helper()
	kind := session.kind
	f.set(func() { f.saysBy[kind] = []Result{session.taken} })
	f.answers("First answer.", 1)
	if state := talk.Say(TalkSayRequest{Text: "idea one", Origin: "tab-a"}); state.Phase != PhaseAnswering {
		t.Fatalf("the first message: %+v", state)
	}
	f.reading(t)
	f.reading(t)
	eventually(t, "the first answer is whole", func() bool {
		entries := entriesOf(talk.View(), kind)
		return len(entries) == 2 && entries[1].Final
	})
	if kind == ConversationBrainstorm {
		talk.Op(TalkOpRequest{Op: TalkOpSaved, Key: entriesOf(talk.View(), kind)[0].Id})
	}
}

func TestAMessageBeingTypedWhenTheDeveloperMovesOnIsNeverGivenBackNorLost(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{ConversationMain, ConversationBrainstorm} {
		for _, taken := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, taken %v", kind, taken), func(t *testing.T) {
				t.Parallel()
				f := makeFakeTalk()
				talk := f.talk(t)
				session := f.sessionOfKind(kind)
				defer func() {
					if t.Failed() {
						t.Logf("the talk:\n%s", talk.snapshot())
					}
				}()
				if kind == ConversationBrainstorm {
					talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
				}
				answeredOnce(t, f, talk, session)
				if talk.Follows(session.block) {
					t.Fatal("the terminal is followed while nothing of it is in flight")
				}

				// The second message waits for his prompt, then his agent is asked to take it.
				f.set(func() { f.saysBy[kind] = []Result{{Status: StatusBusy, Reason: ReasonInProgress}} })
				if state := talk.Say(TalkSayRequest{Text: "idea two", Origin: "tab-a", Tag: "5|kids"}); state.Phase != PhaseQueued {
					t.Fatalf("the second message: %+v", state)
				}
				answer := session.taken
				if !taken {
					answer = Result{Status: StatusFailed, Reason: ReasonLeft, Epoch: 2}
				}
				typing, release := f.holdTyping(t, kind, "idea two", answer)
				f.retry(t)
				awaitTyping(t, typing)
				if !talk.Follows(session.block) {
					t.Fatal("the terminal is not followed while a message is being typed into it")
				}

				// The developer moves on while it is typed: it is neither given back nor lost.
				session.move(talk)
				view := talk.View()
				if len(view.Waiting) != 0 {
					t.Errorf("waiting %+v: the message being typed still waits", view.Waiting)
				}
				if text, ok := view.Returned[kind]; ok {
					t.Fatalf("returned %q: a message being typed was given back while its outcome is unknown", text)
				}
				if !talk.Follows(session.block) {
					t.Fatal("the terminal is not followed after the developer moved on, while the message is still being typed")
				}
				release()

				if !taken {
					eventually(t, "the message is given back once it is known untaken", func() bool { return talk.View().Returned[kind] == "idea two" })
					eventually(t, "nothing follows the terminal any more", func() bool { return !talk.Follows(session.block) })
					view = talk.View()
					if len(view.Left) != 0 || len(entriesOf(view, kind)) > 2 {
						t.Errorf("left %+v, exchange %+v: a message that was not taken shows as one", view.Left, entriesOf(view, kind))
					}
					// Taken by the field once, whoever asks again for the same claim: the text is not lost on the way.
					first, _ := talk.Op(TalkOpRequest{Op: TalkOpTake, Conversation: kind, Key: "claim-1"})
					again, _ := talk.Op(TalkOpRequest{Op: TalkOpTake, Conversation: kind, Key: "claim-1"})
					other, _ := talk.Op(TalkOpRequest{Op: TalkOpTake, Conversation: kind, Key: "claim-2"})
					if first.Text != "idea two" || again.Text != "idea two" || other.Text != "" {
						t.Errorf("claims: %q, %q, %q, want the text twice for one claim and none for another", first.Text, again.Text, other.Text)
					}
					return
				}

				// Taken: it is followed as the message of the session it was written for, with the tag it was sent with.
				eventually(t, "the message is followed as one of the session left", func() bool { return len(talk.View().Left) == 1 })
				view = talk.View()
				if got := view.Left[0]; got.Role != RoleYou || got.Text != "idea two" || got.Conversation != kind || got.Tag != "5|kids" || !got.Taken {
					t.Fatalf("left %+v, want the message taken, written for %s, with its tag", got, kind)
				}
				if text, ok := view.Returned[kind]; ok {
					t.Errorf("returned %q: a message that was typed is also given back", text)
				}
				if !talk.Follows(session.block) {
					t.Fatal("the terminal is not followed while the answer of a message taken is read")
				}
				id := view.Left[0].Id
				endedBefore := len(f.endedBlocks())
				f.answers("Second answer.", 2)
				f.reading(t)
				f.reading(t)
				if kind != ConversationBrainstorm {
					// No page saves an ordinary answer: the exchange is dropped when whole, and its session ends.
					eventually(t, "the answer is read to its end and its session ends", func() bool {
						return len(talk.View().Left) == 0 && len(f.endedBlocks()) > endedBefore && !talk.Follows(session.block)
					})
					return
				}
				eventually(t, "its answer is read to its end", func() bool {
					left := talk.View().Left
					return len(left) == 2 && left[1].Final && left[1].Markdown == "Second answer."
				})
				if !talk.Follows(session.block) || len(f.endedBlocks()) != endedBefore {
					t.Fatalf("followed %v, ended %v: the session was let go before the page saved the answer", talk.Follows(session.block), f.endedBlocks())
				}
				talk.Op(TalkOpRequest{Op: TalkOpSaved, Key: id})
				eventually(t, "the session ends once its answer is saved", func() bool {
					return len(f.endedBlocks()) > endedBefore && !talk.Follows(session.block)
				})
				if left := talk.View().Left; len(left) != 0 {
					t.Errorf("left %+v, want the saved exchange gone", left)
				}
			})
		}
	}
}

// #3108: a message whose answer is read to its end, and saved, is no message "taken while the leave was on its way": the leave
// that comes after it neither keeps it among the sessions left (its terminal would stay followed for ever, and never end) nor
// shows it twice. The session ends at once.
func TestAMessageFinishedBeforeTheLeaveIsNeverOneOfTheSessionLeft(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{ConversationMain, ConversationBrainstorm} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			f := makeFakeTalk()
			talk := f.talk(t)
			session := f.sessionOfKind(kind)
			defer func() {
				if t.Failed() {
					t.Logf("the talk:\n%s", talk.snapshot())
				}
			}()
			if kind == ConversationBrainstorm {
				talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
			}
			answeredOnce(t, f, talk, session)
			session.move(talk)
			eventually(t, "the session left is asked to end", func() bool { return len(f.endedBlocks()) == 1 })
			if talk.Follows(session.block) {
				t.Error("the terminal of a session left is followed though nothing of it is in flight")
			}
			if left := talk.View().Left; len(left) != 0 {
				t.Errorf("left %+v: a message finished before the leave is no message of the session left", left)
			}
		})
	}
}

// #3108 (second trial): the first try of a message (Say itself) is a message being typed too, whichever kind: the leave that
// comes while it is typed neither gives it back nor drops it. Taken, it is followed as a message of the session left; not
// taken, the caller keeps its text in its field, and nothing of it is followed.
func TestTheFirstTryOfAMessageIsNeverLostWhenTheSessionIsLeftWhileItIsTyped(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{ConversationMain, ConversationBrainstorm} {
		for _, taken := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, taken %v", kind, taken), func(t *testing.T) {
				t.Parallel()
				f := makeFakeTalk()
				talk := f.talk(t)
				session := f.sessionOfKind(kind)
				if kind == ConversationBrainstorm {
					talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
				}
				answer := session.taken
				if !taken {
					answer = Result{Status: StatusFailed, Reason: ReasonLeft, Epoch: 2}
				}
				typing, release := f.holdTyping(t, kind, "an idea", answer)
				states := make(chan TalkState, 1)
				go func() { states <- talk.Say(TalkSayRequest{Text: "an idea", Origin: "tab-a", Tag: "7|pets"}) }()
				awaitTyping(t, typing)
				if !talk.Follows(session.block) {
					t.Fatal("the terminal is not followed while the first try of a message is typed into it")
				}
				session.move(talk)
				if text, ok := talk.View().Returned[kind]; ok {
					t.Fatalf("returned %q: a message being typed was given back", text)
				}
				release()
				var state TalkState
				select {
				case state = <-states:
				case <-testDeadline():
					t.Fatal("the message never came back")
				}
				view := talk.View()
				if !taken {
					if state.Phase == PhaseAnswering || len(view.Left) != 0 || len(view.Returned) != 0 {
						t.Errorf("state %+v, left %+v, returned %v: a message that was not taken must fail for its caller, who keeps its text", state, view.Left, view.Returned)
					}
					eventually(t, "nothing follows the terminal any more", func() bool { return !talk.Follows(session.block) })
					return
				}
				if state.Phase != PhaseAnswering {
					t.Fatalf("state %+v, want the message taken", state)
				}
				if len(view.Left) != 1 || view.Left[0].Text != "an idea" || view.Left[0].Tag != "7|pets" || view.Left[0].Conversation != kind {
					t.Fatalf("left %+v: a message typed while the session was left must be followed as one of it", view.Left)
				}
				if len(view.Returned) != 0 {
					t.Errorf("returned %v: a message that was typed is also given back", view.Returned)
				}
				if !talk.Follows(session.block) {
					t.Fatal("the terminal is not followed while the answer of the message taken is read")
				}
			})
		}
	}
}

// #3108 (second trial): a text given back is never lost by a switch, a fresh conversation, a conversation shown again or a
// window that opens; it stays in the talk until a field takes it, whichever conversation shows.
func TestATextGivenBackSurvivesWhatTheWindowDoesMeanwhile(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.brainstormSession()
	f.set(func() {
		f.saysBy[ConversationMain] = []Result{{Status: StatusBusy, Reason: ReasonInProgress}}
		f.saysBy[ConversationBrainstorm] = []Result{{Status: StatusBusy, Reason: ReasonInProgress}}
	})
	talk.Say(TalkSayRequest{Text: "an ordinary thought", Origin: "tab-a"})
	talk.Op(TalkOpRequest{Op: TalkOpCancel})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	talk.Say(TalkSayRequest{Text: "an idea", Origin: "tab-a"})
	talk.Op(TalkOpRequest{Op: TalkOpReturn, Conversation: ConversationBrainstorm})
	want := map[string]string{ConversationMain: "an ordinary thought", ConversationBrainstorm: "an idea"}
	check := func(when string) {
		t.Helper()
		got := talk.View().Returned
		if got[ConversationMain] != want[ConversationMain] || got[ConversationBrainstorm] != want[ConversationBrainstorm] {
			t.Fatalf("%s: returned %v, want %v", when, got, want)
		}
	}
	check("after the cancel and the return")
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	check("after a fresh brainstorm")
	talk.Op(TalkOpRequest{Op: TalkOpShow, Turns: []KeptTurn{{Role: RoleYou, Text: "kept", At: 1}}})
	check("after a kept conversation was shown")
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain, Fresh: true})
	check("after a fresh ordinary talk")
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	check("after a window opened on the developer's gesture")
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-b", Open: true})
	check("after a window opened and another folded")

	// The moves the page's store makes when the developer starts another idea, resumes one and closes the mode, in the order
	// its test records them (brainstorm-return.test.ts).
	talk.Op(TalkOpRequest{Op: TalkOpReturn, Conversation: ConversationBrainstorm})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	talk.Op(TalkOpRequest{Op: TalkOpStop})
	talk.Op(TalkOpRequest{Op: TalkOpShow})
	talk.Op(TalkOpRequest{Op: TalkOpLocal, Text: "Where do we start?"})
	talk.Op(TalkOpRequest{Op: TalkOpLead, Text: "[brainstorm]"})
	check("after the page's store started another idea")
	talk.Op(TalkOpRequest{Op: TalkOpReturn, Conversation: ConversationBrainstorm})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	talk.Op(TalkOpRequest{Op: TalkOpStop})
	talk.Op(TalkOpRequest{Op: TalkOpShow, Turns: []KeptTurn{{Role: RoleYou, Text: "kept", At: 1}}})
	talk.Op(TalkOpRequest{Op: TalkOpLocal, Text: "Resumed."})
	talk.Op(TalkOpRequest{Op: TalkOpLead, Text: "[resumed]", Resume: "brainstorm-resume-pets-0123456789abcdef.md"})
	check("after the page's store resumed a brainstorm")
	talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationBrainstorm})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain})
	talk.Op(TalkOpRequest{Op: TalkOpLead})
	check("after the page's store closed the brainstorm")

	// A field takes what is given back to the conversation it shows; the claim says it was that one, once.
	taken, _ := talk.Op(TalkOpRequest{Op: TalkOpTake, Key: "claim-main"})
	if taken.Text != "an ordinary thought" {
		t.Fatalf("the field took %q", taken.Text)
	}
	if got := talk.View().Returned; got[ConversationBrainstorm] != "an idea" || len(got) != 1 {
		t.Errorf("returned %v after the ordinary one was taken, want the brainstorm's kept", got)
	}
	if lost, _ := talk.Op(TalkOpRequest{Op: TalkOpTake, Key: "claim-main"}); lost.Text != "an ordinary thought" {
		t.Errorf("the same claim asked again got %q: the answer that did not reach the field is given again", lost.Text)
	}
	if other, _ := talk.Op(TalkOpRequest{Op: TalkOpTake, Key: "claim-other"}); other.Text != "" {
		t.Errorf("another claim got %q: a text goes to one field", other.Text)
	}
}

// #3108 (second trial, defect 3): an answer of a message of a session left, saved in the brainstorm that was opened again
// since, shows in that brainstorm's window, in its place by time and once, and what still comes of it lands there.
func TestTheAnswerSavedInTheBrainstormReopenedShowsInItsWindowOnce(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	session := f.sessionOfKind(ConversationBrainstorm)
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	f.answers("The answer begins", 1)
	f.set(func() { f.factsBy[brainstormBlock] = TalkFacts{Working: true} })
	state := talk.Say(TalkSayRequest{Text: "where were we", Origin: "tab-a", Tag: "5|kids"})
	if state.Phase != PhaseAnswering {
		t.Fatalf("the message: %+v", state)
	}
	f.reading(t)
	eventually(t, "the first words come in", func() bool { return len(talk.View().Brainstorm) == 2 })
	id := talk.View().Brainstorm[0].Id

	// B, then A again: A's session is left, its window shows A's kept turns, which do not hold this exchange yet.
	talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationBrainstorm, Detach: true})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	now := f.clock().UnixMilli()
	talk.Op(TalkOpRequest{Op: TalkOpShow, Turns: []KeptTurn{
		{Role: RoleYou, Text: "before", At: now - 2000},
		{Role: RoleBrokk, Text: "before, answered", At: now - 1000},
		{Role: RoleYou, Text: "after", At: now + 3000},
	}})
	if got := shape(talk.View().Brainstorm); got != "you:before | brokk:before, answered | you:after" {
		t.Fatalf("the reopened brainstorm shows %q", got)
	}
	if left := talk.View().Left; len(left) != 2 {
		t.Fatalf("left %+v, want the exchange of the session left, not shown", left)
	}

	// The answer is read to its end, and the page saved it in the brainstorm on screen: it shows there.
	f.set(func() { f.factsBy[brainstormBlock] = TalkFacts{} })
	f.answers("The answer, whole.", 1)
	f.reading(t)
	f.reading(t)
	eventually(t, "the answer is read to its end", func() bool {
		left := talk.View().Left
		return len(left) == 2 && left[1].Final
	})
	talk.Op(TalkOpRequest{Op: TalkOpAttach, Key: id})
	talk.Op(TalkOpRequest{Op: TalkOpAttach, Key: id})
	view := talk.View()
	if got, want := shape(view.Brainstorm), "you:before | brokk:before, answered | you:where were we | brokk:The answer, whole. | you:after"; got != want {
		t.Fatalf("the reopened brainstorm shows %q, want %q: the exchange once, in its place by time", got, want)
	}
	if len(view.Left) != 0 {
		t.Errorf("left %+v: the exchange attached is still among the ones that show nowhere", view.Left)
	}
	talk.Op(TalkOpRequest{Op: TalkOpSaved, Key: id})
	if again := shape(talk.View().Brainstorm); again != shape(view.Brainstorm) {
		t.Errorf("after the save the window shows %q, want it unchanged", again)
	}
	eventually(t, "the session ends once its answer is saved", func() bool { return slices.Contains(f.endedBlocks(), "brainstorm:"+session.block) })

	// Nothing of another conversation's is attached: the ordinary talk shows, and the call does nothing.
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain})
	talk.Op(TalkOpRequest{Op: TalkOpAttach, Key: "m-unknown"})
	if got := shape(talk.View().Main); got != "" {
		t.Errorf("the ordinary talk shows %q after an attach of nothing", got)
	}
}

// #3108 (second review, finding 3): the window that moves to another conversation never takes the unread mark of the one it
// leaves, whatever order the fold of the window and the switch are told in: only a window that shows the conversation takes it.
func TestTheSwitchNeverClearsTheUnreadMarkOfAnotherConversation(t *testing.T) {
	t.Parallel()
	cases := map[string][]func(talk *Talk){
		"the fold is told after the switch": {
			func(talk *Talk) { talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain}) },
			func(talk *Talk) { talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false}) },
		},
		"the fold is told before the switch": {
			func(talk *Talk) { talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false}) },
			func(talk *Talk) { talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain}) },
		},
	}
	for name, moves := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := makeFakeTalk()
			talk := f.talk(t)
			f.brainstormSession()
			f.answers("Hi.", 1)
			talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
			// The window shows the brainstorm when the ordinary answer comes in: nobody saw it.
			talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
			talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true})
			f.reading(t)
			f.reading(t)
			eventually(t, "his answer is whole", phaseIs(talk, PhaseAnswered))
			if talk.View().Unseen != "" {
				t.Fatalf("unseen %q while the brainstorm shows: the mark is the ordinary talk's", talk.View().Unseen)
			}
			for _, move := range moves {
				move(talk)
			}
			if view := talk.View(); view.Conversation != ConversationMain || view.Unseen == "" {
				t.Fatalf("conversation %q, unseen %q: the ordinary answer nobody read must stay unread after the window folded", view.Conversation, view.Unseen)
			}
			// The window that shows the ordinary talk reads it, and nothing begins over it.
			talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
			if view := talk.View(); view.Unseen != "" || len(view.Main) != 2 || len(f.leftKinds()) != 0 {
				t.Errorf("unseen %q, main %v, left %v: the window that shows it takes his line away and keeps the answer", view.Unseen, view.Main, f.leftKinds())
			}
		})
	}

	t.Run("the window stays on the ordinary talk", func(t *testing.T) {
		t.Parallel()
		f := makeFakeTalk()
		talk := f.talk(t)
		f.brainstormSession()
		f.answers("Hi.", 1)
		talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
		talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
		talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true})
		f.reading(t)
		f.reading(t)
		eventually(t, "his answer is whole", phaseIs(talk, PhaseAnswered))
		talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain})
		if talk.View().Unseen == "" {
			t.Fatal("the switch took his line away: the window that stays could not have read the answer yet")
		}
		talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true})
		if view := talk.View(); view.Unseen != "" {
			t.Errorf("unseen %q: the window that stays on the ordinary talk clears the mark itself at its next report", view.Unseen)
		}
	})
}
