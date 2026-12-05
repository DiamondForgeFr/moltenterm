// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A mandatory fix in flight holds every card of its base (#2712): the scenario of 2026-11-30, where an advisory blocked the
// dependency scan, a security fix was at work, a pull request was green only because its scan was skipped and another was
// blocked only by the advisory. No card offers what could short-circuit the fix, or anything else that runs.

import { describe, expect, it } from "vitest";
import { wordPhrase } from "../i18n/phrase";
import { cardState, heldByFix, type CardInput, type CardState } from "./reviews-card-model";
import type { ReviewCheck, ReviewPr, ReviewsAnswer } from "./reviews-model";
import { sectionsByTurn } from "./reviews-sections-model";
import type { SecurityBlock } from "./reviews-security-model";
import type { AgentBarFacts } from "./reviews-upcoming-model";
import { securityCardFacts, securityGateChecks } from "./security-card-model";
import type { SecurityFix } from "./security-fix-model";
import { securityPrTicket } from "./security-fix-panel-model";

const Now = Date.UTC(2026, 10, 30, 15, 0);
const Minute = 60_000;
const Scan = "Dependency security / Scan dependencies";
const Gate = "Required gate";
const RunId = 46525066719;
const at = (minutes: number) => new Date(Now - minutes * Minute).toISOString();

const ok = (name: string): ReviewCheck => ({ name, state: "success", runid: RunId, completedat: at(30) });
const Passed = ["Affected tests", "Backend", "Frontend", "Perf budgets", "Quick checks"].map(ok);
// The scan fails first; the gate, which fails as soon as a job it requires fails, ends right after it.
const ScanFailed: ReviewCheck = { name: Scan, state: "failure", runid: RunId, completedat: at(40) };
const GateFailed: ReviewCheck = { name: Gate, state: "failure", runid: RunId, completedat: at(39) };

function pr(number: number, ticket: number, checks: ReviewCheck[], over: Partial<ReviewPr> = {}): ReviewPr {
    const count = (s: string) => checks.filter((c) => c.state === s).length;
    const failure = count("failure");
    const pending = count("pending");
    return {
        number,
        ticket,
        title: `[#${ticket}] Change ${ticket}`,
        url: `https://github.com/acme/app/pull/${number}`,
        branch: `fix/${ticket}-change`,
        base: "develop",
        headoid: "abc1234",
        createdat: "",
        updatedat: "",
        merge: failure > 0 ? "blocked" : "clean",
        ci: {
            state: failure > 0 ? "failure" : pending > 0 ? "pending" : "success",
            success: count("success"),
            failure,
            pending,
            checks,
        },
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

const Block: SecurityBlock = {
    fingerprint: "g84c",
    check: Scan,
    origin: "declared",
    source: "report",
    advisories: [{ id: "GHSA-g84c-rxfj-3j2c", package: "webpack-dev-middleware", version: "7.4.5" }],
    trunkfailing: true,
    shared: true,
    prs: [{ number: 2706, checks: [Scan], shared: true, reasons: ["trunk"] }],
};

function fix(state: SecurityFix["state"]): SecurityFix {
    return {
        fingerprint: "g84c",
        ids: ["GHSA-g84c-rxfj-3j2c"],
        dir: "/p",
        state,
        auto: true,
        ticket: 2710,
        pr: 2711,
        trunk: "develop",
        agentname: "Brokk",
        startedat: Now - 22 * Minute,
        updatedat: Now - Minute,
        ...(state === "merged" ? { mergedat: Now } : {}),
    };
}

// The answer of that afternoon: #2704 green (its scan was skipped), #2706 blocked by the advisory alone, the fix's #2711.
function answer(fixState: SecurityFix["state"], over: Partial<ReviewsAnswer> = {}): ReviewsAnswer {
    return {
        dir: "/p",
        target: "develop",
        ready: [
            pr(2704, 2701, Passed),
            pr(2706, 2700, [ScanFailed, GateFailed, ...Passed], { securityblock: "g84c" }),
            pr(2711, 2710, Passed),
        ],
        drafts: [],
        securityblocks: [Block],
        securityfixes: [fix(fixState)],
        ...over,
    };
}

function cards(a: ReviewsAnswer, extra: Record<number, Partial<CardInput>> = {}): Record<number, CardState> {
    const facts = securityCardFacts(a);
    const rtn: Record<number, CardState> = {};
    for (const p of [...a.ready, ...a.drafts]) {
        rtn[p.number] = cardState({ pr: p, agents: [], now: Now, security: facts[p.number], ...extra[p.number] });
    }
    return rtn;
}

const label = (s: CardState, id: string) => wordPhrase(s.menu.find((a) => a.id === id)?.label);
const offWhy = (s: CardState, id: string) => wordPhrase([s.primary, ...s.menu].find((a) => a?.id === id)?.disabled);
const ids = (s: CardState) => [s.primary?.id, ...s.menu.map((a) => a.id)].filter(Boolean);
const Competing = ["investigate", "rerun", "relaunch", "start-agent", "rebase", "resume", "new-agent", "launch"];

describe("a security fix in progress (#2712)", () => {
    it("holds the green pull request: not ready, waits for the fix by name, with where the fix stands", () => {
        const s = cards(answer("working"))[2704];
        expect(s.kind).toBe("fix-held");
        expect(s.tone).toBe("wait");
        expect(s.turn).toBe("waiting");
        expect(wordPhrase(s.sentence)).toBe("Waits for the fix #2710 · PR #2711");
        expect(wordPhrase(s.why)).toBe("a mandatory fix runs on develop: it merges first");
        expect(wordPhrase(s.status.line)).toBe("The fix: Brokk is working on it · 22 min");
        expect(s.status.running).toBe(false);
        expect(wordPhrase(s.primary.label)).toBe("Follow the fix #2711");
        expect(s.primary.target).toMatchObject({ number: 2711, kind: "pr" });
        expect(s.molten).toBe(false);
        expect(offWhy(s, "validate")).toBe("The fix #2710 · PR #2711 merges first: a mandatory fix runs on develop.");
        expect(ids(s)).toEqual(["go-to-pr", "validate", "github"]);
        expect(s.facts.find((f) => f.id === "ci").tone).toBe("muted");
    });

    it("holds the pull request blocked by the advisory: it waits for the fix instead of naming failed checks", () => {
        const s = cards(answer("working"))[2706];
        expect(s.kind).toBe("security-blocked");
        expect(wordPhrase(s.sentence)).toBe("Waits for the fix #2710 · PR #2711");
        expect(wordPhrase(s.sentence)).not.toContain(Gate);
        expect(wordPhrase(s.status.line)).toBe("The fix: Brokk is working on it · 22 min");
        expect(wordPhrase(s.primary.label)).toBe("Follow the fix #2711");
        expect(s.molten).toBe(false);
        expect(offWhy(s, "validate")).toBe("The fix #2710 · PR #2711 merges first: a mandatory fix runs on develop.");
        for (const competing of Competing) {
            expect(ids(s)).not.toContain(competing);
        }
        expect(ids(s)).toEqual(["go-to-pr", "validate", "github"]);
    });

    it("keeps the blocked pull request held when its task stopped or it conflicts: no relaunch, no rebase", () => {
        const a = answer("working");
        const stuck = cards(a, {
            2706: {
                task: { kind: "investigate", name: "Arthur", blockId: "arthur", head: "abc1234", at: 1 },
                taskState: "stuck",
                taskLive: true,
                rerunnable: true,
            },
        })[2706];
        expect(stuck.kind).toBe("security-blocked");
        expect(ids(stuck)).not.toContain("relaunch");
        expect(ids(stuck)).not.toContain("rerun");
    });

    it("makes the fix's own green pull request the one primary action, first of all", () => {
        const a = answer("ready");
        const all = cards(a);
        const own = all[2711];
        expect(own.kind).toBe("fix-merge");
        expect(own.turn).toBe("yours");
        expect(wordPhrase(own.sentence)).toBe("Security fix · merge it first");
        expect(wordPhrase(own.primary.label)).toBe("Merge the fix first");
        expect(own.primary.id).toBe("validate");
        expect(own.primary.disabled).toBeUndefined();
        expect(own.molten).toBe(true);
        expect(Object.values(all).filter((c) => c.molten)).toEqual([own]);
        const sections = sectionsByTurn([...a.ready], all, "state");
        expect(sections[0]).toMatchObject({ turn: "yours" });
        expect(sections[0].prs[0].number).toBe(2711);
        expect(wordPhrase(all[2704].status.line)).toBe("The fix: ready to merge");
        // The held cards take no place in the merge order: the fix merges first.
        expect([2704, 2706, 2711].filter((n) => heldByFix(all[n]))).toEqual([2704, 2706]);
    });

    it("words the fix's state while it waits for the developer or for a place", () => {
        expect(wordPhrase(cards(answer("needsyou"))[2704].status.line)).toBe("The fix: waits for you");
        expect(wordPhrase(cards(answer("waiting"))[2704].status.line)).toBe("The fix: waits for a place to start");
    });

    it("leaves the pull requests into another branch alone", () => {
        const a = answer("working");
        a.ready = [...a.ready, pr(2720, 2719, Passed, { base: "main" })];
        expect(cards(a)[2720].kind).toBe("ready");
    });

    it("gives every card back its own state once the fix merged", () => {
        const merged = answer("merged", {
            ready: [pr(2704, 2701, Passed), pr(2706, 2700, [ok(Scan), ok(Gate), ...Passed]), pr(2711, 2710, Passed)],
            securityblocks: [],
        });
        const all = cards(merged);
        expect(all[2704].kind).toBe("ready");
        expect(all[2706].kind).toBe("ready");
        expect(all[2704].molten).toBe(true);
        expect(offWhy(all[2704], "validate")).toBe("");
        expect(securityCardFacts(merged)[2704]).toBeUndefined();
    });

    it("stops on what is really broken: a test job failing besides the scan is the developer's", () => {
        const frontend: ReviewCheck = { name: "Frontend", state: "failure", runid: RunId, completedat: at(20) };
        const a = answer("working", {
            ready: [
                pr(2706, 2700, [ScanFailed, GateFailed, frontend, ...Passed.slice(0, 2)], { securityblock: "g84c" }),
            ],
        });
        const s = cards(a)[2706];
        expect(s.kind).toBe("failing");
        expect(s.molten).toBe(false);
        expect(offWhy(s, "validate")).toBe("The fix #2710 · PR #2711 merges first: a mandatory fix runs on develop.");
    });
});

describe("the gate that fails because the scan failed (#2712)", () => {
    const facts = securityCardFacts(answer("working"))[2706];

    it("is the one other failure of the scan's run, ended after it", () => {
        expect(securityGateChecks(facts, [ScanFailed, GateFailed]).map((c) => c.name)).toEqual([Gate]);
    });

    it("is none when two other checks of the run fail, when it ended before the scan, or is in another run", () => {
        const frontend: ReviewCheck = { name: "Frontend", state: "failure", runid: RunId, completedat: at(20) };
        expect(securityGateChecks(facts, [ScanFailed, GateFailed, frontend])).toEqual([]);
        expect(securityGateChecks(facts, [ScanFailed, { ...GateFailed, completedat: at(50) }])).toEqual([]);
        expect(securityGateChecks(facts, [ScanFailed, { ...GateFailed, runid: 1 }])).toEqual([]);
        expect(securityGateChecks(facts, [GateFailed])).toEqual([]);
    });
});

describe("no action while work runs on the pull request (#2712)", () => {
    const Arthur: AgentBarFacts = {
        kind: "panel",
        blockId: "arthur",
        name: "Arthur",
        state: "working",
        since: Now - 5 * Minute,
    };

    it("an agent at work: follow and stop only, the merge waits for it", () => {
        const s = cardState({ pr: pr(2730, 2729, Passed), agents: [Arthur], now: Now });
        expect(s.kind).toBe("agent-working");
        expect(wordPhrase(s.status.line)).toBe("Arthur is working on it · 5 min");
        expect(ids(s)).toEqual(["follow", "open-work", "stop", "validate", "github"]);
        expect(offWhy(s, "validate")).toBe("Arthur is still working on it: follow it, or stop it first.");
        expect(label(s, "stop")).toBe("Stop Arthur");
    });

    it("a rebase in flight is an agent at work: its card offers no second rebase", () => {
        const s = cardState({
            pr: pr(2731, 2729, Passed, { merge: "conflicts" }),
            agents: [Arthur],
            task: { kind: "rebase", name: "Arthur", blockId: "arthur", head: "abc1234", at: 1 },
            taskState: "running",
            taskOwner: Arthur,
            now: Now,
        });
        expect(wordPhrase(s.sentence)).toBe("Arthur is rebasing onto develop");
        expect(ids(s)).not.toContain("rebase");
        expect(ids(s)).not.toContain("assisted-review");
    });

    it("a CI running: nothing to click beside it, the merge waits for its checks", () => {
        const running: ReviewCheck = { name: "Backend", state: "pending", runid: RunId, startedat: at(3) };
        const s = cardState({ pr: pr(2732, 2729, [running, ...Passed.slice(1)]), agents: [], now: Now });
        expect(s.kind).toBe("ci-running");
        expect(s.primary).toBeNull();
        expect(s.status.running).toBe(true);
        expect(ids(s)).toEqual(["validate", "github"]);
        expect(offWhy(s, "validate")).toBe("Its checks still run: wait for them.");
    });
});

describe("the security fix block names pull requests as their cards do (#2712)", () => {
    it("gives the ticket of a pull request, 0 for one without", () => {
        const a = answer("working");
        expect(securityPrTicket(a, 2706)).toBe(2700);
        expect(securityPrTicket({ ...a, ready: [pr(2706, 0, Passed)] }, 2706)).toBe(0);
        expect(securityPrTicket(a, 9999)).toBe(0);
    });
});
