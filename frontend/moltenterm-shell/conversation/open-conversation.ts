// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one entry of the conversation view that the entry chunk holds (FR-CONV-002, #3069, NFR-PERF-003): the view, its
// Markdown and its host load with the first open, never with the JavaScript every tab view evaluates
// (build/entry-guard.ts names them).

import { fireAndForget } from "@/util/util";

export function openConversation(blockId: string): void {
    fireAndForget(async () => {
        const host = await import("./conversation-host");
        host.showConversation(blockId);
    });
}
