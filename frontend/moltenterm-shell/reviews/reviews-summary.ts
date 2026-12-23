// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The summary line of each Reviews section (#2641): what the section holds, in a few words under its label, computed from
// data the surface already has, so that no band or row touches the line (summary-line.ts holds the rule). The words are
// keys (reviews.summary.*, reviewsAgents.summary.*, review.notes.summary.*); the ages go through time-format.ts.

import { summaryLine as line, type SummaryWords } from "../summary-line";
import { ago } from "../time-format";

export type { SummaryWords };

function times(values: (string | undefined)[]): number[] {
    return values.map((v) => Date.parse(v ?? "")).filter((ms) => Number.isFinite(ms));
}

// Needs you: how many wait, the oldest change among them, how many are still drafts.
export function yoursSummary(
    w: SummaryWords,
    prs: { updatedat?: string; draft?: boolean }[],
    now: number
): string | undefined {
    if (prs.length === 0) {
        return undefined;
    }
    const updated = times(prs.map((pr) => pr.updatedat));
    const drafts = prs.filter((pr) => pr.draft).length;
    return line([
        w.tc("reviews.summary.yours", prs.length),
        updated.length > 0 && w.t("reviews.summary.oldest", { age: ago(Math.min(...updated), now, "compact") }),
        drafts > 0 && w.tc("reviews.summary.drafts", drafts),
    ]);
}

// Ready to merge: how many, what ready means, and the pull request first in the merge order when there is an order.
export function readySummary(w: SummaryWords, count: number, firstInOrder?: number): string | undefined {
    if (count === 0) {
        return undefined;
    }
    return line([
        w.tc("reviews.summary.ready", count),
        w.t("reviews.sections.readyHint"),
        firstInOrder != null && w.t("reviews.summary.first", { number: `#${firstInOrder}` }),
    ]);
}

// In progress: how many have something running, and what the first of them says it runs (its status line, worded by the
// caller).
export function runningSummary(w: SummaryWords, count: number, firstStatus?: string): string | undefined {
    if (count === 0) {
        return undefined;
    }
    return line([w.tc("reviews.summary.running", count), firstStatus]);
}

// In progress when it holds a ticket with parts (FR-REV-037): how many cards are in progress, tickets and pull requests
// each once, and how many pull requests of the tickets wait for the developer in Ready to merge.
export function progressSummary(w: SummaryWords, count: number, ready: number): string | undefined {
    if (count === 0) {
        return undefined;
    }
    return line([w.tc("reviews.summary.inProgress", count), ready > 0 && w.tc("reviews.summary.partsReady", ready)]);
}

// With the agents: how many are with their agents, and how many of them wait on another pull request.
export function agentsSummary(w: SummaryWords, count: number, waiting: number): string | undefined {
    if (count === 0) {
        return undefined;
    }
    return line([w.tc("reviews.summary.agents", count), waiting > 0 && w.tc("reviews.summary.waitsOn", waiting)]);
}

// Recently merged: how many merged in the window, and when the latest did.
export function mergedSummary(
    w: SummaryWords,
    merged: { mergedat?: string }[],
    days: number,
    now: number
): string | undefined {
    if (merged.length === 0) {
        return undefined;
    }
    const at = times(merged.map((pr) => pr.mergedat));
    return line([
        w.tc("reviews.summary.merged", merged.length, { days }),
        at.length > 0 && w.t("reviews.summary.latest", { age: ago(Math.max(...at), now, "day") }),
    ]);
}

// Upcoming: how many branches are coming, and how many of them wait for a place (the existing hint).
export function upcomingSummary(w: SummaryWords, count: number, waiting: number): string | undefined {
    if (count === 0) {
        return undefined;
    }
    return line([
        w.tc("reviewsAgents.summary.upcoming", count),
        waiting > 0 && w.tc("reviewsAgents.upcoming.waitingHint", waiting),
    ]);
}

// Leftovers to clean up: how many, and what a leftover is (the existing hint).
export function leftoversSummary(w: SummaryWords, count: number): string | undefined {
    if (count === 0) {
        return undefined;
    }
    return line([w.tc("reviewsAgents.summary.leftovers", count), w.t("reviewsAgents.leftovers.hint")]);
}

// Notes: how many are kept, and how many match the filter while one is typed.
export function notesSummary(w: SummaryWords, total: number, shown: number, filtering: boolean): string | undefined {
    if (total === 0) {
        return undefined;
    }
    return line([w.tc("review.notes.summary.count", total), filtering && w.tc("review.notes.summary.matching", shown)]);
}
