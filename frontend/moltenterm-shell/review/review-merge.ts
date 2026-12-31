// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Validate's plan sheet, the pure part (FR-REV-012, DS-REV-010): when Merge can be clicked and why not, and which merge
// and cleanup the sheet shows. wavesrv decides again on the click; the sheet only reflects the plan. The steps
// themselves are review-stepper.ts.

import { t } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import type { ReviewCleanupResult } from "./review-cleanup";
import { ReviewMergeMethod, ReviewMergePlan, ReviewMergeRecord, ReviewMergeState, ReviewStackedPr } from "./review-client";
import { blockingText, checkDetail, listNames, prList } from "./review-stepper";

const RunningStates: ReviewMergeState[] = ["checking", "updating", "waitingci", "merging", "queued"];

// must match mergeErrorPrefix and MergeErr… in pkg/molten/review/merge.go
const MergeErrorRe = /molten-review-merge:(running|stale|old|blocked|confirm|nomerge|method|cannotrebase)/;

// rebaseRefused (#2946): the method picked is a rebase, and GitHub cannot rebase the branch. The
// sheet then offers another method; Merge waits for one.
export function rebaseRefused(plan: ReviewMergePlan, method?: ReviewMergeMethod): boolean {
    return !!plan?.cannotrebase && !plan.queue && chosenMethod(plan, method) === "rebase";
}

// stackedBases (#2953): the open PRs the plan's branch is built on, as the group merge reads them; merged alone it would
// bring their commits with it, so the sheet holds Merge and offers both in order, or the other one.
export function stackedBases(plan: ReviewMergePlan): ReviewStackedPr[] {
    return plan?.stacked ?? [];
}

// stackedText: the sentence the sheet says of a PR built on an open one; "" when it is not.
export function stackedText(plan: ReviewMergePlan): string {
    const bases = stackedBases(plan);
    if (bases.length === 0) {
        return "";
    }
    return t("review.validate.stacked.sentence", {
        number: plan.number,
        prs: prList(t, bases.map((b) => b.number)),
        base: plan.baseref,
    });
}

// stackedGroup: the PRs Merge both in order hands to the group merge, the bases first.
export function stackedGroup(plan: ReviewMergePlan): number[] {
    return [...stackedBases(plan).map((b) => b.number), plan.number];
}

// stackedMergeLabel: Merge both in order, or all of them when the branch is built on more than one.
export function stackedMergeLabel(plan: ReviewMergePlan): string {
    const count = stackedGroup(plan).length;
    return count > 2 ? t("review.validate.stacked.mergeAll", { count }) : t("review.validate.stacked.mergeBoth");
}

export function mergeRunning(record: ReviewMergeRecord): boolean {
    return record != null && RunningStates.includes(record.state);
}

// The record the sheet shows: a merge still running wherever it was started, else the one this plan started.
export function sheetRecord(record: ReviewMergeRecord, planid: string): ReviewMergeRecord {
    if (record == null) {
        return null;
    }
    if (mergeRunning(record) || (planid != null && record.planid === planid)) {
        return record;
    }
    return null;
}

// queuesOnClick: the plan waits only for the CI, so the click validates the PR into the merge queue, which merges it
// once green (FR-REV-026), instead of merging now.
export function queuesOnClick(plan: ReviewMergePlan): boolean {
    return plan != null && !plan.canmerge && !!plan.canqueue;
}

// releaseConfirms: a release pull request merged without a merge commit asks first, never refused (#2562): its release
// branch's history would not reach the base. A merge queue sets its own method. method: the sheet's, else the plan's.
export function releaseConfirms(plan: ReviewMergePlan, method?: ReviewMergeMethod): boolean {
    if (plan?.release == null || plan.queue) {
        return false;
    }
    return chosenMethod(plan, method) !== "merge";
}

// What the developer confirms before Merge: the plan's warnings, and a release pull request's method (#2562).
export function needsConfirmation(plan: ReviewMergePlan, method?: ReviewMergeMethod): boolean {
    return (plan?.warnings ?? []).length > 0 || releaseConfirms(plan, method);
}

// Merge is clickable when the plan allows it (now, or once the CI is green), its warnings are confirmed and no merge of
// the PR is running (AC4).
export function canClickMerge(
    plan: ReviewMergePlan,
    override: boolean,
    record: ReviewMergeRecord,
    method?: ReviewMergeMethod
): boolean {
    if (plan == null || !(plan.canmerge || plan.canqueue) || mergeRunning(record) || rebaseRefused(plan, method)) {
        return false;
    }
    return !needsConfirmation(plan, method) || override;
}

// overrideText is the confirmation the developer ticks to merge despite the plan's warnings: red checks GitHub does
// not require are named there (#943), since they are why a PR GitHub would merge asks first. A release pull request
// merged without a merge commit says why it asks (#2562).
export function overrideText(plan: ReviewMergePlan, method?: ReviewMergeMethod): string {
    const release = releaseConfirms(plan, method)
        ? t("review.validate.release.confirm", {
              method: t(`reviews.batch.method.${chosenMethod(plan, method)}`),
              base: plan.baseref,
          })
        : "";
    if (release && (plan.warnings ?? []).length === 0) {
        return release;
    }
    const ci = plan?.checks?.find((c) => c.id === "ci");
    const warnings =
        ci?.code !== "failingoptional" || !(plan.warnings ?? []).includes("ci")
            ? t("review.validate.mergeAnyway")
            : t("review.validate.validateAnyway", { names: listNames(t, ci.names ?? []) });
    return release ? `${release} ${warnings}` : warnings;
}

// releaseMethodNote: a release pull request in a repository that allows no merge commit (#2562): the sheet says so and
// points to molten release sync-back; "" otherwise.
export function releaseMethodNote(plan: ReviewMergePlan): string {
    if (plan?.release == null || plan.queue || (plan.methods ?? []).includes("merge")) {
        return "";
    }
    return t("review.validate.release.noMergeCommit", { base: plan.baseref });
}

// releaseRepairText: a sync-back merged without a merge commit (#2562): its release commit is not part of the base's
// history, so the branches diverge; the repair is a new sync-back merged with a merge commit. "" otherwise.
export function releaseRepairText(record: ReviewMergeRecord, baseref: string): string {
    if (record?.state !== "merged" || record.release !== "syncback" || record.method === "merge") {
        return "";
    }
    return t("review.validate.release.repair", {
        method: t(`reviews.batch.method.${methodOrRebase(record.method)}`),
        base: baseref,
    });
}

function methodOrRebase(method: string): ReviewMergeMethod {
    return method === "merge" || method === "squash" ? method : "rebase";
}

// Why Merge is disabled, as its tooltip and the line under the steps say.
export function mergeDisabledReason(
    plan: ReviewMergePlan,
    override: boolean,
    record: ReviewMergeRecord,
    method?: ReviewMergeMethod
): string {
    if (plan == null) {
        return t("review.merge.reading");
    }
    if (mergeRunning(record)) {
        return t("review.merge.running");
    }
    if (!plan.canmerge && !plan.canqueue) {
        if (plan.greenonly) {
            return t("review.validate.greenOnly");
        }
        return blockingText(
            t,
            plan.checks.find((c) => c.id === plan.blocking),
            plan.baseref
        );
    }
    if (rebaseRefused(plan, method)) {
        return t(plan.mergecommit ? "review.validate.cannotRebase" : "review.validate.cannotReplay", {
            base: plan.baseref,
        });
    }
    if (needsConfirmation(plan, method) && !override) {
        return t("review.merge.confirmWarnings");
    }
    return "";
}

// mergeWaitingText: Merge is disabled only because a check is still running (the CI, GitHub computing), so the line
// under the steps says what it waits for instead of reading as a failure (#925); "" otherwise.
export function mergeWaitingText(plan: ReviewMergePlan, record: ReviewMergeRecord): string {
    if (plan == null || plan.canmerge || mergeRunning(record)) {
        return "";
    }
    const check = plan.checks.find((c) => c.id === plan.blocking);
    if (check?.state !== "pending") {
        return "";
    }
    if (check.id === "ci") {
        return t("review.validate.mergeWaitsCi", { detail: checkDetail(t, check) });
    }
    return t("review.validate.mergeWaits", { reason: blockingText(t, check, plan.baseref) });
}

// chosenMethod is the method the merge uses: the one picked in the sheet while the plan allows it, else the plan's
// default (#673). Plans made before #673 had no methods: a rebase.
export function chosenMethod(plan: ReviewMergePlan, picked: ReviewMergeMethod): ReviewMergeMethod {
    const methods = plan?.methods ?? [];
    if (picked != null && methods.includes(picked)) {
        return picked;
    }
    return plan?.method ?? methods[0] ?? "rebase";
}

// mergeMethodNotes is what a sheet says under its merge method (#957): that the method is the repository's default
// (or becomes it), that a merge queue sets it, and which remembered method GitHub no longer allows. A release pull
// request's method is the release's, never the repository's default (#2562).
export function mergeMethodNotes(
    defaultMethod: ReviewMergeMethod,
    chosen: ReviewMergeMethod,
    refused: ReviewMergeMethod,
    queue: boolean,
    release?: boolean,
    usual?: boolean
): { hint: string; refused: string } {
    if (release && !queue) {
        return { hint: t("review.validate.release.hint"), refused: "" };
    }
    const method = t(`review.validate.method.${chosen}`);
    const refusedText =
        refused != null && refused !== chosen
            ? t("review.validate.methodRefused", { refused: t(`review.validate.method.${refused}`), method })
            : "";
    if (queue) {
        return { hint: t("review.validate.methodQueue", { method }), refused: refusedText };
    }
    const defaultHint = usual ? t("review.validate.methodUsual") : t("review.validate.methodDefault");
    const hint = chosen === defaultMethod ? defaultHint : t("review.validate.methodNewDefault");
    return { hint, refused: refusedText };
}

export function mergeButtonLabel(plan: ReviewMergePlan, method: ReviewMergeMethod): string {
    if (queuesOnClick(plan)) {
        return t("review.merge.button.whenGreen");
    }
    if (plan?.queue) {
        return t("review.merge.button.queue");
    }
    if (plan?.behind) {
        return t("review.merge.updateThenMerge");
    }
    return t(`review.merge.button.${method ?? "rebase"}`);
}

// validateErrorText is what the sheet says for a refused command: wavesrv's codes in the interface's language, any other
// error (gh, git) as it came.
export function validateErrorText(error: string): string {
    const match = MergeErrorRe.exec(error ?? "");
    if (match == null) {
        return serverErrorText(error);
    }
    return t(`review.validate.error.${match[1]}`);
}

// The wait can be stopped only before the merge call, or while a merge queue holds the PR (it then stays in the queue):
// GitHub's merge is not undone.
export function canCancelMerge(record: ReviewMergeRecord): boolean {
    return record != null && ["updating", "waitingci", "queued"].includes(record.state);
}

// mergeCleanup is the cleanup the merge ran, from the review store: none before the merge, and never an older run
// (a cleanup started by hand before this merge).
export function mergeCleanup(record: ReviewMergeRecord, cleanup: ReviewCleanupResult): ReviewCleanupResult {
    if (record?.state !== "merged" || cleanup == null || cleanup.startedat < record.startedat) {
        return null;
    }
    return cleanup;
}
