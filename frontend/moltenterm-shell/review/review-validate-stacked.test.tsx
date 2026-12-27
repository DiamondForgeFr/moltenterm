// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2953: Validate on a single PR built on an open one says so in a plain sentence, names that PR, and offers to merge
// both in order (the group merge) or to open the other one; Merge alone is never offered. A stacked stop of the merge
// queue whose base was closed without a merge offers its way out instead of Try again.

import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nModel, t } from "../i18n/i18n";
import { BatchStopLine } from "../reviews/reviews-batch";
import { BatchItem, batchRowMark, BatchRun, batchStopHelp, prUrlOf, stackedBaseOf } from "../reviews/reviews-batch-model";
import { ReviewsModel } from "../reviews/reviews-store";
import { ReviewMergePlan, ReviewPrInfo } from "./review-client";
import { canClickMerge, mergeDisabledReason, stackedGroup, stackedMergeLabel, stackedText } from "./review-merge";
import { buildValidateSteps, checkDetail } from "./review-stepper";
import { StackedWaysOut } from "./review-validate";

const Base = { number: 2939, title: "The base", url: "https://github.com/o/n/pull/2939", headref: "fix/2939-base", baseref: "develop", headoid: "b".repeat(40) };

function plan(over: Partial<ReviewMergePlan> = {}): ReviewMergePlan {
    return {
        id: "p1",
        repo: "o/n",
        number: 2940,
        dir: "/p",
        headref: "fix/2940-top",
        baseref: "develop",
        headoid: "a".repeat(40),
        prstate: "OPEN",
        methods: ["merge", "squash", "rebase"],
        method: "rebase",
        checks: [
            { id: "open", state: "ok" },
            { id: "stacked", state: "fail", code: "stacked", names: ["2939"], base: "develop" },
        ],
        stacked: [Base],
        steps: [],
        cleanup: [],
        canmerge: false,
        blocking: "stacked",
        warnings: [],
        createdat: 1,
        ...over,
    };
}

const Pr: ReviewPrInfo = { dir: "/p", repo: "o/n", number: 2940, headref: "fix/2940-top", baseref: "develop" };

function item(extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number: 2940,
        headref: "fix/2940-top",
        headoid: "a".repeat(40),
        valid: "a".repeat(40),
        title: "PR 2940",
        method: "rebase",
        source: "batch",
        state: "stopped",
        reason: "stacked",
        names: ["2939"],
        ...extra,
    };
}

function run(items: BatchItem[]): BatchRun {
    return { id: "r1", dir: "/p", repo: "o/n", base: "develop", state: "done", current: -1, items, ciruns: 0, startedat: 1 };
}

describe("Validate on a PR stacked on an open one (#2953)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("says so in a plain sentence that names the other PR", () => {
        expect(stackedText(plan())).toBe(
            "PR #2940 is built on PR #2939, which is still open: merged alone, it would bring PR #2939's commits into develop with it. Merge them in order, PR #2939 first, or open PR #2939."
        );
        expect(checkDetail(t, plan().checks[1])).toBe(
            "Built on PR #2939, still open: merged alone, it would bring PR #2939's commits into develop."
        );
    });

    it("never merges it alone", () => {
        const p = plan();
        expect(canClickMerge(p, true, null, "rebase")).toBe(false);
        expect(mergeDisabledReason(p, false, null, "rebase")).toContain("Built on PR #2939");
        const checks = buildValidateSteps(t, {
            plan: p,
            record: null,
            cleanup: null,
            headref: p.headref,
            baseref: p.baseref,
        })[0];
        expect(checks.state).toBe("failed");
        expect(checks.rows.find((r) => r.id === "stacked")?.label).toBe("Built on another open pull request");
        expect(checks.rows.find((r) => r.id === "stacked")?.lines).toEqual([]);
    });

    it("offers the two ways out: open the other one, or merge both in order through the group merge", () => {
        const html = renderToStaticMarkup(
            <StackedWaysOut model={{ prAtom: atom(Pr), closeValidate: () => {} }} plan={plan()} />
        );
        expect(html).toContain('data-testid="validate-stacked-open"');
        expect(html).toContain("Open PR #2939");
        expect(html).toContain('data-testid="validate-stacked-merge"');
        expect(html).toContain("Merge both in order");
        expect(html).not.toContain('data-testid="validate-merge"');
        expect(stackedGroup(plan())).toEqual([2939, 2940]);
    });

    it("names all of them when the branch is built on more than one", () => {
        const two = plan({ stacked: [Base, { ...Base, number: 2938 }] });
        expect(stackedGroup(two)).toEqual([2939, 2938, 2940]);
        expect(stackedMergeLabel(two)).toBe("Merge all 3 in order");
    });

    it("says nothing on a PR built on no open one", () => {
        const free = plan({ stacked: undefined, checks: [{ id: "open", state: "ok" }], canmerge: true, blocking: undefined });
        expect(stackedText(free)).toBe("");
        expect(canClickMerge(free, false, null, "rebase")).toBe(true);
        expect(renderToStaticMarkup(<StackedWaysOut model={{ prAtom: atom(Pr), closeValidate: () => {} }} plan={free} />)).toBe("");
    });

    it("hands the group merge's ask to the Reviews list of that project once", () => {
        const model = ReviewsModel.getInstance();
        globalStore.set(model.groupAskAtom, { dir: "/p", numbers: [2939, 2940], at: 1 });
        expect(model.takeGroupAsk("/other")).toBeNull();
        expect(model.takeGroupAsk("/p")?.numbers).toEqual([2939, 2940]);
        expect(model.takeGroupAsk("/p")).toBeNull();
    });
});

describe("a stacked stop whose base was closed without a merge (#2953)", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("offers to rebase onto the base with the agent, or to open the base, never Try again", () => {
        const help = batchStopHelp(item({ code: "closed" }), "develop");
        expect(help.sentence).toBe(
            "It is built on #2939, which was closed without a merge: merged as it is, it would bring #2939's commits into develop."
        );
        expect([help.action, help.also]).toEqual(["unstack", "openbase"]);
        const html = renderToStaticMarkup(
            <BatchStopLine
                mark={batchRowMark(run([item({ code: "closed" })]), 2940)}
                number={2940}
                base="develop"
                busy={false}
                onAction={() => {}}
                onOpenLink={() => {}}
            />
        );
        expect(html).toContain('data-action="unstack"');
        expect(html).toContain("Rebase onto develop with the agent");
        expect(html).toContain('data-action="openbase"');
        expect(html).toContain("Open #2939");
        expect(html).not.toContain('data-action="retry"');
    });

    it("keeps Try again while the base is still open: it clears once that one is merged", () => {
        expect(batchStopHelp(item(), "develop").action).toBe("retry");
    });

    it("opens the closed base in the same repository", () => {
        expect(stackedBaseOf(item())).toBe(2939);
        expect(stackedBaseOf(item({ reason: "conflict" }))).toBe(0);
        expect(prUrlOf("https://github.com/o/n/pull/2940", 2939)).toBe("https://github.com/o/n/pull/2939");
        expect(prUrlOf("https://github.com/o/n/pull/2940/files", 2939)).toBe("https://github.com/o/n/pull/2939");
    });

    it("words the closed stop and its ways out in French too", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        expect(batchStopHelp(item({ code: "closed" }), "develop").sentence).toContain("fermée sans fusion");
        expect(stackedText(plan())).toContain("encore ouverte");
    });
});
