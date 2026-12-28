// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The few rules of the window a click on a row opens (FR-REV-040), kept as functions so that a test states them.

import type { CardState } from "./reviews-card-model";

export type RowOpening = "validate" | "explanation";

// A pull request that is ready to merge opens the Validate window, on its Explanation (AC-4); every other opens the window
// with its explanation (AC-1). "Ready to merge" is the card's own word: its main action is Validate, and Validate with
// nothing to ask first. One the card refuses, or asks a question about ("Merge anyway / Wait" during a group merge into the
// same base), opens the window instead: its main button is the row's button, so the question is asked there and the Validate
// sheet, which relies on it, is never reached without it (#943: it asks, it never blocks).
export function rowOpening(card: CardState | undefined): RowOpening {
    const primary = card?.primary;
    return primary?.id === "validate" && primary.disabled == null && primary.confirm == null
        ? "validate"
        : "explanation";
}

export type EscapeStep = "mark-ready" | "rerun" | "confirm" | "close";

// What Escape leaves first in the window: a question it asked (the mark-ready or the re-run one, or a confirmation of the
// main action), then the window itself.
export function escapeStep(asking: { markReady: boolean; rerun: boolean; confirm: boolean }): EscapeStep {
    if (asking.markReady) {
        return "mark-ready";
    }
    if (asking.rerun) {
        return "rerun";
    }
    return asking.confirm ? "confirm" : "close";
}
