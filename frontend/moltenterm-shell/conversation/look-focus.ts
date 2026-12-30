// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the keyboard goes when a terminal changes look (FR-CONV-001, #3068). The side in front takes the focus, the one
// behind cannot: the terminal under the conversation is inert, so no key typed in the conversation reaches its shell, and
// the conversation has no input to type in. The block's own focus routine (TermViewModel.giveFocus) asks here, so that
// every way of focusing the terminal block lands on the side that shows.
//
// Two things hand the keyboard to the side that comes in front. The developer chose a look: the keyboard follows the
// choice if the developer stays in the block until it shows. And the look changed while the side going behind held the
// keyboard: it would be lost to the page, so it goes to the side that shows.

import { getBlockComponentModel } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { getLayoutModelForStaticTab } from "@/layout/index";
import { Look } from "./look-model";
import { LookPours } from "./look-pour";
import { LookStore } from "./look-store";

export type ConversationSide = {
    // Puts the focus in the conversation; false when it has no place to take it yet.
    focus: () => boolean;
    // The page's focus is inside the conversation now.
    holdsFocus: () => boolean;
};

const sides = new Map<string, ConversationSide>();

// The conversation of a terminal says what takes the focus when it is in front.
export function registerConversationFocus(blockId: string, side: ConversationSide): () => void {
    sides.set(blockId, side);
    return () => {
        if (sides.get(blockId) === side) {
            sides.delete(blockId);
        }
    };
}

export function conversationInFront(blockId: string): boolean {
    return LookStore.getInstance().state(blockId).displayed === "conversation";
}

// The block the window's layout focuses, null when there is none. The layout of a tab that is not on screen is not
// consulted: its blocks are not the focused one.
export function focusedBlockId(): string {
    const layoutModel = getLayoutModelForStaticTab();
    return layoutModel == null ? null : (globalStore.get(layoutModel.focusedNode)?.data?.blockId ?? null);
}

// Without a layout (the preview server) nothing says the developer moved elsewhere.
function stillFocused(blockId: string): boolean {
    return getLayoutModelForStaticTab() == null || focusedBlockId() === blockId;
}

// Focuses the conversation of a terminal. True when it is in front, whether or not it could take the focus yet: the
// terminal never gets it then.
export function focusConversation(blockId: string): boolean {
    if (!conversationInFront(blockId)) {
        return false;
    }
    sides.get(blockId)?.focus();
    return true;
}

type Promised = { look: Look; stop: () => void };

const pending = new Map<string, Promised>();

function forgetPromise(blockId: string) {
    pending.get(blockId)?.stop();
    pending.delete(blockId);
}

// The side that shows once the look changes gets the focus, at the moment it shows (the look is a block's meta, which
// comes back from wavesrv). The promise holds while the developer stays in the block: one who moved to another block, or
// to another tab, meanwhile is not brought back.
function promiseFocus(blockId: string, look: Look) {
    forgetPromise(blockId);
    const layoutModel = getLayoutModelForStaticTab();
    const stop =
        layoutModel == null
            ? () => {}
            : globalStore.sub(layoutModel.focusedNode, () => {
                  if (focusedBlockId() !== blockId) {
                      forgetPromise(blockId);
                  }
              });
    pending.set(blockId, { look, stop });
}

// The developer chose a look. A look that is already in front is focused at once.
export function focusLook(blockId: string, look: Look) {
    if (LookStore.getInstance().state(blockId).displayed === look) {
        forgetPromise(blockId);
        focusFrontSide(blockId);
        return;
    }
    promiseFocus(blockId, look);
}

// What waits for the developer is in the terminal itself (a list the agent opened there, a question it asks), which the
// conversation hides: the terminal comes in front, with the keyboard. by: a press of the developer that goes to the terminal
// is a switch they made, and pours; MoltenTerm showing it by itself changes the look at once.
export function showTerminalOf(blockId: string, by: "developer" | "moltenterm") {
    if (!conversationInFront(blockId)) {
        return;
    }
    if (by === "developer") {
        void LookPours.getInstance().choose(blockId, "terminal");
    } else {
        LookPours.getInstance().forgetAsk(blockId);
        void LookStore.getInstance().choose(blockId, "terminal");
    }
    focusLook(blockId, "terminal");
}

// The look in front is about to change, and the side that goes behind holds the focus: the side that comes in front takes
// it once it shows. Called before the change reaches the page, while the focus is still where it is.
export function handOverFocus(blockId: string, from: Look, to: Look) {
    if (from === to) {
        return;
    }
    const holds = from === "conversation" ? sides.get(blockId)?.holdsFocus() === true : terminalHoldsKeyboard(blockId);
    if (holds) {
        promiseFocus(blockId, to);
    }
}

function terminalHoldsKeyboard(blockId: string): boolean {
    return globalStore.get(LookStore.getInstance().keyboardAtom(blockId));
}

// Whether the focus was promised to the look that now shows, and forgets the promise either way.
export function takePendingFocus(blockId: string, displayed: Look): boolean {
    const promised = pending.get(blockId);
    forgetPromise(blockId);
    return promised?.look === displayed && stillFocused(blockId);
}

export function focusFrontSide(blockId: string) {
    (getBlockComponentModel(blockId)?.viewModel as { giveFocus?: () => boolean })?.giveFocus?.();
}
