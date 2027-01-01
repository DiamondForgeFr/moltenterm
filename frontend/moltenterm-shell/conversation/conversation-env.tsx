// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the parts of the conversation share (FR-CONV-002, #3069): the folds, and what a click goes to (a link, the terminal,
// the review of a turn's changes). The view provides it; a part drawn alone (a test, the preview) falls back to folds of
// its own and to controls that are not drawn.

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import type { ShownTexts } from "./conversation-arrivals";
import { FoldStore, makeFoldStore } from "./conversation-folds";
import { ConvTurn } from "./conversation-model";

export type ConversationEnv = {
    folds: FoldStore;
    // What of the agent's text was shown already. Without it, nothing comes in with a motion.
    shown?: ShownTexts;
    // Opens an http or https address of the agent's text. Without it, no link is a click target.
    onLink?: (url: string) => void;
    // Puts the terminal in front: the control of what the view cannot show. Without it, no such control is drawn.
    onShowTerminal?: () => void;
    // Opens the changes of a turn for review.
    onReview?: (turn: ConvTurn) => void;
};

const Alone: ConversationEnv = { folds: makeFoldStore() };

export const ConversationEnvContext = createContext<ConversationEnv>(Alone);

export function useConversationEnv(): ConversationEnv {
    return useContext(ConversationEnvContext);
}

// The fold of one thing: open or not, and the way to change it. fallback is what it is until the developer chose.
export function useFold(key: string, fallback: boolean): [boolean, (open: boolean) => void] {
    const { folds } = useConversationEnv();
    const chosen = useSyncExternalStore(
        folds.subscribe,
        () => folds.get(key),
        () => folds.get(key)
    );
    const set = useCallback((open: boolean) => folds.set(key, open), [folds, key]);
    return useMemo(() => [chosen ?? fallback, set], [chosen, fallback, set]);
}
