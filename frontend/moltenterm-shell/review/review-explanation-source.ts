// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the Validate window gets the agent's explanation of a PR (FR-REV-038, FR-REV-039). The window knows only the
// PrExplanation contract (review-explanation.ts): whoever writes explanations registers a source here, and the window
// reads and asks through it. With no source the window says what the ticket says, and offers no ask.

import type { ReviewPrInfo } from "./review-client";
import type { PrExplanation } from "./review-explanation";

// What the window knows of the PR when it reads or asks, and the source may use: the head it shows (a text written for
// another head is told stale) and the tickets it knows the PR is for (the hint of what to write it for). Both are
// optional: a window that knows neither still reads and asks.
export type ExplanationHint = {
    headoid?: string;
    tickets?: number[];
};

export type ExplanationSource = {
    // The explanation of the PR at its head, in the language the window shows: null when none was asked yet. It
    // answers at once, whatever the agent is doing.
    read(pr: ReviewPrInfo, hint?: ExplanationHint): Promise<PrExplanation | null>;
    // Asks the agent to write it in the language the window shows; the answer is the state it is in once asked.
    ask(pr: ReviewPrInfo, language: string, hint?: ExplanationHint): Promise<PrExplanation | null>;
    // Tells the window when the state changes (the agent finished or failed), with the state it is in then, until the
    // returned function is called. A source whose events fail leaves the window with what it read. The hint is read again
    // at each event: what the window knows of the PR then (its head, its tickets) goes with the question, as with a read.
    subscribe?(
        pr: ReviewPrInfo,
        listener: (explanation: PrExplanation | null) => void,
        hint?: () => ExplanationHint
    ): () => void;
};

let current: ExplanationSource = null;

export function setExplanationSource(source: ExplanationSource): void {
    current = source;
}

export function explanationSource(): ExplanationSource {
    return current;
}

// The tickets the window knows the PR is for, in the order it trusts them, three at most (what the route reads): the
// PR's own, the Integration row's, then what GitHub said it closes.
export function knownTickets(...lists: (readonly (number | undefined)[] | number | undefined)[]): number[] {
    const rtn: number[] = [];
    for (const item of lists) {
        for (const n of Array.isArray(item) ? item : [item]) {
            if (typeof n === "number" && Number.isInteger(n) && n > 0 && !rtn.includes(n)) {
                rtn.push(n);
            }
        }
    }
    return rtn.slice(0, 3);
}

export function sameLanguage(a: string | undefined, b: string | undefined): boolean {
    return (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
}
