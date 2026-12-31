// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer unfolded or folded in the conversation (FR-CONV-002, #3069, AC-2): a step's detail, a turn's list of
// steps, the steps to come. A small store apart from React, so that only the row that folds draws again, and so that the
// choices go to the window's memory (conversation-kept.ts) and come back with the view.

import { Folds, withFold } from "./conversation-kept";

export type FoldStore = {
    // true or false once the developer chose, undefined while it is the row's own default.
    get: (key: string) => boolean | undefined;
    set: (key: string, open: boolean) => void;
    all: () => Folds;
    subscribe: (listener: () => void) => () => void;
};

// The three states of a block's list of steps are two folds (#3184): this one, open until the developer folds the list in one
// line, and allFoldOf, which shows every step instead of the last ones. Folding the list leaves the other alone, so the list
// opens again in the state it had.
export function listFoldOf(workKey: string): string {
    return `${workKey}:list`;
}

export function allFoldOf(workKey: string): string {
    return `${workKey}:all`;
}

export function stepFoldOf(workKey: string, stepKey: string): string {
    return `${workKey}/${stepKey}`;
}

export function makeFoldStore(initial: Folds = {}, onChange?: (folds: Folds) => void): FoldStore {
    let folds = initial;
    const listeners = new Set<() => void>();
    return {
        get: (key) => folds[key],
        set: (key, open) => {
            if (folds[key] === open) {
                return;
            }
            folds = withFold(folds, key, open);
            onChange?.(folds);
            listeners.forEach((listener) => listener());
        },
        all: () => folds,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}
