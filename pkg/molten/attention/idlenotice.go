// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package attention

import (
	"context"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/resources"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

// An idle heavy-work slot (#3063, FR-MC-058). The broker (pkg/molten/resources) looks at what the held places do on a beat of
// its own while one is held, and tells what it did: a place freed by itself, or an idle place that holds up a run while the
// developer's setting keeps it. Each is one notice of the notification center, raised once, with the way to the agent whose
// command it was. A notice of the agents' subject names no terminal of its own (its action does), so it never takes the
// rules of an agent that waits, and it is an info: a warning opens the panel unasked.

const (
	// idleNoticeSource is the agents' subject: the developer's choice for agents (notify, quiet, off) applies to it.
	idleNoticeSource = "agent"
	// A freed place and a place that holds up a run are two situations with a key each: the second is closed when the place
	// stops to hold the run up, and that never closes the notice of a place that was freed.
	idleFreedKeyPrefix   = "molten:resources:idle:freed:"
	idleHoldsUpKeyPrefix = "molten:resources:idle:holdsup:"
	idleNoticeTimeout    = 10 * time.Second
)

// idleNoticeEnv is what the notices write and read: wavesrv's own in the app, the test's in tests.
type idleNoticeEnv struct {
	Publish func(ctx context.Context, input molten.NotificationInput) error
	Resolve func(ctx context.Context, key string) error
	// Locate says the tab and the workspace of a terminal ("" when it is gone).
	Locate func(blockId string) (tabId string, workspaceId string)
}

var defaultIdleNotice = idleNoticeEnv{
	Publish: PublishNotification,
	Resolve: ResolveNotification,
	Locate: func(blockId string) (string, string) {
		tabId, workspaceId, err := locateBlock(blockId)
		if err != nil {
			return "", ""
		}
		return tabId, workspaceId
	},
}

// startIdleLook starts the beat of the idle look and tells the broker where to wake it and where to tell what it did. The
// clock runs only while a place is held.
func startIdleLook() {
	clock := resources.MakeIdleClock(resources.DefaultBroker, resources.IdleLookEvery, resources.SystemAfter)
	resources.DefaultBroker.UseIdle(func(ev resources.IdleEvent) { noteIdle(defaultIdleNotice, ev) }, clock.Wake)
}

// noteIdle raises or closes the notice an idle look calls for.
func noteIdle(env idleNoticeEnv, ev resources.IdleEvent) {
	ctx, cancel := context.WithTimeout(context.Background(), idleNoticeTimeout)
	defer cancel()
	var err error
	switch ev.Kind {
	case resources.IdleFreed:
		err = env.Publish(ctx, idleFreedNotice(ev, env.Locate))
	case resources.IdleHoldsUp:
		err = env.Publish(ctx, idleHoldsUpNotice(ev, env.Locate))
	case resources.IdleCleared:
		err = env.Resolve(ctx, idleHoldsUpKeyPrefix+ev.Run.Id)
	}
	if err != nil {
		log.Printf("molten: telling an idle heavy-work slot (%s): %v\n", ev.Kind, err)
	}
}

// idleMinutes is how long the command did nothing, in whole minutes, never less than one.
func idleMinutes(ev resources.IdleEvent) string {
	return strconv.FormatInt(max((ev.At-ev.Run.IdleSince)/int64(time.Minute/time.Millisecond), 1), 10)
}

func idleFreedNotice(ev resources.IdleEvent, locate func(blockId string) (string, string)) molten.NotificationInput {
	run, minutes := resources.RunWords(ev.Run), idleMinutes(ev)
	input := molten.NotificationInput{
		Key:       idleFreedKeyPrefix + ev.Run.Id,
		Source:    idleNoticeSource,
		Kind:      "info",
		Title:     "An idle slot was freed",
		TitleText: uimsg.Make("notif.resources.idle.freedTitle"),
		Actions:   idleActions(ev, locate),
	}
	if ev.Next == nil {
		input.Message = fmt.Sprintf("%s did nothing for %s min, so its slot was freed. The command is still running.", run, minutes)
		input.MessageText = uimsg.Make("notif.resources.idle.freedNone", "run", run, "minutes", minutes)
		return input
	}
	next := resources.RunWords(*ev.Next)
	input.Message = fmt.Sprintf("%s did nothing for %s min, so its slot went to %s. The command is still running.", run, minutes, next)
	input.MessageText = uimsg.Make("notif.resources.idle.freed", "run", run, "minutes", minutes, "next", next)
	return input
}

func idleHoldsUpNotice(ev resources.IdleEvent, locate func(blockId string) (string, string)) molten.NotificationInput {
	run, minutes := resources.RunWords(ev.Run), idleMinutes(ev)
	input := molten.NotificationInput{
		Key:       idleHoldsUpKeyPrefix + ev.Run.Id,
		Source:    idleNoticeSource,
		Kind:      "info",
		Title:     "An idle slot holds up a run",
		TitleText: uimsg.Make("notif.resources.idle.holdsTitle"),
		Actions:   idleActions(ev, locate),
	}
	if ev.Next == nil {
		input.Message = fmt.Sprintf("%s did nothing for %s min and a run waits for its slot. Free it from the Resources block when you want to, or leave it.", run, minutes)
		input.MessageText = uimsg.Make("notif.resources.idle.holdsNone", "run", run, "minutes", minutes)
		return input
	}
	next := resources.RunWords(*ev.Next)
	input.Message = fmt.Sprintf("%s did nothing for %s min and %s waits for its slot. Free it from the Resources block when you want to, or leave it.", run, minutes, next)
	input.MessageText = uimsg.Make("notif.resources.idle.holds", "run", run, "minutes", minutes, "next", next)
	return input
}

// idleActions is the way to the agent whose command it was: nothing when its terminal is not known, or gone.
func idleActions(ev resources.IdleEvent, locate func(blockId string) (string, string)) []molten.NotificationAction {
	if ev.BlockId == "" || locate == nil {
		return nil
	}
	tabId, workspaceId := locate(ev.BlockId)
	if tabId == "" {
		return nil
	}
	action := molten.NotificationAction{Id: "agent", Kind: "open", WorkspaceId: workspaceId, TabId: tabId, BlockId: ev.BlockId}
	if name := ev.Run.Agent; name != "" {
		action.Label, action.LabelText = "Go to "+name, uimsg.Make("notif.resources.idle.goTo", "name", name)
	} else {
		action.Label, action.LabelText = "Go to its terminal", uimsg.Make("notif.resources.idle.goToTerminal")
	}
	return []molten.NotificationAction{action}
}
