// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The message field of a terminal, as the conversation's host places it under the view (FR-CONV-003, #3070): the terminal's
// own model, kept by the window, over the conversation the host follows. Nothing is drawn until the conversation is read.

import { useAtomValue } from "jotai";
import { useTick } from "../../companion/companion-tick";
import type { ConversationState } from "../conversation-model";
import { cardInSlot } from "./composer-ask";
import { ComposerView } from "./composer-view";
import { composerOf } from "./composer-window";

export function ConversationComposer({ blockId, state }: { blockId: string; state: ConversationState }) {
    if (state.status !== "ready") {
        return null;
    }
    return <ComposerView model={composerOf(blockId)} state={state} />;
}

// A card of the agent's question or request, or the agent's own screen, stands in the field's place: the view above it leaves
// what the agent waits for to it (conversation-live.tsx).
export function useCardInSlot(blockId: string): boolean {
    const model = composerOf(blockId);
    const facts = useAtomValue(model.deps.facts);
    const slot = useAtomValue(model.slotAtom);
    const request = useAtomValue(model.deps.request);
    const now = useTick(request?.state === "held");
    return facts.agent !== "" && (slot === "live" || cardInSlot(slot, request, now));
}
