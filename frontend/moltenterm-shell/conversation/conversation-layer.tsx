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
import { draftFollows } from "./draft-follow";
import { liveHoldsFocus, liveShownAtom } from "./live/live-term";
import { LookBanner } from "./look-banner";
import { focusFrontSide, handOverFocus, registerConversationFocus, takePendingFocus } from "./look-focus";
import { Look, LookReason } from "./look-model";
import { leavingLook, LookPours, Pour } from "./look-pour";
import { PourCanvas, PourGround } from "./look-pour-view";
import "./look-pour.css";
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
    leaving = false,
    children,
}: {
    displayed: Look;
    // The panel is on screen: a conversation that is not looked at holds no lease and reads nothing.
    showing: boolean;
    blockId: string;
    banner: LookReason;
    onRefuse: (reason: LookReason) => void;
    onChoose: () => void;
    onRetry: () => void;
    onDismiss: () => void;
    // The terminal is in front and the lava still uncovers it (#3171): the conversation is drawn until it has poured, and
    // takes no key and no click.
    leaving?: boolean;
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
                    if (liveHoldsFocus(blockId)) {
                        return true;
                    }
                    (
                        el.querySelector<HTMLElement>("[data-conv-input]") ??
                        // The agent's screen in its place, which gives the keyboard to the terminal once it rested.
                        el.querySelector<HTMLElement>(".mt-live") ??
                        el.querySelector<HTMLElement>(".mt-conv-scroll") ??
                        el
                    ).focus({ preventScroll: true });
                    return true;
                },
                holdsFocus: () => root.current?.contains(document.activeElement) === true || liveHoldsFocus(blockId),
            }),
        [blockId]
    );
    return (
        <>
            {displayed === "conversation" || leaving ? (
                <div
                    ref={root}
                    className="mt-conv-layer"
                    tabIndex={-1}
                    inert={leaving}
                    data-pour-leaving={leaving ? "" : undefined}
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

// What follows a change of look: the keyboard goes to the side that comes in front, and the change pours when the developer
// made it on a panel that shows. Returns the pour that plays, null when none does.
export function useLookChanges(blockId: string, displayed: Look): { showing: boolean; pour: Pour } {
    const store = LookStore.getInstance();
    const pours = LookPours.getInstance();
    const pour = useAtomValue(pours.pourAtom(blockId));
    const showing = isShowing(useAtomValue(panelActivityAtom(blockId)));
    const first = useRef(true);
    useEffect(() => {
        // Heard as the look changes, before the page changes with it, while the focus is still where it was.
        let shown = store.state(blockId).displayed;
        if (shown === "conversation") {
            // The window opened on it: what was typed in the terminal before is not in the field yet.
            void draftFollows(blockId, shown);
        }
        const stop = globalStore.sub(store.stateAtom(blockId), () => {
            const next = store.state(blockId);
            if (next.displayed === shown) {
                // The conversation asked for cannot show: if it comes later, it comes by itself.
                if (next.banner != null) {
                    pours.forgetAsk(blockId);
                }
                return;
            }
            void draftFollows(blockId, next.displayed);
            handOverFocus(blockId, shown, next.displayed);
            pours.changed(blockId, next.displayed, isShowing(globalStore.get(panelActivityAtom(blockId))));
            shown = next.displayed;
        });
        return () => {
            stop();
            pours.forget(blockId);
        };
    }, [store, pours, blockId]);
    useEffect(() => {
        if (!showing) {
            pours.end(blockId);
        } else if (displayed === "conversation") {
            pours.prepare();
        }
    }, [pours, blockId, showing, displayed]);
    useEffect(() => {
        if (first.current) {
            first.current = false;
            return;
        }
        if (takePendingFocus(blockId, displayed)) {
            focusFrontSide(blockId);
        }
    }, [blockId, displayed]);
    return { showing, pour };
}

export function ConversationLayer({ blockId }: { blockId: string }) {
    const state = useLook(blockId);
    const store = LookStore.getInstance();
    const { showing, pour } = useLookChanges(blockId, state.displayed);
    return (
        <ConversationLayerView
            displayed={state.displayed}
            showing={showing}
            leaving={leavingLook(pour) === "conversation"}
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
//
// While a change of look pours (#3171), both show: the terminal that leaves is inert at once and hidden once the lava has poured.
export function TermStageView({
    covered,
    live = false,
    pour,
    ground,
    canvas,
    connectRef,
    className,
    testId,
    keyboard,
    terminal,
    children,
}: {
    covered: boolean;
    // The agent's screen shows in the conversation (live/live-view.tsx): the covered terminal stands in the place made for it,
    // and takes keys and clicks there. Never while a pour plays, which cuts the same element.
    live?: boolean;
    pour?: Pour;
    // What the terminal stands on while both views show, and the canvas of the pour: drawn only then.
    ground?: ReactNode;
    canvas?: ReactNode;
    connectRef?: RefObject<HTMLDivElement>;
    className?: string;
    testId?: string;
    keyboard?: TermKeyboard;
    // The terminal element's own content: none in the app, which hands the element to xterm.
    terminal?: ReactNode;
    children?: ReactNode;
}) {
    const leaves = leavingLook(pour);
    const terminalLeaves = leaves === "terminal";
    const shows = covered && live && pour == null;
    return (
        <div className="term-stage" data-live={shows ? "" : undefined}>
            {leaves != null ? ground : null}
            <div
                className={cn("term-connectelem", className)}
                ref={connectRef}
                data-testid={testId}
                data-covered={covered && !terminalLeaves && !shows ? "" : undefined}
                data-pour-leaving={terminalLeaves ? "" : undefined}
                inert={covered && !shows}
                onFocus={keyboard?.onFocus}
                onBlur={keyboard?.onBlur}
            >
                {terminal}
            </div>
            {children}
            {pour != null ? canvas : null}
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
    const pour = useAtomValue(LookPours.getInstance().pourAtom(blockId));
    const live = useAtomValue(liveShownAtom(blockId));
    return (
        <TermStageView
            covered={covered}
            live={live}
            pour={pour}
            ground={<PourGround blockId={blockId} leaving={leavingLook(pour) === "terminal"} />}
            canvas={<PourCanvas blockId={blockId} pour={pour} />}
            connectRef={connectRef}
            keyboard={keyboard}
        >
            <ConversationLayer blockId={blockId} />
        </TermStageView>
    );
}
