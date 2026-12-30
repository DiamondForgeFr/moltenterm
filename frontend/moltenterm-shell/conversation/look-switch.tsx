// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The switch of a terminal that runs an agent whose session MoltenTerm reads: Terminal or Conversation (FR-CONV-001,
// #3068). It is first among the header's buttons, in the same place in both looks, and shrinks to its icons when the
// header is narrow. It draws what the look store says, so a terminal without the switch costs nothing and the preview
// server shows it on invented states.

import { useAtomValue } from "jotai";
import { MessageSquare, SquareTerminal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { contentBoxWidth } from "../header/header-fold";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { NamedSegment, SegmentedControl } from "../suite/controls";
import { focusLook } from "./look-focus";
import { conversationToggleKeys } from "./look-keys";
import { Look, LookState } from "./look-model";
import { LookPours } from "./look-pour";
import { LookStore } from "./look-store";
import "./look.css";

// Under this width of the bar's content (a panel of 560 px, less the bar's 16 px of padding) the switch keeps its icons
// only: the words of both segments do not fit one row with the agent's name, its model and its state.
export const LookIconsOnlyPx = 544;

export function useLook(blockId: string): LookState {
    const store = LookStore.getInstance();
    useEffect(() => store.watch(blockId), [store, blockId]);
    return useAtomValue(store.stateAtom(blockId));
}

export function LookSwitchView({
    state,
    onChoose,
    iconsOnly,
}: {
    state: LookState;
    onChoose: (look: Look) => void;
    iconsOnly?: boolean;
}) {
    const t = useT();
    if (!state.shown) {
        return null;
    }
    const shortcut = conversationToggleKeys();
    const why = state.reason != null ? serverText(state.reason.messagetext, state.reason.message) : "";
    const segments: NamedSegment<Look>[] = [
        {
            value: "terminal",
            label: t("conversation.look.terminal"),
            title: t("conversation.look.terminalTip", { shortcut }),
            mark: <SquareTerminal size={12} aria-hidden />,
            testId: "look-terminal",
        },
        {
            value: "conversation",
            label: t("conversation.look.conversation"),
            title: state.conversationEnabled ? t("conversation.look.conversationTip", { shortcut }) : why,
            mark: <MessageSquare size={12} aria-hidden />,
            disabled: !state.conversationEnabled,
            testId: "look-conversation",
        },
    ];
    const common = {
        label: t("conversation.look.label"),
        selected: state.displayed,
        onSelect: onChoose,
        size: "sm" as const,
        keepFocus: true,
        segments,
    };
    return (
        <span
            className="mt-look-switch"
            data-tip={state.conversationEnabled ? undefined : why}
            data-testid="look-switch"
        >
            {iconsOnly ? <SegmentedControl {...common} compact="always" /> : <SegmentedControl {...common} />}
        </span>
    );
}

// Tells whether the header holding anchor is narrower than px, now and as it is resized. Nothing observes the header while
// the switch is not drawn, which is every terminal's case with the setting off. Returns what stops it.
export function watchHeaderWidth(
    anchor: Element,
    px: number,
    active: boolean,
    onNarrow: (narrow: boolean) => void,
    makeObserver: (onResize: () => void) => Pick<ResizeObserver, "observe" | "disconnect"> = (onResize) =>
        new ResizeObserver(onResize)
): () => void {
    const header = active ? anchor?.closest(".block-frame-default-header") : null;
    if (header == null) {
        return () => {};
    }
    const update = () => onNarrow(contentBoxWidth(header) < px);
    update();
    const observer = makeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
}

// Whether the header holding ref is narrower than px, measured before the first paint, so a narrow header never shows the
// words for a frame.
function useHeaderNarrowerThan(ref: React.RefObject<Element>, px: number, active: boolean): boolean {
    const [narrow, setNarrow] = useState(false);
    useLayoutEffect(() => watchHeaderWidth(ref.current, px, active, setNarrow), [px, active]);
    return narrow;
}

// A look chosen on the switch. The keyboard goes with a choice made by the pointer; one made with the switch's own keys
// (the arrows, Enter) leaves it on the switch, where the developer is.
export function chooseOnSwitch(
    blockId: string,
    look: Look,
    switchHasKeyboard: boolean,
    store: Pick<LookStore, "choose"> = LookStore.getInstance()
) {
    LookPours.getInstance().ask(blockId, look);
    void store.choose(blockId, look);
    if (!switchHasKeyboard) {
        focusLook(blockId, look);
    }
}

// The switch of one terminal's header.
export function LookSwitch({ blockId }: { blockId: string }) {
    const state = useLook(blockId);
    const anchor = useRef<HTMLSpanElement>(null);
    const iconsOnly = useHeaderNarrowerThan(anchor, LookIconsOnlyPx, state.shown);
    const onChoose = (look: Look) =>
        chooseOnSwitch(blockId, look, anchor.current?.contains(document.activeElement) === true);
    return (
        <span ref={anchor} className="contents">
            <LookSwitchView state={state} onChoose={onChoose} iconsOnly={iconsOnly} />
        </span>
    );
}
