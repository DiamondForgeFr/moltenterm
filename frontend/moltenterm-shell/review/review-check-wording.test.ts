// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { translate } from "../i18n/i18n-core";
import type { ReviewMergeCheck, ReviewMergePlan } from "./review-client";
import { mergeDisabledReason, mergeWaitingText, stackedText } from "./review-merge";
import { blockingText, buildValidateSteps, checkLabel, prList, prRef, Translate } from "./review-stepper";

const en: Translate = (key, vars) => translate("en", key, vars);
const fr: Translate = (key, vars) => translate("fr", key, vars);

// Every check the plan can build, in each state it can be in (pkg/molten/review/merge.go, mergereview.go).
const Checks: ReviewMergeCheck[] = [
    { id: "open", state: "fail", code: "draft" },
    { id: "open", state: "fail", code: "notopen", prstate: "closed" },
    { id: "ci", state: "fail", code: "failing", count: 1, names: ["build"] },
    { id: "ci", state: "warn", code: "failingoptional", count: 1, names: ["e2e"] },
    { id: "ci", state: "pending", code: "running", count: 1, names: ["build"] },
    { id: "conflict", state: "fail", code: "conflicting", base: "develop" },
    { id: "conflict", state: "pending", code: "computing", base: "develop" },
    { id: "blocked", state: "fail", code: "blocked" },
    { id: "blocked", state: "pending", code: "waitsci" },
    { id: "behind", state: "info", code: "behind", base: "develop" },
    { id: "comments", state: "warn", code: "unpublished", count: 2 },
    { id: "restart", state: "warn", code: "inflight" },
    { id: "rebase", state: "info", code: "mergecommit", base: "develop" },
    { id: "rebase", state: "info", code: "cannotreplay", base: "develop" },
    { id: "stacked", state: "fail", code: "stacked", names: ["2939"], base: "develop" },
    { id: "review", state: "fail", code: "changes" },
    { id: "threads", state: "fail", code: "threadsopen", count: 1 },
    { id: "threads", state: "fail", code: "threadsunread" },
    { id: "head", state: "fail", code: "headsince" },
];

function plan(over: Partial<ReviewMergePlan> = {}): ReviewMergePlan {
    return {
        id: "p1",
        repo: "o/n",
        number: 415,
        dir: "/p",
        headref: "feature/414-pdf-logo",
        baseref: "develop",
        headoid: "a".repeat(40),
        prstate: "OPEN",
        checks: [],
        steps: [],
        cleanup: [],
        canmerge: false,
        warnings: [],
        createdat: 1,
        ...over,
    };
}

describe("a check that does not pass says what is wrong (#3128)", () => {
    it("never reads as the success it missed, whatever its state, in both languages", () => {
        for (const check of Checks) {
            const ok = { ...check, state: "ok" as const };
            for (const lang of [en, fr]) {
                const label = checkLabel(lang, check, "develop");
                expect(label, `${check.id} ${check.state} ${check.code}`).not.toBe(checkLabel(lang, ok, "develop"));
                expect(label).not.toMatch(/^review\.validate\./);
            }
        }
    });

    it("names what changed when the branch and the base touch the same lines, as the mockup does", () => {
        const conflict = Checks.find((c) => c.id === "conflict" && c.state === "fail");
        expect(checkLabel(en, conflict)).toBe("This branch and develop changed the same lines: it must be rebased first");
        expect(checkLabel(fr, conflict)).toBe(
            "Cette branche et develop ont modifié les mêmes lignes\u00a0: elle doit être rebasée d'abord"
        );
        const plain = plan({ blocking: "conflict", checks: [conflict] });
        expect(mergeDisabledReason(plain, false, null)).toBe(
            "This branch and develop changed the same lines: it must be rebased first"
        );
    });

    it("keeps the passing sentence for a check that passes", () => {
        expect(checkLabel(en, { id: "ci", state: "ok", code: "passed", count: 3 })).toBe(
            "CI is green, local-* statuses included"
        );
        expect(checkLabel(en, { id: "conflict", state: "ok", base: "develop" })).toBe("No conflict with the base");
        expect(checkLabel(en, { id: "stacked", state: "ok" })).toBe("Not built on another open pull request");
    });

    it("says a check that waits is waiting, not failing", () => {
        const ci = Checks.find((c) => c.id === "ci" && c.state === "pending");
        expect(checkLabel(en, ci)).toBe("CI is still running");
        expect(checkLabel(fr, ci)).toBe("La CI tourne encore");
        const computing = plan({ blocking: "conflict", checks: [Checks.find((c) => c.id === "conflict" && c.state === "pending")] });
        expect(mergeWaitingText(computing, null)).toMatch(/^Merge waits: Checking for a conflict with develop: /);
    });

    it("falls back to the plan's base when the check does not carry it, and to a word when none is known", () => {
        expect(checkLabel(en, { id: "conflict", state: "fail", code: "conflicting" }, "main")).toContain("This branch and main");
        expect(checkLabel(en, { id: "conflict", state: "fail", code: "conflicting" })).toContain("This branch and the base branch");
    });

    it("gives the reason of a disabled Merge the label of what is wrong, with its detail", () => {
        const blocked = plan({ blocking: "blocked", checks: [{ id: "blocked", state: "fail", code: "blocked" }] });
        expect(mergeDisabledReason(blocked, false, null)).toBe(
            "The repository's rules block the merge: GitHub blocks the merge: a required check or review is missing."
        );
        expect(blockingText(en, { id: "review", state: "fail", code: "changes" })).toMatch(/^A reviewer asked for changes: /);
    });

    it("lists each failing check in the stepper with its own wording", () => {
        const rows = buildValidateSteps(en, {
            plan: plan({ blocking: "conflict", checks: [{ id: "open", state: "ok" }, Checks.find((c) => c.id === "conflict" && c.state === "fail")] }),
            record: null,
            cleanup: null,
            headref: "feature/414-pdf-logo",
            baseref: "develop",
        })[0].rows;
        expect(rows.map((r) => r.label)).toEqual([
            "Open and ready for review",
            "This branch and develop changed the same lines: it must be rebased first",
        ]);
        expect(rows[1].lines).toEqual([]);
    });
});

describe("a word stands before every number (#3128)", () => {
    it("writes a PR with its word, one by one in a list", () => {
        expect(prRef(en, 417)).toBe("PR #417");
        expect(prRef(fr, 417)).toBe("PR #417");
        expect(prList(en, [6, 8])).toBe("PR #6, PR #8");
        expect(prList(en, [])).toBe("");
    });

    it("says the PR a stacked one is built on with its word", () => {
        const stacked = plan({ number: 2940, stacked: [{ number: 2939, headref: "feature/2939-x", baseref: "develop", headoid: "b".repeat(40) }] });
        expect(stackedText(stacked)).toBe(
            "PR #2940 is built on PR #2939, which is still open: merged alone, it would bring PR #2939's commits into develop with it. Merge them in order, PR #2939 first, or open PR #2939."
        );
        const check = Checks.find((c) => c.id === "stacked");
        expect(blockingText(en, check, "develop")).toBe(
            "Built on another open pull request: Built on PR #2939, still open: merged alone, it would bring PR #2939's commits into develop."
        );
    });
});
