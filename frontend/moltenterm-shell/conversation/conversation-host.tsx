// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation in front of a terminal (FR-CONV-001, #3068): the view of the session, following it. It is the only part
// that holds the lease on the session, and the layer mounts it only while the conversation is in front and the terminal's
// panel is on screen, so a terminal shown as itself, in another tab or off the carpet holds none and reads nothing. What
// it held and where the developer was in it stay in the window (conversation-kept.ts), and come back with it. Loaded when
// the conversation first shows (conversation-layer.tsx).

import { openLink } from "@/app/store/global";
import { useEffect, useMemo } from "react";
import { keep, keptOf } from "./conversation-kept";
import { ConversationState } from "./conversation-model";
import { ConversationView } from "./conversation-view";
import { LookReason, refusalOf } from "./look-model";
import { useConversation } from "./use-conversation";

function openAddress(url: string) {
    void openLink(url, true);
}

// The view with the memory of its terminal: it comes back at the place it was left, with the rows at the heights they had.
export function ConversationHostView({ blockId, state }: { blockId: string; state: ConversationState }) {
    const memory = useMemo(() => {
        const kept = keptOf(blockId);
        return kept == null ? undefined : { anchor: kept.anchor, sizes: kept.sizes };
    }, [blockId]);
    return (
        <ConversationView
            state={state}
            onLink={openAddress}
            memory={memory}
            onAnchor={(anchor) => keep(blockId, { anchor })}
            onSizes={(sizes) => keep(blockId, { sizes })}
        />
    );
}

export function ConversationHost({
    blockId,
    onRefuse,
}: {
    blockId: string;
    // The session turned out to be one the view cannot show: the terminal is in front again, with the reason.
    onRefuse: (reason: LookReason) => void;
}) {
    const state = useConversation(blockId);
    useEffect(() => {
        if (state.status === "reason") {
            onRefuse(refusalOf(state.message, state.messagetext));
        }
    }, [state.status, state.message, state.messagetext]);
    if (state.status === "reason") {
        return null;
    }
    return <ConversationHostView blockId={blockId} state={state} />;
}
