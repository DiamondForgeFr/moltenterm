// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
)

// #3063 (AC-7): each slot freed by itself raises one notice that names the command, the run that got the place and that the
// command still runs, with the way to its agent; with the setting off, one notice says an idle slot holds up a run.

type idleNoticeRecord struct {
	lock      sync.Mutex
	published []molten.NotificationInput
	resolved  []string
}

func (r *idleNoticeRecord) env(blocks map[string][2]string) idleNoticeEnv {
	return idleNoticeEnv{
		Publish: func(_ context.Context, input molten.NotificationInput) error {
			r.lock.Lock()
			defer r.lock.Unlock()
			r.published = append(r.published, input)
			return nil
		},
		Resolve: func(_ context.Context, key string) error {
			r.lock.Lock()
			defer r.lock.Unlock()
			r.resolved = append(r.resolved, key)
			return nil
		},
		Locate: func(blockId string) (string, string) {
			found := blocks[blockId]
			return found[0], found[1]
		},
	}
}

func freedEvent() resources.IdleEvent {
	at := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	return resources.IdleEvent{
		Kind: resources.IdleFreed, At: at.UnixMilli(), BlockId: "block-1",
		Run:  resources.HeavyRun{Id: "s7-ab", Agent: "Clara", Ticket: 418, Kind: "e2e", IdleSince: at.Add(-31 * time.Minute).UnixMilli()},
		Next: &resources.HeavyRun{Id: "s8-ab", Agent: "Basile", Ticket: 421, Kind: "gotest"},
	}
}

func TestAFreedSlotRaisesOneNoticeThatNamesEverything(t *testing.T) {
	t.Parallel()
	rec := &idleNoticeRecord{}
	noteIdle(rec.env(map[string][2]string{"block-1": {"tab-1", "ws-1"}}), freedEvent())

	if len(rec.published) != 1 || len(rec.resolved) != 0 {
		t.Fatalf("one notice: %+v %v", rec.published, rec.resolved)
	}
	n := rec.published[0]
	if n.Key != "molten:resources:idle:freed:s7-ab" || n.Source != "agent" || n.Kind != "info" {
		t.Errorf("the place's own key, the agents' subject, an info (a warning opens the panel unasked): %+v", n)
	}
	if n.BlockId != "" || n.TabId != "" {
		t.Errorf("the notice names no terminal of its own, so the rules of an agent that waits never apply to it: %+v", n)
	}
	for _, want := range []string{"Clara #418 browser tests", "31 min", "Basile #421 go test", "still running"} {
		if !strings.Contains(n.Message, want) {
			t.Errorf("%q is missing from %q", want, n.Message)
		}
	}
	if n.TitleText == nil || n.TitleText.Code != "notif.resources.idle.freedTitle" || n.MessageText == nil || n.MessageText.Code != "notif.resources.idle.freed" {
		t.Errorf("the words are keys: %+v %+v", n.TitleText, n.MessageText)
	}
	if v := n.MessageText.Vars; v["run"] != "Clara #418 browser tests" || v["minutes"] != "31" || v["next"] != "Basile #421 go test" {
		t.Errorf("%+v", v)
	}
	if len(n.Actions) != 1 {
		t.Fatalf("the way to the agent: %+v", n.Actions)
	}
	a := n.Actions[0]
	if a.Kind != "open" || a.WorkspaceId != "ws-1" || a.TabId != "tab-1" || a.BlockId != "block-1" || a.Label != "Go to Clara" || a.LabelText == nil || a.LabelText.Vars["name"] != "Clara" {
		t.Errorf("the action opens Clara's terminal: %+v", a)
	}
}

func TestAFreedSlotOfATerminalThatIsGoneHasNoWayToIt(t *testing.T) {
	t.Parallel()
	rec := &idleNoticeRecord{}
	noteIdle(rec.env(nil), freedEvent())
	if len(rec.published) != 1 || len(rec.published[0].Actions) != 0 {
		t.Errorf("a notice without an action, not a broken one: %+v", rec.published)
	}
	ev := freedEvent()
	ev.BlockId = ""
	rec = &idleNoticeRecord{}
	noteIdle(rec.env(map[string][2]string{"block-1": {"tab-1", "ws-1"}}), ev)
	if len(rec.published) != 1 || len(rec.published[0].Actions) != 0 {
		t.Errorf("the terminal is not known: %+v", rec.published)
	}
}

func TestAnAgentlessCommandsNoticeSaysGoToItsTerminal(t *testing.T) {
	t.Parallel()
	ev := freedEvent()
	ev.Run.Agent = ""
	rec := &idleNoticeRecord{}
	noteIdle(rec.env(map[string][2]string{"block-1": {"tab-1", "ws-1"}}), ev)
	a := rec.published[0].Actions[0]
	if a.Label != "Go to its terminal" || a.LabelText.Code != "notif.resources.idle.goToTerminal" {
		t.Errorf("%+v", a)
	}
}

func TestAnIdleSlotThatHoldsUpARunIsToldOnceWithItsOwnKey(t *testing.T) {
	t.Parallel()
	rec := &idleNoticeRecord{}
	env := rec.env(map[string][2]string{"block-1": {"tab-1", "ws-1"}})
	ev := freedEvent()
	ev.Kind = resources.IdleHoldsUp
	noteIdle(env, ev)
	if len(rec.published) != 1 {
		t.Fatalf("%+v", rec.published)
	}
	n := rec.published[0]
	if n.Key != "molten:resources:idle:holdsup:s7-ab" || n.Kind != "info" || n.MessageText.Code != "notif.resources.idle.holds" {
		t.Errorf("%+v", n)
	}
	if !strings.Contains(n.Message, "Basile #421 go test waits for its slot") || len(n.Actions) != 1 {
		t.Errorf("%q %+v", n.Message, n.Actions)
	}

	noteIdle(env, resources.IdleEvent{Kind: resources.IdleCleared, Run: resources.HeavyRun{Id: "s7-ab"}})
	if len(rec.resolved) != 1 || rec.resolved[0] != "molten:resources:idle:holdsup:s7-ab" {
		t.Errorf("the notice of the held-up run closes, and the one of a freed place never does: %v", rec.resolved)
	}
}

// Without a run to name, the notices say so in a sentence of their own, never a word of English inside the other languages'.
func TestANoticeWithoutANextRunHasItsOwnWords(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ kind, code string }{
		{resources.IdleFreed, "notif.resources.idle.freedNone"},
		{resources.IdleHoldsUp, "notif.resources.idle.holdsNone"},
	} {
		rec := &idleNoticeRecord{}
		ev := freedEvent()
		ev.Kind, ev.Next = tc.kind, nil
		noteIdle(rec.env(nil), ev)
		if len(rec.published) != 1 || rec.published[0].MessageText.Code != tc.code {
			t.Fatalf("%s: %+v", tc.kind, rec.published)
		}
		if _, named := rec.published[0].MessageText.Vars["next"]; named {
			t.Errorf("%s names a run that does not exist: %+v", tc.kind, rec.published[0].MessageText.Vars)
		}
	}
}

// A notice that cannot be written is logged: the beat of the idle look never stops for it.
func TestANoticeThatCannotBeWrittenDoesNotStopTheLook(t *testing.T) {
	t.Parallel()
	env := idleNoticeEnv{
		Publish: func(context.Context, molten.NotificationInput) error { return errors.New("no database") },
		Resolve: func(context.Context, string) error { return errors.New("no database") },
	}
	noteIdle(env, freedEvent())
	noteIdle(env, resources.IdleEvent{Kind: resources.IdleCleared, Run: resources.HeavyRun{Id: "s7-ab"}})
	noteIdle(env, resources.IdleEvent{Kind: "nothing"})
}

// The minutes are at least one: a look cannot tell less.
func TestTheMinutesAreNeverLessThanOne(t *testing.T) {
	t.Parallel()
	ev := freedEvent()
	ev.Run.IdleSince = ev.At
	if got := idleMinutes(ev); got != "1" {
		t.Errorf("%s", got)
	}
}
