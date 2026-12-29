// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The few rules of the window a click on a row opens (FR-REV-040), kept as functions so that a test states them.

import type { CardActionId, CardState } from "./reviews-card-model";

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

// The actions that take the developer elsewhere: another panel or tab, a page, another card, a dialog of the list. The window
// that runs one closes first, so that nothing acts behind its scrim, and a failure is told on the row (reviews-row-actions.tsx,
// leave and open). Every other action answers in the window itself (a question, an outcome, an error), which stays. Each action of the
// card is in one list or the other: a new one has to choose (reviews-explanation-rules.test.ts).
export const LeavingActions: readonly CardActionId[] = [
    "answer",
    "follow",
    "open-work",
    "go-to-pr",
    "see-alert",
    "assisted-review",
    "launch",
    "github",
];

// The leaving actions that only open something: they ask nothing of the pull request, so they run at once, whatever the pull
// request runs, and hold nothing of its busy state (reviews-store.ts, openRow). The other leaving action, open-work, acts on the
// pull request's agent and waits for the asks of the pull request as a plain action does (leaveRow).
export const OpeningActions: readonly CardActionId[] = [
    "answer",
    "follow",
    "go-to-pr",
    "see-alert",
    "assisted-review",
    "launch",
    "github",
];

export const StayingActions: readonly CardActionId[] = [
    "relaunch",
    "start-agent",
    "resume",
    "new-agent",
    "rebase",
    "investigate",
    "mark-ready",
    "validate",
    "stop",
    "settle",
    "rerun",
    "approve-commands",
    "run-ci",
    "stop-security-fix",
];

export function leavesWindow(id: CardActionId): boolean {
    return LeavingActions.includes(id);
}

export const ExplanationRole = "review-explanation";

type ModalLike = { closest: (selector: string) => unknown };
type ListLike = { querySelector: <T>(selector: string) => T | null };

// The row the keyboard goes back to once the window closes. It is looked for by its number, not kept: the list draws a row
// again when its pull request moves to another section, and the element that opened the window is then gone. None while another
// modal is on top (a dialog an action of the window opened keeps the keyboard); the window's own frame, which may not be
// unmounted yet, is not "another".
export function rowToFocus(list: ListLike | null, number: number, modal: ModalLike | null): HTMLElement | null {
    if (list == null || number == null) {
        return null;
    }
    if (modal != null && modal.closest(`[data-role="${ExplanationRole}"]`) == null) {
        return null;
    }
    return list.querySelector<HTMLElement>(`[data-pr="${number}"]`);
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
