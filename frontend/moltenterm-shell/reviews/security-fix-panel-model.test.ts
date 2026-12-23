// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The security fix block at the top of the Integration list (FR-REV-036 AC17, #2591): which blocks the panel shows, in which
// step, and which of them holds the panel's one filled button.

import { describe, expect, it } from "vitest";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import type { SecurityBlock } from "./reviews-security-model";
import type { SecurityFix, SecurityFixState, SecurityUnblockOutcome } from "./security-fix-model";
import {
    advisoryFixedVersions,
    compareVersions,
    mergedFixKey,
    securityFilledBlock,
    securityFixBlockViews,
    SecurityFixMergedShownMs,
    securityUnblockMark,
    securityUnblockOutcomes,
    securityUnblockPhase,
    securityUnblockRows,
    securityUnblockSummary,
    type SecurityUnblockRow,
} from "./security-fix-panel-model";

const Scan = "Dependency security / Scan dependencies";
const Now = 10 * SecurityFixMergedShownMs;

function pr(number: number, securityblock?: string, extra: Partial<ReviewPr> = {}): ReviewPr {
    return { number, securityblock, ...extra } as ReviewPr;
}

const Block: SecurityBlock = {
    fingerprint: "aaaa",
    check: Scan,
    origin: "declared",
    source: "report",
    advisories: [
        { id: "GO-2026-9101", package: "go.exemple.io/telemetrie", version: "1.4.0", fixed: "1.7.0" },
        { id: "GHSA-xxxx-0000-yyyy", ecosystem: "npm", package: "exemple-parser", version: "2.1.0", fixed: "2.1.3" },
    ],
    trunkfailing: true,
    shared: true,
    prs: [
        { number: 4102, checks: [Scan], shared: true, reasons: ["trunk"] },
        { number: 4105, checks: [Scan], shared: true, reasons: ["trunk"] },
        { number: 4107, checks: [Scan], shared: true, reasons: ["trunk"] },
    ],
};

function fix(state: SecurityFixState, over: Partial<SecurityFix> = {}): SecurityFix {
    return {
        fingerprint: "aaaa",
        ids: ["GO-2026-9101", "GHSA-xxxx-0000-yyyy"],
        dir: "/p",
        state,
        startedat: Now - 1000,
        updatedat: Now - 500,
        ...over,
    };
}

function answer(fixes: SecurityFix[], over: Partial<ReviewsAnswer> = {}): ReviewsAnswer {
    return {
        dir: "/p",
        ready: [pr(4102, "aaaa"), pr(4105, "aaaa"), pr(4107, "aaaa"), pr(4099)],
        drafts: [pr(4110, undefined, { draft: true })],
        securityblocks: [Block],
        securityfixes: fixes,
        ...over,
    } as ReviewsAnswer;
}

const views = (a: ReviewsAnswer, consent: "unasked" | "off" | "on" = "unasked") =>
    securityFixBlockViews(a, consent, Now);

describe("the first-time ask, when no fix stands for a shared block (mockup step 1)", () => {
    it("is one block with its advisories and the pull requests it holds, which needs the developer", () => {
        const [view] = views(answer([]));
        expect(view).toMatchObject({
            key: "aaaa",
            step: "ask",
            consent: "unasked",
            prs: [4102, 4105, 4107],
            fix: null,
            pr: null,
            needsYou: true,
        });
        expect(view.advisories.map((a) => a.id)).toEqual(["GO-2026-9101", "GHSA-xxxx-0000-yyyy"]);
        expect(securityFilledBlock(views(answer([])))).toBe("aaaa");
    });

    it("carries what the developer said about starting it on its own, to word the ask", () => {
        expect(views(answer([]), "off")[0].consent).toBe("off");
        expect(views(answer([]), "on")[0].consent).toBe("on");
    });

    it("shows no block for a failure no pull request left to someone else: only a shared block is the panel's", () => {
        const own = { ...Block, shared: false, prs: Block.prs.map((p) => ({ ...p, shared: false })) };
        expect(views(answer([], { securityblocks: [own] }))).toEqual([]);
        expect(views(answer([], { securityblocks: [] }))).toEqual([]);
        expect(securityFilledBlock([])).toBeNull();
    });

    it("leaves for now when the developer puts it off, and only the ask", () => {
        const later = { later: (key: string) => key === "aaaa", dismissed: () => false };
        expect(securityFixBlockViews(answer([]), "unasked", Now, later)).toEqual([]);
        expect(securityFixBlockViews(answer([fix("working")]), "unasked", Now, later)).toHaveLength(1);
    });

    it("says a block with no pull request: the scan blocks the trunk (a red trunk, AC16)", () => {
        const trunkOnly = { ...Block, prs: [] };
        const [view] = views(answer([], { securityblocks: [trunkOnly], ready: [], drafts: [] }));
        expect(view.step).toBe("ask");
        expect(view.prs).toEqual([]);
    });
});

describe("the fix at work, waiting, needing the developer (mockup step 2)", () => {
    it("works: its pull request and the ones it will unblock, nothing for the developer to do", () => {
        const [view] = views(answer([fix("working", { pr: 4110, ticket: 4109, auto: true })]));
        expect(view.step).toBe("working");
        expect(view.prs).toEqual([4102, 4105, 4107]);
        expect(view.pr?.number).toBe(4110);
        expect(view.needsYou).toBe(false);
        expect(securityFilledBlock([view])).toBeNull();
    });

    it("waits for a place without needing the developer", () => {
        const [view] = views(answer([fix("waiting", { reason: "machinebusy" })]));
        expect(view.step).toBe("waiting");
        expect(view.needsYou).toBe(false);
    });

    it("needs the developer when its agent or MoltenTerm waits for them", () => {
        const [view] = views(answer([fix("needsyou", { reason: "outcome", outcome: "needs you: no fixed version" })]));
        expect(view.step).toBe("needsyou");
        expect(view.needsYou).toBe(true);
    });

    it("keeps the fix's own pull request out of what it unblocks", () => {
        const block = {
            ...Block,
            prs: [...Block.prs, { number: 4110, checks: [Scan], shared: true, reasons: ["trunk" as const] }],
        };
        const [view] = views(answer([fix("working", { pr: 4110 })], { securityblocks: [block] }));
        expect(view.prs).toEqual([4102, 4105, 4107]);
    });
});

describe("the fix ready to merge (mockup step 3)", () => {
    it("is the panel's one filled action, with the pull request that merges and the ones it unblocks", () => {
        const [view] = views(answer([fix("ready", { pr: 4110, ticket: 4109 })]));
        expect(view).toMatchObject({ step: "ready", needsYou: true, prs: [4102, 4105, 4107] });
        expect(view.pr?.number).toBe(4110);
        expect(securityFilledBlock([view])).toBe("aaaa");
    });

    it("has no pull request to merge from the panel when the list does not hold it", () => {
        const [view] = views(answer([fix("ready", { pr: 4999 })]));
        expect(view.pr).toBeNull();
    });
});

describe("a fix that ended", () => {
    it("stopped by the developer is shown calm, to be launched again on a click", () => {
        const [view] = views(answer([fix("stopped")]));
        expect(view).toMatchObject({ step: "stopped", needsYou: false });
    });

    it("failed needs the developer: nothing started it again on its own", () => {
        const [view] = views(answer([fix("failed", { reason: "noagent" })]));
        expect(view).toMatchObject({ step: "failed", needsYou: true });
    });
});

describe("one filled button for the whole panel", () => {
    it("goes to the first block that needs the developer, the others stay calm", () => {
        const other: SecurityBlock = {
            ...Block,
            fingerprint: "bbbb",
            prs: [{ number: 4300, checks: [Scan], shared: true }],
        };
        const a = answer([], {
            securityblocks: [Block, other],
            ready: [pr(4102, "aaaa"), pr(4300, "bbbb")],
        });
        const list = views(a);
        expect(list.map((v) => [v.key, v.needsYou])).toEqual([
            ["aaaa", true],
            ["bbbb", false],
        ]);
        expect(securityFilledBlock(list)).toBe("aaaa");
    });

    it("skips a block at work to give it to the next that needs the developer", () => {
        const other: SecurityBlock = { ...Block, fingerprint: "bbbb", advisories: [{ id: "GO-2026-1" }], prs: [] };
        const list = views(answer([fix("working")], { securityblocks: [Block, other], ready: [], drafts: [] }));
        expect(list.map((v) => [v.key, v.step, v.needsYou])).toEqual([
            ["aaaa", "working", false],
            ["bbbb", "ask", true],
        ]);
    });
});

describe("one card per fix (#3064: two blocks that one fix covers)", () => {
    // The trunk's scan read twice on one commit, the advisory database one advisory apart: two sets, one fix.
    const fewer: SecurityBlock = {
        ...Block,
        fingerprint: "cccc",
        advisories: [Block.advisories[0]],
        prs: [{ number: 4300, checks: [Scan], shared: true, reasons: ["trunk"] }],
    };

    it("gives one card for a fix in flight, with every advisory and pull request of both blocks", () => {
        for (const state of ["waiting", "working", "needsyou", "ready"] as const) {
            const a = answer([fix(state, { pr: 4110 })], {
                securityblocks: [Block, fewer],
                ready: [pr(4102, "aaaa"), pr(4105, "aaaa"), pr(4107, "aaaa"), pr(4300, "cccc")],
            });
            const list = views(a);
            expect(list).toHaveLength(1);
            expect(list[0]).toMatchObject({ key: "aaaa", step: state, prs: [4102, 4105, 4107, 4300] });
            expect(list[0].advisories.map((x) => x.id)).toEqual(["GO-2026-9101", "GHSA-xxxx-0000-yyyy"]);
            expect(list[0].block.prs.map((p) => p.number)).toEqual([4102, 4105, 4107, 4300]);
        }
    });

    it("keeps the advisories only the later block names", () => {
        const more: SecurityBlock = {
            ...Block,
            fingerprint: "dddd",
            advisories: [...Block.advisories, { id: "GO-2026-9102", package: "go.exemple.io/autre" }],
            prs: [],
        };
        const covering = fix("working", { extra: ["GO-2026-9102"] });
        const list = views(answer([covering], { securityblocks: [Block, more] }));
        expect(list).toHaveLength(1);
        expect(list[0].advisories.map((x) => x.id)).toEqual(["GO-2026-9101", "GHSA-xxxx-0000-yyyy", "GO-2026-9102"]);
    });

    it("gives one card for a merged fix, and none when the developer hid it", () => {
        const merged = fix("merged", { pr: 4110, mergedat: Now - 60_000, unblocks: [4102, 4105, 4107] });
        const a = answer([merged], { securityblocks: [Block, fewer] });
        expect(views(a)).toHaveLength(1);
        const hidden = { later: () => false, dismissed: (key: string) => key === mergedFixKey(merged) };
        expect(securityFixBlockViews(a, "unasked", Now, hidden)).toEqual([]);
    });

    it("still asks twice for two blocks no fix stands for", () => {
        expect(views(answer([], { securityblocks: [Block, fewer] }))).toHaveLength(2);
    });
});

describe("after the merge (mockup step 4)", () => {
    const merged = (over: Partial<SecurityFix> = {}) =>
        fix("merged", { pr: 4110, mergedat: Now - 60_000, unblocks: [4102, 4105, 4107], ...over });

    it("says what the merge unblocked while the block is still there", () => {
        const [view] = views(answer([merged()]));
        expect(view).toMatchObject({ step: "merged", needsYou: false, prs: [4102, 4105, 4107] });
    });

    it("says it once the scan is green again and the block is gone, from what the fix kept", () => {
        const [view] = views(answer([merged()], { securityblocks: [], ready: [pr(4102), pr(4105), pr(4107)] }));
        expect(view).toMatchObject({ step: "merged", block: null, key: "aaaa", prs: [4102, 4105, 4107] });
        expect(view.advisories.map((a) => a.id)).toEqual(["GO-2026-9101", "GHSA-xxxx-0000-yyyy"]);
    });

    it("hides when the developer hid it, and shows again for a later fix of the same advisories", () => {
        const hidden = { later: () => false, dismissed: (key: string) => key === mergedFixKey(merged()) };
        expect(securityFixBlockViews(answer([merged()]), "unasked", Now, hidden)).toEqual([]);
        expect(
            securityFixBlockViews(answer([merged({ mergedat: Now - 30_000 })]), "unasked", Now, hidden)
        ).toHaveLength(1);
    });

    it("shows nothing when the merge unblocked nothing", () => {
        const nothing = merged({ unblocks: [] });
        expect(views(answer([nothing], { securityblocks: [], ready: [], drafts: [] }))).toEqual([]);
    });

    it("lets go after three hours, as wavesrv does: a block still there asks again", () => {
        const old = merged({ mergedat: Now - SecurityFixMergedShownMs - 1 });
        expect(views(answer([old]))[0]).toMatchObject({ step: "ask", fix: null });
        expect(views(answer([old], { securityblocks: [] }))).toEqual([]);
    });

    it("is remembered by the fix and the time it merged", () => {
        expect(mergedFixKey(merged({ mergedat: 7 }))).toBe("aaaa:7");
        expect(mergedFixKey(fix("merged", { updatedat: 9 }))).toBe("aaaa:9");
    });
});

describe("what became of each pull request the merge unblocked", () => {
    const merged = fix("merged", { pr: 4110, mergedat: Now, unblocks: [4102, 4105, 4107, 4120] });
    const checks = (state: "success" | "failure" | "pending") => ({
        state,
        success: state === "success" ? 4 : 3,
        failure: state === "failure" ? 1 : 0,
        pending: state === "pending" ? 1 : 0,
        checks: [],
    });
    const list = answer([merged], {
        securityblocks: [],
        ready: [
            pr(4102, undefined, { ci: checks("pending") }),
            pr(4105, undefined, { ci: checks("success") }),
            pr(4107, "aaaa", { ci: checks("failure") }),
        ],
        drafts: [],
    });

    it("reads each one's checks from the list: running, passed, still waiting to be brought onto the trunk, gone", () => {
        expect(securityUnblockRows(list, merged).map((r) => [r.pr, r.progress])).toEqual([
            [4102, "running"],
            [4105, "green"],
            [4107, "waiting"],
            [4120, "gone"],
        ]);
    });

    it("tells a pull request that fails something else apart from one still on the old head", () => {
        const elsewhere = answer([merged], {
            securityblocks: [],
            ready: [pr(4102, undefined, { ci: checks("failure") })],
        });
        expect(securityUnblockRows(elsewhere, merged)[0].progress).toBe("red");
    });

    it("reads what the unblock step recorded in the fix (#2590): Fix.Unblocked", () => {
        expect(securityUnblockOutcomes(list, merged)).toEqual([]);
        const done = {
            ...merged,
            unblockedat: Now,
            unblocked: [
                { pr: 4105, outcome: "handed" as const, agent: "Bastien" },
                { pr: 4102, outcome: "updated" as const },
            ],
        };
        expect(securityUnblockOutcomes(list, done)).toEqual(done.unblocked);
        const rows = securityUnblockRows(list, done);
        expect(rows.map((r) => r.pr)).toEqual([4102, 4105, 4107, 4120]);
        expect(rows[0]).toMatchObject({ pr: 4102, progress: "running", outcome: { outcome: "updated" } });
        expect(rows[1].outcome).toEqual({ pr: 4105, outcome: "handed", agent: "Bastien" });
        expect(rows[2].outcome).toBeUndefined();
        expect(rows.every((r) => !r.pending)).toBe(true);
    });

    it("keeps a pull request the step told of that the block no longer holds, after the others", () => {
        const done = { ...merged, unblocked: [{ pr: 4999, outcome: "failed" as const, detail: "gh said no" }] };
        const rows = securityUnblockRows(list, done);
        expect(rows.map((r) => r.pr)).toEqual([4102, 4105, 4107, 4120, 4999]);
        expect(rows[4].outcome?.detail).toBe("gh said no");
    });

    it("says which row the step has not told of yet while it works on the block", () => {
        const working = {
            ...merged,
            unblocking: true,
            unblocked: [{ pr: 4102, outcome: "updated" as const }],
        };
        const rows = securityUnblockRows(list, working);
        expect(rows.map((r) => r.pending)).toEqual([false, true, true, true]);
        expect(securityUnblockRows(list, merged).every((r) => !r.pending)).toBe(true);
    });

    it("tells a pull request just brought back apart from one that waits: its checks are about to start", () => {
        const done = {
            ...merged,
            unblocked: [
                { pr: 4107, outcome: "updated" as const },
                { pr: 4102, outcome: "rerun" as const },
            ],
        };
        const rows = securityUnblockRows(list, done);
        expect(rows.find((r) => r.pr === 4107)?.progress).toBe("starting");
        expect(securityUnblockRows(list, merged).find((r) => r.pr === 4107)?.progress).toBe("waiting");
        const elsewhere = answer([merged], {
            securityblocks: [],
            ready: [pr(4107, undefined, { ci: checks("failure") })],
        });
        expect(securityUnblockRows(elsewhere, done).find((r) => r.pr === 4107)?.progress).toBe("red");
    });

    it("has no rows for a fix that kept nothing", () => {
        expect(securityUnblockRows(list, fix("merged"))).toEqual([]);
        expect(securityUnblockRows(null, null)).toEqual([]);
    });
});

describe("the unblock step's phase and summary (#2590: unblocking, unblockedat, unblocked)", () => {
    const merged = (over: Partial<SecurityFix> = {}) => fix("merged", { pr: 4110, unblocks: [4102, 4105], ...over });
    const told = (...outcomes: SecurityUnblockOutcome[]) =>
        merged({ unblockedat: Now, unblocked: outcomes.map((outcome, i) => ({ pr: 4100 + i, outcome })) });

    it("is none for a fix that carries nothing of the step, running while it claims the block, done once it ended", () => {
        expect(securityUnblockPhase(merged())).toBe("none");
        expect(securityUnblockPhase(merged({ unblocking: true }))).toBe("running");
        expect(securityUnblockPhase(merged({ unblockedat: Now }))).toBe("done");
        expect(securityUnblockPhase(merged({ unblocked: [{ pr: 4102, outcome: "left" }] }))).toBe("done");
        expect(securityUnblockPhase(null)).toBe("none");
    });

    it("says the pull requests resume when the fix carries nothing, and that the step works while it does", () => {
        expect(securityUnblockSummary(merged())).toBe("unknown");
        expect(securityUnblockSummary(merged({ unblocking: true }))).toBe("running");
    });

    it("says all when every pull request was brought back, whichever way", () => {
        expect(securityUnblockSummary(told("updated", "rerun", "handed", "queued"))).toBe("all");
    });

    it("says some when it did something for part of them, and none when it did for none", () => {
        expect(securityUnblockSummary(told("updated", "conflicts"))).toBe("some");
        expect(securityUnblockSummary(told("handed", "failed", "waits"))).toBe("some");
        expect(securityUnblockSummary(told("conflicts", "left"))).toBe("none");
        expect(securityUnblockSummary(told("failed"))).toBe("none");
        expect(securityUnblockSummary(told("waits", "left"))).toBe("none");
    });

    it("leaves the ones that merged or closed since out of the summary", () => {
        expect(securityUnblockSummary(told("updated", "gone"))).toBe("all");
        expect(securityUnblockSummary(told("gone", "gone"))).toBe("unknown");
    });
});

describe("the mark of each row, by what the step did and what the checks say (the heat scale)", () => {
    const row = (
        outcome: SecurityUnblockOutcome | undefined,
        progress: SecurityUnblockRow["progress"],
        pending = false
    ): SecurityUnblockRow => ({
        pr: 4102,
        progress,
        pending,
        ...(outcome != null ? { outcome: { pr: 4102, outcome } } : {}),
    });

    it("is amber when the rebase is handed to the agent that works on it, whatever the list says", () => {
        for (const progress of ["running", "green", "red", "waiting", "starting"] as const) {
            expect(securityUnblockMark(row("handed", progress))).toBe("running");
        }
    });

    it("is grey while it waits for someone else: the agent is busy, someone works on it, it is gone", () => {
        expect(securityUnblockMark(row("queued", "waiting"))).toBe("draft");
        expect(securityUnblockMark(row("waits", "green"))).toBe("draft");
        expect(securityUnblockMark(row("gone", "gone"))).toBe("draft");
    });

    it("is red when it is the developer's: it conflicts, it could not be brought back", () => {
        expect(securityUnblockMark(row("conflicts", "waiting"))).toBe("blocked");
        expect(securityUnblockMark(row("failed", "green"))).toBe("blocked");
    });

    it("follows its checks when the step updated it, reran it or left it: amber, green, red, grey", () => {
        for (const outcome of ["updated", "rerun", "left"] as const) {
            expect(securityUnblockMark(row(outcome, "running"))).toBe("running");
            expect(securityUnblockMark(row(outcome, "starting"))).toBe("running");
            expect(securityUnblockMark(row(outcome, "green"))).toBe("ready");
            expect(securityUnblockMark(row(outcome, "red"))).toBe("blocked");
            expect(securityUnblockMark(row(outcome, "waiting"))).toBe("draft");
        }
        expect(securityUnblockMark(row(undefined, "green"))).toBe("ready");
    });
});

describe("the fixed version of an advisory (FR-REV-036 AC12: every fixed version is kept, one for each affected line)", () => {
    const advisory = (version: string, fixes: string[], fixed = fixes[0]) => ({
        id: "GO-2026-1",
        version,
        fixed,
        ...(fixes.length > 1 ? { fixes } : {}),
    });

    it("is the one fixed version when the advisory lists one", () => {
        expect(advisoryFixedVersions({ id: "x", version: "1.4.0", fixed: "1.7.0" })).toEqual(["1.7.0"]);
        expect(advisoryFixedVersions({ id: "x", version: "1.4.0" })).toEqual([]);
        expect(advisoryFixedVersions(null)).toEqual([]);
    });

    it("is the fix of the installed line when the package has one for each line", () => {
        expect(advisoryFixedVersions(advisory("1.4.0", ["1.7.0", "2.1.3"]))).toEqual(["1.7.0"]);
        expect(advisoryFixedVersions(advisory("2.0.1", ["1.7.0", "2.1.3"]))).toEqual(["2.1.3"]);
        expect(advisoryFixedVersions(advisory("v1.4.0", ["v1.7.0", "v2.0.1"]))).toEqual(["v1.7.0"]);
    });

    it("reads a line below 1.0 by its minor, as two lines", () => {
        expect(advisoryFixedVersions(advisory("0.4.1", ["0.4.5", "0.5.2"]))).toEqual(["0.4.5"]);
        expect(advisoryFixedVersions(advisory("0.5.0", ["0.4.5", "0.5.2"]))).toEqual(["0.5.2"]);
    });

    it("is never a version below the installed one", () => {
        expect(advisoryFixedVersions(advisory("1.7.2", ["1.7.0", "1.9.0", "2.1.3"]))).toEqual(["1.9.0"]);
    });

    it("shows every one of them when the installed line cannot be told: no version, no number, no fix on its line", () => {
        const fixes = ["1.7.0", "2.1.3"];
        expect(advisoryFixedVersions({ id: "x", fixed: "1.7.0", fixes })).toEqual(fixes);
        expect(advisoryFixedVersions(advisory("main", fixes))).toEqual(fixes);
        expect(advisoryFixedVersions(advisory("3.0.0", fixes))).toEqual(fixes);
        expect(advisoryFixedVersions(advisory("1.9.0", fixes))).toEqual(fixes);
    });

    it("orders two versions by their numbers, a version that is no number below any that is", () => {
        expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
        expect(compareVersions("v2.0.0", "1.99.99")).toBeGreaterThan(0);
        expect(compareVersions("7.5.22", "7.5.22")).toBe(0);
        expect(compareVersions("7.5", "7.5.0")).toBe(0);
        expect(compareVersions("6.2.1", "7.5.22")).toBeLessThan(0);
        expect(compareVersions("main", "0.0.1")).toBeLessThan(0);
        expect(compareVersions("0.0.1", "main")).toBeGreaterThan(0);
        expect(compareVersions("main", "")).toBe(0);
    });
});

describe("a pull request that is a draft again (FR-REV-036 AC12)", () => {
    const draftAgain = (over: Partial<SecurityFix> = {}) =>
        fix("needsyou", {
            pr: 4110,
            reason: "notready",
            readiedat: Now - 2000,
            outcome: "Its pull request #4110 is a draft again: mark it ready yourself when you want it merged.",
            ...over,
        });

    it("needs the developer, and is never called ready", () => {
        const [seen] = views(answer([draftAgain({ readyconfirmed: true })]));
        expect(seen).toMatchObject({ step: "needsyou", needsYou: true, draftAgain: true });
        const [retried] = views(answer([draftAgain({ readyretried: true })]));
        expect(retried).toMatchObject({ step: "needsyou", draftAgain: true });
    });

    it("is not told for the other needs of the same reason: the call failed, the local CI has not run", () => {
        const [failed] = views(
            answer([draftAgain({ readiedat: 0, outcome: "The pull request could not be marked ready: gh failed" })])
        );
        expect(failed).toMatchObject({ step: "needsyou", draftAgain: false });
        const [other] = views(answer([draftAgain({ readyconfirmed: true, reason: "checksfailed" })]));
        expect(other.draftAgain).toBe(false);
    });

    it("is ready only as wavesrv says it, whatever the list still holds of the pull request", () => {
        const ready = fix("ready", { pr: 4110, readyconfirmed: true });
        expect(views(answer([ready]))[0]).toMatchObject({ step: "ready", draftAgain: false });
        expect(views(answer([fix("working", { pr: 4110, readiedat: Now - 1000 })]))[0].step).toBe("working");
    });
});
