// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The 3 px rail on the left of a row of an Integration block (FR-SHELL-116): the heat of what the row says, the same on a
// pull request's card, a leftover, an upcoming branch, the batch merge's row and the merge queue's. A row of a block is
// flat (#2753): this rail tells its state, never an outline and a tint of its own. The tones are CardTone's
// (reviews-card-model.ts); this module imports nothing of the cards, so the batch and queue rows can use it.

import type { CardTone } from "./reviews-card-model";

// What runs glows at 60 %, so the edge stays calmer than a blocked or a ready one.
export const RailColours: Record<CardTone, string> = {
    ready: "var(--mt-state-ready)",
    you: "var(--mt-state-waiting)",
    agent: "color-mix(in srgb, var(--mt-state-running) 60%, transparent)",
    broken: "var(--mt-state-blocked)",
    running: "color-mix(in srgb, var(--mt-state-running) 60%, transparent)",
    draft: "var(--mt-line-2)",
    wait: "var(--mt-line-2)",
};

export function RowRail({ tone }: { tone: CardTone }) {
    return (
        <span
            className="absolute inset-y-0 left-0 w-[3px]"
            style={{ background: RailColours[tone] }}
            aria-hidden
            data-testid="reviews-row-rail"
        />
    );
}
