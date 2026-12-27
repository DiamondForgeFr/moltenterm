// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the Validate window gets the agent's explanation of a PR (FR-REV-038, FR-REV-039). The window knows only the
// PrExplanation contract (review-explanation.ts): whoever writes explanations registers a source here, and the window
// reads and asks through it. With no source the window says what the ticket says, and offers no ask.

import type { ReviewPrInfo } from "./review-client";
import type { PrExplanation } from "./review-explanation";

export type ExplanationSource = {
    // The explanation of the PR at its head: null when none was asked yet.
    read(pr: ReviewPrInfo): Promise<PrExplanation | null>;
    // Asks the agent to write it in the language the window shows; the answer is the state it is in once asked.
    ask(pr: ReviewPrInfo, language: string): Promise<PrExplanation | null>;
    // Tells the window when the state changes (the agent finished or failed), until the returned function is called.
    subscribe?(pr: ReviewPrInfo, listener: (explanation: PrExplanation | null) => void): () => void;
};

let current: ExplanationSource = null;

export function setExplanationSource(source: ExplanationSource): void {
    current = source;
}

export function explanationSource(): ExplanationSource {
    return current;
}
