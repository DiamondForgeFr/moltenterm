// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { errorPhrase, wordPhrase } from "../i18n/phrase";
import {
    blockedReasons,
    ciLabel,
    investigateBlockers,
    isReviewable,
    markReadyError as markReadyPhrase,
    mergeableNow,
    mergeLabel,
    mergeLabelOf,
    navigableRows,
    nextRow,
    rebaseOutcome as outcomeOf,
    prBlockers,
    railCountText,
    rebaseAskKey,
    rebaseAskShown,
    reportLabel,
    reviewAriaLabel,
    reviewCounts,
    reviewHeadline,
    ReviewPr,
    ReviewsAnswer,
    reviewsEmptyState,
    reviewsRailLabel,
    reviewsRetryIsPrimary,
    splitReviews,
    validateBlocked,
} from "./reviews-model";
import { ReviewsModel } from "./reviews-store";

// The outcome with its text worded, as a row shows it (#1058).
function rebaseOutcome(
    result: Parameters<typeof outcomeOf>[0],
    error?: string,
    what?: Parameters<typeof outcomeOf>[2]
) {
    const outcome = outcomeOf(result, error == null ? null : errorPhrase(error), what);
    return outcome == null ? outcome : { ...outcome, text: wordPhrase(outcome.text) };
}

function markReadyError(result: Parameters<typeof markReadyPhrase>[0], error?: string): string {
    return wordPhrase(markReadyPhrase(result, error == null ? null : errorPhrase(error)));
}

function pr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `PR ${number}`,
        url: `https://github.com/a/b/pull/${number}`,
        branch: `feature/${number}-x`,
        base: "develop",
        createdat: "2026-10-10T10:00:00Z",
        updatedat: "2026-10-12T10:00:00Z",
        merge: "clean",
        ci: { state: "none", success: 0, failure: 0, pending: 0, checks: [] },
        report: { state: "unknown" },
        unpublished: 0,
        ...extra,
    };
}

function answer(extra: Partial<ReviewsAnswer> = {}): ReviewsAnswer {
    return {
        dir: "/p",
        state: "ok",
        target: "develop",
        ready: [pr(1), pr(2)],
        drafts: [pr(3, { draft: true })],
        ...extra,
    };
}

describe("reviews model", () => {
    it("words the merge states of FR-REV-001-AC2 and #683", () => {
        expect(mergeLabel("clean", "develop")).toMatchObject({ label: "ready to merge", tone: "success" });
        expect(mergeLabel("behind", "develop")).toMatchObject({
            label: "behind develop: GitHub updates it",
            tone: "neutral",
        });
        expect(mergeLabel("conflicts", "develop")).toMatchObject({ label: "conflicts with develop", tone: "pending" });
        expect(mergeLabel("blocked", "develop")).toMatchObject({ label: "blocked", tone: "failure" });
        expect(mergeLabel("unknown", "develop")).toMatchObject({ label: "checking…", tone: "neutral" });
        // #1059: GitHub's UNSTABLE while checks still run reads as running, never as failing.
        expect(mergeLabel("running", "develop")).toMatchObject({ label: "checks running", tone: "neutral" });
        expect(mergeLabel("failing", "develop")).toMatchObject({ label: "checks failing", tone: "failure" });
    });

    it("says why a row's Validate cannot open the sheet (#683 AC1)", () => {
        const failing = { state: "failure" as const, success: 1, failure: 2, pending: 0, checks: [] };
        const running = { state: "pending" as const, success: 0, failure: 0, pending: 1, checks: [] };
        expect(validateBlocked(pr(1))).toBe("");
        expect(validateBlocked(pr(1, { merge: "behind" }))).toBe("");
        expect(validateBlocked(pr(1, { merge: "unknown", ci: running }))).toBe("");
        expect(validateBlocked(pr(1, { merge: "conflicts" }))).toBe("Conflicts with develop: ask for a rebase first.");
        expect(validateBlocked(pr(1, { merge: "blocked" }))).toContain("GitHub blocks the merge");
        expect(validateBlocked(pr(1, { draft: true, merge: "conflicts" }))).toContain("Draft");
    });

    it("never blocks Validate on red checks GitHub does not require (#943)", () => {
        const failing = { state: "failure" as const, success: 1, failure: 1, pending: 0, checks: [] };
        // PR #938's case: GitHub says UNSTABLE, the only red check is not required.
        expect(validateBlocked(pr(1, { merge: "failing", ci: failing }))).toBe("");
        expect(validateBlocked(pr(1, { merge: "clean", ci: failing }))).toBe("");
        expect(validateBlocked(pr(1, { merge: "blocked", ci: failing }))).toContain("GitHub blocks the merge");
        expect(validateBlocked(pr(1, { merge: "conflicts", ci: failing }))).toBe(
            "Conflicts with develop: ask for a rebase first."
        );
    });

    it("keeps a rebase asked until the PR's head changes (#683 AC3)", () => {
        const ask = { name: "Jérôme", head: "aaa", at: 1 };
        expect(rebaseAskKey("/p", 4)).toBe("/p#4");
        expect(rebaseAskShown(ask, pr(4, { headoid: "aaa" }))).toBe(true);
        expect(rebaseAskShown(ask, pr(4, { headoid: "bbb" }))).toBe(false);
        expect(rebaseAskShown(null, pr(4, { headoid: "aaa" }))).toBe(false);
    });

    it("routes Ask for a rebase's answer (#683 AC2)", () => {
        expect(rebaseOutcome({ status: "sent", firstname: "Jérôme", agentname: "Codex" })).toMatchObject({
            kind: "asked",
            name: "Jérôme",
            text: "Rebase asked to Jérôme.",
        });
        expect(rebaseOutcome({ status: "started", agentname: "Claude Code" })).toMatchObject({
            kind: "asked",
            name: "Claude Code",
        });
        expect(rebaseOutcome({ status: "typed", firstname: "Rita" })).toMatchObject({ kind: "asked", note: true });
        expect(rebaseOutcome({ status: "offer", branch: "feature/4-x" })).toMatchObject({
            kind: "offer",
            text: "No agent works on feature/4-x. Start one with the rebase brief?",
        });
        expect(
            rebaseOutcome({
                status: "busy",
                reason: "agentbusy",
                agentstate: "working",
                firstname: "Rita",
                branch: "b",
            })
        ).toMatchObject({ kind: "info", text: "Rita is working on b." });
        // The busy agent's terminal comes with it (#1062): the card offers to hand it the task after its own.
        expect(
            rebaseOutcome({
                status: "busy",
                reason: "agentbusy",
                agentstate: "working",
                firstname: "Rita",
                blockid: "blk-rita",
                branch: "b",
            }).busy
        ).toEqual({ blockId: "blk-rita", name: "Rita" });
        expect(
            rebaseOutcome({ status: "busy", reason: "agentbusy", agentstate: "waiting", firstname: "Rita" }).text
        ).toContain("waiting for your answer");
        expect(rebaseOutcome({ status: "noagent", worktree: "/x/work-4", briefpath: "/d/b.md" }).text).toContain(
            "work-4"
        );
        expect(rebaseOutcome({ status: "failed", reason: "maincheckout", branch: "b" }).kind).toBe("failed");
        expect(rebaseOutcome(null, "boom")).toMatchObject({
            kind: "failed",
            text: "The rebase could not be asked: boom",
        });
        expect(rebaseOutcome(null)).toBeNull();
    });

    // #2145 AC-2 (FR-REV-022 AC22): a hand-off wavesrv found out of date sent nothing; the card says why, with the head
    // GitHub has, and offers no queue behind anybody.
    it("says a hand-off was not sent because the PR changed (#2145)", () => {
        const head = "02d4ec6760000000000000000000000000000bbb";
        const moved = rebaseOutcome({ status: "stale", reason: "headmoved", head });
        expect(moved).toMatchObject({ kind: "info", stale: true });
        expect(moved.text).toBe(
            "This pull request moved on since the card was drawn (its head is now 02d4ec6): nothing was sent. The card is reading it again."
        );
        expect(moved.busy).toBeUndefined();
        expect(rebaseOutcome({ status: "stale", reason: "problemgone", head }, undefined, "finish").text).toBe(
            "What this asked for is no longer true on GitHub (the pull request is at 02d4ec6): nothing was sent. The card is reading it again."
        );
        expect(rebaseOutcome({ status: "stale", reason: "prclosed", head }, undefined, "investigate")).toMatchObject({
            kind: "info",
            stale: true,
            text: "This pull request is no longer open: nothing was sent.",
        });
    });

    // #2145 AC-3: the same task for the same head is already handled; the card says who has it, and queues nothing.
    it("says who already has a hand-off for the head (#2145)", () => {
        const head = "02d4ec6760000000000000000000000000000bbb";
        const held = rebaseOutcome({
            status: "busy",
            reason: "alreadyhanded",
            firstname: "Arthur",
            blockid: "blk-arthur",
            head,
            handedat: 1000,
        });
        expect(held).toMatchObject({
            kind: "info",
            text: "Arthur already has this for the head 02d4ec6: nothing more was sent.",
        });
        expect(held.busy).toBeUndefined();
        expect(held.stale).toBeFalsy();
        expect(rebaseOutcome({ status: "busy", reason: "alreadyhanded", head }).text).toBe(
            "An agent already has this for the head 02d4ec6: nothing more was sent."
        );
    });

    // #2589, FR-REV-036 AC14: Analyze and resolve on a pull request whose only failure is the shared scan a fix covers.
    it("says there is nothing to resolve when every failing check is the scan a security fix covers", () => {
        const covered = rebaseOutcome(
            { status: "failed", reason: "securitycovered", message: "English detail" },
            undefined,
            "investigate"
        );
        expect(covered).toMatchObject({ kind: "info" });
        expect(covered.text).toContain("security fix covers them");
        expect(covered.text).toContain("nothing to resolve here");
        expect(covered.text).not.toContain("English detail");
    });

    it("keeps the line a stale hand-off left on its card until the card is asked again (#2145)", () => {
        const model = ReviewsModel.getInstance();
        const key = rebaseAskKey("/p", 4);
        const stale = outcomeOf({ status: "stale", reason: "headmoved", head: "0123456789abcdef" });
        model.noteTask("/p", pr(4), "rebase", stale);
        expect(wordPhrase(globalStore.get(model.staleAtom)[key])).toContain("moved on");
        expect(globalStore.get(model.rebaseAsksAtom)[key]).toBeUndefined();
        model.noteTask("/p", pr(4), "rebase", outcomeOf({ status: "sent", firstname: "Rita" }));
        expect(globalStore.get(model.staleAtom)[key]).toBeUndefined();
        expect(globalStore.get(model.rebaseAsksAtom)[key]).toMatchObject({ name: "Rita", kind: "rebase" });
    });

    it("sums the checks, failing first", () => {
        const ci = {
            state: "failure" as const,
            success: 3,
            failure: 1,
            pending: 2,
            checks: [
                { name: "build", state: "failure" as const },
                { name: "local-ci", state: "success" as const, local: true },
            ],
        };
        expect(ciLabel(ci)).toMatchObject({ label: "CI: build failed", tone: "failure" });
        expect(ciLabel(ci).title).toContain("local-ci: passed");
        expect(ciLabel(ci).title).toContain("build: failed");
        expect(ciLabel(pr(1).ci)).toMatchObject({ label: "no checks", tone: "neutral" });
        const running = {
            state: "pending" as const,
            success: 3,
            failure: 0,
            pending: 2,
            checks: [{ name: "Backend", state: "pending" as const }],
        };
        expect(ciLabel(running)).toMatchObject({ label: "CI 2 running, 3 passed", tone: "pending" });
    });

    // #797: the chip names the failed checks, the first two, then how many more.
    it("names the failed checks on the chip", () => {
        const failed = (names: string[]) => ({
            state: "failure" as const,
            success: 4,
            failure: names.length,
            pending: 0,
            checks: [
                ...names.map((name) => ({ name, state: "failure" as const })),
                { name: "Frontend", state: "success" as const },
            ],
        });
        expect(ciLabel(failed(["Backend"])).label).toBe("CI: Backend failed");
        expect(ciLabel(failed(["Backend", "Required gate"])).label).toBe("CI: Backend, Required gate failed");
        expect(ciLabel(failed(["A", "B", "C", "D"])).label).toBe("CI: A, B +2 failed");
    });

    // #797: blocked says why: failed and running checks, a conflict, the review decision, else a branch rule.
    it("explains a blocked merge", () => {
        const ci = {
            state: "failure" as const,
            success: 1,
            failure: 1,
            pending: 1,
            checks: [
                { name: "Backend", state: "failure" as const, runid: 9, jobid: 1 },
                { name: "Perf", state: "pending" as const },
            ],
        };
        const blocked = pr(1, { merge: "blocked", ci, reviewdecision: "REVIEW_REQUIRED" });
        expect(blockedReasons(blocked)).toEqual([
            "Backend failed",
            "checks still running: Perf",
            "an approving review is required",
        ]);
        expect(mergeLabelOf(blocked)).toMatchObject({
            label: "blocked",
            tone: "failure",
            title: "GitHub blocks the merge: Backend failed; checks still running: Perf; an approving review is required.",
        });
        expect(validateBlocked(blocked)).toBe(mergeLabelOf(blocked).title);
        expect(blockedReasons(pr(1, { merge: "blocked", reviewdecision: "CHANGES_REQUESTED" }))).toEqual([
            "changes were requested",
        ]);
        expect(blockedReasons(pr(1, { merge: "blocked" }))).toEqual([
            "a branch rule (a required check or review) is not met",
        ]);
        expect(mergeLabelOf(pr(1, { merge: "clean" })).title).toBe(mergeLabel("clean", "develop").title);
    });

    it("words an investigation's outcome (#797)", () => {
        expect(rebaseOutcome({ status: "sent", firstname: "Rita" }, null, "investigate")).toMatchObject({
            kind: "asked",
            note: true,
            text: "Rita analyzes and resolves what blocks the pull request: a notification tells you when nothing fails any more or if it needs you.",
        });
        expect(rebaseOutcome(null, "boom", "investigate").text).toBe("Analyze and resolve could not be asked: boom");
        expect(rebaseOutcome({ status: "sent", firstname: "Rita" }).note).toBeFalsy();
    });

    it("says where the test report is, or that it is missing", () => {
        expect(reportLabel({ state: "present", url: "u", where: "ticket" })).toMatchObject({
            label: "test report",
            tone: "success",
        });
        expect(reportLabel({ state: "present", where: "ticket" }).title).toContain("ticket");
        expect(reportLabel({ state: "missing" })).toMatchObject({ label: "no test report", tone: "pending" });
        expect(reportLabel({ state: "unknown" }).tone).toBe("neutral");
    });

    it("a report a project without SaaSFoundry does not ask for blocks nothing (#2701)", () => {
        expect(reportLabel({ state: "optional" })).toMatchObject({
            label: "no test report",
            tone: "neutral",
            title: "No test report on the pull request or its ticket. This project does not ask for one.",
        });
        const optional = pr(5, { report: { state: "optional" } });
        expect(prBlockers(optional)).toEqual([]);
        expect(investigateBlockers(optional).noreport).toBeUndefined();
        const missing = pr(6, { report: { state: "missing" } });
        expect(prBlockers(missing)).toEqual([{ kind: "report" }]);
        expect(investigateBlockers(missing).noreport).toBe(true);
    });

    it("shows the ticket and its title first, else the PR's title", () => {
        expect(reviewHeadline(pr(5, { ticket: 579, tickettitle: "Reviews view" }))).toEqual({
            ticket: "#579",
            title: "Reviews view",
        });
        expect(reviewHeadline(pr(5, { ticket: 579 }))).toEqual({ ticket: "#579", title: "PR 5" });
        expect(reviewHeadline(pr(5))).toEqual({ ticket: "", title: "PR 5" });
        expect(reviewAriaLabel(pr(5, { ticket: 9, unpublished: 2 }))).toContain("2 unpublished comments");
    });

    it("explains the GitHub states of FR-REV-001-AC4", () => {
        expect(reviewsEmptyState(answer({ state: "nogh" })).title).toContain("not installed");
        expect(reviewsEmptyState(answer({ state: "loggedout" })).hint).toContain("gh auth login");
        expect(reviewsEmptyState(answer({ state: "norepo" })).title).toContain("no GitHub remote");
        expect(reviewsEmptyState(answer({ state: "error", message: "boom" })).details).toBe("boom");
        expect(reviewsEmptyState(answer())).toBeNull();
    });

    it("offers a primary retry only where a retry alone can succeed (#744)", () => {
        expect(reviewsRetryIsPrimary(answer({ state: "error", message: "boom" }))).toBe(true);
        for (const state of ["nogh", "loggedout", "norepo"] as const) {
            expect(reviewsRetryIsPrimary(answer({ state }))).toBe(false);
        }
    });

    it("walks the ready rows, and the drafts once their group is open", () => {
        expect(navigableRows(splitReviews(answer()), false).map((r) => r.number)).toEqual([1, 2]);
        const rows = navigableRows(splitReviews(answer()), true);
        expect(rows.map((r) => r.number)).toEqual([1, 2, 3]);
        expect(nextRow(rows, null, "ArrowDown")).toBe(1);
        expect(nextRow(rows, 1, "ArrowDown")).toBe(2);
        expect(nextRow(rows, 3, "ArrowDown")).toBe(3);
        expect(nextRow(rows, 2, "ArrowUp")).toBe(1);
        expect(nextRow(rows, 2, "End")).toBe(3);
        expect(nextRow(rows, 2, "Home")).toBe(1);
        expect(nextRow([], 2, "Home")).toBeNull();
    });

    it("splits drafts from the PRs waiting for review (#687 AC1)", () => {
        const split = splitReviews(answer());
        expect(split.ready.map((r) => r.number)).toEqual([1, 2]);
        expect(split.drafts.map((r) => r.number)).toEqual([3]);
        expect(splitReviews(null)).toEqual({ ready: [], drafts: [] });
        expect(splitReviews(answer({ ready: undefined, drafts: undefined }))).toEqual({ ready: [], drafts: [] });
    });

    it("moves a draft marked ready here until a newer GitHub read (#687 AC3)", () => {
        const a = answer({
            githubat: 1000,
            ready: [pr(1, { updatedat: "2026-10-12T10:00:00Z" }), pr(2, { updatedat: "2026-10-10T10:00:00Z" })],
            drafts: [pr(3, { draft: true, updatedat: "2026-10-11T10:00:00Z" }), pr(4, { draft: true })],
        });
        const moved = splitReviews(a, { [rebaseAskKey("/p", 3)]: 2000 });
        expect(moved.ready.map((r) => r.number)).toEqual([1, 3, 2]);
        expect(moved.ready.find((r) => r.number === 3).draft).toBe(false);
        expect(moved.drafts.map((r) => r.number)).toEqual([4]);
        // GitHub read after the click still says draft (converted back): GitHub wins.
        expect(
            splitReviews({ ...a, githubat: 3000 }, { [rebaseAskKey("/p", 3)]: 2000 }).drafts.map((r) => r.number)
        ).toEqual([3, 4]);
        // Another project's mark moves nothing.
        expect(splitReviews(a, { [rebaseAskKey("/q", 3)]: 2000 }).drafts.map((r) => r.number)).toEqual([3, 4]);
    });

    it("words Mark ready for review's failures in plain words (#687 AC4)", () => {
        expect(markReadyError({ status: "ready" })).toBe("");
        expect(markReadyError({ status: "failed", reason: "closed" })).toContain("closed");
        expect(markReadyError({ status: "failed", reason: "permission" })).toContain("cannot change");
        expect(markReadyError({ status: "failed", reason: "auth" })).toContain("gh auth login");
        expect(markReadyError({ status: "failed", reason: "notfound" })).toContain("does not know");
        expect(markReadyError({ status: "failed", reason: "nogh" })).toContain("not installed");
        expect(markReadyError({ status: "failed", reason: "error", message: "boom" })).toContain("boom");
        expect(markReadyError(null, "timeout")).toContain("timeout");
        expect(validateBlocked(pr(3, { draft: true }))).toBe("Draft: mark it ready for review first.");
    });

    it("offers Review in Mission Control on the PRs the view lists", () => {
        expect(isReviewable({ baseRefName: "develop" }, "develop")).toBe(true);
        expect(isReviewable({ baseRefName: "main" }, "develop")).toBe(false);
        expect(isReviewable({ baseRefName: "develop", isCrossRepository: true }, "develop")).toBe(false);
        expect(isReviewable({ baseRefName: "develop" }, "")).toBe(false);
    });

    it("counts the PRs waiting for review and those ready to merge for the rail (#688 AC1, AC3)", () => {
        const green = { state: "success" as const, success: 2, failure: 0, pending: 0, checks: [] };
        const running = { state: "pending" as const, success: 0, failure: 0, pending: 1, checks: [] };
        const failing = { state: "failure" as const, success: 0, failure: 1, pending: 0, checks: [] };
        const a = answer({
            githubat: 1000,
            ready: [
                pr(1, { ci: green }),
                pr(2, { merge: "conflicts" }),
                pr(5, { ci: running }),
                pr(6, { ci: failing }),
                pr(7, { merge: "behind" }),
            ],
            drafts: [pr(3, { draft: true }), pr(4, { draft: true })],
        });
        expect(reviewCounts(a)).toEqual({ toreview: 4, mergeable: 1, drafts: 2 });
        // A draft marked ready here counts at once (#687), mergeable when GitHub found it clean, and leaves the drafts.
        expect(reviewCounts(a, { [rebaseAskKey("/p", 3)]: 2000 })).toEqual({ toreview: 4, mergeable: 2, drafts: 1 });
        expect(reviewCounts(a, { [rebaseAskKey("/p", 3)]: 500 })).toEqual({ toreview: 4, mergeable: 1, drafts: 2 });
        expect(mergeableNow(pr(9))).toBe(true);
        expect(mergeableNow(pr(9, { draft: true }))).toBe(false);
        for (const state of ["nogh", "loggedout", "norepo", "error", ""] as const) {
            expect(reviewCounts(answer({ state }))).toEqual({ toreview: 0, mergeable: 0, drafts: 0 });
        }
        expect(reviewCounts(null)).toEqual({ toreview: 0, mergeable: 0, drafts: 0 });
    });

    it("splits the PRs waiting for review into two counts that add up to them (#775 AC1, AC2)", () => {
        const failing = { state: "failure" as const, success: 0, failure: 1, pending: 0, checks: [] };
        const waiting = (total: number, mergeable: number) =>
            answer({
                ready: Array.from({ length: total }, (_, i) =>
                    i < mergeable ? pr(i + 1) : pr(i + 1, i % 2 ? { merge: "conflicts" } : { ci: failing })
                ),
            });
        expect(reviewCounts(waiting(9, 4))).toEqual({ toreview: 5, mergeable: 4, drafts: 1 });
        expect(reviewCounts(waiting(13, 11))).toEqual({ toreview: 2, mergeable: 11, drafts: 1 });
        expect(reviewCounts(waiting(4, 4))).toEqual({ toreview: 0, mergeable: 4, drafts: 1 });
    });

    it("words the rail's counts with plurals and shows real numbers up to 99 (#688 AC1, #775 AC2, AC3)", () => {
        expect(reviewsRailLabel({ toreview: 0, mergeable: 0, drafts: 0 })).toBe(
            "Integration · pull requests waiting for your review"
        );
        expect(reviewsRailLabel({ toreview: 5, mergeable: 4, drafts: 0 })).toBe(
            "Integration — 5 to review, 4 ready to merge"
        );
        expect(reviewsRailLabel({ toreview: 1, mergeable: 0, drafts: 0 })).toBe("Integration — 1 to review");
        expect(reviewsRailLabel({ toreview: 0, mergeable: 1, drafts: 0 })).toBe("Integration — 1 ready to merge");
        expect(reviewsRailLabel({ toreview: 2, mergeable: 11, drafts: 0 })).toBe(
            "Integration — 2 to review, 11 ready to merge"
        );
        expect(railCountText(1)).toBe("1");
        expect(railCountText(150)).toBe("99+");
    });

    it("counts the open drafts and adds them to the rail's label (#934)", () => {
        const drafts = (n: number) =>
            answer({ ready: [], drafts: Array.from({ length: n }, (_, i) => pr(i + 1, { draft: true })) });
        expect(reviewCounts(drafts(3))).toEqual({ toreview: 0, mergeable: 0, drafts: 3 });
        expect(reviewCounts({ ...drafts(3), state: "error" })).toEqual({ toreview: 0, mergeable: 0, drafts: 0 });
        expect(reviewsRailLabel({ toreview: 2, mergeable: 1, drafts: 3 })).toBe(
            "Integration — 2 to review, 1 ready to merge, 3 drafts"
        );
        expect(reviewsRailLabel({ toreview: 0, mergeable: 0, drafts: 1 })).toBe("Integration — 1 draft");
        expect(reviewsRailLabel({ toreview: 1, mergeable: 0, drafts: 12 })).toBe(
            "Integration — 1 to review, 12 drafts"
        );
        expect(railCountText(11)).toBe("11");
        expect(railCountText(99)).toBe("99");
        expect(railCountText(100)).toBe("99+");
    });

    describe("in French", () => {
        beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
        afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

        it("words the rail's counts (#775 AC3)", () => {
            expect(reviewsRailLabel({ toreview: 5, mergeable: 4, drafts: 0 })).toBe(
                "Intégration — 5 à relire, 4 prêtes à fusionner"
            );
            expect(reviewsRailLabel({ toreview: 1, mergeable: 1, drafts: 0 })).toBe(
                "Intégration — 1 à relire, 1 prête à fusionner"
            );
            expect(reviewsRailLabel({ toreview: 0, mergeable: 11, drafts: 0 })).toBe(
                "Intégration — 11 prêtes à fusionner"
            );
            expect(reviewsRailLabel({ toreview: 2, mergeable: 1, drafts: 3 })).toBe(
                "Intégration — 2 à relire, 1 prête à fusionner, 3 brouillons"
            );
            expect(reviewsRailLabel({ toreview: 0, mergeable: 0, drafts: 1 })).toBe("Intégration — 1 brouillon");
        });

        it("words the stale and the already handed hand-offs (#2145)", () => {
            const head = "02d4ec6760000000000000000000000000000bbb";
            expect(rebaseOutcome({ status: "stale", reason: "headmoved", head }).text).toBe(
                "Cette pull request a avancé depuis l'affichage de la carte (sa tête est maintenant 02d4ec6) : rien n'a été envoyé. La carte la relit."
            );
            expect(rebaseOutcome({ status: "busy", reason: "alreadyhanded", firstname: "Arthur", head }).text).toBe(
                "Arthur a déjà cette demande pour la tête 02d4ec6 : rien n'a été envoyé de plus."
            );
        });

        it("names a failed check and why the merge is blocked (#797)", () => {
            const ci = {
                state: "failure" as const,
                success: 5,
                failure: 1,
                pending: 0,
                checks: [{ name: "Backend", state: "failure" as const }],
            };
            expect(ciLabel(ci).label).toBe("CI\u00a0: Backend en échec");
            expect(mergeLabelOf(pr(1, { merge: "blocked", ci })).title).toBe(
                "GitHub bloque la fusion\u00a0: Backend en échec."
            );
        });
    });
});
