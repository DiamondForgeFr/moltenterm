// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal draws for its look (FR-CONV-001, #3068): the conversation over the terminal when it is in front, and the
// line that says why it is not when it was asked for. The terminal itself is the terminal's view's: this layer only sits
// over it, in the same stage, and never touches its size, its feed or its keys. It is part of every terminal's view, so
// it holds the little the entry needs and loads the conversation (the host, with the lease on the session) only when the
// conversation is in front and shows.

import { useAtomValue } from "jotai";
import { ReactNode, useEffect, useRef } from "react";
import { findCompanionBlock, toggleCompanion } from "../companion/companion-open";
import { requestSessionPicker } from "../companion/companion-pick-request";
import { onDemandComponent } from "../lazy/component-lazy";
import { isShowing } from "../tab-activity-model";
import { panelActivityAtom } from "../view360/offcarpet-model";
import { LookBanner } from "./look-banner";
import { focusFrontSide, registerConversationFocus, takePendingFocus } from "./look-focus";
import { LookReason } from "./look-model";
import { LookStore } from "./look-store";
import { useLook } from "./look-switch";
import "./look.css";

const ConversationHost = onDemandComponent(async () => (await import("./conversation-host")).ConversationHost);

// The companion shows the folder's sessions to choose from; the terminal keeps the keyboard.
export async function chooseSession(terminalBlockId: string): Promise<void> {
    requestSessionPicker(terminalBlockId);
    if (findCompanionBlock(terminalBlockId) == null) {
        await toggleCompanion(terminalBlockId);
    }
}

export function ConversationLayerView({
    displayed,
    showing,
    blockId,
    banner,
    onRefuse,
    onChoose,
    onRetry,
    children,
}: {
    displayed: "terminal" | "conversation";
    // The panel is on screen: a conversation that is not looked at holds no lease and reads nothing.
    showing: boolean;
    blockId: string;
    banner: LookReason;
    onRefuse: (reason: LookReason) => void;
    onChoose: () => void;
    onRetry: () => void;
    // What is drawn in place of the host: the preview server draws the view on invented sessions.
    children?: ReactNode;
}) {
    const root = useRef<HTMLDivElement>(null);
    useEffect(
        () =>
            registerConversationFocus(blockId, () => {
                const el = root.current;
                if (el == null) {
                    return false;
                }
                (el.querySelector<HTMLElement>(".mt-conv-scroll") ?? el).focus({ preventScroll: true });
                return true;
            }),
        [blockId]
    );
    return (
        <>
            {displayed === "conversation" ? (
                <div
                    ref={root}
                    className="mt-conv-layer"
                    tabIndex={-1}
                    data-conv-focus=""
                    data-testid="conversation-layer"
                >
                    {showing ? (children ?? <ConversationHost blockId={blockId} onRefuse={onRefuse} />) : null}
                </div>
            ) : null}
            {banner != null ? <LookBanner reason={banner} onChoose={onChoose} onRetry={onRetry} /> : null}
        </>
    );
}

export function ConversationLayer({ blockId }: { blockId: string }) {
    const state = useLook(blockId);
    const store = LookStore.getInstance();
    const activity = useAtomValue(panelActivityAtom(blockId));
    const first = useRef(true);
    useEffect(() => {
        if (first.current) {
            first.current = false;
            return;
        }
        if (takePendingFocus(blockId, state.displayed)) {
            focusFrontSide(blockId);
        }
    }, [blockId, state.displayed]);
    return (
        <ConversationLayerView
            displayed={state.displayed}
            showing={isShowing(activity)}
            blockId={blockId}
            banner={state.banner}
            onRefuse={(reason) => store.refuse(blockId, reason)}
            onChoose={() => void chooseSession(blockId)}
            onRetry={() => store.retry(blockId)}
        />
    );
}
