// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { t, tCount } from "../i18n/i18n";
import {
    agentsSummary,
    leftoversSummary,
    mergedSummary,
    notesSummary,
    readySummary,
    runningSummary,
    upcomingSummary,
    yoursSummary,
} from "./reviews-summary";

const Words = { t, tc: tCount };
const Now = Date.parse("2026-12-01T12:00:00Z");
const Hours = (h: number) => new Date(Now - h * 3_600_000).toISOString();

describe("Needs you's summary (#2641)", () => {
    it("says how many wait, the oldest change among them and how many are drafts", () => {
        expect(
            yoursSummary(
                Words,
                [{ updatedat: Hours(2) }, { updatedat: Hours(30), draft: true }, { updatedat: Hours(5), draft: false }],
                Now
            )
        ).toBe("3 pull requests wait for you · oldest change 1 d ago · 1 draft");
    });

    it("leaves out the drafts when there is none and speaks of one pull request in the singular", () => {
        expect(yoursSummary(Words, [{ updatedat: Hours(2) }], Now)).toBe(
            "1 pull request waits for you · oldest change 2 h ago"
        );
    });

    it("leaves out what it has no data for, and has no summary without a pull request", () => {
        expect(yoursSummary(Words, [{ draft: true }], Now)).toBe("1 pull request waits for you · 1 draft");
        expect(yoursSummary(Words, [], Now)).toBeUndefined();
    });
});

describe("Ready to merge's, In progress's and With the agents' summaries (#2641)", () => {
    it("names what ready means and the pull request first in the merge order, when there is an order", () => {
        expect(readySummary(Words, 2, 409)).toBe("2 ready · CI green, nothing open · first in the merge order: #409");
        expect(readySummary(Words, 1)).toBe("1 ready · CI green, nothing open");
        expect(readySummary(Words, 0, 409)).toBeUndefined();
    });

    it("counts what runs and quotes the first status line", () => {
        expect(runningSummary(Words, 1, "CI on #420: 6 of 9 jobs")).toBe("1 run · CI on #420: 6 of 9 jobs");
        expect(runningSummary(Words, 3)).toBe("3 runs");
        expect(runningSummary(Words, 0, "left over")).toBeUndefined();
    });

    it("counts who is with their agents and how many of them wait on another pull request", () => {
        expect(agentsSummary(Words, 3, 1)).toBe("3 with their agents · 1 waits on another pull request");
        expect(agentsSummary(Words, 2, 2)).toBe("2 with their agents · 2 wait on another pull request");
        expect(agentsSummary(Words, 1, 0)).toBe("1 with its agent");
        expect(agentsSummary(Words, 0, 0)).toBeUndefined();
    });
});

describe("Recently merged's, Upcoming's, Leftovers' and Notes' summaries (#2641)", () => {
    it("counts what merged in the window and says when the latest did, by whole days", () => {
        expect(
            mergedSummary(Words, [{ mergedat: Hours(1) }, { mergedat: Hours(80) }, { mergedat: Hours(200) }], 14, Now)
        ).toBe("3 merged in the last 14 days · latest today");
        expect(mergedSummary(Words, [{ mergedat: Hours(30) }], 14, Now)).toBe(
            "1 merged in the last 14 days · latest yesterday"
        );
        expect(mergedSummary(Words, [], 14, Now)).toBeUndefined();
    });

    it("counts what is coming and what waits for a place, with the section's existing words", () => {
        expect(upcomingSummary(Words, 4, 2)).toBe("4 coming · 2 waiting for you");
        expect(upcomingSummary(Words, 1, 0)).toBe("1 coming");
        expect(upcomingSummary(Words, 0, 0)).toBeUndefined();
    });

    it("counts the leftovers and says what a leftover is", () => {
        expect(leftoversSummary(Words, 2)).toBe("2 to clean up · merged or closed pull requests");
        expect(leftoversSummary(Words, 0)).toBeUndefined();
    });

    it("counts the notes, and how many match the filter only while one is typed", () => {
        expect(notesSummary(Words, 12, 12, false)).toBe("12 notes");
        expect(notesSummary(Words, 12, 3, true)).toBe("12 notes · 3 match the filter");
        expect(notesSummary(Words, 12, 1, true)).toBe("12 notes · 1 matches the filter");
        expect(notesSummary(Words, 0, 0, true)).toBeUndefined();
    });
});
