// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brainstorm

import (
	"os"
	"testing"
)

// #3108 (third review, point 2): the late answer of a brainstorm left (A, then a new idea B, A not reopened) goes to A by
// turnLeft. When A's folder cannot be written, the exchange is not kept: that is a failed write, which must hold the end of
// A's session back (Failed), never "nothing to keep", which lets the page end the session and loses the answer.
func TestAFailedWriteOfABrainstormLeftIsToldAsFailed(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s := f.service()
	opened := s.Turn(openingTurn())
	swapA := opened.State.Swap
	a := opened.State.Brainstorm
	if a == nil || a.Slug == "" || a.Dir == "" {
		t.Fatalf("A did not open: %+v", opened)
	}
	if got := s.New(); got.Error != "" {
		t.Fatalf("new idea: %+v", got)
	}
	second := block(centre("pet-app", "An app to find a lost pet"))
	if got := s.Turn(TurnRequest{Key: "p1", You: "A pet app.", Brokk: "Noted.", Block: &second, At: 1500}); !got.Applied {
		t.Fatalf("B: %+v", got)
	}
	if err := os.Chmod(a.Dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(a.Dir, 0o700) })
	more := block(add("three-ten", KindAnswer, "From 3 to 10", "ages"))
	got := s.Turn(TurnRequest{Key: "t2", You: "From 3 to 10.", Brokk: "Noted.", Block: &more, At: 2000, Swap: &swapA, Late: true, Slug: a.Slug})
	if got.Saved {
		t.Skip("this folder can be written whatever its mode, so no write fails here")
	}
	if !got.Failed || got.Stale {
		t.Errorf("a late answer whose write failed: failed %v stale %v: the page ends its session on nothing to keep and the answer is lost", got.Failed, got.Stale)
	}
	if got.Kept {
		t.Errorf("an answer whose write failed is told as kept")
	}
}

// #3108 (third review, point 2): a brainstorm that is gone is nothing to keep, and that stays so: the failed write is told
// for a brainstorm that is there, never for one that is not.
func TestALateAnswerOfAGoneBrainstormIsNothingToKeep(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s := f.service()
	opened := s.Turn(openingTurn())
	if opened.State.Brainstorm == nil {
		t.Fatalf("A did not open: %+v", opened)
	}
	swapA := opened.State.Swap
	if got := s.New(); got.Error != "" {
		t.Fatalf("new idea: %+v", got)
	}
	more := block(add("three-ten", KindAnswer, "From 3 to 10", "ages"))
	got := s.Turn(TurnRequest{Key: "t2", You: "From 3 to 10.", Brokk: "Noted.", Block: &more, At: 2000, Swap: &swapA, Late: true, Slug: "no-such-brainstorm"})
	if !got.Stale || got.Failed || got.Saved {
		t.Errorf("a brainstorm that is gone: stale %v failed %v saved %v, want nothing to keep", got.Stale, got.Failed, got.Saved)
	}
}

// #3108 (third review): resume A, then B, then A while A's first session still answers. The late answer of A's first
// session names A by its slug with A's old swap: it is kept in A, once, and told as resumed with a brief of its own.
func TestTheLateAnswerOfAReopenedBrainstormIsKeptInItOnce(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s, _ := f.serviceWithBrokk(t)
	opened := s.Turn(openingTurn())
	swapA := opened.State.Swap
	a := opened.State.Brainstorm
	if a == nil || a.Slug == "" {
		t.Fatalf("A did not open: %+v", opened)
	}
	if got := s.New(); got.Error != "" {
		t.Fatalf("new idea: %+v", got)
	}
	second := block(centre("pet-app", "An app to find a lost pet"))
	if got := s.Turn(TurnRequest{Key: "p1", You: "A pet app.", Brokk: "Noted.", Block: &second, At: 1500}); !got.Applied {
		t.Fatalf("B: %+v", got)
	}
	back := s.Load(SlugRequest{Slug: a.Slug})
	if back.Error != "" || back.State.Brainstorm == nil || back.State.Brainstorm.Slug != a.Slug {
		t.Fatalf("back to A: %+v", back)
	}
	turnsBefore := len(back.Turns)
	more := block(add("three-ten", KindAnswer, "From 3 to 10", "ages"))
	got := s.Turn(TurnRequest{Key: "t2", You: "From 3 to 10.", Brokk: "Noted.", Block: &more, At: 2000, Swap: &swapA, Late: true, Slug: a.Slug})
	saved, err := f.store.Load(a.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Saved || len(saved.Turns) == turnsBefore {
		t.Errorf("the late answer of A's first session is kept nowhere: saved %v, A still holds %d turns", got.Saved, turnsBefore)
	}
	if !got.Resumed || got.ResumeFile == "" {
		t.Errorf("the late answer applied to A reopened is not told as resumed (%v) with a fresh brief (%q)", got.Resumed, got.ResumeFile)
	}
	again := s.Turn(TurnRequest{Key: "t2", You: "From 3 to 10.", Brokk: "Noted.", Block: &more, At: 2000, Swap: &swapA, Late: true, Slug: a.Slug})
	if reread, _ := f.store.Load(a.Dir); len(reread.Turns) != len(saved.Turns) || !again.Saved {
		t.Errorf("read twice, the late answer was kept %d times (saved %v)", len(reread.Turns)-turnsBefore, again.Saved)
	}
}

// #3108 (third review): a new idea before its first central idea has no folder. His answer that asks a question first is not
// Saved, and must not read as a failed write either: the page would hold the end of his session left back for a save that
// never comes.
func TestAnAnswerBeforeTheFirstCentralIdeaIsNeverAFailedWrite(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s := f.service()
	s.Turn(openingTurn())
	if got := s.New(); got.Error != "" {
		t.Fatalf("new idea: %+v", got)
	}
	got := s.Turn(TurnRequest{Key: "q1", You: "Something for my garden.", Brokk: "What does your garden lack?", At: 3000})
	if got.Failed {
		t.Errorf("an exchange of the open brainstorm before its first central idea reads as a failed write: its session left would never end")
	}
}
