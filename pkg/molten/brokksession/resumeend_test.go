// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"slices"
	"strings"
	"sync"
	"testing"
)

type endedFiles struct {
	lock  sync.Mutex
	calls []string
}

func (e *endedFiles) note(blockId string, files []string) {
	e.lock.Lock()
	defer e.lock.Unlock()
	e.calls = append(e.calls, blockId+":"+strings.Join(files, ","))
}

func (e *endedFiles) all() []string {
	e.lock.Lock()
	defer e.lock.Unlock()
	return append([]string{}, e.calls...)
}

// #3108 (second trial, defect 2): the resume brief a message names goes when the session that was told to read it has ended,
// and never before: two resumes in a row on one session keep both files until that session ends.
func TestAResumeBriefGoesWhenItsSessionEndsAndNeverBefore(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	var ended endedFiles
	env := w.env()
	env.Ended = ended.note
	s := MakeService(env)
	t.Cleanup(s.Stop)
	ctx := context.Background()
	first := s.Say(ctx, Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "resume A", Kind: KindBrainstorm, Resume: "brainstorm-resume-a-0000000000000001.md"})
	s.Say(ctx, Request{WorkspaceId: "ws-1", Text: "and again", Kind: KindBrainstorm, Resume: "brainstorm-resume-b-0000000000000002.md"})
	s.Say(ctx, Request{WorkspaceId: "ws-1", Text: "a plain message", Kind: KindBrainstorm})
	if first.Status != StatusSent {
		t.Fatalf("the first message: %+v", first)
	}
	m := w.useTerminal("working")
	s.Leave(ctx, KindBrainstorm)
	if s.End(ctx, KindBrainstorm, first.BlockId) {
		t.Fatal("End closed a terminal whose agent works")
	}
	w.waitEnds(t, 2)
	if got := ended.all(); len(got) != 0 {
		t.Fatalf("the briefs went with their session still there: %v", got)
	}
	m.setAgent("rest")
	w.change(t)
	want := first.BlockId + ":brainstorm-resume-a-0000000000000001.md,brainstorm-resume-b-0000000000000002.md"
	eventually(t, "the briefs go once the session is closed", func() bool { return slices.Equal(ended.all(), []string{want}) })
	s.waitNoRetry(t)
	s.End(ctx, KindBrainstorm, first.BlockId)
	if got := ended.all(); len(got) != 1 {
		t.Errorf("the briefs went %d times: %v", len(got), got)
	}
}

// #3108: a terminal that is gone ends its session too: its briefs go, and a terminal given back to the developer keeps
// nothing of his folder in the way (its session is no more).
func TestAResumeBriefGoesWithATerminalThatIsGoneOrGivenBack(t *testing.T) {
	t.Parallel()
	t.Run("gone", func(t *testing.T) {
		t.Parallel()
		w := makeWorld()
		var ended endedFiles
		env := w.env()
		env.Ended = ended.note
		s := MakeService(env)
		t.Cleanup(s.Stop)
		ctx := context.Background()
		first := s.Say(ctx, Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "resume A", Kind: KindBrainstorm, Resume: "brainstorm-resume-a-0000000000000001.md"})
		s.Leave(ctx, KindBrainstorm)
		w.mutex(func() { w.sessions = nil })
		s.End(ctx, KindBrainstorm, first.BlockId)
		if got, want := ended.all(), []string{first.BlockId + ":brainstorm-resume-a-0000000000000001.md"}; !slices.Equal(got, want) {
			t.Errorf("ended %v, want %v", got, want)
		}
	})
	t.Run("a session that took no brief names nothing", func(t *testing.T) {
		t.Parallel()
		w := makeWorld()
		var ended endedFiles
		env := w.env()
		env.Ended = ended.note
		s := MakeService(env)
		t.Cleanup(s.Stop)
		ctx := context.Background()
		first := s.Say(ctx, Request{WorkspaceId: "ws-1", Name: "Brokk", Text: "a plain idea", Kind: KindBrainstorm})
		s.Leave(ctx, KindBrainstorm)
		w.mutex(func() { w.closes = true })
		if !s.End(ctx, KindBrainstorm, first.BlockId) {
			t.Fatal("the terminal was not closed")
		}
		if got := ended.all(); len(got) != 0 {
			t.Errorf("ended %v: a session that read no brief has none to remove", got)
		}
	})
}
