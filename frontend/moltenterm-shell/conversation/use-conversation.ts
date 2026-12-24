// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of a terminal's agent as a view reads it (FR-CONV-002, #3069): the follower of
// conversation-follow.ts wired to wavesrv's route and event and to the activity of the terminal's panel, which pauses the
// lease's renewal while the panel does not show (a view nobody looks at lets its lease lapse and wavesrv stops reading for
// it). What the view held is kept in the window while no view follows (conversation-kept.ts), so that coming back asks
// for what changed since (#3068).

import { globalStore } from "@/app/store/jotaiStore";
import { makeORef } from "@/app/store/wos";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useState } from "react";
import { CompanionRoute } from "../companion/companion-model";
import { TabActivity, whileShown } from "../tab-activity";
import { isShowing } from "../tab-activity-model";
import { everyInPanel, panelActivityAtom } from "../view360/offcarpet-model";
import { ConversationDeps, followConversation } from "./conversation-follow";
import { keepState, keptOf } from "./conversation-kept";
import { ConversationEvent, ConversationState, emptyConversation } from "./conversation-model";

const RpcTimeoutMs = 5000;

type ConversationActivity = Pick<TabActivity, "every" | "state" | "stateAtom" | "start">;

// The activity of one terminal's panel: its tab's, and off the carpet it counts as hidden.
export function panelConversationActivity(blockId: string): ConversationActivity {
    const stateAtom = panelActivityAtom(blockId);
    return {
        stateAtom,
        state: () => globalStore.get(stateAtom),
        start: () => TabActivity.getInstance().start(),
        every: (policy, run, label) => everyInPanel(blockId, policy, run, label),
    };
}

export function windowConversationDeps(activity: ConversationActivity = TabActivity.getInstance()): ConversationDeps {
    return {
        call: (command, data) =>
            TabRpcClient.wshRpcCall(command, data, { route: CompanionRoute, timeout: RpcTimeoutMs }),
        subscribe: (blockId, handler) =>
            waveEventSubscribeSingle({
                eventType: ConversationEvent as WaveEventName,
                scope: makeORef("block", blockId),
                handler,
            }),
        every: (ms, run) => activity.every(whileShown(ms), () => run(), "conversation-lease"),
        shown: () => isShowing(activity.state()),
        onShown: (handler) => {
            activity.start();
            let was = isShowing(activity.state());
            return globalStore.sub(activity.stateAtom, () => {
                const now = isShowing(activity.state());
                if (now && !was) {
                    handler();
                }
                was = now;
            });
        },
    };
}

export function useConversation(blockId: string): ConversationState {
    const [state, setState] = useState<ConversationState>(() => keptOf(blockId)?.state ?? emptyConversation());
    useEffect(() => {
        const kept = keptOf(blockId)?.state ?? null;
        setState(kept ?? emptyConversation());
        if (!blockId) {
            return;
        }
        return followConversation({
            blockId,
            viewId: crypto.randomUUID(),
            deps: windowConversationDeps(panelConversationActivity(blockId)),
            initial: kept,
            onState: (next) => {
                keepState(blockId, next);
                setState(next);
            },
        });
    }, [blockId]);
    return state;
}
