// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The explanation of a pull request (FR-REV-039, DS-REV-021): what the Validate window's first step shows when the
// project's coding agent has written it. Written in Go by pkg/molten/prexplain (#3129) and read by the window (#3128);
// the two match field for field, in lowercase JSON. The number of files, the lines added and removed and the list of
// files are not here: the window reads them from GitHub (review-explain-facts.ts), never from the agent.

export type PrExplanationState = "none" | "writing" | "ready" | "failed" | "noagent";

// Why a text is missing or could not be renewed: wavesrv's reasons (pkg/molten/prexplain/explain.go), then `unavailable`
// for the route itself not answering. The window words each one; a code is never shown.
export type PrExplanationReason =
    | "agent"
    | "noforge"
    | "network"
    | "timeout"
    | "run"
    | "invalid"
    | "toolarge"
    | "busy"
    | "cap"
    | "unavailable";

export interface PrExplanationTech {
    cause?: string;
    fix?: string;
    approach?: string;
    changes?: string;
    tests?: string;
    left?: string;
}

export interface PrExplanation {
    state: PrExplanationState;
    // The language the text is written in.
    lang?: string;
    // Written for a former head or a former ticket text.
    stale?: boolean;
    title?: string;
    goal?: string;
    done?: string;
    // The developer's part; an absent field shows no row.
    tech?: PrExplanationTech;
    // The head commit the text was written for: the window compares it with the one it shows.
    head?: string;
    reason?: PrExplanationReason;
    // An automatic try later may help; a failure that is final (a diff too large) says it does not. The developer's click
    // tries again whatever it was, so the window offers "Try again" on every failure.
    retry?: boolean;
}
