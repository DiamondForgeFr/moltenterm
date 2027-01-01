// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The keyboard changes hands between the message field and the agent's live screen only once it rested (FR-CONV-011, #3221):
// what the developer was typing for the one never goes to the other. Meanwhile the focus is on an element that takes no key.

import { Keyboard, SettleMs, type KeyClock } from "../composer/composer-fresh";

export type RestClock = { now: () => number; after: (ms: number, run: () => void) => () => void };

const WindowClock: RestClock = {
    now: () => performance.now(),
    after: (ms, run) => {
        const handle = setTimeout(run, ms);
        return () => clearTimeout(handle);
    },
};

export function whenRested(run: () => void, clock: RestClock = WindowClock, keyboard: KeyClock = Keyboard): () => void {
    let cancel: () => void = null;
    const look = () => {
        const left = SettleMs - keyboard.quietFor(clock.now());
        if (left <= 0) {
            run();
            return;
        }
        cancel = clock.after(left, look);
    };
    look();
    return () => cancel?.();
}
