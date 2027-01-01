// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A terminal shows its conversation, or itself again: its draft goes with it (#3197), from the agent's prompt to the message field
// and back. The change of look never waits for that. The message field is loaded for it, since the look is part of every
// terminal's view.

import type { Look } from "./look-model";

export async function draftFollows(blockId: string, look: Look): Promise<void> {
    try {
        const { composerOf } = await import("./composer/composer-window");
        composerOf(blockId).follows(look);
    } catch (e) {
        console.error("conversation draft", e);
    }
}
