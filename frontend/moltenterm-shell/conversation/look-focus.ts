// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the keyboard goes when a terminal changes look (FR-CONV-001, #3068). The side in front takes the focus, the one
// behind cannot: the terminal under the conversation is inert, so no key typed in the conversation reaches its shell, and
// the conversation has no input to type in. The block's own focus routine (TermViewModel.giveFocus) asks here, so that
// every way of focusing the terminal block lands on the side that shows.

import { getBlockComponentModel } from "@/app/store/global";
import { Look } from "./look-model";
import { LookStore } from "./look-store";

const targets = new Map<string, () => boolean>();

// The conversation of a terminal says what takes the focus when it is in front.
export function registerConversationFocus(blockId: string, focus: () => boolean): () => void {
    targets.set(blockId, focus);
    return () => {
        if (targets.get(blockId) === focus) {
            targets.delete(blockId);
        }
    };
}

export function conversationInFront(blockId: string): boolean {
    return LookStore.getInstance().state(blockId).displayed === "conversation";
}

// Focuses the conversation of a terminal. True when it is in front, whether or not it could take the focus yet: the
// terminal never gets it then.
export function focusConversation(blockId: string): boolean {
    if (!conversationInFront(blockId)) {
        return false;
    }
    targets.get(blockId)?.();
    return true;
}

const pending = new Map<string, Look>();

// The developer chose a look: the side that shows once it does gets the focus, at the moment it shows (the look is a
// block's meta, which comes back from wavesrv). A look that is already in front is focused at once.
export function focusLook(blockId: string, look: Look) {
    if (LookStore.getInstance().state(blockId).displayed === look) {
        pending.delete(blockId);
        focusFrontSide(blockId);
        return;
    }
    pending.set(blockId, look);
}

// Whether the focus was promised to the look that now shows, and forgets the promise either way.
export function takePendingFocus(blockId: string, displayed: Look): boolean {
    const look = pending.get(blockId);
    pending.delete(blockId);
    return look === displayed;
}

export function focusFrontSide(blockId: string) {
    (getBlockComponentModel(blockId)?.viewModel as { giveFocus?: () => boolean })?.giveFocus?.();
}
