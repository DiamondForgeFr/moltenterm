// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A dead security-fix run held every pull request, the one that fixed the advisory included (#2819): the scenario of
// 2026-12-04. GHSA-hrxw-jjj6-2g2j made the scan fail on #2808; the panel's fix #2813 never worked; the session's #2815
// bumped the package and passed its own scan; #2818 was green. A run with no sign of work holds nothing, and the pull
// request that fixes the advisory goes first.

import { describe, expect, it } from "vitest";
import { wordPhrase } from "../i18n/phrase";
import { cardState, heldByFix, type CardState } from "./reviews-card-model";
import type { ReviewCheck, ReviewPr, ReviewsAnswer } from "./reviews-model";
import type { SecurityBlock } from "./reviews-security-model";
import { securityCardFacts, securityUnblockFirst } from "./security-card-model";
import { isSecurityFixHolding, isSecurityFixStalled, type SecurityFix } from "./security-fix-model";

const Now = Date.UTC(2026, 11, 4, 15, 0);
const Minute = 60_000;
const Scan = "Dependency security / Scan dependencies";
const RunId = 4242;
const at = (minutes: number) => new Date(Now - minutes * Minute).toISOString();

const ok = (name: string): ReviewCheck => ({ name, state: "success", runid: RunId, completedat: at(30) });
const Passed = ["Backend", "Frontend", "Quick checks", Scan].map(ok);
const ScanFailed: ReviewCheck = { name: Scan, state: "failure", runid: RunId, completedat: at(40) };

function pr(number: number, ticket: number, checks: ReviewCheck[], over: Partial<ReviewPr> = {}): ReviewPr {
    const count = (s: string) => checks.filter((c) => c.state === s).length;
    const failure = count("failure");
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
        ci: { state: failure > 0 ? "failure" : "success", success: count("success"), failure, pending: 0, checks },
        report: { state: "present" },
        unpublished: 0,
        ...over,
    };
}

const Block: SecurityBlock = {
    fingerprint: "hrxw",
    check: Scan,
    origin: "declared",
    source: "report",
    advisories: [{ id: "GHSA-hrxw-jjj6-2g2j", package: "dompurify", version: "3.4.18" }],
    trunkfailing: true,
    shared: true,
    prs: [{ number: 2808, checks: [Scan], shared: true, reasons: ["trunk"] }],
};

// The panel's own fix of the advisory, ticket #2813, which opened no pull request.
function fix(over: Partial<SecurityFix> = {}): SecurityFix {
    return {
        fingerprint: "hrxw",
        ids: ["GHSA-hrxw-jjj6-2g2j"],
        dir: "/p",
        state: "working",
        ticket: 2813,
        trunk: "develop",
        agentname: "Claude Code",
        blockid: "secfix-term",
        startedat: Now - 370 * Minute,
        updatedat: Now - 360 * Minute,
        ...over,
    };
}

function answer(f: SecurityFix): ReviewsAnswer {
    return {
        dir: "/p",
        target: "develop",
        ready: [
            pr(2808, 2806, [ScanFailed, ...Passed.slice(0, 3)], { securityblock: "hrxw" }),
            pr(2815, 2814, Passed),
            pr(2818, 2817, Passed),
        ],
        drafts: [],
        securityblocks: [Block],
        securityfixes: [f],
    };
}

function cards(a: ReviewsAnswer): Record<number, CardState> {
    const facts = securityCardFacts(a);
    const rtn: Record<number, CardState> = {};
    for (const p of a.ready) {
        rtn[p.number] = cardState({ pr: p, agents: [], now: Now, security: facts[p.number] });
    }
    return rtn;
}

const Stalled = fix({ state: "needsyou", reason: "stalled", outcome: "Claude Code showed no sign of work." });

describe("a run with no sign of work (#2819)", () => {
    it("is stalled, and holds nothing", () => {
        expect(isSecurityFixStalled(Stalled)).toBe(true);
        expect(isSecurityFixHolding(Stalled)).toBe(false);
        for (const reason of ["agentgone", "nopr"] as const) {
            expect(isSecurityFixStalled(fix({ state: "needsyou", reason }))).toBe(true);
        }
        expect(isSecurityFixStalled(fix())).toBe(false);
        expect(isSecurityFixStalled(fix({ state: "needsyou", reason: "outcome" }))).toBe(false);
        expect(isSecurityFixStalled(fix({ state: "needsyou", reason: "stalled", pr: 2820 }))).toBe(false);
    });

    it("gives every green pull request its own state back", () => {
        const all = cards(answer(Stalled));
        expect(all[2815].kind).toBe("ready");
        expect(all[2818].kind).toBe("ready");
        expect([2808, 2815, 2818].filter((n) => heldByFix(all[n]))).toEqual([]);
        expect(all[2808].kind).toBe("security-alert");
    });
});

describe("the pull request that fixes the advisory (#2819)", () => {
    for (const [name, f] of [
        ["beside a run at work", fix({ fixedby: 2815, fixedbyurl: "https://github.com/acme/app/pull/2815" })],
        ["beside a stalled run", { ...Stalled, fixedby: 2815 }],
        ["followed in place of the run", fix({ external: true, pr: 2815, ticket: 0, state: "ready", blockid: "" })],
    ] as [string, SecurityFix][]) {
        it(`goes first, ${name}, and the others wait for it by its number`, () => {
            const a = answer(f);
            const all = cards(a);
            expect(all[2815].kind).toBe("fix-merge");
            expect(wordPhrase(all[2815].primary.label)).toBe("Merge the fix first");
            expect(all[2815].primary.disabled).toBeUndefined();
            expect(securityUnblockFirst(a)).toEqual({ 2815: [2808] });
            expect([2808, 2815, 2818].filter((n) => heldByFix(all[n]))).toEqual([2808, 2818]);
            for (const n of [2808, 2818]) {
                expect(wordPhrase(all[n].sentence)).toContain("#2815");
                expect(wordPhrase(all[n].sentence)).not.toContain("2813");
                expect(all[n].primary.target).toMatchObject({ number: 2815, kind: "pr" });
            }
        });
    }
});

describe("a fix whose ticket closed (#2819)", () => {
    it("is no blocker any more", () => {
        const all = cards(answer(fix({ state: "stopped", reason: "ticketclosed" })));
        expect([2808, 2815, 2818].filter((n) => heldByFix(all[n]))).toEqual([]);
        expect(all[2815].kind).toBe("ready");
    });
});
