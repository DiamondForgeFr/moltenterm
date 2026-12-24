// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal draws for its look (FR-CONV-001, #3068): the conversation over the terminal when it is in front, and the
// line that says why it is not when it was asked for. The terminal itself is the terminal's view's: this layer only sits
// over it, in the same stage, and never touches its size, its feed or its keys. It is part of every terminal's view, so
// it holds the little the entry needs and loads the conversation (the host, with the lease on the session) only when the
// conversation is in front and shows.

import { globalStore } from "@/app/store/jotaiStore";
import { cn } from "@/util/util";
import { useAtomValue } from "jotai";
import { ReactNode, RefObject, useEffect, useRef } from "react";
import { findCompanionBlock, toggleCompanion } from "../companion/companion-open";
import { requestSessionPicker } from "../companion/companion-pick-request";
import { onDemandComponent } from "../lazy/component-lazy";
import { isShowing } from "../tab-activity-model";
import { panelActivityAtom } from "../view360/offcarpet-model";
import { LookBanner } from "./look-banner";
import { focusFrontSide, handOverFocus, registerConversationFocus, takePendingFocus } from "./look-focus";
import { LookReason } from "./look-model";
import { LookStore } from "./look-store";
import { useLook } from "./look-switch";
import "./look.css";

const ConversationHost = onDemandComponent(async () => (await import("./conversation-host")).ConversationHost);

// The companion shows the folder's sessions to choose from; the terminal keeps the keyboard.
export async function chooseSession(terminalBlockId: string): Promise<void> {
    requestSessionPicker(terminalBlockId);
    if (findCompanionBlock(terminalBlockId) == null) {
        await toggleCompanion(terminalBlockId, true);
    }
}

// Closes the line that says why the terminal is in front. It sets nothing else. The keyboard is the one thing it can lose:
// a click leaves it where it was (look-banner.tsx), but closing with the keyboard removes the control that had it, and the
// terminal in front takes it back.
export function dismissLook(
    blockId: string,
    store: Pick<LookStore, "dismissBanner"> = LookStore.getInstance(),
    active: Pick<Element, "closest"> | null = document.activeElement,
    giveBack: (blockId: string) => void = focusFrontSide
) {
    const inTheLine = active?.closest(".mt-look-banner") != null;
    store.dismissBanner(blockId);
    if (inTheLine) {
        giveBack(blockId);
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
    onDismiss,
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
    onDismiss: () => void;
    // What is drawn in place of the host: the preview server draws the view on invented sessions.
    children?: ReactNode;
}) {
    const root = useRef<HTMLDivElement>(null);
    useEffect(
        () =>
            registerConversationFocus(blockId, {
                focus: () => {
                    const el = root.current;
                    if (el == null) {
                        return false;
                    }
                    (
                        el.querySelector<HTMLElement>("[data-conv-input]") ??
                        el.querySelector<HTMLElement>(".mt-conv-scroll") ??
                        el
                    ).focus({ preventScroll: true });
                    return true;
                },
                holdsFocus: () => root.current?.contains(document.activeElement) === true,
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
            {banner != null ? (
                <LookBanner reason={banner} onChoose={onChoose} onRetry={onRetry} onDismiss={onDismiss} />
            ) : null}
        </>
    );
}

export function ConversationLayer({ blockId }: { blockId: string }) {
    const state = useLook(blockId);
    const store = LookStore.getInstance();
    const activity = useAtomValue(panelActivityAtom(blockId));
    const first = useRef(true);
    useEffect(() => {
        // Heard as the look changes, before the page changes with it, while the focus is still where it was.
        let shown = store.state(blockId).displayed;
        return globalStore.sub(store.stateAtom(blockId), () => {
            const next = store.state(blockId).displayed;
            handOverFocus(blockId, shown, next);
            shown = next;
        });
    }, [store, blockId]);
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
            onDismiss={() => dismissLook(blockId, store)}
        />
    );
}

// What tells the store whether the terminal has the keyboard: a conversation that comes by itself waits while it does.
export type TermKeyboard = {
    onFocus: () => void;
    onBlur: (e: React.FocusEvent<HTMLElement>) => void;
};

export function useTermKeyboard(blockId: string, termRef: RefObject<HTMLElement>): TermKeyboard {
    const store = LookStore.getInstance();
    useEffect(() => {
        const el = termRef.current;
        store.setKeyboard(blockId, el != null && el.contains(document.activeElement));
        return () => store.setKeyboard(blockId, false);
    }, [store, blockId]);
    return {
        onFocus: () => store.setKeyboard(blockId, true),
        onBlur: (e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                store.setKeyboard(blockId, false);
            }
        },
    };
}

// The stage the terminal and the conversation share. The terminal's element is in it in both looks, never behind a
// condition and never display: none, which the resize observer would measure as zero and send to the shell: while the
// conversation is in front it is hidden with visibility (look.css) and inert, so no key or click reaches it.
export function TermStageView({
    covered,
    connectRef,
    className,
    testId,
    keyboard,
    terminal,
    children,
}: {
    covered: boolean;
    connectRef?: RefObject<HTMLDivElement>;
    className?: string;
    testId?: string;
    keyboard?: TermKeyboard;
    // The terminal element's own content: none in the app, which hands the element to xterm.
    terminal?: ReactNode;
    children?: ReactNode;
}) {
    return (
        <div className="term-stage">
            <div
                className={cn("term-connectelem", className)}
                ref={connectRef}
                data-testid={testId}
                data-covered={covered ? "" : undefined}
                inert={covered}
                onFocus={keyboard?.onFocus}
                onBlur={keyboard?.onBlur}
            >
                {terminal}
            </div>
            {children}
        </div>
    );
}

export function TermStage({
    blockId,
    covered,
    connectRef,
}: {
    blockId: string;
    covered: boolean;
    connectRef: RefObject<HTMLDivElement>;
}) {
    const keyboard = useTermKeyboard(blockId, connectRef);
    return (
        <TermStageView covered={covered} connectRef={connectRef} keyboard={keyboard}>
            <ConversationLayer blockId={blockId} />
        </TermStageView>
    );
}
