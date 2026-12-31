// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge queue (FR-REV-026, #912), which the batch merge feeds (FR-REV-025), the window's side: the confirmation
// modal's order (the suggested merge order of the selected PRs, #781), the order sent each time PRs join, the banner
// over the Reviews list and the marks on the rows, all drawn from the queue wavesrv publishes
// (pkg/molten/review/batch.go). Pure, so it is tested without a window.

import { t, tCount } from "../i18n/i18n";
import type { ReviewMergeMethod, ReviewMergeMethods } from "../review/review-client";
import { Forecast } from "./reviews-forecast-model";
import { ReviewPr, Tone } from "./reviews-model";
import {
    FirstInOrder,
    MergeOrder,
    MergeOrderStep,
    mergeOrderReason,
    stackedOn,
    suggestedMergeOrder,
} from "./reviews-order-model";

// must match pkg/molten/review/batch.go
export const QueueAddCommand = "moltenreviewqueueadd";
export const QueueWithdrawCommand = "moltenreviewqueuewithdraw";
export const BatchGetCommand = "moltenreviewbatchget";
export const BatchCancelCommand = "moltenreviewbatchcancel";
export const BatchDismissCommand = "moltenreviewbatchdismiss";
export const BatchEvent = "molten:review:batch";

export type BatchState = "running" | "cancelling" | "done" | "cancelled" | "interrupted";
export type BatchItemState =
    | "queued"
    | "checking"
    | "rebasing"
    | "waitingchecks"
    | "merging"
    | "merged"
    | "skipped"
    | "stopped"
    | "failed"
    | "voided"
    | "withdrawn";
export type BatchReason =
    | "failing"
    | "ambiguous"
    | "conflict"
    | "agentexited"
    | "agenttimeout"
    | "noagent"
    | "agentmissing"
    | "agentstart"
    | "blocked"
    | "warnings"
    | "citimeout"
    | "localci"
    | "unknown"
    | "mergefailed"
    | "read"
    | "unavailable"
    | "headmoved"
    | "draft"
    | "mergedaway"
    | "closed"
    | "notreached"
    | "cancelled"
    | "interrupted"
    | "pushed"
    | "withdrawn"
    | "method"
    | "cannotrebase"
    | "stacked"
    | "linearchanged"
    | "fork"
    | "unsafebranch"
    | "branchmismatch";

// The reasons worded under reviews.batch.why; any other reads "not reached".
const WordedReasons = new Set<BatchReason>([
    "failing",
    "ambiguous",
    "conflict",
    "agentexited",
    "agenttimeout",
    "noagent",
    "agentmissing",
    "agentstart",
    "blocked",
    "warnings",
    "citimeout",
    "localci",
    "unknown",
    "mergefailed",
    "read",
    "unavailable",
    "headmoved",
    "draft",
    "mergedaway",
    "closed",
    "notreached",
    "cancelled",
    "interrupted",
    "pushed",
    "withdrawn",
    "method",
    "cannotrebase",
    "stacked",
    "linearchanged",
    "fork",
    "unsafebranch",
    "branchmismatch",
]);
export type BatchKept = "changes" | "unpushed" | "rebasing" | "working" | "unread";
// An earlier queue's worktree that stays (#1122), and why.
export type BatchStaleTree = {
    path: string;
    kept: "changes" | "unpushed" | "rebasing" | "inuse" | "locked" | "unread";
};
export type BatchMethod = "merge" | "squash" | "rebase";

// A PR joining the queue: from the batch modal, bound to its listed head; from the Validate sheet, by its plan.
export type BatchPr = {
    number: number;
    headref: string;
    headoid: string;
    title?: string;
    url?: string;
    ticket?: number;
    planid?: string;
    method?: string;
    override?: boolean;
    // linear: Rebase with the agent (#2946), the queue's agent makes the branch a straight line on the base first.
    linear?: boolean;
    // on: the PRs its branch is built on (stacked, #2946); the queue never merges it before them.
    on?: number[];
};

export type BatchItem = BatchPr & {
    state: BatchItemState;
    source?: "validate" | "batch";
    valid?: string;
    overridden?: string[];
    validatedat?: number;
    reason?: BatchReason;
    names?: string[];
    note?: string;
    detail?: string;
    code?: string;
    // status: GitHub's HTTP status when it did not answer (reason unavailable), none for a timeout or the network.
    status?: number;
    // count: the review threads still open when the plan held the merge for them (code threadsopen).
    count?: number;
    // mergecommit: the branch GitHub cannot rebase holds a merge commit (reason cannotrebase, #3188).
    mergecommit?: boolean;
    byyou?: boolean;
    head?: string;
    rebases?: number;
    ciruns?: number;
    // fork: its branch lives in a fork, where the queue's agent cannot push (#2946).
    fork?: boolean;
    // missing: while it waits for its checks, those its head does not show yet (#2949).
    missing?: string[];
    waiting?: boolean;
    // superseded (#3002): its agent could not be started, and an agent took the PR's rebase over since; the stop
    // belonged to that attempt and asks nothing any more.
    superseded?: boolean;
    startedat?: number;
    endedat?: number;
};

export type BatchRun = {
    id: string;
    dir: string;
    repo: string;
    base: string;
    method?: string;
    state: BatchState;
    current: number;
    items: BatchItem[];
    ciruns: number;
    agent?: string;
    agentname?: string;
    blockid?: string;
    tabid?: string;
    worktree?: string;
    workspaceid?: string;
    cleaned?: boolean;
    kept?: BatchKept;
    stale?: BatchStaleTree[];
    cancelasked?: boolean;
    dismissed?: boolean;
    resumedat?: number;
    startedat: number;
    endedat?: number;
};

export type QueueAddRequest = {
    dir: string;
    repo: string;
    base: string;
    method?: string;
    prs: BatchPr[];
    source?: "validate" | "batch";
    order?: number[];
    workspaceid: string;
    tabname?: string;
};

export function batchActive(run: BatchRun): boolean {
    return run?.state === "running" || run?.state === "cancelling";
}

// batchShown: the banner shows a queue that runs, and an ended one until the developer dismisses it.
export function batchShown(run: BatchRun): boolean {
    return run != null && (batchActive(run) || !run.dismissed);
}

// batchItemEnded: the PR left the queue for good (a new validation may put it back).
export function batchItemEnded(item: BatchItem): boolean {
    return ["merged", "skipped", "stopped", "voided", "withdrawn"].includes(item?.state);
}

// queueItem: the PR's place in a running queue (waiting, in progress or set aside on a failing check), null otherwise.
export function queueItem(run: BatchRun, number: number): BatchItem {
    if (!batchActive(run)) {
        return null;
    }
    const item = run.items.find((it) => it.number === number);
    return item != null && !batchItemEnded(item) ? item : null;
}

// batchIsGroup: the queue holds PRs the developer started from the suggested order (FR-REV-025), not only PRs validated
// one by one.
export function batchIsGroup(run: BatchRun): boolean {
    return (run?.items ?? []).some((it) => it.source === "batch");
}

// groupMergeRunning (#2318, FR-REV-026 AC15): a group merge is confirmed and not ended, failed or cancelled: one of its
// PRs still waits its turn or is in progress. A PR set aside on a failing check waits for the developer, not for the
// queue. Mirrors BatchRun.groupRunning in pkg/molten/review/batch.go, which refuses a second one.
export function groupMergeRunning(run: BatchRun): boolean {
    return (
        batchActive(run) &&
        run.items.some((it) => it.source === "batch" && !batchItemEnded(it) && it.state !== "failed")
    );
}

// What a running group merge holds of a PR (#2318): "in" it is one of the run's PRs, still to merge or in progress;
// "held" it is another PR into the same base, whose merge waits for the run. null when no group merge runs, or for a PR
// the run ended on or set aside: its own moves (Try again, Validate again) stay. run: the queue of the PR's base.
export type GroupHold = "in" | "held";

export function groupHoldOf(run: BatchRun, number: number): GroupHold {
    if (!groupMergeRunning(run)) {
        return null;
    }
    const item = run.items.find((it) => it.number === number);
    if (item == null) {
        return "held";
    }
    return batchItemEnded(item) || item.state === "failed" ? null : "in";
}

// canWithdraw: Cancel validation, until the merge starts.
export function canWithdraw(item: BatchItem): boolean {
    return item != null && !batchItemEnded(item) && item.state !== "merging";
}

// The PRs the developer can select for a batch: the ones waiting for review (never a draft).
export function batchSelectable(pr: ReviewPr): boolean {
    return pr != null && !pr.draft;
}

// on: the PRs of the plan its branch is built on (stacked, #2946), which the queue merges first.
export type BatchPlanStep = { pr: ReviewPr; rank: number; reason: string; rebase: boolean; on?: number[] };

// BatchPlan is what the confirmation modal shows: the selected PRs in the suggested order (their list order while the
// forecast cannot say), and the CI runs that order should redo.
export type BatchPlan = {
    steps: BatchPlanStep[];
    usable: boolean;
    cost: number;
    uptodate: string;
    method: string;
    // outside: a selected PR built on an open PR left out of the selection (#2946), which would merge that PR's
    // commits along with its own; the group merge does not start until the base joins it.
    outside?: { number: number; bases: number[] }[];
};

// batchOutsideText: the sentence that holds the group merge while a selected PR is built on one left out; "" when none.
export function batchOutsideText(plan: BatchPlan): string {
    const first = plan?.outside?.[0];
    if (first == null) {
        return "";
    }
    const bases = first.bases.map((n) => `#${n}`).join(", ");
    return t("reviews.batch.confirm.stackedOutside", { number: first.number, bases });
}

export function batchPlan(
    forecast: Forecast,
    selected: ReviewPr[],
    listed: ReviewPr[],
    base: string,
    first?: FirstInOrder
): BatchPlan {
    const prs = (selected ?? []).filter(batchSelectable);
    const order = suggestedMergeOrder(forecast, prs, listed, first);
    const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
    const selectedNumbers = new Set(byNumber.keys());
    const stepOf = new Map<number, MergeOrderStep>([...order.steps, ...order.outside].map((s) => [s.number, s]));
    // The reasons name the PRs by the number their cards show (#1108).
    const ids: Record<number, number> = {};
    for (const p of [...(listed ?? []), ...prs]) {
        ids[p.number] = p.ticket || p.number;
    }
    const steps = withOutside(order)
        .filter((n) => byNumber.has(n))
        .map((n, i) => {
            const pr = byNumber.get(n);
            const step = stepOf.get(n);
            const on = stackedOn(forecast, pr, listed, selectedNumbers);
            return {
                pr,
                rank: i + 1,
                reason: step != null ? mergeOrderReason(step, base, pr, ids) : "",
                rebase: step?.rebase ?? false,
                ...(on.length > 0 ? { on } : {}),
            };
        });
    const open = new Set((listed ?? []).map((p) => p.number));
    const outside = steps
        .map((s) => ({
            number: s.pr.number,
            bases: stackedOn(forecast, s.pr, listed).filter((n) => open.has(n) && !selectedNumbers.has(n)),
        }))
        .filter((o) => o.bases.length > 0);
    return {
        steps,
        usable: order.usable,
        cost: order.cost + order.outside.length,
        uptodate: order.uptodate,
        method: forecast?.method ?? "",
        ...(outside.length > 0 ? { outside } : {}),
    };
}

// queueOrder: the suggested order (#781) of the PRs of the queue and of the ones joining it, sent on each join so the
// PRs not started yet follow it; none while the forecast cannot say (they keep the order they joined in).
export function queueOrder(
    forecast: Forecast,
    listed: ReviewPr[],
    run: BatchRun,
    joining: number[],
    first?: FirstInOrder
): number[] {
    const numbers = new Set<number>(joining);
    for (const it of batchActive(run) ? run.items : []) {
        if (!batchItemEnded(it)) {
            numbers.add(it.number);
        }
    }
    const prs = (listed ?? []).filter((pr) => numbers.has(pr.number) && batchSelectable(pr));
    const order = suggestedMergeOrder(forecast, prs, listed, first);
    return order.usable ? withOutside(order) : [];
}

// withOutside: the order's PRs, then those it leaves out as already conflicting with the base (#1059), which the
// queue's agent rebases after the others.
function withOutside(order: MergeOrder): number[] {
    return [...order.numbers, ...order.outside.map((s) => s.number)];
}

export function batchPrOf(pr: ReviewPr): BatchPr {
    return {
        number: pr.number,
        headref: pr.branch,
        headoid: pr.headoid,
        title: pr.tickettitle || pr.title,
        url: pr.url,
        ticket: pr.ticket,
    };
}

// batchMethodShown is the batch modal's method (#957): the developer's pick while the repository allows it, else the
// repository's default; none while unknown, and the modal does not start then.
export function batchMethodShown(methods: ReviewMergeMethods, picked: ReviewMergeMethod): ReviewMergeMethod {
    if (methods == null) {
        return null;
    }
    if (picked != null && !methods.queue && (methods.methods ?? []).includes(picked)) {
        return picked;
    }
    return methods.method ?? null;
}

// batchReleaseNote: the modal's release pull requests (#2562) merge with a merge commit whatever its method; in a
// repository that allows none, the group merge stops at them and molten release sync-back merges them. "" when none.
export function batchReleaseNote(methods: ReviewMergeMethods): string {
    const prs = methods?.releaseprs ?? [];
    if (prs.length === 0 || methods.queue) {
        return "";
    }
    const numbers = prs.map((n) => `#${n}`).join(", ");
    if (!(methods.methods ?? []).includes("merge")) {
        return t("reviews.batch.confirm.releaseNoMerge", { numbers });
    }
    return t("reviews.batch.confirm.release", { numbers });
}

// batchStartRequest: the modal's PRs join the queue in the order shown, bound to the heads listed, with the method
// shown (#957): the queue merges each of them with it, or stops it.
export function batchStartRequest(
    dir: string,
    repo: string,
    base: string,
    plan: BatchPlan,
    method: ReviewMergeMethod,
    workspaceid: string,
    order?: number[]
): QueueAddRequest {
    const shown = plan.steps.map((s) => s.pr.number);
    return {
        dir,
        repo,
        base,
        method,
        prs: plan.steps.map((s) => ((s.on?.length ?? 0) > 0 ? { ...batchPrOf(s.pr), on: s.on } : batchPrOf(s.pr))),
        source: "batch",
        order: order?.length ? order : shown,
        workspaceid,
        tabname: t("reviews.batch.tabName"),
    };
}

export function methodText(method: string): string {
    switch (method) {
        case "merge":
            return t("reviews.batch.method.merge");
        case "squash":
            return t("reviews.batch.method.squash");
        case "rebase":
            return t("reviews.batch.method.rebase");
    }
    return t("reviews.batch.method.repository");
}

// batchPlanCostText: what the modal says of the CI runs the order should redo.
export function batchPlanCostText(plan: BatchPlan): string {
    if (!plan.usable) {
        return t("reviews.batch.confirm.costUnknown");
    }
    if (plan.uptodate === "required") {
        return t("reviews.batch.confirm.costUpToDate");
    }
    return tCount("reviews.batch.confirm.cost", plan.cost);
}

// batchConfirmKey: Enter starts, Escape cancels; nothing else answers the modal.
export function batchConfirmKey(key: string): "start" | "cancel" | null {
    if (key === "Enter") {
        return "start";
    }
    if (key === "Escape") {
        return "cancel";
    }
    return null;
}

export function batchCurrent(run: BatchRun): BatchItem {
    if (run == null || run.current < 0 || run.current >= run.items.length) {
        return null;
    }
    return run.items[run.current];
}

export function batchMergedCount(run: BatchRun): number {
    return (run?.items ?? []).filter((it) => it.state === "merged").length;
}

// batchShownSteps (#2318): what the banner of a running queue lists. A group merge shows every step it holds with its
// state, the merged ones too, as the progress that replaces the suggested order; a queue of validated PRs lists the
// ones still open.
export function batchShownSteps(run: BatchRun): BatchItem[] {
    if (!batchActive(run)) {
        return [];
    }
    return batchIsGroup(run) ? run.items : run.items.filter((it) => !batchItemEnded(it));
}

// batchCancelKeys: the Cancel button's words. A group merge says what it cancels and that it stops after the step under
// way (#2318); a queue of validated PRs keeps "Stop".
export function batchCancelKeys(run: BatchRun): { label: string; title: string } {
    const group = batchIsGroup(run);
    return {
        label: group ? "reviews.batch.cancelGroup" : "reviews.batch.cancel",
        title: group ? "reviews.batch.cancelGroupTitle" : "reviews.batch.cancelTitle",
    };
}

export function batchAgentName(run: BatchRun): string {
    return run?.agentname || t("reviews.batch.yourAgent");
}

// batchNowText: the PR in progress in a few words, for the banner's title.
export function batchNowText(item: BatchItem): string {
    if (item.waiting) {
        return t("reviews.batch.banner.now.waiting");
    }
    switch (item.state) {
        case "queued":
        case "checking":
        case "rebasing":
        case "waitingchecks":
        case "merging":
            return t(`reviews.batch.banner.now.${item.state}`);
    }
    return t("reviews.batch.banner.now.other");
}

// ShownIds: the number each PR's card shows (#1108), by PR number.
export type ShownIds = Record<number, number>;

// batchItemId: the number the PR's card shows (#1108), its ticket's when the list does not say.
export function batchItemId(item: BatchItem, ids?: ShownIds): number {
    return ids?.[item.number] ?? (item.ticket || item.number);
}

// batchHeadline: who works on the queue and its PRs in order, with the numbers the cards show (#1123): "Pauline ·
// group merge: #1102 → #1105". A queue fed only by Validate is the merge queue, not a group merge.
export function batchHeadline(run: BatchRun, firstName: string, ids?: ShownIds): string {
    const list = run.items.map((it) => `#${batchItemId(it, ids)}`).join(" → ");
    const group = run.items.some((it) => it.source === "batch");
    if (firstName) {
        return t(group ? "reviews.batch.headline.groupBy" : "reviews.batch.headline.queueBy", {
            name: firstName,
            list,
        });
    }
    return t(group ? "reviews.batch.headline.group" : "reviews.batch.headline.queue", { list });
}

// The banner counts the merged PRs, never the position: "12 of 12" read as done while the last PR still waited for its
// checks (#887).
export function batchTitle(run: BatchRun, ids?: ShownIds): string {
    const count = run.items.length;
    const current = batchCurrent(run);
    const merged = batchMergedCount(run);
    const number = current != null ? batchItemId(current, ids) : 0;
    const progress =
        current == null
            ? t("reviews.batch.banner.progressIdle", { merged, count })
            : t("reviews.batch.banner.progress", { merged, count, number, now: batchNowText(current) });
    const vars = { progress, merged, number, base: run.base };
    switch (run.state) {
        case "running":
            return tCount("reviews.batch.banner.running", count, vars);
        case "cancelling":
            return tCount("reviews.batch.banner.cancelling", count, vars);
        case "done":
            return tCount("reviews.batch.banner.done", count, vars);
        case "cancelled":
            return tCount("reviews.batch.banner.cancelled", count, vars);
    }
    return tCount("reviews.batch.banner.interrupted", count, vars);
}

function isLocalCiCheck(name: string): boolean {
    const lower = name.toLowerCase();
    return lower.startsWith("local-") || lower.includes("local ci") || lower.includes("local-ci");
}

// batchMissingChecks (#2949): what a PR waiting for its checks waits for that its head does not show yet, so the wait
// names it instead of "its checks". The local CI's come first: nothing on GitHub runs them, so they are the ones to
// read. key: waitingLocal or waitingMissing, none when nothing is missing (the checks only run).
export function batchMissingChecks(item: BatchItem): {
    key?: "waitingLocal" | "waitingMissing";
    vars: { sha: string; missing: string };
} {
    const missing = item?.missing ?? [];
    const local = missing.filter(isLocalCiCheck);
    const sha = (item?.head ?? "").slice(0, 7);
    if (local.length > 0) {
        return { key: "waitingLocal", vars: { sha, missing: local.join(", ") } };
    }
    if (missing.length > 0) {
        return { key: "waitingMissing", vars: { sha, missing: missing.join(", ") } };
    }
    return { vars: { sha, missing: "" } };
}

// batchStepText: what happens to the PR, in one line. firstName: the agent's, when its terminal is known (#1123).
export function batchStepText(run: BatchRun, item: BatchItem, firstName?: string): string {
    if (item == null) {
        return "";
    }
    const vars = {
        number: item.number,
        base: run.base,
        name: firstName || batchAgentName(run),
        names: (item.names ?? []).join(", "),
    };
    if (item.waiting) {
        return t("reviews.batch.step.waiting", vars);
    }
    switch (item.state) {
        case "queued":
            return t("reviews.batch.step.queued", vars);
        case "checking":
            return t("reviews.batch.step.checking", vars);
        case "rebasing":
            return t("reviews.batch.step.rebasing", vars);
        case "waitingchecks": {
            const wait = batchMissingChecks(item);
            if (wait.key === "waitingLocal") {
                return t("reviews.batch.step.waitingLocal", { ...vars, ...wait.vars });
            }
            if (wait.key === "waitingMissing") {
                return t("reviews.batch.step.waitingMissing", { ...vars, ...wait.vars });
            }
            return (item.rebases ?? 0) > 0
                ? t("reviews.batch.step.waitingRebased", vars)
                : t("reviews.batch.step.waitingChecks", vars);
        }
        case "merging":
            return t("reviews.batch.step.merging", vars);
        case "merged":
            return t("reviews.batch.step.merged", vars);
        case "failed":
            return t("reviews.batch.step.failed", vars);
    }
    return batchReasonText(item, run.base);
}

export function batchReasonText(item: BatchItem, base: string): string {
    const vars = {
        names: (item.names ?? []).join(", "),
        note: item.note ?? "",
        detail: [item.detail, item.code].filter(Boolean).join(" "),
        base,
    };
    if (item.reason === "ambiguous" && item.note) {
        return t("reviews.batch.why.ambiguousNote", vars);
    }
    if (item.reason === "method") {
        return t("reviews.batch.why.method", { method: methodText(item.names?.[0] ?? "") });
    }
    if (item.reason === "warnings" && (item.names ?? []).includes("releasemethod")) {
        return t("reviews.batch.why.releaseMethod", { base });
    }
    if (item.reason === "linearchanged" && (item.names ?? []).includes("merges")) {
        return t("reviews.batch.why.linearmerges", vars);
    }
    if (item.reason === "cannotrebase") {
        const cause = item.mergecommit ? "cannotrebase" : "cannotreplay";
        const only = (item.names ?? []).length > 0 && item.names.every((m) => m === "rebase");
        return t(`reviews.batch.why.${cause}${item.fork ? "Fork" : only ? "Only" : ""}`, vars);
    }
    if (item.reason === "unavailable") {
        return item.status
            ? t("reviews.batch.why.unavailable", { status: item.status })
            : t("reviews.batch.why.unavailableNoStatus");
    }
    if (!WordedReasons.has(item.reason)) {
        return t("reviews.batch.why.notreached", vars);
    }
    return t(`reviews.batch.why.${item.reason}`, vars);
}

export function batchKeptText(kept: BatchKept): string {
    return kept ? t(`reviews.batch.kept.${kept}`) : "";
}

// batchSummary: the ended queue's merged PRs and the others with their reasons, and the CI runs redone.
export function batchSummary(run: BatchRun, ids?: ShownIds): string {
    const merged = run.items.filter((it) => it.state === "merged").map((it) => `#${batchItemId(it, ids)}`);
    const skipped = run.items
        .filter((it) => it.state !== "merged")
        .map((it) =>
            t("reviews.batch.summary.skippedItem", {
                number: batchItemId(it, ids),
                reason: batchReasonText(it, run.base),
            })
        );
    const parts = [
        merged.length > 0
            ? t("reviews.batch.summary.merged", { list: merged.join(", ") })
            : t("reviews.batch.summary.mergedNone"),
    ];
    if (skipped.length > 0) {
        parts.push(t("reviews.batch.summary.skipped", { list: skipped.join(", ") }));
    }
    parts.push(tCount("reviews.batch.summary.ciRuns", run.ciruns ?? 0));
    if (run.kept) {
        parts.push(batchKeptText(run.kept));
    }
    for (const tree of run.stale ?? []) {
        parts.push(t(`reviews.batch.stale.${tree.kept}`, { name: tree.path.split(/[\\/]/).pop() }));
    }
    return parts.join(" ");
}

// queueRank: the PR's place among the PRs still waiting their turn (1: next), 0 when it is not waiting.
export function queueRank(run: BatchRun, number: number): number {
    const waiting = (run?.items ?? []).filter((it) => it.state === "queued");
    return waiting.findIndex((it) => it.number === number) + 1;
}

// What the developer can do about a PR the queue stopped (#1871): try it again alone, have it rebased, validate it
// again, look at its CI or at the PR on GitHub.
// A branch GitHub cannot rebase (#2946) has two ways out: linear (Rebase with the agent: the queue's agent makes it a
// straight line, then it waits for its CI in its place) and method (Merge with another method, confirmed in the sheet).
// A PR built on one closed without a merge (#2953) has two too: unstack (the agent rebases only the PR's own commits onto
// the base) and openbase (the closed PR on GitHub).
export type BatchStopAction =
    | "retry"
    | "rebase"
    | "revalidate"
    | "ci"
    | "github"
    | "linear"
    | "method"
    | "unstack"
    | "openbase";

// must match BatchStackedClosed in pkg/molten/review/batch.go
const StackedClosed = "closed";

// stackedBaseOf: the PR a stacked stop names as the one the branch is built on, 0 when it names none (#2953).
export function stackedBaseOf(item: BatchItem): number {
    if (item?.reason !== "stacked") {
        return 0;
    }
    const n = Number(item.names?.[0]);
    return Number.isInteger(n) && n > 0 ? n : 0;
}

// prUrlOf: the address of PR number in the repository of a PR's address; the PR's own when number is 0.
export function prUrlOf(url: string, number: number): string {
    if (!url || !(number > 0)) {
        return url;
    }
    return url.replace(/\/pull\/\d+(?=[/?#]|$).*$/, `/pull/${number}`);
}

// Where the checks of a stopped PR stand now on the commit the developer validated (#2141): every one passed, or some
// still run with none failing.
export type BatchStopCleared = "passed" | "running";

// BatchStopHelp: why the PR stopped in one plain sentence, the action that answers it, whether GitHub itself did not
// answer (a link to its status page then), and the raw error, one click away. cleared: the stop's cause cleared, or
// is clearing, since (#2141).
export type BatchStopHelp = {
    sentence: string;
    action: BatchStopAction;
    // also: a second way out, beside the action (#2946).
    also?: BatchStopAction;
    outage: boolean;
    detail: string;
    cleared?: BatchStopCleared;
};

const StopActions: Partial<Record<BatchReason, BatchStopAction>> = {
    unavailable: "retry",
    mergefailed: "retry",
    read: "retry",
    unknown: "retry",
    agentexited: "retry",
    agenttimeout: "retry",
    agentstart: "retry",
    conflict: "rebase",
    ambiguous: "rebase",
    headmoved: "revalidate",
    warnings: "revalidate",
    method: "revalidate",
    pushed: "revalidate",
    failing: "ci",
    citimeout: "ci",
    localci: "ci",
    blocked: "github",
    cannotrebase: "linear",
    // Built on a PR that left the queue unmerged: once that one is merged, Try again merges it.
    stacked: "retry",
    // The agent's straight line differs from what was validated: the developer reviews it and validates it again.
    linearchanged: "revalidate",
    // The agent cannot push to a fork, nor take a branch name a shell would run: its author or GitHub answers.
    fork: "github",
    unsafebranch: "github",
    // GitHub names another branch for the PR than the one validated: Validate again reads it afresh.
    branchmismatch: "revalidate",
};

// The second way out of a stop, beside its action (#2946).
const AlsoStopActions: Partial<Record<BatchReason, BatchStopAction>> = {
    cannotrebase: "method",
};

// A stop no action above answers still offers one (#2141): the PR on GitHub.
const FallbackStopAction: BatchStopAction = "github";

// The reasons whose raw error is shown behind Details instead of inside the sentence.
const DetailReasons = new Set<BatchReason>(["mergefailed", "read", "agentstart", "unavailable", "cannotrebase"]);

// What GitHub's refusal of a merge says (#2946), matched on its raw message, and the sentence and action it takes in
// the row: never a bare "GitHub refused the merge" when GitHub said why. The raw message stays behind Details.
type BatchRefusal = { key: string; action: BatchStopAction; also?: BatchStopAction };
const Refusals: { re: RegExp; refusal: BatchRefusal }[] = [
    {
        re: /can[’']?t be rebased|cannot be rebased|can not be rebased/i,
        refusal: { key: "cannotrebase", action: "linear", also: "method" },
    },
    { re: /base branch was modified/i, refusal: { key: "basemoved", action: "retry" } },
    { re: /head branch was modified/i, refusal: { key: "headmoved", action: "revalidate" } },
    { re: /not mergeable|merge conflict/i, refusal: { key: "conflict", action: "rebase" } },
    { re: /approving review|review is required|changes requested/i, refusal: { key: "review", action: "github" } },
    { re: /status check|checks? (are|is) (expected|required|failing)/i, refusal: { key: "checks", action: "ci" } },
    {
        re: /merge method|merges are not allowed|not allowed on this repository/i,
        refusal: { key: "method", action: "method" },
    },
    { re: /permission|not authorized|must have (push|write|admin)/i, refusal: { key: "permission", action: "github" } },
];

// batchRefusal: what a GitHub refusal of the merge means, null when its message names nothing known.
export function batchRefusal(detail: string): BatchRefusal {
    if (!detail) {
        return null;
    }
    return Refusals.find((r) => r.re.test(detail))?.refusal ?? null;
}

// heldByReview: a merge the plan held back for the review (FR-REV-037, #3072), worded as the plan's own check words it
// (review.validate.checkCode.*), so the stop never says only "GitHub refused the merge" when the plan said why; null
// for any other stop. Open threads and a request for changes wait for the reviewer: Try again would be held the same
// way, so the PR on GitHub is the way out; threads that could not be read are worth reading again.
export function heldByReview(item: BatchItem): { sentence: string; action: BatchStopAction } {
    if (item?.reason !== "mergefailed") {
        return null;
    }
    switch (item.code) {
        case "changes":
            return { sentence: t("review.validate.checkCode.changes"), action: "github" };
        case "threadsopen":
            return { sentence: tCount("review.validate.checkCode.threadsopen", item.count ?? 1), action: "github" };
        case "threadsunread":
            return { sentence: t("review.validate.checkCode.threadsunread"), action: "retry" };
    }
    return null;
}

// The stops that are a failed launch of the queue's agent (#3002): they belong to that attempt, so an agent at work on
// the branch since answers them. Must match batchLaunchFailed in pkg/molten/review/batch_takeover.go.
const LaunchFailureReasons = new Set<BatchReason>(["agentstart"]);

// batchLaunchFailed: the queue stopped on the PR because its agent could not be started, and nothing took over since.
export function batchLaunchFailed(item: BatchItem): boolean {
    return item?.state === "stopped" && LaunchFailureReasons.has(item.reason) && !item.superseded;
}

// The stops whose cause may clear by itself (#2141): checks that did not finish in time, or failed and are rerun.
const ClearingReasons = new Set<BatchReason>(["citimeout", "failing"]);

// stopCleared: where the checks of a PR stopped on its checks stand now, as the list read it, when its head is still
// the commit the developer validated; null on another commit, with a failing check, or when the list cannot say.
export function stopCleared(item: BatchItem, pr: ReviewPr): BatchStopCleared {
    if (pr?.ci == null || !ClearingReasons.has(item?.reason)) {
        return null;
    }
    const valid = item.valid || item.headoid;
    if (!valid || pr.headoid !== valid || (pr.ci.failure ?? 0) > 0) {
        return null;
    }
    if (pr.ci.state === "pending" || (pr.ci.pending ?? 0) > 0) {
        return "running";
    }
    return pr.ci.state === "success" ? "passed" : null;
}

// batchStopHelp: what the row of a PR the queue stopped or set aside says and offers; null for any other PR. pr: the
// PR as the list read it, whose checks may have passed since the stop (#2141).
export function batchStopHelp(item: BatchItem, base: string, pr?: ReviewPr): BatchStopHelp {
    if (item?.state !== "stopped" && item?.state !== "failed") {
        return null;
    }
    if (item.waiting) {
        return null;
    }
    const cleared = stopCleared(item, pr);
    if (cleared != null) {
        // Passed: Try again puts it back in the queue bound to that commit; nothing merges until the developer asks.
        return {
            sentence: t(cleared === "passed" ? "reviews.batch.stop.checksPassed" : "reviews.batch.stop.checksRunning"),
            action: cleared === "passed" ? "retry" : "ci",
            outage: false,
            detail: "",
            cleared,
        };
    }
    const held = heldByReview(item);
    if (held != null) {
        return { sentence: held.sentence, action: held.action, outage: false, detail: "" };
    }
    const detail = DetailReasons.has(item.reason) ? [item.detail, item.code].filter(Boolean).join(" ") : "";
    const refusal = item.reason === "mergefailed" ? batchRefusal(item.detail) : null;
    if (refusal != null) {
        return {
            sentence: t(`reviews.batch.stop.refused.${refusal.key}`, { base }),
            action: refusal.action,
            ...(refusal.also != null ? { also: refusal.also } : {}),
            outage: false,
            detail,
        };
    }
    const sentence =
        item.reason === "mergefailed" || item.reason === "read" || item.reason === "agentstart"
            ? t(`reviews.batch.stop.${item.reason}`)
            : item.state === "failed"
              ? t("reviews.batch.step.failed", { names: (item.names ?? []).join(", ") })
              : batchReasonText(item, base);
    if (item.reason === "linearchanged") {
        return {
            sentence,
            action: StopActions.linearchanged,
            outage: false,
            detail: linearRestoreText(item),
        };
    }
    if (item.reason === "stacked" && item.code === StackedClosed && stackedBaseOf(item) > 0) {
        // Try again waits for a merge that will never come: the ways out take the branch off the closed PR, or look at it.
        return {
            sentence: t("reviews.batch.stop.stackedClosed", { names: (item.names ?? []).join(", "), base }),
            action: item.fork ? "github" : "unstack",
            also: "openbase",
            outage: false,
            detail: "",
        };
    }
    let action = StopActions[item.reason] ?? FallbackStopAction;
    let also = AlsoStopActions[item.reason];
    if (item.reason === "cannotrebase") {
        // Review L2, L3: no agent's rebase for a fork, no other method when the repository allows only rebase.
        const onlyRebase = (item.names ?? []).length > 0 && item.names.every((m) => m === "rebase");
        const ways = [...(item.fork ? [] : ["linear" as const]), ...(onlyRebase ? [] : ["method" as const])];
        action = ways[0] ?? "github";
        also = ways[1];
    }
    return {
        sentence,
        action,
        ...(also != null ? { also } : {}),
        outage: item.reason === "unavailable",
        detail: item.reason === "unavailable" ? (item.detail ?? "") : detail,
    };
}

const OidRe = /^[0-9a-f]{40}$/;

// linearRestoreText: Details of a straight line the queue refused (#2946): the head the branch had before the agent's
// push, and the one command that puts it back (the lease on the commit pushed, so nothing newer is overwritten); ""
// when the run does not hold both commits.
export function linearRestoreText(item: BatchItem): string {
    const old = item.head ?? "";
    const pushed = item.detail ?? "";
    if (!OidRe.test(old) || !OidRe.test(pushed) || !item.headref) {
        return "";
    }
    const branch = item.headref;
    const command = `git push --force-with-lease=refs/heads/${branch}:${pushed} origin ${old}:refs/heads/${branch}`;
    return t("reviews.batch.stop.linearRestore", { head: old, command });
}

// batchRetryRequest: Try again on a PR the queue stopped puts it back alone (#1871), bound to the commit the developer
// validated, with the method it had; the others are left as they are. A queue still running takes it back in its
// place, an ended one starts again with it alone.
// linear: Rebase with the agent (#2946), the queue's agent makes the branch a straight line first.
export function batchRetryRequest(
    run: BatchRun,
    item: BatchItem,
    workspaceid: string,
    order?: number[],
    linear?: boolean
): QueueAddRequest {
    return {
        dir: run.dir,
        repo: run.repo,
        base: run.base,
        method: item.method || run.method,
        prs: [
            {
                number: item.number,
                headref: item.headref,
                headoid: item.valid || item.headoid,
                title: item.title,
                url: item.url,
                ticket: item.ticket,
                method: item.method || run.method,
                ...(linear ? { linear: true } : {}),
                ...((item.on?.length ?? 0) > 0 ? { on: item.on } : {}),
            },
        ],
        source: item.source ?? "validate",
        order: order?.length ? order : [item.number],
        workspaceid,
        tabname: t("reviews.batch.tabName"),
    };
}

export type BatchRowMark = {
    label: string;
    tone: Tone;
    title: string;
    current: boolean;
    // stop: why a stopped PR stopped and what to do (#1871), with the queue's item it is about.
    stop?: BatchStopHelp;
    item?: BatchItem;
};

// batchRowMark: the PR's place in the queue, on its row of the Reviews list (FR-REV-026 AC7); null when it is not part
// of the queue shown. pr: the PR as the list read it, for a stop whose cause cleared since (#2141).
export function batchRowMark(run: BatchRun, number: number, pr?: ReviewPr): BatchRowMark {
    if (!batchShown(run)) {
        return null;
    }
    const index = run.items.findIndex((it) => it.number === number);
    if (index < 0) {
        return null;
    }
    const item = run.items[index];
    if (item.superseded) {
        return null;
    }
    const current = index === run.current && batchActive(run);
    const title = batchStepText(run, item);
    const mark = (key: string, tone: Tone, vars: Record<string, string | number> = {}): BatchRowMark => ({
        label: t(`reviews.batch.row.${key}`, vars),
        tone,
        title,
        current,
        stop: batchStopHelp(item, run.base, pr),
        item,
    });
    if (item.waiting) {
        return mark("needsAnswer", "failure");
    }
    switch (item.state) {
        case "merged":
            return mark("merged", "success");
        case "stopped":
            return mark("stopped", "failure");
        case "failed":
            return mark("failed", "failure");
        case "voided":
            return mark("voided", "neutral");
        case "withdrawn":
            return mark("withdrawn", "neutral");
        case "skipped":
            return mark("skipped", "neutral");
        case "queued": {
            const rank = queueRank(run, number);
            return rank === 1 ? mark("next", "neutral") : mark("queued", "neutral", { rank });
        }
        case "waitingchecks":
            return mark((item.rebases ?? 0) > 0 ? "waitingRebased" : "waiting", "pending");
        case "rebasing":
            return mark("rebasing", "pending");
        case "merging":
            return mark("merging", "pending");
    }
    return mark("current", "pending");
}
