// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The turns before the ones wavesrv keeps (FR-CONV-002, #3069, AC-5): wavesrv holds the newest turns of a session, the
// window asks it for the ones before, a page at a time, as the developer reads back, and keeps them for the view. The
// window's memory is bounded however long the session is (R8): at most EarlierMaxTurns turns and EarlierMaxChars
// characters of them, and past that the earlier messages are the terminal's, which the view says. Nothing here draws.

import {
    ConversationEarlierCommand,
    ConversationEarlierPage,
    ConversationState,
    ConvTurn,
    EarlierHeld,
    NoEarlier,
} from "./conversation-model";
import { requestsOfTurns } from "./request-model";

// What the view keeps of the turns before wavesrv's: 120 turns is three of wavesrv's windows, and the characters bound the
// ones that are long. A turn's size is that of its JSON, which is what its text, calls and diffs weigh.
export const EarlierMaxTurns = 120;
export const EarlierMaxChars = 8_000_000;

export type EarlierDeps = {
    call: (command: string, data: unknown) => Promise<unknown>;
};

export type EarlierPager = {
    get: () => EarlierHeld;
    subscribe: (listener: (held: EarlierHeld) => void) => () => void;
    // Reads the page before the oldest turn held, unless one is being read or there is none.
    load: () => Promise<void>;
    // The window's turns moved: the ones that left the front of wavesrv's window join the earlier turns, so that what the
    // developer read stays where it is.
    follow: (before: ConversationState, after: ConversationState) => void;
    stop: () => void;
};

export function turnChars(turn: ConvTurn): number {
    return JSON.stringify(turn).length;
}

// The turns of a window that left it: those before the first one of the window that stayed. null when the window holds
// none of what it held (another session, a reset): nothing joins, and what was read before is dropped.
export function leftTheFront(before: ConversationState, after: ConversationState): ConvTurn[] {
    if (before.status !== "ready" || before.turns.length === 0) {
        return [];
    }
    const first = after.turns[0]?.key;
    if (first == null) {
        return null;
    }
    const at = before.turns.findIndex((turn) => turn.key === first);
    return at < 0 ? null : before.turns.slice(0, at);
}

type PagerOptions = {
    blockId: string;
    viewId: string;
    deps: EarlierDeps;
    initial?: EarlierHeld;
    // The live window's oldest turn, which the first page is read before.
    oldest: () => string;
};

export function makeEarlierPager(options: PagerOptions): EarlierPager {
    const { blockId, viewId, deps } = options;
    // A page that was being read when the view went away is not coming: the first question asks it again.
    let held: EarlierHeld = options.initial?.loading
        ? { ...options.initial, loading: false }
        : (options.initial ?? NoEarlier);
    let chars = held.turns.reduce((sum, turn) => sum + turnChars(turn), 0);
    let stopped = false;
    const listeners = new Set<(held: EarlierHeld) => void>();

    const set = (next: EarlierHeld) => {
        held = next;
        listeners.forEach((listener) => listener(held));
    };

    const oldestKey = () => held.turns[0]?.key ?? options.oldest();

    const load = async () => {
        const before = oldestKey();
        if (stopped || held.loading || held.terminal || !before) {
            return;
        }
        if (held.turns.length > 0 && !held.more) {
            return;
        }
        set({ ...held, loading: true });
        let page: ConversationEarlierPage;
        try {
            page = (await deps.call(ConversationEarlierCommand, {
                blockid: blockId,
                viewid: viewId,
                before,
            })) as ConversationEarlierPage;
        } catch {
            if (!stopped) {
                set({ ...held, loading: false });
            }
            return;
        }
        if (stopped) {
            return;
        }
        if (page?.blockid !== blockId || page.unreadable) {
            set({ ...held, loading: false, more: false, terminal: true });
            return;
        }
        // The page is read before what was oldest when it was asked, and a window that moved meanwhile put its own turns
        // in front of the held ones: only a page that still joins them is taken.
        if (oldestKey() !== before) {
            set({ ...held, loading: false });
            return;
        }
        const have = new Set(held.turns.map((turn) => turn.key));
        const fresh = (page.turns ?? []).filter((turn) => !have.has(turn.key));
        // Newest first: a page that does not fit is cut at its oldest end, and what is left of the session is the terminal's.
        let size = chars;
        let kept = 0;
        for (let i = fresh.length - 1; i >= 0; i--) {
            const next = size + turnChars(fresh[i]);
            if (held.turns.length + kept + 1 > EarlierMaxTurns || next > EarlierMaxChars) {
                break;
            }
            size = next;
            kept++;
        }
        chars = size;
        const total = held.turns.length + kept;
        const full = kept < fresh.length || total >= EarlierMaxTurns || size >= EarlierMaxChars;
        const rest = page.earlier === true;
        const turns = [...fresh.slice(fresh.length - kept), ...held.turns];
        set({
            turns,
            requests: requestsOfTurns([...(page.requests ?? []), ...(held.requests ?? [])], turns),
            more: rest && !full && kept > 0,
            loading: false,
            terminal: rest && (full || kept === 0),
        });
    };

    return {
        get: () => held,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        load,
        follow: (before, after) => {
            if (stopped) {
                return;
            }
            const left = leftTheFront(before, after);
            if (left == null) {
                chars = 0;
                if (held !== NoEarlier) {
                    set(NoEarlier);
                }
                return;
            }
            if (left.length === 0) {
                return;
            }
            let turns = [...held.turns, ...left];
            chars += left.reduce((sum, turn) => sum + turnChars(turn), 0);
            let dropped = false;
            while (turns.length > EarlierMaxTurns || (chars > EarlierMaxChars && turns.length > 1)) {
                chars -= turnChars(turns[0]);
                turns = turns.slice(1);
                dropped = true;
            }
            // What is before the turns that left is what was before the window, unless turns were already read before them;
            // turns dropped for the bound are read again on demand.
            const terminal = held.terminal && !dropped;
            set({
                turns,
                requests: requestsOfTurns([...(held.requests ?? []), ...(before.requests ?? [])], turns),
                more: dropped || (held.turns.length === 0 ? before.earlier : held.more),
                loading: held.loading,
                terminal,
            });
        },
        stop: () => {
            stopped = true;
            listeners.clear();
        },
    };
}
