// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the list of what the RC ships draws (FR-REL-011): the groups, the counts and one row for each warning, from the
// report alone. Invented data only.

import { describe, expect, it } from "vitest";
import type { ShipsReport, ShipsTicket, ShipsWarning } from "../mission/release-ships";
import {
    commitsText,
    groupTitle,
    kindText,
    milestoneTag,
    shipGroups,
    summaryText,
    ticketTotal,
    warningRows,
} from "./ships-model";

function ticket(number: number, over: Partial<ShipsTicket> = {}): ShipsTicket {
    return { number, title: `Ticket ${number}`, kind: "feat", milestone: "1.2.0", commits: 2, ...over };
}

function report(over: Partial<ShipsReport> = {}): ShipsReport {
    return {
        line: "rc-1.2.0",
        version: "1.2.0",
        trunk: "develop",
        milestone: "1.2.0",
        since: "v1.1.0",
        github: true,
        candidates: ["v1.2.0-1"],
        commits: 9,
        tickets: [],
        open: [],
        warnings: [],
        ...over,
    };
}

describe("the groups of what leaves (AC-1)", () => {
    it("groups the tickets by their milestone, with the fixes since the freeze apart", () => {
        const groups = shipGroups(
            report({
                tickets: [
                    ticket(1),
                    ticket(2, { milestone: "1.1.0" }),
                    ticket(3, { milestone: "" }),
                    ticket(4, { fix: true, milestone: "1.3.0" }),
                    ticket(5),
                ],
            })
        );
        expect(groups.map((g) => [g.id, g.tickets.map((x) => x.number)])).toEqual([
            ["milestone", [1, 5]],
            ["other", [2, 3]],
            ["fixes", [4]],
        ]);
    });

    it("reads a ticket whose milestone was not read as 'not read', never as another milestone", () => {
        const groups = shipGroups(
            report({ tickets: [ticket(1), ticket(2, { milestone: "", milestoneunread: true })] })
        );
        expect(groups.map((g) => g.id)).toEqual(["milestone", "unread"]);
    });

    it("groups nothing by milestone when GitHub was not read: the list is git's alone", () => {
        const groups = shipGroups(report({ github: false, milestone: "", tickets: [ticket(1), ticket(2)] }));
        expect(groups.map((g) => g.id)).toEqual(["all"]);
        expect(groupTitle(groups[0], report({ github: false }))).toBe("Tickets");
    });

    it("has no group for an empty report or none", () => {
        expect(shipGroups(report())).toEqual([]);
        expect(shipGroups(null)).toEqual([]);
    });

    it("titles each group in the interface language", () => {
        const r = report();
        expect(groupTitle({ id: "milestone", tickets: [] }, r)).toBe("Milestone 1.2.0");
        expect(groupTitle({ id: "other", tickets: [] }, r)).toBe("Another milestone");
        expect(groupTitle({ id: "unread", tickets: [] }, r)).toBe("Milestone not read");
        expect(groupTitle({ id: "fixes", tickets: [] }, r)).toBe("Fixes since the freeze");
    });

    it("counts the tickets the report lists and those it only counts", () => {
        expect(ticketTotal(report({ tickets: [ticket(1), ticket(2)], moretickets: 5 }))).toBe(7);
        expect(ticketTotal(null)).toBe(0);
    });
});

describe("a ticket's words", () => {
    it("says its kind, its commits and the first candidate that holds them all", () => {
        expect(kindText("breaking")).toBe("breaking");
        expect(kindText("feat")).toBe("feature");
        expect(kindText("anything else")).toBe("change");
        expect(commitsText(ticket(1, { commits: 1 }))).toBe("1 commit");
        expect(commitsText(ticket(1, { commits: 3, candidate: "v1.2.0-1" }))).toBe("3 commits · in v1.2.0-1");
    });

    it("says its milestone, or that it has none", () => {
        expect(milestoneTag(ticket(1, { milestone: "1.1.0" }))).toBe("milestone 1.1.0");
        expect(milestoneTag(ticket(1, { milestone: "" }))).toBe("no milestone");
    });

    it("counts from the last public release, or from the start of the history", () => {
        expect(summaryText(report())).toBe("Since v1.1.0, candidates included.");
        expect(summaryText(report({ since: "" }))).toBe("From the start of the history, candidates included.");
    });
});

describe("the warnings (AC-2, AC-5)", () => {
    const Warnings: ShipsWarning[] = [
        { kind: "othermilestone", ticket: 2950, title: "A sepia theme", milestone: "1.1.0" },
        {
            kind: "notonline",
            ticket: 2961,
            title: "Late fix",
            offer: { ticket: 2961, title: "", commits: [], state: "pending" },
        },
        {
            kind: "notonline",
            ticket: 2962,
            title: "Carried now",
            offer: {
                ticket: 2962,
                title: "",
                commits: [],
                state: "carrying",
                carry: { number: 3101, url: "", state: "open", branch: "b" },
            },
        },
        { kind: "closed", ticket: 2970, title: "Closed with nothing" },
        { kind: "noticket", sha: "abcdef0123456", subject: "tidy up" },
        {
            kind: "noticket",
            sha: "1234567890abc",
            subject: "a fix without ticket",
            fix: { title: "", source: "push", sha: "1234567890abc", state: "pending", ref: "r" },
        },
        {
            kind: "notontrunk",
            ticket: 3018,
            title: "A conflicting fix",
            fix: {
                ticket: 3018,
                title: "A conflicting fix",
                source: "pr",
                pr: 3200,
                sha: "c0ffee",
                state: "conflict",
                ref: "r2",
                conflict: { files: ["a.go"], branch: "b", commits: ["c0ffee"] },
            },
        },
    ];

    it("draws one row for each warning, in the order the report gives them", () => {
        const rows = warningRows(report({ warnings: Warnings }), "v");
        expect(rows.map((r) => r.kind)).toEqual([
            "othermilestone",
            "notonline",
            "notonline",
            "closed",
            "noticket",
            "noticket",
            "notontrunk",
        ]);
        expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    });

    it("says a ticket merged under another milestone ships in this version, as the tag", () => {
        const [row] = warningRows(report({ warnings: Warnings }), "v");
        expect(row.title).toBe("#2950 A sepia theme");
        expect(row.tag).toEqual({ text: "milestone 1.1.0", tone: "warning" });
        expect(row.text).toBe("Merged before the freeze: it ships in v1.2.0.");
    });

    it("offers 'Carry to the RC' for a ticket the trunk holds and the RC lacks, until a carry is open", () => {
        const rows = warningRows(report({ warnings: Warnings }), "v");
        expect(rows[1].text).toBe("Merged on develop after the freeze: it is not in the RC.");
        expect(rows[1].carry).toBe(2961);
        expect(rows[1].status).toBeUndefined();
        expect(rows[2].carry).toBeUndefined();
        expect(rows[2].status).toEqual({ mark: "running", text: "carry to the RC open · PR #3101" });
    });

    it("says a closed ticket ships nothing, and a commit with no ticket by its short hash", () => {
        const rows = warningRows(report({ warnings: Warnings }), "v");
        expect(rows[3].text).toBe("Closed with no commit on the RC: nothing of it ships.");
        expect(rows[4]).toMatchObject({
            title: "tidy up",
            sha: "abcdef0",
            text: "A commit of the RC that names no ticket.",
        });
        expect(rows[4].tag).toBeUndefined();
        expect(rows[5].tag).toEqual({ text: "RC fix", tone: "neutral" });
        expect(rows[5].text).toBe("A commit of the RC that names no ticket, and develop lacks it too.");
    });

    it("hands a conflicting fix to the project's coding agent and says where its carry stands", () => {
        const rows = warningRows(report({ warnings: Warnings }), "v");
        expect(rows[6].text).toBe("Not on develop yet.");
        expect(rows[6].status).toEqual({ mark: "waiting", text: "carry conflicts with develop" });
        expect(rows[6].conflict?.ticket).toBe(3018);
        expect(rows[5].conflict).toBeUndefined();
    });

    it("has no row for a report with no warning, and no warnings key at all", () => {
        expect(warningRows(report(), "v")).toEqual([]);
        expect(warningRows({ ...report(), warnings: undefined }, "v")).toEqual([]);
    });
});
