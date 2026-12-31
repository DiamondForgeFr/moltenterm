// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #3188: GitHub refused to rebase a branch without a merge commit (the old copies of its stack's base), and the sheet
// said "it contains a merge commit". It names the cause the plan read, in the check, under the button and once refused.

import { describe, expect, it } from "vitest";
import { translate } from "../i18n/i18n-core";
import type { ReviewMergeCheck, ReviewMergePlan, ReviewMergeRecord } from "./review-client";
import { mergeDisabledReason } from "./review-merge";
import { buildValidateSteps, checkDetail, mergeOutcomeText, Translate } from "./review-stepper";
import { conflictPlan, makeModel, plan, record } from "./review-validate-kit";

const en: Translate = (key, vars) => translate("en", key, vars);
const fr: Translate = (key, vars) => translate("fr", key, vars);

const Raw = "GraphQL: This branch can't be rebased (mergePullRequest)";

function refused(mergecommit: boolean): ReviewMergePlan {
    const check: ReviewMergeCheck = {
        id: "rebase",
        state: "info",
        code: mergecommit ? "mergecommit" : "cannotreplay",
        base: "develop",
    };
    return plan({ cannotrebase: true, mergecommit: mergecommit || undefined, methods: ["rebase", "squash"], checks: [check] });
}

function failure(mergecommit: boolean): ReviewMergeRecord {
    return record("failed", { code: "cannotrebase", mergecommit: mergecommit || undefined, error: Raw, endedat: 2 });
}

describe("a refused rebase in the Validate sheet names its cause (#3188)", () => {
    it("in the check, in both languages", () => {
        for (const t of [en, fr]) {
            const merge = checkDetail(t, refused(true).checks[0]);
            const replay = checkDetail(t, refused(false).checks[0]);
            expect(replay).not.toBe("");
            expect(replay).not.toBe(merge);
        }
        expect(checkDetail(en, refused(true).checks[0])).toContain("contains a merge commit");
        expect(checkDetail(en, refused(false).checks[0])).toMatch(/^GitHub cannot replay its commits on develop/);
        expect(checkDetail(en, refused(false).checks[0])).not.toContain("merge commit");
    });

    it("needs the developer in both cases", () => {
        for (const cause of [true, false]) {
            const [checks] = buildValidateSteps(en, {
                plan: refused(cause),
                record: null,
                cleanup: null,
                headref: "feature/2-x",
                baseref: "develop",
            });
            expect(checks.rows[0].state).toBe("needs");
        }
    });

    it("under a rebase that cannot be pressed, and leaves the other methods open (#2946)", () => {
        expect(mergeDisabledReason(refused(true), false, null, "rebase")).toContain("it contains a merge commit");
        expect(mergeDisabledReason(refused(false), false, null, "rebase")).toMatch(
            /^GitHub cannot replay this branch's commits on develop/
        );
        expect(mergeDisabledReason(refused(false), false, null, "squash")).toBe("");
    });

    it("once GitHub refused the merge, with its own message kept as the detail", () => {
        expect(mergeOutcomeText(en, failure(true), "develop")).toContain("contains a merge commit");
        expect(mergeOutcomeText(en, failure(false), "develop")).toMatch(/^GitHub cannot replay its commits on develop/);
        const merge = buildValidateSteps(en, {
            plan: null,
            record: failure(false),
            cleanup: null,
            headref: "feature/2-x",
            baseref: "develop",
        }).find((s) => s.id === "merge");
        expect(merge.state).toBe("failed");
        expect(merge.error).toBe(Raw);
    });

    it("tells the agent it is asked for this reason, and not on a conflict", async () => {
        const asked: boolean[] = [];
        const host = {
            rebase: {
                ask: async (cannot?: boolean) => {
                    asked.push(cannot);
                    return null;
                },
                asked: () => null,
            },
        };
        await makeModel({ plan: refused(false), host }).askRebase();
        await makeModel({ plan: conflictPlan(), host }).askRebase();
        expect(asked).toEqual([true, false]);
    });
});
