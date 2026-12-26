// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// #3108 (third review): his ordinary answer comes in while the window is folded, so nobody read it. The developer then
// opens a brainstorm (the window shows the brainstorm's conversation) and leaves it; the page's switch back to the ordinary
// talk reaches wavesrv before the fold of the card the mode opened. The ordinary answer was never on screen, and the next
// gesture that opens the window must not empty it.
func TestAnUnreadAnswerSurvivesABrainstormOpenedAndLeft(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	talk := f.talk(t)
	f.answers("Hi.", 1)
	talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	f.reading(t)
	f.reading(t)
	eventually(t, "his answer is whole", phaseIs(talk, PhaseAnswered))

	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationBrainstorm, Fresh: true})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true})
	talk.Op(TalkOpRequest{Op: TalkOpLeave, Conversation: ConversationBrainstorm, Detach: true})
	talk.Op(TalkOpRequest{Op: TalkOpSwitch, Conversation: ConversationMain})
	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: false})

	talk.Op(TalkOpRequest{Op: TalkOpWindow, Origin: "tab-a", Open: true, Begin: true})
	if view := talk.View(); len(view.Main) != 2 {
		t.Errorf("main %q, left %v: the ordinary answer nobody saw was discarded by the gesture", shape(view.Main), fmt.Sprint(f.leftKinds()))
	}
}

// #3108 (third review): End takes no claim. A message is being typed into the brainstorm's session when the developer leaves
// it: End must not close that terminal while the message is typed.
func TestEndNeverClosesWhileAMessageIsBeingTypedIntoTheSessionLeft(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.closes = true
	env := w.env()
	entered, letGo := make(chan struct{}), make(chan struct{})
	var enterOnce, letGoOnce sync.Once
	release := func() { letGoOnce.Do(func() { close(letGo) }) }
	t.Cleanup(release)
	typeInto := env.Type
	env.Type = func(ctx context.Context, blockId string, line string, opts TypeOptions) TypeOutcome {
		if strings.Contains(line, "second") {
			enterOnce.Do(func() { close(entered) })
			<-letGo
		}
		return typeInto(ctx, blockId, line, opts)
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "first")
	if first.BlockId == "" {
		t.Fatalf("first: %+v", first)
	}
	done := make(chan Result, 1)
	go func() { done <- say(s, KindBrainstorm, "second") }()
	select {
	case <-entered:
	case <-time.After(time.Minute):
		t.Fatal("the second message was never typed")
	}
	s.Leave(context.Background(), KindBrainstorm)
	closed := s.End(context.Background(), KindBrainstorm, first.BlockId)
	// Read before the message is let go: once it is typed, the retry that End started may close the terminal, rightly.
	closedWhileTyping := w.closedBlocks()
	release()
	<-done
	if closed || slices.Contains(closedWhileTyping, first.BlockId) {
		t.Errorf("End closed %s while a message was still being typed into it (closed %v)", first.BlockId, closedWhileTyping)
	}
}

// #3108 (third review, point 1): a "Brainstorm resumed:" message names its brief F. His agent had ended in the brainstorm's
// terminal (#3106), so the message is first meant for that terminal, then restarts the session and is typed into the new
// terminal. The old terminal closes and its session's files go: F must not be among them, as the new session has just been
// told to read F.
func TestARestartNeverTakesAwayTheBriefTheNewSessionIsToRead(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.closes = true
	var ended endedFiles
	env := w.env()
	env.Ended = ended.note
	typeInto := env.Type
	var old string
	var oldLock sync.Mutex
	env.Type = func(ctx context.Context, blockId string, line string, opts TypeOptions) TypeOutcome {
		oldLock.Lock()
		isOld := blockId == old
		oldLock.Unlock()
		if isOld && strings.Contains(line, "resumed") {
			return TypeOutcome{NoAgent: true}
		}
		return typeInto(ctx, blockId, line, opts)
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	ctx := context.Background()
	first := say(s, KindBrainstorm, "an idea")
	if first.Status != StatusSent {
		t.Fatalf("first: %+v", first)
	}
	oldLock.Lock()
	old = first.BlockId
	oldLock.Unlock()
	const brief = "brainstorm-resume-a-0000000000000001.md"
	got := s.Say(ctx, Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "Brainstorm resumed: read " + brief, Kind: KindBrainstorm, Epoch: first.Epoch, Resume: brief})
	if got.Status != StatusSent || !got.Restarted || got.BlockId == first.BlockId {
		t.Fatalf("the resumed message did not restart the session: %+v", got)
	}
	eventually(t, "the old terminal is closed", func() bool { return slices.Contains(w.closedBlocks(), first.BlockId) })
	s.waitNoRetry(t)
	for _, call := range ended.all() {
		if strings.Contains(call, brief) {
			t.Errorf("the brief %s went with the old terminal (%s) while the new session %s was told to read it", brief, call, got.BlockId)
		}
	}
}

// #3108 (third review, point 1): the brief of a message is kept for the session once the message is sent, and it goes with
// that session: the one of a message the agent did not take was never read by anyone, and is no file of the session.
func TestTheBriefOfAMessageNotTakenIsNotKeptForTheSession(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.closes = true
	var ended endedFiles
	env := w.env()
	env.Ended = ended.note
	typeInto := env.Type
	env.Type = func(ctx context.Context, blockId string, line string, opts TypeOptions) TypeOutcome {
		if strings.Contains(line, "resumed") {
			return TypeOutcome{Message: "the prompt is taken"}
		}
		return typeInto(ctx, blockId, line, opts)
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "an idea")
	if first.Status != StatusSent {
		t.Fatalf("first: %+v", first)
	}
	const brief = "brainstorm-resume-b-0000000000000002.md"
	got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "Brainstorm resumed: read " + brief, Kind: KindBrainstorm, Epoch: first.Epoch, Resume: brief})
	if got.Status == StatusSent {
		t.Fatalf("the message was taken: %+v", got)
	}
	s.Leave(context.Background(), KindBrainstorm)
	s.End(context.Background(), KindBrainstorm, first.BlockId)
	for _, call := range ended.all() {
		if strings.Contains(call, brief) {
			t.Errorf("the brief %s of a message that was not taken went with the session (%s)", brief, call)
		}
	}
}

// #3108 (third review, point 1): a file that another terminal of his was told to read stays when a terminal ends: it goes
// with the last terminal that holds it.
func TestAFileAnotherTerminalWasToldToReadStaysWhenOneEnds(t *testing.T) {
	t.Parallel()
	var ended endedFiles
	env := makeWorld().env()
	env.Ended = ended.note
	s := MakeService(env)
	t.Cleanup(s.Stop)
	s.noteResume("block-old", "shared.md")
	s.noteResume("block-old", "own.md")
	s.noteResume("block-new", "shared.md")
	s.sessionOver("block-old")
	if got := ended.all(); len(got) != 1 || !strings.Contains(got[0], "own.md") || strings.Contains(got[0], "shared.md") {
		t.Fatalf("ended %v: the old terminal takes its own file, never the one the new terminal was told to read", got)
	}
	s.sessionOver("block-new")
	if got := ended.all(); len(got) != 2 || !strings.Contains(got[1], "shared.md") {
		t.Errorf("ended %v: the last terminal that holds a file takes it", got)
	}
}

// #3108 (third review, point 3): while a message is on its way to his agent, the close of a terminal left waits (the terminal
// it takes is not known before its result), but a terminal retired long ago, nobody follows, where nobody typed, is an
// orphan all the same: its request is refused as an orphan's, whatever else the talk is doing.
func TestAnOrphanStaysAnOrphanWhileAnotherMessageIsOnItsWay(t *testing.T) {
	t.Parallel()
	f := makeFakeTalk()
	entered, letGo := make(chan struct{}), make(chan struct{})
	var enterOnce, letGoOnce sync.Once
	release := func() { letGoOnce.Do(func() { close(letGo) }) }
	t.Cleanup(release)
	f.set(func() {
		f.onSay = func(Request) {
			enterOnce.Do(func() { close(entered) })
			<-letGo
		}
	})
	talk := f.talk(t)
	done := make(chan struct{})
	go func() {
		defer close(done)
		talk.Say(TalkSayRequest{Text: "hello", Origin: "tab-a"})
	}()
	select {
	case <-entered:
	case <-time.After(time.Minute):
		t.Fatal("the message never reached his agent")
	}
	meta := waveobj.MetaMapType{BlockMetaKey: true, RetiredMetaKey: true, StartedMetaKey: float64(1)}
	orphan, _ := orphanVerdict(meta, talk.FollowsBlock("block-retired-long-ago"), func(int64) bool { return true })
	closeWaits := talk.Follows("block-retired-long-ago")
	release()
	<-done
	if !orphan {
		t.Errorf("a retired, unfollowed, untouched terminal is no orphan while an unrelated message is on its way")
	}
	if !closeWaits {
		t.Errorf("the close of a terminal left did not wait for a message on its way: the terminal it takes is not known yet")
	}
}
