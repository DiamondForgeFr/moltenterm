// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brainstorm

import (
	"os"
	"testing"
)

// #3108 (AC-7): leaving a brainstorm for another one never cuts the answer still coming. It is kept in the brainstorm it
// began in, named by its slug, on disk; the open brainstorm, its conversation and its place are not touched, and an
// answer read twice is kept once.
func TestALateAnswerIsKeptInTheBrainstormLeftForAnother(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s := f.service()
	opened := s.Turn(openingTurn())
	swap := opened.State.Swap
	first := opened.State.Brainstorm
	// The developer starts another idea: the swap moves on, the first brainstorm stays saved.
	if got := s.New(); got.Error != "" || got.State.Swap == swap {
		t.Fatalf("the new idea: %+v", got)
	}
	second := block(
		centre("pet-app", "An app to find a lost pet"),
		add("who", KindQuestion, "Who looks for it?", "pet-app"),
	)
	if got := s.Turn(TurnRequest{Key: "p1", You: "A pet app.", Brokk: "Who looks for it?", Block: &second, At: 1500}); !got.Applied {
		t.Fatalf("the second brainstorm: %+v", got)
	}
	open := s.State().Brainstorm
	if open == nil || open.Slug == first.Slug {
		t.Fatalf("open brainstorm %+v", open)
	}

	more := block(add("three-ten", KindAnswer, "From 3 to 10", "ages"))
	late := TurnRequest{Key: "t2", You: "From 3 to 10.", Brokk: "Noted.", Block: &more, At: 2000, Swap: &swap, Late: true, Slug: first.Slug}
	got := s.Turn(late)
	if !got.Kept || !got.Applied || got.Stale {
		t.Fatalf("the late answer of the brainstorm left: %+v", got)
	}
	saved, err := f.store.Load(first.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(saved.Turns) != 4 || saved.Turns[3].Text != "Noted." || len(saved.Graph.Nodes) != 3 {
		t.Fatalf("the brainstorm left holds %d turns and %d nodes, want the late answer in it", len(saved.Turns), len(saved.Graph.Nodes))
	}
	after := s.State()
	if after.Brainstorm.Slug != open.Slug || after.Brainstorm.Turns != open.Turns || len(after.Graph.Nodes) != 2 {
		t.Errorf("the open brainstorm moved: %+v, %d nodes", after.Brainstorm, len(after.Graph.Nodes))
	}
	if again := s.Turn(late); !again.Duplicate {
		t.Errorf("the same answer read twice: %+v, want it kept once", again)
	}
	if saved, err := f.store.Load(first.Dir); err != nil || len(saved.Turns) != 4 {
		t.Errorf("the brainstorm left holds %d turns after the duplicate (%v)", len(saved.Turns), err)
	}

	// Without a slug, or with the slug of one that is gone, or with a block that would begin another idea, nothing is kept.
	other := swap + 5
	if stale := s.Turn(TurnRequest{Key: "t3", Brokk: "Elsewhere.", At: 3000, Swap: &other, Late: true}); !stale.Stale || stale.Kept {
		t.Errorf("an answer with no brainstorm named was kept: %+v", stale)
	}
	if stale := s.Turn(TurnRequest{Key: "t4", Brokk: "Gone.", At: 3000, Swap: &other, Late: true, Slug: "no-such-brainstorm"}); !stale.Stale || stale.Kept {
		t.Errorf("an answer of a brainstorm that does not exist was kept: %+v", stale)
	}
	third := block(centre("another", "Something else entirely"))
	if kept := s.Turn(TurnRequest{Key: "t5", Brokk: "A new idea.", Block: &third, At: 3000, Swap: &swap, Late: true, Slug: first.Slug}); !kept.Kept || kept.Applied {
		t.Errorf("a block that begins another idea changed the brainstorm left: %+v", kept)
	}
	if saved, _ := f.store.Load(first.Dir); len(saved.Graph.Nodes) != 3 {
		t.Errorf("the brainstorm left has %d nodes, want the other idea kept out of it", len(saved.Graph.Nodes))
	}
	for _, stale := range []TurnResult{
		s.Turn(TurnRequest{Key: "t3b", Brokk: "Elsewhere.", At: 3000, Swap: &other, Late: true}),
		s.Turn(TurnRequest{Key: "t4b", Brokk: "Gone.", At: 3000, Swap: &other, Late: true, Slug: "no-such-brainstorm"}),
	} {
		if stale.Saved {
			t.Errorf("an answer that was refused is told as saved: %+v", stale)
		}
	}
}

// #3108 (review): A resumed, then B, then A again while A's answer is still coming. A is the open brainstorm when the
// answer arrives, so it goes to the open one, saved, once by its key; the answer already kept in A while B was open is
// known, and not doubled when A is resumed. Only what is saved is told as saved: the page ends his session on that word.
func TestALateAnswerOfTheBrainstormResumedAgainIsAppliedOnceAndSaved(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s := f.service()
	opened := s.Turn(openingTurn())
	swap := opened.State.Swap
	first := opened.State.Brainstorm
	if got := s.New(); got.Error != "" {
		t.Fatalf("the other idea: %+v", got)
	}
	second := block(centre("pet-app", "An app to find a lost pet"))
	if got := s.Turn(TurnRequest{Key: "p1", You: "A pet app.", Brokk: "Who looks?", Block: &second, At: 1500}); !got.Applied || !got.Saved {
		t.Fatalf("the second brainstorm: %+v", got)
	}
	// One answer of the first brainstorm arrives while the second is open: it is kept in the first, on disk.
	early := block(add("three-ten", KindAnswer, "From 3 to 10", "ages"))
	earlyTurn := TurnRequest{Key: "t2", You: "From 3 to 10.", Brokk: "Noted.", Block: &early, At: 2000, Swap: &swap, Late: true, Slug: first.Slug}
	if got := s.Turn(earlyTurn); !got.Kept || !got.Saved || got.Stale {
		t.Fatalf("the answer of the brainstorm left: %+v", got)
	}

	// The developer comes back to the first brainstorm: it is the open one, and a new swap.
	if got := s.Load(SlugRequest{Slug: first.Slug}); got.Error != "" || got.State.Brainstorm == nil || got.State.Brainstorm.Slug != first.Slug {
		t.Fatalf("the way back: %+v", got)
	}
	if now := s.State().Swap; now == swap {
		t.Fatalf("the swap did not move: %d", now)
	}
	nodesBefore := len(s.State().Graph.Nodes)

	// The answer still coming begun before the developer left: its swap is old, its brainstorm is the open one.
	more := block(add("eleven-fourteen", KindAnswer, "From 11 to 14", "ages"))
	late := TurnRequest{Key: "t7", You: "From 11 to 14.", Brokk: "Understood.", Block: &more, At: 3000, Swap: &swap, Late: true, Slug: first.Slug}
	got := s.Turn(late)
	if got.Stale || !got.Applied || !got.Saved || got.Kept {
		t.Fatalf("the late answer of the open brainstorm: %+v, want it applied to it and saved", got)
	}
	if after := s.State(); len(after.Graph.Nodes) != nodesBefore+1 {
		t.Errorf("the open brainstorm holds %d nodes, want the answer's block added to its %d", len(after.Graph.Nodes), nodesBefore)
	}
	saved, err := f.store.Load(first.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(saved.Turns) != 6 || saved.Turns[5].Text != "Understood." {
		t.Fatalf("the brainstorm holds %d turns, want the late answer saved in it once", len(saved.Turns))
	}

	// Read again, or the answer kept while it was left read again: known by their keys, saved, not doubled.
	for _, again := range []TurnRequest{late, earlyTurn} {
		if dup := s.Turn(again); !dup.Duplicate || !dup.Saved || dup.Applied {
			t.Errorf("%s read again: %+v, want a duplicate that is saved", again.Key, dup)
		}
	}
	if saved, err := f.store.Load(first.Dir); err != nil || len(saved.Turns) != 6 {
		t.Errorf("the brainstorm holds %d turns after the duplicates (%v)", len(saved.Turns), err)
	}
}

// #3108 (AC-5): the answer that opens the brainstorm writes its resume brief, so the brainstorm's own session (which
// starts clean) reads the exchange and the graph as its start. A quick answer that opens nothing writes none.
func TestTheAnswerThatOpensTheBrainstormWritesItsResumeBrief(t *testing.T) {
	t.Parallel()
	f := makeFixture(t)
	s := f.service()
	dir := t.TempDir()
	s.UseResumeDir(dir)
	if plain := s.Turn(TurnRequest{Key: "q", You: "What time is it?", Brokk: "Ten past two."}); plain.ResumeBrief {
		t.Fatalf("a quick question wrote a resume brief: %+v", plain)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("a quick question left %v in his folder", entries)
	}
	got := s.Turn(openingTurn())
	if !got.State.Open || !got.ResumeBrief {
		t.Fatalf("the answer that opened the mode: %+v, want its resume brief", got)
	}
	if entries, _ := os.ReadDir(dir); len(entries) == 0 {
		t.Fatalf("no resume brief in his folder")
	}
	next := block(add("three-ten", KindAnswer, "From 3 to 10", "ages"))
	if later := s.Turn(TurnRequest{Key: "t2", You: "From 3 to 10.", Brokk: "Noted.", Block: &next, At: 2000}); later.ResumeBrief {
		t.Errorf("a later answer rewrote the resume brief: %+v", later)
	}
}
