// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The key that switches the focused terminal between Terminal and Conversation (FR-CONV-001, #3068): ⌘⇧Y, Ctrl+Shift+Y
// elsewhere (shortcuts/registry.ts). It is the terminal's own key as long as the terminal has no switch: the handler says
// it did nothing, and the key goes on to the shell.

import { getBlockComponentModel } from "@/app/store/global";
import { isMacOS } from "@/util/platformutil";
import { formatShortcutById } from "../shortcuts/format";
import { findShortcut } from "../shortcuts/registry";
import { conversationInFront, focusedBlockId, focusLook } from "./look-focus";
import { LookPours } from "./look-pour";
import { LookStore } from "./look-store";

export function conversationToggleShortcutId(mac = isMacOS()): string {
    return mac ? "conversation-toggle" : "conversation-toggle-other";
}

export function conversationToggleKeys(mac = isMacOS()): string {
    return formatShortcutById(conversationToggleShortcutId(mac), mac);
}

// Hands a key to the view of the focused block, which says whether it took it. A terminal under its conversation takes no
// key: they are the conversation's, whose list moves by Page, Home and End like any scrolled page, and the terminal's own
// keys (scrolling its history, switching its mode) would act on what the developer cannot see.
export function dispatchKeyToBlock(blockId: string, waveEvent: WaveKeyboardEvent): boolean {
    if (conversationInFront(blockId)) {
        return false;
    }
    const viewModel = getBlockComponentModel(blockId)?.viewModel;
    return viewModel?.keyDownHandler != null && !!viewModel.keyDownHandler(waveEvent);
}

export function toggleFocusedLook(blockId: string = focusedBlockId()): boolean {
    if (!blockId) {
        return false;
    }
    const store = LookStore.getInstance();
    const next = store.nextLook(blockId);
    if (next == null) {
        return false;
    }
    LookPours.getInstance().ask(blockId, next);
    void store.choose(blockId, next);
    focusLook(blockId, next);
    return true;
}

export function registerConversationKeys(keyMap: Map<string, (e: WaveKeyboardEvent) => boolean>) {
    const shortcut = findShortcut(conversationToggleShortcutId());
    if (shortcut == null) {
        return;
    }
    keyMap.set(shortcut.keys, () => toggleFocusedLook());
}
