// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal's conversation keeps in the window's memory while its view is not drawn (FR-CONV-001, #3068): the
// conversation it held, the place the developer was at in it and, once the message field comes (#3067, step 4), the
// text they were writing. A view that is not in front lets its lease go and its list unmount; coming back, it shows what
// it kept at the place it was, and asks wavesrv for what changed since.

import { ConversationState, EarlierHeld, NoEarlier } from "./conversation-model";

// Where the developer was in the list: at its end (what arrives scrolls into view), or on a row, a number of pixels
// from the row's top.
export type ScrollAnchor = { following: boolean; key?: string; offset?: number };

export const FollowingEnd: ScrollAnchor = { following: true };

// What the developer unfolded or folded, by the key of what folds: a step's detail, a turn's list of steps. Only what they
// changed is kept, the rest is the default, and the most recent changes are the ones kept.
export type Folds = Record<string, boolean>;

export const MaxFolds = 400;

export function withFold(folds: Folds, key: string, open: boolean): Folds {
    const next = { ...folds };
    delete next[key];
    next[key] = open;
    const keys = Object.keys(next);
    for (const old of keys.slice(0, Math.max(0, keys.length - MaxFolds))) {
        delete next[old];
    }
    return next;
}

export type KeptConversation = {
    state: ConversationState;
    anchor: ScrollAnchor;
    // The height of each row the list drew, so that the list comes back at the same place, not where estimates put it.
    sizes: Record<string, number>;
    // The message being written: the field of #3067's step 4 reads and writes it here, so a switch loses nothing.
    draft: string;
    folds: Folds;
    // The turns read before the ones wavesrv keeps (conversation-earlier.ts), so that the developer who read back finds
    // them again.
    earlier: EarlierHeld;
};

const kept = new Map<string, KeptConversation>();

export function keptOf(blockId: string): KeptConversation {
    return kept.get(blockId) ?? null;
}

const draftWatchers = new Map<string, Set<(draft: string) => void>>();

// The message field reads the draft here and nowhere else (#3070): whoever writes it, the field, a starting point or a
// hand-off, the watchers of that terminal's draft hear it.
export function watchDraft(blockId: string, watcher: (draft: string) => void): () => void {
    const watchers = draftWatchers.get(blockId) ?? new Set();
    watchers.add(watcher);
    draftWatchers.set(blockId, watchers);
    return () => {
        watchers.delete(watcher);
        if (watchers.size === 0 && draftWatchers.get(blockId) === watchers) {
            draftWatchers.delete(blockId);
        }
    };
}

export function keep(blockId: string, patch: Partial<KeptConversation>) {
    if (!blockId) {
        return;
    }
    const held = kept.get(blockId) ?? {
        state: null,
        anchor: FollowingEnd,
        sizes: {},
        draft: "",
        folds: {},
        earlier: NoEarlier,
    };
    kept.set(blockId, { ...held, ...patch });
    if (patch.draft != null && patch.draft !== held.draft) {
        draftWatchers.get(blockId)?.forEach((watcher) => watcher(patch.draft));
    }
}

export function draftOf(blockId: string): string {
    return kept.get(blockId)?.draft ?? "";
}

const forgetters = new Set<(blockId: string) => void>();

// What else the window holds for a terminal's conversation (the message field's model, #3070) goes with the memory.
export function onForgetKept(handler: (blockId: string) => void) {
    forgetters.add(handler);
}

export function forgetKept(blockId: string) {
    kept.delete(blockId);
    forgetters.forEach((handler) => handler(blockId));
}

// A conversation worth keeping is one that was read: a reason or a first load says nothing the next look would not.
export function keepState(blockId: string, state: ConversationState) {
    if (state?.status === "ready") {
        keep(blockId, { state });
    }
}

export type Placed = { key: string; start: number; end: number };

// The index of the first row that ends below y, in rows that follow one another (the last when y is past them all, -1 when
// there are none). The virtualizer draws only the rows around the scroll position it last rendered, so a scroll that jumps
// far must look in all the rows it measured, not in the ones drawn.
export function firstEndingAfter(rows: { end: number }[], y: number): number {
    if (rows.length === 0) {
        return -1;
    }
    let low = 0;
    let high = rows.length - 1;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (rows[mid].end > y) {
            high = mid;
        } else {
            low = mid + 1;
        }
    }
    return low;
}

// The row at the top of the list, and how far the list is scrolled past its top, or the end when the developer is there.
// rows are the ones the list holds, in order, with where each stands in it.
export function anchorAt(rows: Placed[], scrollTop: number, atEnd: boolean): ScrollAnchor {
    if (atEnd || rows.length === 0) {
        return FollowingEnd;
    }
    const top = rows.find((row) => row.end > scrollTop) ?? rows[rows.length - 1];
    return { following: false, key: top.key, offset: Math.max(0, Math.round(scrollTop - top.start)) };
}

// The scroll position of an anchor, or null when the list starts at its end: the developer was there, or their row is
// gone (the conversation moved on).
export function scrollTopOf(anchor: ScrollAnchor, rows: Placed[]): number {
    if (anchor == null || anchor.following || anchor.key == null) {
        return null;
    }
    const row = rows.find((r) => r.key === anchor.key);
    return row == null ? null : row.start + (anchor.offset ?? 0);
}

export function sizesOf(rows: Placed[]): Record<string, number> {
    const sizes: Record<string, number> = {};
    for (const row of rows) {
        sizes[row.key] = row.end - row.start;
    }
    return sizes;
}

// Where each row stands in a list that has not been drawn yet: the heights it was drawn at, else the estimate.
export function placeRows(keys: string[], sizes: Record<string, number>, estimate: number): Placed[] {
    let start = 0;
    return keys.map((key) => {
        const end = start + (sizes[key] ?? estimate);
        const placed = { key, start, end };
        start = end;
        return placed;
    });
}

// What the list hands back to be kept: where the developer was, the heights of the rows, and what they folded.
export type ScrollMemory = { anchor: ScrollAnchor; sizes: Record<string, number>; folds?: Folds };
