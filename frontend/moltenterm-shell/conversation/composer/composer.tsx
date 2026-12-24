// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field of a terminal, as the conversation's host places it under the view (FR-CONV-003, #3070): the terminal's
// own model, kept by the window, over the conversation the host follows. Nothing is drawn until the conversation is read.

import type { ConversationState } from "../conversation-model";
import { ComposerView } from "./composer-view";
import { composerOf } from "./composer-window";

export function ConversationComposer({ blockId, state }: { blockId: string; state: ConversationState }) {
    if (state.status !== "ready") {
        return null;
    }
    return <ComposerView model={composerOf(blockId)} state={state} />;
}
