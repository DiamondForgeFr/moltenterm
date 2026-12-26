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

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// world is the terminals of his sessions as the service sees them: one record each, with its kind, when it started and
// whether it was retired, so that the tests tell the sessions of the kinds apart the way the store does.
type world struct {
	lock     sync.Mutex
	fake     *fake
	sessions []*worldSession
	n        int
	typed    []string
	metas    []waveobj.MetaMapType
	lines    []string
	ends     []string
	// closes: whether End closes (the terminal is proved safe), else it says never; endOutcome, when set, answers for it.
	closes     bool
	endOutcome func(found Found) string
	// closed: the terminals End closed; watched and unwatched: the retries of a close that started and ended their watch.
	closed    []string
	watched   int
	unwatched int
	// released: the terminals given back to the developer (a release is the end of the terminal as his: it is found no more);
	// releaseErr, when set, fails the releases.
	released     []string
	releaseTries int
	releaseErr   error
	// changes is what the watch of a retry waits for: a test sends on it to say something about the agent changed.
	changes  chan struct{}
	onChange func()
	// afterOpen runs once a terminal is made, before the call that made it goes on.
	afterOpen func(blockId string)
}

type worldSession struct {
	found   Found
	kind    string
	retired bool
}

func makeWorld() *world {
	return &world{fake: &fake{agent: "claude", folder: "/data/brokk"}, changes: make(chan struct{})}
}

func (w *world) env() Env {
	env := w.fake.baseEnv()
	env.Ready = func(string) bool { return true }
	env.Find = func(_ context.Context, kind string) (Found, bool, error) {
		w.lock.Lock()
		defer w.lock.Unlock()
		var best *worldSession
		for _, s := range w.sessions {
			if s.kind == kind && !s.retired && (best == nil || s.found.Started >= best.found.Started) {
				best = s
			}
		}
		if best == nil {
			return Found{}, false, nil
		}
		return best.found, true, nil
	}
	env.FindBlock = func(_ context.Context, blockId string) (Found, bool, error) {
		w.lock.Lock()
		defer w.lock.Unlock()
		for _, s := range w.sessions {
			if s.found.BlockId == blockId {
				return s.found, true, nil
			}
		}
		return Found{}, false, nil
	}
	env.OpenTerminal = func(_ context.Context, tabId string, meta waveobj.MetaMapType, line string) (string, error) {
		w.lock.Lock()
		w.n++
		blockId := fmt.Sprintf("block-%d", w.n)
		kind, _ := meta[KindMetaKey].(string)
		started, _ := meta[StartedMetaKey].(float64)
		w.sessions = append(w.sessions, &worldSession{kind: kind, found: Found{BlockId: blockId, TabId: tabId, Started: int64(started)}})
		w.metas = append(w.metas, meta)
		w.lines = append(w.lines, line)
		after := w.afterOpen
		w.lock.Unlock()
		if after != nil {
			after(blockId)
		}
		return blockId, nil
	}
	env.Type = func(_ context.Context, blockId string, line string, _ TypeOptions) TypeOutcome {
		w.lock.Lock()
		defer w.lock.Unlock()
		w.typed = append(w.typed, blockId+":"+line)
		return TypeOutcome{Sent: true}
	}
	env.Retire = func(_ context.Context, blockId string) error {
		w.lock.Lock()
		defer w.lock.Unlock()
		for _, s := range w.sessions {
			if s.found.BlockId == blockId {
				s.retired = true
			}
		}
		return nil
	}
	env.End = func(_ context.Context, found Found) string {
		w.lock.Lock()
		outcome, closes := w.endOutcome, w.closes
		w.lock.Unlock()
		result := EndNever
		switch {
		case outcome != nil:
			result = outcome(found)
		case closes:
			result = w.close(found.BlockId)
		}
		// Counted once decided: a test that sees the count knows the try read what it was to read.
		w.lock.Lock()
		defer w.lock.Unlock()
		w.ends = append(w.ends, found.BlockId)
		return result
	}
	env.Release = func(_ context.Context, found Found) error {
		w.lock.Lock()
		defer w.lock.Unlock()
		w.releaseTries++
		if w.releaseErr != nil {
			return w.releaseErr
		}
		w.released = append(w.released, found.BlockId)
		w.sessions = slices.DeleteFunc(w.sessions, func(s *worldSession) bool { return s.found.BlockId == found.BlockId })
		return nil
	}
	env.EndWatch = func(string) (func(context.Context) bool, func()) {
		w.lock.Lock()
		w.watched++
		w.lock.Unlock()
		wait := func(ctx context.Context) bool {
			select {
			case <-ctx.Done():
				return false
			case <-w.changes:
				w.lock.Lock()
				onChange := w.onChange
				w.lock.Unlock()
				if onChange != nil {
					onChange()
				}
				return true
			}
		}
		return wait, func() {
			w.lock.Lock()
			defer w.lock.Unlock()
			w.unwatched++
		}
	}
	return env
}

func (w *world) close(blockId string) string {
	w.lock.Lock()
	defer w.lock.Unlock()
	w.closed = append(w.closed, blockId)
	return EndClosed
}

func (w *world) typedLines() []string {
	w.lock.Lock()
	defer w.lock.Unlock()
	return append([]string{}, w.typed...)
}

func (w *world) retiredBlocks() []string {
	w.lock.Lock()
	defer w.lock.Unlock()
	var rtn []string
	for _, s := range w.sessions {
		if s.retired {
			rtn = append(rtn, s.found.BlockId)
		}
	}
	return rtn
}

func say(s *Service, kind string, text string) Result {
	return s.Say(context.Background(), Request{WorkspaceId: "ws-1", Name: "Brokk", Text: text, Kind: kind})
}

// #3108 (AC-1): his ordinary talk and a brainstorm each have an agent, a history and a terminal; a message goes to the
// session of its kind and nothing crosses.
func TestEachKindHasASessionOfItsOwn(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	main := say(s, KindMain, "hello")
	brainstorm := say(s, KindBrainstorm, "an idea")
	if main.Status != StatusSent || brainstorm.Status != StatusSent || main.BlockId == brainstorm.BlockId || !main.Started || !brainstorm.Started {
		t.Fatalf("main %+v, brainstorm %+v: want two sessions started, two terminals", main, brainstorm)
	}
	again := say(s, KindMain, "hello again")
	more := say(s, KindBrainstorm, "more of the idea")
	if again.BlockId != main.BlockId || again.Started || more.BlockId != brainstorm.BlockId || more.Started {
		t.Fatalf("again %+v, more %+v: want each kind's own session, no new start", again, more)
	}
	want := []string{main.BlockId + ":hello", brainstorm.BlockId + ":an idea", main.BlockId + ":hello again", brainstorm.BlockId + ":more of the idea"}
	if got := w.typedLines(); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("typed %v, want %v: a message reached the other kind's session", got, want)
	}
	if got := s.Session(context.Background(), KindMain); got.BlockId != main.BlockId {
		t.Errorf("the ordinary talk's session is %+v", got)
	}
	if got := s.Session(context.Background(), KindBrainstorm); got.BlockId != brainstorm.BlockId {
		t.Errorf("the brainstorm's session is %+v", got)
	}
	// A message with no kind is the ordinary talk's.
	if got := say(s, "", "no kind"); got.BlockId != main.BlockId {
		t.Errorf("a message with no kind went to %+v", got)
	}
}

// #3108 (AC-12): the permission guard watches both sessions the same way: each terminal carries his marker, his
// environment variable that holds its permission hooks for the developer's answer, the same command line (permission
// mode default) and his folder, whatever its kind.
func TestBothKindsStartWithTheSameGuard(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	say(s, KindMain, "hello")
	say(s, KindBrainstorm, "an idea")
	if len(w.metas) != 2 {
		t.Fatalf("%d terminals made, want one for each kind", len(w.metas))
	}
	for i, meta := range w.metas {
		env, _ := meta[waveobj.MetaKey_CmdEnv].(map[string]any)
		if meta[BlockMetaKey] != true || env[molten.OwnSessionEnvVar] != "1" || meta[waveobj.MetaKey_CmdCwd] != "/data/brokk" || meta[waveobj.MetaKey_Controller] != "shell" {
			t.Errorf("terminal %d: %v lacks his marker, his environment variable or his folder", i, meta)
		}
	}
	if w.lines[0] != w.lines[1] {
		t.Errorf("command lines %q and %q differ: the two sessions must ask for permission the same way", w.lines[0], w.lines[1])
	}
	if w.metas[0][KindMetaKey] != KindMain || w.metas[1][KindMetaKey] != KindBrainstorm {
		t.Errorf("kinds %v and %v", w.metas[0][KindMetaKey], w.metas[1][KindMetaKey])
	}
}

// #3108 (AC-4, AC-7): leaving a session retires it at once: the next message of its kind starts another with nothing of
// the first, the other kind's session is not touched, and nothing is closed by the leave itself.
func TestLeavingASessionStartsANewOneAtTheNextMessage(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	main := say(s, KindMain, "hello")
	first := say(s, KindBrainstorm, "idea one")
	left := s.Leave(context.Background(), KindBrainstorm)
	if left.Failed || left.BlockId != first.BlockId || left.Epoch != first.Epoch+1 {
		t.Fatalf("leave %+v after %+v", left, first)
	}
	if got := s.Session(context.Background(), KindBrainstorm); got.Status != StatusNone {
		t.Errorf("the session left is still his: %+v", got)
	}
	if got := s.Session(context.Background(), KindMain); got.BlockId != main.BlockId {
		t.Errorf("leaving the brainstorm touched the ordinary talk: %+v", got)
	}
	if len(w.ends) != 0 {
		t.Errorf("leaving closed %v: only End does, once the answer is saved", w.ends)
	}
	second := say(s, KindBrainstorm, "idea two")
	if second.BlockId == first.BlockId || !second.Started || second.Epoch != left.Epoch {
		t.Errorf("the next message got %+v, want a new session of the new epoch %d", second, left.Epoch)
	}
	if got := fmt.Sprint(w.retiredBlocks()); got != fmt.Sprint([]string{first.BlockId}) {
		t.Errorf("retired %v, want the brainstorm's first session alone", got)
	}
}

// #3108 (AC-2, AC-4): a message is bound to the session it was written for. One written for a session left since goes
// nowhere (nothing typed, nothing started), whichever of the two kinds.
func TestAMessageForASessionLeftGoesNowhere(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	first := say(s, KindBrainstorm, "idea one")
	s.Leave(context.Background(), KindBrainstorm)
	before := len(w.typedLines())
	got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "late", Kind: KindBrainstorm, Epoch: first.Epoch})
	if got.Status != StatusFailed || got.Reason != ReasonLeft {
		t.Fatalf("got %+v, want the failure of a message for a session left", got)
	}
	if len(w.typedLines()) != before || len(w.sessions) != 1 {
		t.Errorf("typed %v with %d terminals: a message of the session left reached the next one", w.typedLines(), len(w.sessions))
	}
	// The same text written for the new epoch goes.
	fresh := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "late", Kind: KindBrainstorm, Epoch: first.Epoch + 1})
	if fresh.Status != StatusSent || !fresh.Started {
		t.Errorf("a message for the new epoch got %+v", fresh)
	}
}

// #3108: a kind left while its terminal is being made: the session that call started is of no message, and is dropped
// rather than served to the next one, which would give the new talk the old talk's agent.
func TestASessionStartedAcrossALeaveIsDropped(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	w.afterOpen = func(string) { s.Leave(context.Background(), KindBrainstorm) }
	got := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "idea", Kind: KindBrainstorm, Epoch: 1})
	if got.Status != StatusFailed || got.Reason != ReasonLeft {
		t.Fatalf("got %+v, want the failure of a message for a session left", got)
	}
	if len(w.typedLines()) != 0 {
		t.Errorf("typed %v in a session left", w.typedLines())
	}
	if len(w.retiredBlocks()) != 1 {
		t.Errorf("retired %v, want the session started across the leave retired", w.retiredBlocks())
	}
	if len(w.ends) != 1 {
		t.Errorf("ends %v, want one ask to close it, which the proof decides", w.ends)
	}
	w.afterOpen = nil
	if next := s.Say(context.Background(), Request{WorkspaceId: "ws-1", Text: "idea", Kind: KindBrainstorm, Epoch: 2}); next.Status != StatusSent || next.BlockId == "block-1" {
		t.Errorf("the next message got %+v, want a session of its own", next)
	}
}

// #3108 (AC-9): End closes the terminal of a session left only when the environment says it is safe (no human input
// ever seen, the agent at rest); otherwise it stays retired. It never types anything.
func TestEndClosesASessionLeftOnlyWhenItIsSafe(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	s := MakeService(w.env())
	first := say(s, KindBrainstorm, "idea")
	s.Leave(context.Background(), KindBrainstorm)
	typed := len(w.typedLines())
	if s.End(context.Background(), KindBrainstorm, first.BlockId) {
		t.Errorf("End closed a terminal the environment refused")
	}
	w.closes = true
	if !s.End(context.Background(), KindBrainstorm, first.BlockId) {
		t.Errorf("End did not close a terminal the environment proved safe")
	}
	if s.End(context.Background(), KindBrainstorm, "block-unknown") {
		t.Errorf("End closed a terminal that is none of his")
	}
	if len(w.typedLines()) != typed {
		t.Errorf("End typed in a terminal: %v", w.typedLines())
	}
}

// #3108 (AC-2, AC-6): the talk lives in wavesrv's memory, so a session an earlier run started holds a conversation
// nobody shows any more. The first message after a restart starts a new session; the old terminal is retired and
// closed only when that is safe.
func TestASessionOfAnEarlierRunIsNeverUsed(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	w.sessions = append(w.sessions,
		&worldSession{kind: KindMain, found: Found{BlockId: "block-old", TabId: "tab-old", Started: 1}},
		&worldSession{kind: KindBrainstorm, found: Found{BlockId: "block-old-b", TabId: "tab-old-b"}})
	s := MakeService(w.env())
	if got := s.Session(context.Background(), KindMain); got.Status != StatusNone {
		t.Errorf("an earlier run's session is reported as his: %+v", got)
	}
	got := say(s, KindMain, "hello")
	if got.Status != StatusSent || !got.Started || got.BlockId == "block-old" {
		t.Fatalf("got %+v, want a new session", got)
	}
	// A brainstorm resumed after a restart reads its saved project in a session of its own, never the old one's memory.
	resumed := say(s, KindBrainstorm, "Brainstorm resumed")
	if resumed.Status != StatusSent || !resumed.Started || resumed.BlockId == "block-old-b" {
		t.Fatalf("got %+v, want a new session", resumed)
	}
	if fmt.Sprint(w.retiredBlocks()) != "[block-old block-old-b]" {
		t.Errorf("retired %v, want both old terminals", w.retiredBlocks())
	}
	for _, line := range w.typedLines() {
		if strings.HasPrefix(line, "block-old") {
			t.Errorf("typed %q in a terminal of an earlier run", line)
		}
	}
}

// #3108 (the coordinator's second request): no agent ever showed in the terminal MoltenTerm started, so the terminal
// waits for something. The message says so, and nothing is typed in the terminal; an agent that ran and ended keeps
// its own reason.
func TestAnAgentThatNeverShowsSaysHisTerminalWaits(t *testing.T) {
	t.Parallel()
	w := makeWorld()
	env := w.env()
	env.Ready = func(string) bool { return false }
	env.Type = func(_ context.Context, blockId string, line string, _ TypeOptions) TypeOutcome {
		w.lock.Lock()
		defer w.lock.Unlock()
		w.typed = append(w.typed, blockId+":"+line)
		return TypeOutcome{NoAgent: true}
	}
	ended := false
	env.AgentEnded = func(string) bool { return ended }
	s := MakeService(env)
	got := say(s, KindMain, "hello")
	if got.Status != StatusFailed || got.Reason != ReasonTerminalWaits || !got.Started || got.BlockId == "" {
		t.Fatalf("got %+v, want the failure of a terminal that waits, where his terminal can be opened", got)
	}
	ended = true
	s2 := MakeService(env)
	if again := say(s2, KindMain, "hello"); again.Reason != ReasonAgentEnded {
		t.Errorf("an agent that ran and ended got %+v, want its own reason", again)
	}
}
