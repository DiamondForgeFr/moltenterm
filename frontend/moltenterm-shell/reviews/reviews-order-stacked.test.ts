// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2946: a PR stacked on another (its head contains the other's head) is ordered after it, and the group merge tells
// the queue so: in the incident the stacked PR was suggested first.

import { beforeEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { batchOutsideText, batchPlan, batchStartRequest } from "./reviews-batch-model";
import { Forecast, ForecastRowState } from "./reviews-forecast-model";
import { ReviewPr } from "./reviews-model";
import { baseFirst, mergeOrderReason, suggestedMergeOrder } from "./reviews-order-model";

const Base = "b".repeat(40);
const head = (n: number) => `h${n}`.padEnd(40, "0");

function pr(number: number): ReviewPr {
    return {
        number,
        title: `PR ${number}`,
        url: `https://github.com/a/b/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        headoid: head(number),
        baseoid: Base,
        createdat: "2026-10-10T10:00:00Z",
        updatedat: "2026-10-12T10:00:00Z",
        merge: "clean",
        ci: { state: "success", success: 1, failure: 0, pending: 0, checks: [{ name: "ci", state: "success" }] },
        report: { state: "unknown" },
        unpublished: 0,
    };
}

// edges: [a, b] means merging #a puts #b in conflict; stacked: a PR and the PRs it is built on.
function forecastOf(
    prs: ReviewPr[],
    edges: [number, number][],
    stacked: Record<number, number[]>,
    states: Record<number, ForecastRowState> = {}
): Forecast {
    return {
        dir: "/p",
        key: "k",
        state: "ready",
        baseoid: Base,
        method: "rebase",
        uptodate: "notrequired",
        rows: prs.map((p) => ({
            number: p.number,
            headoid: p.headoid,
            state: states[p.number] ?? "simulated",
            impacts: edges
                .filter(([a]) => a === p.number)
                .map(([, b]) => ({ number: b, headoid: head(b), paths: ["README.md"], pathcount: 1 })),
            ...(stacked[p.number] ? { stacked: stacked[p.number] } : {}),
        })),
    };
}

describe("stacked pull requests (#2946)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("orders A then B when B's head contains A's head", () => {
        // The list shows B (#1) before A (#2), as in the incident; nothing conflicts.
        const prs = [pr(1), pr(2)];
        const order = suggestedMergeOrder(forecastOf(prs, [], { 1: [2] }), prs, prs);
        expect(order.usable).toBe(true);
        expect(order.numbers).toEqual([2, 1]);
        const reason = mergeOrderReason(
            order.steps.find((s) => s.number === 1),
            "develop",
            prs[0]
        );
        expect(reason).toBe("After #2, which its branch is built on");
    });

    it("keeps the base first even when the cheapest order would merge the stacked PR first", () => {
        // #2 (the base) puts #3 in conflict, #1 (stacked on #2) touches nobody: by cost alone #1 would go first.
        const prs = [pr(1), pr(2), pr(3)];
        const order = suggestedMergeOrder(forecastOf(prs, [[2, 3]], { 1: [2] }), prs, prs);
        expect(order.numbers.indexOf(2)).toBeLessThan(order.numbers.indexOf(1));
    });

    it("leaves a PR stacked on one that conflicts with the base out of the order, after it", () => {
        const prs = [pr(1), pr(2), pr(3)];
        const order = suggestedMergeOrder(forecastOf(prs, [], { 1: [2] }, { 2: "conflictsbase" }), prs, prs);
        expect(order.numbers).toEqual([3]);
        expect(order.outside.map((s) => s.number)).toEqual([2, 1]);
    });

    it("never stalls on two PRs naming each other", () => {
        expect(
            baseFirst(
                [1, 2],
                [
                    { number: 1, index: 0, group: "simulated", tier: 0, impacts: [], after: [2] },
                    { number: 2, index: 1, group: "simulated", tier: 0, impacts: [], after: [1] },
                ]
            )
        ).toEqual([1, 2]);
    });

    it("holds a group merge while a selected PR is built on an open PR left out (review M2)", () => {
        const listed = [pr(1), pr(2), pr(3)];
        const selected = [pr(1), pr(3)];
        const plan = batchPlan(forecastOf(listed, [], { 1: [2] }), selected, listed, "develop");
        expect(plan.outside).toEqual([{ number: 1, bases: [2] }]);
        expect(batchOutsideText(plan)).toBe(
            "PR #1 is built on #2, which is not in this group merge: merged first, it would carry their commits along. Add #2 to the batch, or leave PR #1 out."
        );
        const whole = batchPlan(forecastOf(listed, [], { 1: [2] }), listed, listed, "develop");
        expect(whole.outside).toBeUndefined();
        expect(batchOutsideText(whole)).toBe("");
        // A base no longer listed (merged since) holds nothing.
        const merged = batchPlan(forecastOf(listed, [], { 1: [9] }), selected, listed, "develop");
        expect(merged.outside).toBeUndefined();
    });

    it("tells the queue which PR each one is built on", () => {
        const prs = [pr(1), pr(2)];
        const plan = batchPlan(forecastOf(prs, [], { 1: [2] }), prs, prs, "develop");
        expect(plan.steps.map((s) => s.pr.number)).toEqual([2, 1]);
        const req = batchStartRequest("/p", "a/b", "develop", plan, "rebase", "ws");
        expect(req.prs.map((p) => [p.number, p.on])).toEqual([
            [2, undefined],
            [1, [2]],
        ]);
        expect(req.order).toEqual([2, 1]);
    });
});
