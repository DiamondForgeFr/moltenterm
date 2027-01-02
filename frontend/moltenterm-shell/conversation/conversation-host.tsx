// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation in front of a terminal (FR-CONV-001, #3068): the view of the session, following it. It is the only part
// that holds the lease on the session, and the layer mounts it only while the conversation is in front and the terminal's
// panel is on screen, so a terminal shown as itself, in another tab or off the carpet holds none and reads nothing. What
// it held and where the developer was in it stay in the window (conversation-kept.ts), and come back with it. Loaded when
// the conversation first shows (conversation-layer.tsx).

import { openLink } from "@/app/store/global";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo } from "react";
import { useSharedAgent } from "../agent-state-reads";
import { useBossVoice } from "../boss/boss-shown";
import type { ImageLoader } from "../companion/companion-tips";
import { ConversationComposer, useCardInSlot } from "./composer/composer";
import { composerOf } from "./composer/composer-window";
import { withoutWaiting } from "./composer/outbox";
import { fillDraft, useDraftField, useSentCount } from "./conversation-draft";
import { keep, keptOf } from "./conversation-kept";
import { ConversationLinksProvider } from "./conversation-links-provider";
import { ConversationState, EarlierHeld, NoEarlier } from "./conversation-model";
import { ConversationView } from "./conversation-view";
import { LookReason, refusalOf } from "./look-model";
import { LookPours } from "./look-pour";
import type { RequestReader } from "./request-model";
import { useConversation } from "./use-conversation";

function openAddress(url: string) {
    void openLink(url, true);
}

// The view with the memory of its terminal: it comes back at the place it was left, with the rows at the heights they had
// and what the developer folded still folded.
export function ConversationHostView({
    blockId,
    state,
    earlier = NoEarlier,
    onLoadEarlier,
    requestReader,
    loadImage,
}: {
    blockId: string;
    state: ConversationState;
    earlier?: EarlierHeld;
    onLoadEarlier?: () => void;
    requestReader?: RequestReader;
    // How an image of the session is read, wavesrv's by default (the preview gives its own).
    loadImage?: ImageLoader;
}) {
    const agent = useSharedAgent(blockId);
    const hasField = useDraftField(blockId);
    const sent = useSentCount(blockId);
    const asking = useCardInSlot(blockId);
    const brokk = useBossVoice();
    const memory = useMemo(() => {
        const kept = keptOf(blockId);
        return kept == null ? undefined : { anchor: kept.anchor, sizes: kept.sizes, folds: kept.folds };
    }, [blockId]);
    const onStart = useCallback((text: string) => void fillDraft(blockId, text), [blockId]);
    const onShowTerminal = useCallback(() => void LookPours.getInstance().choose(blockId, "terminal"), [blockId]);
    // Before the view draws the record of a message that was just sent: its pictures are there from its first frame.
    useMemo(() => composerOf(blockId).handOver(state), [blockId, state]);
    const out = useAtomValue(composerOf(blockId).outAtom);
    const shown = useMemo(() => withoutWaiting(state, out), [state, out]);
    return (
        <>
            <ConversationView
                state={shown}
                earlier={earlier}
                agent={agent}
                blockId={blockId}
                onLink={openAddress}
                onShowTerminal={onShowTerminal}
                onLoadEarlier={onLoadEarlier}
                requestReader={requestReader}
                brokk={brokk}
                loadImage={loadImage}
                onStart={hasField ? onStart : undefined}
                toEndSignal={sent}
                asking={asking}
                memory={memory}
                onAnchor={(anchor) => keep(blockId, { anchor })}
                onSizes={(sizes) => keep(blockId, { sizes })}
                onFolds={(folds) => keep(blockId, { folds })}
            />
            <ConversationComposer blockId={blockId} state={state} />
        </>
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
    const { state, earlier, loadEarlier, requestReader } = useConversation(blockId);
    useEffect(() => {
        if (state.status === "reason") {
            onRefuse(refusalOf(state.message, state.messagetext));
        }
    }, [state.status, state.message, state.messagetext]);
    if (state.status === "reason") {
        return null;
    }
    return (
        <ConversationLinksProvider blockId={blockId} openAddress={openAddress}>
            <ConversationHostView
                blockId={blockId}
                state={state}
                earlier={earlier}
                onLoadEarlier={loadEarlier}
                requestReader={requestReader}
            />
        </ConversationLinksProvider>
    );
}
