// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import type { Milestone } from "./github";
import type { MissionGit, RawCommit } from "./mission-model";
import type { ReleaseProposals } from "./next-release";
import type { LineFacts, LineFix } from "./release-line-facts";
import {
    developCounts,
    developGit,
    developStation,
    fixLabel,
    fixMark,
    fixStateText,
    lineTag,
    rcBlock,
    rcBlockCount,
    rcStation,
} from "./release-line-model";

const Now = new Date("2026-12-15T12:00:00Z").getTime();

function fix(over: Partial<LineFix> = {}): LineFix {
    return { title: "a fix", source: "pr", sha: "abcdef1234567", state: "pending", ref: "refs/x", ...over };
}

function line(over: Partial<LineFacts> = {}): LineFacts {
    return {
        name: "rc-1.2.0",
        version: "1.2.0",
        trunk: "develop",
        commit: "a3f9c21aaaaaaaa",
        cut: "a3f9c21aaaaaaaa",
        cutdate: "2026-12-10T09:00:00Z",
        tickets: 16,
        fixes: [],
        notontrunk: 0,
        toline: [],
        waiting: 9,
        waitingkinds: { feat: 5, fix: 3, other: 1 },
        ...over,
    };
}

function milestone(title: string, due: string, open = 11): Milestone {
    return { number: 1, title, open_issues: open, closed_issues: 0, due_on: due, html_url: `https://x/${title}` };
}

describe("a fix of the RC and its carry to the trunk (FR-REL-010 AC-1)", () => {
    it("marks a carried fix ready, one on its way running, and one that waits or conflicts waiting", () => {
        expect(fixMark("carried")).toBe("ready");
        expect(fixMark("carrying")).toBe("running");
        expect(fixMark("pending")).toBe("waiting");
        expect(fixMark("conflict")).toBe("waiting");
    });

    it("says in words where each carry stands, naming the pull request when there is one", () => {
        const carry = { number: 3015, url: "u", state: "merged", branch: "fix/1-carry" };
        expect(fixStateText({ state: "carried", carry }, "develop")).toBe("on develop · #3015");
        expect(fixStateText({ state: "carried" }, "develop")).toBe("on develop");
        expect(fixStateText({ state: "carrying", carry: { ...carry, state: "open" } }, "develop")).toBe(
            "carry in progress · PR #3015"
        );
        expect(fixStateText({ state: "conflict" }, "develop")).toBe("carry conflicts with develop");
        expect(fixStateText({ state: "pending" }, "develop")).toBe("not carried to develop yet");
    });

    it("labels a fix by its ticket, else by its short commit", () => {
        expect(fixLabel({ ticket: 3012, sha: "abcdef1234" })).toBe("#3012");
        expect(fixLabel({ sha: "abcdef1234" })).toBe("abcdef1");
    });
});

describe("the RC's station of the header band (AC-2)", () => {
    it("names the version after the tag prefix, dates the freeze and counts what the RC holds", () => {
        const station = rcStation(
            line({ fixes: [fix(), fix({ sha: "b" })], notontrunk: 1 }),
            "v",
            [milestone("1.2.0", "2026-12-19T00:00:00Z")],
            Now
        );
        expect(station.tag).toBe("v1.2.0");
        expect(lineTag(line(), "v")).toBe("v1.2.0");
        expect(station.frozenAt).toBe(Date.parse("2026-12-10T09:00:00Z"));
        expect(station.cut).toBe("a3f9c21aaaaaaaa");
        expect(station.tickets).toBe(16);
        expect(station.fixes).toBe(2);
        expect(station.notOnTrunk).toBe(1);
        expect(station.schedule.chip).toBe("due in 4 days");
    });

    it("keeps the ticket count unknown (-1) when git could not count it, and the freeze date unknown", () => {
        const station = rcStation(line({ tickets: -1, cutdate: "" }), "v", [], Now);
        expect(station.tickets).toBe(-1);
        expect(Number.isNaN(station.frozenAt)).toBe(true);
    });
});

describe("develop's station while an RC is open (AC-2)", () => {
    const milestones = [
        milestone("1.2.0", "2026-12-19T00:00:00Z"),
        milestone("1.3.0", "2027-01-16T00:00:00Z", 11),
        milestone("1.4.0", "2027-02-13T00:00:00Z", 4),
    ];

    // The collector's answer (Proposals.Following): the window ranks no milestone, it shows what it is handed.
    function proposals(following: Milestone[]): ReleaseProposals {
        const refused = { channel: "public", how: "line" as const, reason: "" };
        return { public: refused, rc: refused, following };
    }

    it("is the milestone after the RC's, with what waits on develop since the fork", () => {
        const station = developStation(line(), "v", milestones, proposals([milestones[1], milestones[2]]), Now);
        expect(station.tag).toBe("v1.3.0");
        expect(station.milestone.title).toBe("1.3.0");
        expect(station.waiting).toBe(9);
        expect([station.features, station.fixes, station.other]).toEqual([5, 3, 1]);
    });

    it("says the one after it as the 'then' of its schedule, from the collector's list", () => {
        const station = developStation(line(), "v", milestones, proposals([milestones[1], milestones[2]]), Now);
        expect(station.schedule.then.label).toContain("v1.4.0");
    });

    it("has no version when the collector names no milestone after the RC's, whatever milestones the window holds", () => {
        const none = developStation(line(), "v", milestones, proposals([]), Now);
        expect(none.tag).toBeNull();
        expect(none.milestone).toBeNull();
        const unknown = developStation(line(), "v", milestones, undefined, Now);
        expect(unknown.tag).toBeNull();
    });

    it("counts the changes since the fork in the shape of the Waiting block, never the frozen ones", () => {
        const counts = developCounts(line(), "develop");
        expect(counts.total).toBe(9);
        expect(counts.title).toBe("Waiting on develop");
        expect(counts.scope).toBe("changes since the RC forked");
        expect([counts.features, counts.fixes, counts.other]).toEqual([5, 3, 1]);
        expect(developCounts(line({ waiting: 1 }), "develop").scope).toBe("change since the RC forked");
    });

    it("shows an unknown count as null, never as zero", () => {
        expect(developCounts(line({ waiting: -1 }), "develop").total).toBeNull();
    });
});

describe("develop's history while an RC is open", () => {
    const commit = (sha: string): RawCommit => ({ sha, date: "2026-12-14T00:00:00Z", subject: `feat(#1): ${sha}` });
    const git = {
        trunk: "develop",
        release: "main",
        branches: [],
        tags: [],
        ahead: [commit("old"), commit("new1"), commit("new2")],
        sincepublic: [commit("new2"), commit("new1"), commit("old")],
        tagprefix: "v",
    } as MissionGit;

    it("keeps only the commits since the fork, which the collector names, in their order", () => {
        const view = developGit(git, line({ waitingshas: ["new1", "new2"] }));
        expect(view.ahead.map((c) => c.sha)).toEqual(["new1", "new2"]);
        expect(view.sincepublic.map((c) => c.sha)).toEqual(["new2", "new1"]);
    });

    it("leaves the history as it is when there is none", () => {
        expect(developGit(null, line())).toBeNull();
    });
});

describe("the RC's block under the map (frame 4)", () => {
    it("opens when a carry conflicts or a ticket waits to be carried, and counts what needs the developer", () => {
        const block = rcBlock(
            line({
                fixes: [fix({ state: "carried" }), fix({ state: "conflict", sha: "c" })],
                toline: [{ ticket: 2998, title: "t", commits: [], state: "pending" }],
            })
        );
        expect(block.waiting).toBe(2);
        expect(block.open).toBe(true);
        expect(rcBlockCount(block)).toBe("2 need you");
    });

    it("folds on its line when nothing waits, and says how many fixes the RC took", () => {
        const block = rcBlock(line({ fixes: [fix({ state: "carried" }), fix({ state: "carrying", sha: "d" })] }));
        expect(block.open).toBe(false);
        expect(rcBlockCount(block)).toBe("2 fixes");
        expect(rcBlockCount(rcBlock(line()))).toBe("no fix yet");
    });

    it("does not count a carry in progress as waiting for the developer", () => {
        const block = rcBlock(
            line({
                toline: [{ ticket: 1, title: "t", commits: [], state: "carrying" }],
                fixes: [fix({ state: "pending" })],
            })
        );
        expect(block.waiting).toBe(0);
    });
});
