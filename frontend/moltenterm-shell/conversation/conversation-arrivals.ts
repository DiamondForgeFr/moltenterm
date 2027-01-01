// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What of the agent's text the view has shown already (#3227), so that the rows of a table come in once: when they are
// written, never when the next record comes, the turn ends, the list draws the turn again or the conversation is opened
// again. A text only grows, so what was shown of it is a length, and a row is new when it starts past it.

import type { ConvTurn } from "./conversation-model";

export type ShownTexts = {
    // How much of this text was shown: all of it until the first draw is noted, since that draw shows what was there before.
    lengthOf: (key: string) => number;
    // Called once what these turns hold is on screen.
    note: (turns: ConvTurn[]) => void;
};

export function makeShownTexts(): ShownTexts {
    let lengths: Map<string, number> = null;
    return {
        lengthOf: (key) => (lengths == null ? Infinity : (lengths.get(key) ?? 0)),
        note: (turns) => {
            lengths ??= new Map();
            for (const turn of turns) {
                for (const item of turn.items ?? []) {
                    if (item.kind === "text") {
                        lengths.set(item.key, Math.max(lengths.get(item.key) ?? 0, item.text?.length ?? 0));
                    }
                }
            }
        },
    };
}

const RowStepMs = 160;
// A long table is all there after this, whatever its length.
const LastRowMs = 1600;

// How long a row waits before it comes in, after the new rows above it; null for a row that was shown already, and for the
// heading, which is there at once. starts: where the rows of the table start in the text.
export function rowDelay(starts: number[], start: number, shown: number): number {
    if (start < shown || !starts.includes(start)) {
        return null;
    }
    const before = starts.filter((one) => one >= shown && one < start).length;
    return Math.min(before * RowStepMs, LastRowMs);
}
