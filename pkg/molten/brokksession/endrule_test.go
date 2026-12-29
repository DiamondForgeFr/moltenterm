// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package brokksession

import (
	"context"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// testDeadline bounds a wait for something the test is sure will happen; it only ever fires on a failing run.
func testDeadline() <-chan time.Time {
	return time.After(time.Minute)
}

// The one rule that closes or gives back the terminal of a session left (#3108, AC-9): a table of what each reading of the
// proofs decides, and the order the readings are made in.
func TestTheVerdictOnATerminalLeft(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		// forgot: a restart forgot what the input watch saw, so the proof cannot be made and no human was seen either.
		forgot bool
		typed  bool
		busy   string
		want   string
	}{
		{name: "nobody typed, the agent is at rest", want: EndClosed},
		{name: "nobody typed, the agent works", busy: "agent working", want: EndLater},
		{name: "nobody typed, a message is in flight", busy: "a message is in flight", want: EndLater},
		{name: "a human typed, the agent is at rest", typed: true, want: EndTyped},
		// A working agent is never released to the ordinary path, where a request of it could be approved by a coffee.
		{name: "a human typed and the agent works", typed: true, busy: "agent working", want: EndLater},
		{name: "a human typed and a request waits", typed: true, busy: "a request waits", want: EndLater},
		// Nothing can say whether the agent is at rest when its transcript is not found: that waits a bounded time, apart from
		// an agent that is known to work.
		{name: "nobody typed, the transcript is not found", busy: BusyNoTranscript, want: EndUnproved},
		{name: "a human typed, the transcript is not found", typed: true, busy: BusyNoTranscript, want: EndUnproved},
		{name: "no proof either way, the transcript is not found", forgot: true, busy: BusyNoTranscript, want: EndNever},
		// An agent with no reader at all never has a transcript to find: where nobody typed, giving the terminal back would open
		// its tab among the developer's views unasked, so it stays retired; where a human typed it is his, as ever.
		{name: "nobody typed, its agent has no reader", busy: BusyNoReader, want: EndNever},
		{name: "a human typed, its agent has no reader", typed: true, busy: BusyNoReader, want: EndUnproved},
		{name: "no proof either way, its agent has no reader", forgot: true, busy: BusyNoReader, want: EndNever},
		// A restart forgot what the input watch saw: nothing proves anything, whatever the agent does.
		{name: "no proof either way, the agent is at rest", forgot: true, want: EndNever},
		{name: "no proof either way, the agent works", forgot: true, busy: "agent working", want: EndNever},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, reason := endVerdict(endProbe{
				NoHumanInput: func() bool { return !tc.forgot && !tc.typed },
				HumanTyped:   func() bool { return tc.typed },
				Busy:         func() string { return tc.busy },
			})
			if got != tc.want {
				t.Errorf("verdict %q, want %q", got, tc.want)
			}
			if endAgain(got) && reason != tc.busy {
				t.Errorf("reason %q, want %q", reason, tc.busy)
			}
		})
	}
}

// The proof is read again right before the close, after the slow check: an input that came in while the check ran is seen.
func TestTheProofIsReadAgainAfterTheSlowCheck(t *testing.T) {
	t.Parallel()
	var (
		lock  sync.Mutex
		order []string
		typed bool
	)
	note := func(what string) {
		lock.Lock()
		defer lock.Unlock()
		order = append(order, what)
	}
	got, _ := endVerdict(endProbe{
		NoHumanInput: func() bool {
			note("proof")
			lock.Lock()
			defer lock.Unlock()
			return !typed
		},
		HumanTyped: func() bool {
			note("typed")
			lock.Lock()
			defer lock.Unlock()
			return typed
		},
		Busy: func() string {
			note("busy")
			lock.Lock()
			defer lock.Unlock()
			typed = true
			return ""
		},
	})
	if got != EndTyped {
		t.Errorf("verdict %q: a human typed while the agent was read, the terminal must not close", got)
	}
	if want := []string{"proof", "busy", "proof", "typed"}; !slices.Equal(order, want) {
		t.Errorf("read %v, want %v: the proof, the slow check, the proof again", order, want)
	}
}

// Review of #3108 (second review): End never closes a terminal a message is being typed into. The delivery has passed its
// epoch check and is typing; the developer leaves the session; End finds the agent at rest and nobody typed. The terminal
// stays until the message has gone and nothing follows it any more.
func TestReview3108EndNeverClosesATerminalAMessageIsBeingTypedInto(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	typing, release := make(chan string, 1), make(chan struct{})
	var follows struct {
		sync.Mutex
		on bool
	}
	env := w.env()
	typeLine := env.Type
	env.Type = func(ctx context.Context, blockId string, line string, opts TypeOptions) TypeOutcome {
		if strings.Contains(line, "second") {
			typing <- blockId
			<-release
		}
		return typeLine(ctx, blockId, line, opts)
	}
	env.Follows = func(string) bool {
		follows.Lock()
		defer follows.Unlock()
		return follows.on
	}
	s := MakeService(env)
	t.Cleanup(s.Stop)
	first := say(s, KindBrainstorm, "first")
	if first.Status != StatusSent {
		t.Fatalf("the first message: %+v", first)
	}
	w.useTerminal("rest")
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})

	sent := make(chan Result, 1)
	go func() {
		sent <- s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "second", Kind: KindBrainstorm, Epoch: first.Epoch})
	}()
	select {
	case block := <-typing:
		if block != first.BlockId {
			t.Fatalf("the message is typed into %q, want %q", block, first.BlockId)
		}
	case <-testDeadline():
		t.Fatal("the message was never typed")
	}

	s.Leave(context.Background(), KindBrainstorm)
	if s.End(context.Background(), KindBrainstorm, first.BlockId) {
		t.Fatal("End closed a terminal a message is being typed into")
	}
	if got := w.closedBlocks(); len(got) != 0 {
		t.Fatalf("closed %v while a message was being typed", got)
	}
	if w.endCount() != 0 {
		t.Errorf("the terminal was looked at %d times while a message was being typed: nothing of it is asked before that is over", w.endCount())
	}

	// The message has gone; the talk follows its answer: the terminal stays all the same.
	follows.Lock()
	follows.on = true
	follows.Unlock()
	close(release)
	select {
	case result := <-sent:
		if result.Status != StatusSent {
			t.Fatalf("the message that was being typed: %+v, want it sent", result)
		}
	case <-testDeadline():
		t.Fatal("the message never came back")
	}
	// A second change is taken only once the try after the first is over: that try found the answer followed.
	w.change(t)
	w.change(t)
	if got := w.closedBlocks(); len(got) != 0 {
		t.Fatalf("closed %v while its answer was followed", got)
	}
	if w.endCount() != 0 {
		t.Errorf("the terminal was looked at %d times while its answer was followed", w.endCount())
	}

	// Followed no more, saved: it closes. A change is offered each time the retry waits, until it has.
	follows.Lock()
	follows.on = false
	follows.Unlock()
	eventually(t, "the terminal closes once nothing of it is in flight", func() bool {
		select {
		case w.changes <- struct{}{}:
		default:
		}
		return slices.Equal(w.closedBlocks(), []string{first.BlockId})
	})
	s.waitNoRetry(t)
}
