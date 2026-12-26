// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of a terminal's agent as a view reads it (FR-CONV-002, #3069): the follower of
// conversation-follow.ts wired to wavesrv's route and event and to the tab's activity, which pauses the lease's renewal
// while the view does not show (a view nobody looks at lets its lease lapse and wavesrv stops reading for it).

import { globalStore } from "@/app/store/jotaiStore";
import { makeORef } from "@/app/store/wos";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useState } from "react";
import { CompanionRoute } from "../companion/companion-model";
import { TabActivity, whileShown } from "../tab-activity";
import { isShowing } from "../tab-activity-model";
import { ConversationDeps, followConversation } from "./conversation-follow";
import { ConversationEvent, ConversationState, emptyConversation } from "./conversation-model";

const RpcTimeoutMs = 5000;

type ConversationActivity = Pick<TabActivity, "every" | "state" | "stateAtom" | "start">;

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
    const [state, setState] = useState<ConversationState>(emptyConversation);
    useEffect(() => {
        setState(emptyConversation());
        if (!blockId) {
            return;
        }
        return followConversation({
            blockId,
            viewId: crypto.randomUUID(),
            deps: windowConversationDeps(),
            onState: setState,
        });
    }, [blockId]);
    return state;
}
