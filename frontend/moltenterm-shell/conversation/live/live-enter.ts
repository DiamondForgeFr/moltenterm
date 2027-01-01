// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A key meant for the message field never answers the agent's screen that has just taken its place (FR-CONV-011, #3221): in a
// menu, Enter writes a setting, and a digit or a letter may pick a choice by itself. Until the developer took the screen in
// hand (an arrow, Tab, Escape or a click in it), neither does anything in the first EnterAfterMs, nor until the hands rested;
// Enter does nothing either right after words typed over a menu, which has no use for them: the next one passes. A key is only ever kept from the screen here, never pressed. Pure: the times are the events' own.

import { SettleMs } from "../composer/composer-fresh";

// Long enough to see that the field is gone.
export const EnterAfterMs = 1500;

const HandKeys = new Set([
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Tab",
    "Escape",
    "Home",
    "End",
    "PageUp",
    "PageDown",
]);

export type LiveKey = {
    key: string;
    timeStamp: number;
    repeat?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
};

export class EnterGuard {
    private openedAt: number;
    private inHand = false;
    private words = false;
    private refusedAt = Number.NEGATIVE_INFINITY;

    constructor(openedAt: number) {
        this.openedAt = openedAt;
    }

    // The developer clicked in the screen.
    take() {
        this.inHand = true;
    }

    // Whether the key may go to the screen. reached: the screen has the keyboard, and not the frame that waits for the hands to
    // rest. menu: the screen has a choice to validate.
    passes(e: LiveKey, reached: boolean, menu: boolean): boolean {
        if (this.inHand) {
            return true;
        }
        const settled = e.timeStamp >= this.openedAt + EnterAfterMs && e.timeStamp >= this.refusedAt + SettleMs;
        if (e.key !== "Enter") {
            if (reached && HandKeys.has(e.key)) {
                this.inHand = true;
            }
            const word = menu && Array.from(e.key).length === 1 && !e.ctrlKey && !e.metaKey;
            this.words ||= word;
            if (word && !settled) {
                this.refusedAt = e.timeStamp;
                return false;
            }
            return true;
        }
        if (reached && !e.repeat && settled && !this.words) {
            this.inHand = true;
            return true;
        }
        if (!e.repeat) {
            this.words = false;
            this.refusedAt = e.timeStamp;
        }
        return false;
    }
}
