// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The key that switches the focused terminal between Terminal and Conversation (FR-CONV-001, #3068): ⌘⇧Y, Ctrl+Shift+Y
// elsewhere (shortcuts/registry.ts). It is the terminal's own key as long as the terminal has no switch: the handler says
// it did nothing, and the key goes on to the shell.

import { globalStore } from "@/app/store/jotaiStore";
import { getLayoutModelForStaticTab } from "@/layout/index";
import { isMacOS } from "@/util/platformutil";
import { formatShortcutById } from "../shortcuts/format";
import { findShortcut } from "../shortcuts/registry";
import { focusLook } from "./look-focus";
import { LookStore } from "./look-store";

export function conversationToggleShortcutId(mac = isMacOS()): string {
    return mac ? "conversation-toggle" : "conversation-toggle-other";
}

export function conversationToggleKeys(mac = isMacOS()): string {
    return formatShortcutById(conversationToggleShortcutId(mac), mac);
}

function focusedBlockId(): string {
    const layoutModel = getLayoutModelForStaticTab();
    return layoutModel == null ? null : (globalStore.get(layoutModel.focusedNode)?.data?.blockId ?? null);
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
