// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the conversation of a terminal's agent shows while it is a preview (FR-CONV-002, #3069): a dialog over the
// window, opened from the command panel, in a root of its own and gone once closed. The terminal underneath is neither
// unmounted, resized nor typed into. The switch that puts the conversation in the terminal's place (#3067, step 2)
// replaces this host; the view it hosts stays. Loaded only when the dialog opens (open-conversation.ts).

import { openLink } from "@/app/store/global";
import { createRoot } from "react-dom/client";
import { ConversationDialogView } from "./conversation-dialog";
import { useConversation } from "./use-conversation";

function openAddress(url: string) {
    void openLink(url, true);
}

export function ConversationDialog({ blockId, onClose }: { blockId: string; onClose: () => void }) {
    const state = useConversation(blockId);
    return <ConversationDialogView state={state} onClose={onClose} onLink={openAddress} />;
}

let shown: () => void = null;

// showConversation opens the dialog for a terminal. One at a time: the dialog's scrim keeps the command panel from
// opening another, so a second call only happens from a route that bypasses it, and does nothing.
export function showConversation(blockId: string): void {
    if (shown != null) {
        return;
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const close = () => {
        shown = null;
        root.unmount();
        container.remove();
    };
    shown = close;
    root.render(<ConversationDialog blockId={blockId} onClose={close} />);
}
