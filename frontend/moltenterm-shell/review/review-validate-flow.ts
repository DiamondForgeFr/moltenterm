// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window as three steps, the pure part (FR-REV-038): which step shows, what each node of the stepper says,
// which buttons the footer holds, and the four rows of the Cleanup step with their words. The sentences of the merge and
// of the cleanup's steps are still buildValidateSteps' (review-stepper.ts): this file groups them, it adds no rule.

import { isEpicType } from "../reviews/reviews-ticket-families";
import type { ReviewCleanupResult, ReviewCleanupStepResult } from "./review-cleanup";
import type { ReviewMergeMethod, ReviewMergePlan, ReviewMergeRecord } from "./review-client";
import { mergedFooter } from "./review-done";
import type { ExplainFacts } from "./review-explain-facts";
import { mergeRunning } from "./review-merge";
import { methodRuleLine, plural, shortSha, StepRow, StepState, Translate, ValidateStep } from "./review-stepper";

export type WindowStepId = "explain" | "merge" | "cleanup";

export const WindowSteps: readonly WindowStepId[] = ["explain", "merge", "cleanup"];

export type NodeTone = "todo" | "running" | "done" | "warn" | "bad";

export type FlowState = {
    plan?: ReviewMergePlan;
    // The merge the window shows: the running one, or the one its plan started.
    record: ReviewMergeRecord | null;
    // The PR is in the merge queue of its base (FR-REV-026).
    queued: boolean;
    // The click on Merge is on its way.
    clicked: boolean;
    // The step the developer went to, when none is forced.
    chosen?: WindowStepId;
};

// A merge under way, waiting in the queue or done pins the window on its own step: the developer follows it, and the
// cleanup takes the window by itself once the PR is merged. Otherwise the developer's choice stands, and a window with
// no choice yet opens on Explanation, or on Merge when a merge already ended without merging.
export function activeStep(s: FlowState): WindowStepId {
    if (s.record?.state === "merged") {
        return "cleanup";
    }
    if (s.queued || s.clicked || mergeRunning(s.record)) {
        return "merge";
    }
    return s.chosen ?? (s.record != null ? "merge" : "explain");
}

// The nodes lead nowhere once the merge is under way or done: going back would show a plan that no longer stands.
export function navLocked(s: FlowState): boolean {
    return s.record?.state === "merged" || s.queued || s.clicked || mergeRunning(s.record);
}

export type NodeView = {
    id: WindowStepId;
    tone: NodeTone;
    current: boolean;
    // A click on it goes there.
    enabled: boolean;
    label: string;
    // What assistive technology reads after the label: the step's state, and that it is the current one.
    stateText: string;
};

export type MergeProblem = "bad" | "warn" | "none";

// What the checks of the plan say of the merge, so the Merge node shows it from Explanation already (AC1): a failing check
// or a conflict is bad; a warning that waits for the developer's tick, a branch GitHub cannot rebase and a pull request
// built on an open one are warn.
export function mergeProblem(
    steps: readonly ValidateStep[],
    plan: ReviewMergePlan | undefined,
    stacked: boolean,
    override: boolean
): MergeProblem {
    if (plan == null) {
        return "none";
    }
    const checks = steps.find((s) => s.id === "checks");
    if (checks?.state === "failed") {
        return "bad";
    }
    if (stacked) {
        return "warn";
    }
    if (checks?.state === "needs") {
        const mergeCommit = checks.rows.some((r) => r.state === "needs" && r.id === "rebase");
        return override && !mergeCommit ? "none" : "warn";
    }
    return "none";
}

function mergeTone(s: FlowState, problem: MergeProblem): NodeTone {
    const record = s.record;
    if (record?.state === "merged") {
        return "done";
    }
    if (s.queued || s.clicked || mergeRunning(record)) {
        return "running";
    }
    if (record != null) {
        return record.state === "cancelled" ? "todo" : "bad";
    }
    return problem === "none" ? "todo" : problem;
}

export type PlanNotes = {
    // Under the method: what narrowed the choice, and what the merge does first.
    inline: string[];
    // With the checks on demand: how the merge is made, and the head it is bound to.
    details: string[];
};

// What the plan says of the merge besides the one sentence and the method: the lines the five-step stepper told, kept in
// the Merge step so the window loses none of them.
export function planNotes(
    t: Translate,
    plan: ReviewMergePlan | undefined,
    baseref: string,
    method: ReviewMergeMethod
): PlanNotes {
    const notes: PlanNotes = { inline: [], details: [] };
    if (plan == null) {
        return notes;
    }
    const vars = { head: plan.headref ?? "", base: baseref };
    const rule = methodRuleLine(t, plan, baseref);
    if (rule) {
        notes.inline.push(rule);
    }
    if (plan.behind && !plan.queue) {
        notes.inline.push(t(`review.validate.plan.behind.${method === "rebase" ? "rebase" : "merge"}`, vars));
    }
    notes.details.push(
        plan.queue ? t("review.validate.plan.merge.queue", vars) : t(`review.validate.plan.merge.${method}`, vars)
    );
    if (plan.headoid) {
        notes.details.push(t("review.validate.plan.bound", { oid: shortSha(plan.headoid) }));
    }
    return notes;
}

export type CleanupRow = {
    id: "ticket" | "folders" | "trunk" | "others";
    state: StepState;
    title: string;
    lines: string[];
    error?: string;
    // The step rows behind it, for Show details.
    details: StepRow[];
    // Others: the PRs the merge put in conflict, each with its sentence, its state and what the developer can do.
    prs: StepRow[];
};

function cleanupTone(rows: readonly CleanupRow[] | null): NodeTone {
    if (rows == null) {
        return "todo";
    }
    if (rows.some((r) => r.state === "failed")) {
        return "bad";
    }
    if (rows.some((r) => r.state === "needs")) {
        return "warn";
    }
    if (rows.some((r) => r.state === "running" || r.state === "todo")) {
        return "running";
    }
    return "done";
}

export function nodeViews(
    t: Translate,
    s: FlowState,
    problem: MergeProblem,
    rows: readonly CleanupRow[] | null
): NodeView[] {
    const active = activeStep(s);
    const locked = navLocked(s);
    const tones: Record<WindowStepId, NodeTone> = {
        explain: active === "explain" ? "todo" : "done",
        merge: mergeTone(s, problem),
        cleanup: s.record?.state === "merged" ? cleanupTone(rows) : "todo",
    };
    return WindowSteps.map((id, i) => {
        const current = id === active;
        const tone = tones[id];
        const state = t(`review.validate.node.state.${tone}`);
        // The step the window waits at is only "current": saying it is also "to come" would contradict itself.
        const here = tone === "todo" ? t("review.validate.node.here") : t("review.validate.node.current", { state });
        return {
            id,
            tone,
            current,
            enabled: !locked && id !== "cleanup" && !current,
            label: t(`review.validate.node.${id}`, { n: i + 1 }),
            stateText: current ? here : state,
        };
    });
}

// The line between two nodes is filled up to the step the window is at.
export function lineFill(active: WindowStepId): [boolean, boolean] {
    return [active !== "explain", active === "cleanup"];
}

export type FooterKind = "explain" | "queued" | "headmoved" | "merged" | "record" | "plan";

// Which buttons the footer holds. The order is today's: a PR waiting in the queue, a merge refused on new commits, the
// merged state (the cleanup's), a merge that ran or runs, then the plan.
export function footerKind(step: WindowStepId, s: FlowState, cleanup: ReviewCleanupResult | null): FooterKind {
    if (step === "explain") {
        return "explain";
    }
    if (s.queued) {
        return "queued";
    }
    if (s.record?.state === "refused" && s.record.refused === "headmoved") {
        return "headmoved";
    }
    if (mergedFooter(s.record, cleanup) != null) {
        return "merged";
    }
    return s.record != null ? "record" : "plan";
}

// --- the cleanup's four rows ---

function numberList(t: Translate, numbers: readonly number[]): string {
    const tags = numbers.map((n) => `#${n}`);
    if (tags.length <= 1) {
        return tags.join("");
    }
    const last = tags[tags.length - 1];
    const first = tags.slice(0, -1).join(", ");
    return t("review.validate.loss.and", { first, second: last });
}

export type CleanupInput = {
    steps: readonly ValidateStep[];
    // The cleanup's steps, or the plan's before it reported.
    source: readonly ReviewCleanupStepResult[];
    record: ReviewMergeRecord | null;
    cleanup: ReviewCleanupResult | null;
    facts: ExplainFacts | null;
    baseref: string;
};

function stepOf(input: CleanupInput, id: string): ReviewCleanupStepResult | undefined {
    return input.source.find((s) => s.id === id);
}

function validateStep(input: CleanupInput, id: string): ValidateStep | undefined {
    return input.steps.find((s) => s.id === id);
}

function rowsOf(step: ValidateStep | undefined, ids: readonly string[]): StepRow[] {
    return ids.map((id) => step?.rows.find((r) => r.id === id)).filter((r): r is StepRow => r != null);
}

function aggregateState(rows: readonly StepRow[], waiting: StepState): StepState {
    if (rows.length === 0) {
        return waiting;
    }
    for (const s of ["failed", "needs", "running"] as StepState[]) {
        if (rows.some((r) => r.state === s)) {
            return s;
        }
    }
    if (rows.some((r) => r.state === "todo")) {
        return waiting === "running" ? "running" : "todo";
    }
    return rows.some((r) => r.state === "done") ? "done" : "skipped";
}

function waitingState(input: CleanupInput): StepState {
    return input.record?.cleanuprunning || input.cleanup != null ? "running" : "todo";
}

// What the ticket row says of the parent ticket when the one closed is a part of it: still open and what it misses. An
// Epic is a grouper, not a ticket delivered in parts, and a parent GitHub listed only in part is not told complete.
export function parentLine(t: Translate, closed: readonly number[], facts: ExplainFacts | null): string {
    if (closed.length !== 1 || facts == null) {
        return "";
    }
    const ticket = facts.tickets.find((tk) => tk.number === closed[0]);
    const parent = ticket?.parent;
    if (parent == null || isEpicType(parent.type) || parent.state !== "open" || parent.parts.length === 0) {
        return "";
    }
    const missing = parent.parts.filter((p) => p.state === "open" && p.number !== closed[0]);
    if (missing.length === 0) {
        return (parent.total ?? 0) > parent.parts.length
            ? ""
            : t("review.validate.row.ticket.parentReady", { parent: parent.number });
    }
    return plural(t, "review.validate.row.ticket.parentMissing", missing.length, {
        parent: parent.number,
        part: missing[0].number,
        parts: numberList(
            t,
            missing.map((p) => p.number)
        ),
    });
}

function ticketRow(t: Translate, input: CleanupInput): CleanupRow {
    const step = validateStep(input, "ticket");
    const close = stepOf(input, "ticket-close");
    const done = stepOf(input, "ticket-done");
    const waiting = waitingState(input);
    const details = step?.rows ?? [];
    const row: CleanupRow = {
        id: "ticket",
        state: step?.state ?? waiting,
        title: "",
        lines: [],
        details,
        prs: [],
    };
    const failed = details.find((r) => r.state === "failed");
    const closing = input.facts?.closing ?? [];
    const closed = closing.length > 0 ? closing : close?.ticket ? [close.ticket] : [];
    const ticket = close?.ticket ?? closed[0] ?? 0;
    if (close?.code === "noticket") {
        row.title = t("review.validate.row.ticket.noneTitle");
        row.lines = [t("review.validate.row.ticket.noneText")];
        return row;
    }
    if (close?.code === "notclosing") {
        row.title = t("review.validate.row.ticket.partialTitle", { ticket });
        row.lines = [t("review.validate.row.ticket.partialText")];
        return row;
    }
    if (failed != null) {
        row.title = ticket > 0
            ? t("review.validate.row.ticket.failedTitle", { ticket })
            : t("review.validate.row.ticket.failedTitleUnknown");
        row.lines = failed.lines;
        row.error = failed.error;
        return row;
    }
    if (close?.code === "prunconfirmed") {
        row.title = t("review.validate.row.ticket.notRunTitle");
        row.lines = [t("review.validate.cleanup.notConfirmed")];
        return row;
    }
    if (close == null || (close.state === "planned" && !close.code)) {
        row.title = ticket > 0 ? t("review.validate.row.ticket.waitingNamed", { ticket }) : t("review.validate.row.ticket.waiting");
        row.lines = [t("review.validate.row.ticket.waitingText")];
        return row;
    }
    row.title = plural(t, "review.validate.row.ticket.finished", Math.max(closed.length, 1), {
        ticket: closed[0] ?? ticket,
        tickets: numberList(t, closed),
    });
    const alreadyClosed = close.code === "alreadyclosed";
    const moved = done?.code === "moveddone";
    const alreadyDone = done?.code === "alreadydone";
    const lines: string[] = [];
    if (!alreadyClosed && moved) {
        lines.push(t("review.validate.row.ticket.closedMoved"));
    } else {
        lines.push(
            [
                t(alreadyClosed ? "review.validate.row.ticket.alreadyClosed" : "review.validate.row.ticket.closed"),
                moved ? t("review.validate.row.ticket.moved") : alreadyDone ? t("review.validate.row.ticket.alreadyDone") : "",
            ]
                .filter((s) => s !== "")
                .join(" ")
        );
    }
    const parent = parentLine(t, closed, input.facts);
    if (parent) {
        lines.push(parent);
    }
    row.lines = lines;
    return row;
}

const FolderSteps = ["review-worktree", "agent-worktree", "local-branch", "remote-branch"] as const;

function foldersRow(t: Translate, input: CleanupInput): CleanupRow {
    const step = validateStep(input, "cleanup");
    const details = rowsOf(step, FolderSteps);
    const waiting = waitingState(input);
    const state = aggregateState(details, waiting);
    const row: CleanupRow = { id: "folders", state, title: "", lines: [], details, prs: [] };
    if (input.cleanup == null) {
        row.state = waiting;
        row.title = t("review.validate.row.folders.waiting");
        row.lines = [t("review.validate.row.folders.waitingText")];
        return row;
    }
    const problem = details.filter((r) => r.state === "failed" || r.state === "needs");
    if (state === "failed") {
        row.title = t("review.validate.row.folders.failed");
        row.lines = problem.flatMap((r) => r.lines);
        row.error = problem.find((r) => r.error)?.error;
        return row;
    }
    if (state === "needs") {
        row.title = t("review.validate.row.folders.kept");
        row.lines = problem.flatMap((r) => r.lines);
        return row;
    }
    const removed = (id: string) => details.find((r) => r.id === id)?.state === "done";
    const folder = removed("review-worktree") || removed("agent-worktree");
    if (folder) {
        row.title = t("review.validate.row.folders.done");
        row.lines = [t("review.validate.row.folders.doneFolder")];
        return row;
    }
    if (removed("local-branch") || removed("remote-branch")) {
        row.title = t("review.validate.row.folders.done");
        row.lines = [t("review.validate.row.folders.doneBranch")];
        return row;
    }
    row.title = t("review.validate.row.folders.none");
    row.lines = [t("review.validate.row.folders.noneText")];
    return row;
}

function trunkRow(t: Translate, input: CleanupInput): CleanupRow {
    const step = validateStep(input, "cleanup");
    const details = rowsOf(step, ["local-trunk"]);
    const waiting = waitingState(input);
    const base = stepOf(input, "local-trunk")?.base || input.baseref;
    const row: CleanupRow = { id: "trunk", state: aggregateState(details, waiting), title: "", lines: [], details, prs: [] };
    const trunk = stepOf(input, "local-trunk");
    if (input.cleanup == null || trunk == null || trunk.state === "planned") {
        row.state = waiting;
        row.title = t("review.validate.row.trunk.waiting", { base });
        row.lines = [t("review.validate.row.trunk.waitingText")];
        return row;
    }
    const detail = details[0];
    if (row.state === "done" || (row.state === "skipped" && trunk.code === "uptodate")) {
        row.state = "done";
        row.title = t("review.validate.row.trunk.done", { base });
        row.lines = [t("review.validate.row.trunk.doneText")];
        return row;
    }
    row.lines = detail?.lines ?? [];
    row.error = detail?.error;
    if (row.state === "needs") {
        row.title = t("review.validate.row.trunk.kept", { base });
    } else if (row.state === "failed") {
        row.title = t("review.validate.row.trunk.failed", { base });
    } else {
        row.title = t("review.validate.row.trunk.skipped");
    }
    return row;
}

function othersRow(t: Translate, input: CleanupInput): CleanupRow {
    const step = validateStep(input, "others");
    const waiting = waitingState(input);
    const base = stepOf(input, "other-prs")?.base || input.baseref;
    const row: CleanupRow = {
        id: "others",
        state: step?.state ?? waiting,
        title: "",
        lines: [],
        details: [],
        prs: step?.rows ?? [],
    };
    const others = stepOf(input, "other-prs");
    if (input.cleanup == null || others == null || others.state === "planned") {
        row.state = waiting;
        row.title = t("review.validate.row.others.waiting");
        row.lines = [t("review.validate.row.others.waitingText")];
        return row;
    }
    if (others.state === "failed" && row.prs.length === 0) {
        row.state = "failed";
        row.title = t("review.validate.row.others.failed");
        row.lines = step?.lines ?? [];
        row.error = step?.error;
        return row;
    }
    if (others.state === "skipped") {
        row.state = "skipped";
        row.title = t("review.validate.row.others.title");
        row.lines = step?.lines ?? [];
        return row;
    }
    // A PR GitHub had not finished checking is listed, but is not one that must be rebased.
    const conflicting = (others.prs ?? []).filter((pr) => !!pr.flag && pr.flag !== "checking").length;
    if (conflicting > 0) {
        row.title = plural(t, "review.validate.row.others.rebase", conflicting);
        row.lines = step?.lines ?? [];
        return row;
    }
    if (row.prs.length > 0) {
        row.title = t("review.validate.row.others.title");
        row.lines = step?.lines ?? [];
        return row;
    }
    row.title = t("review.validate.row.others.title");
    const unaffected = others.unaffected ?? 0;
    row.lines = [
        unaffected > 0
            ? plural(t, "review.validate.row.others.clear", unaffected)
            : t("review.validate.others.none", { base }),
    ];
    if ((others.checking ?? 0) > 0) {
        row.lines.push(plural(t, "review.validate.others.checkingCount", others.checking));
    }
    return row;
}

// The four rows of the Cleanup step, in the order they are told: the ticket, the working folders and branches, the base
// branch on this computer, the other open PRs. null before the merge: nothing is told of what has not run.
export function cleanupRows(t: Translate, input: CleanupInput): CleanupRow[] | null {
    if (input.record?.state !== "merged") {
        return null;
    }
    return [ticketRow(t, input), foldersRow(t, input), trunkRow(t, input), othersRow(t, input)];
}

export type CleanupHeading = "running" | "done" | "needs" | "failed";

// The title of the step: it says when a row waits for the developer or failed, and when everything is put away.
export function cleanupHeading(rows: readonly CleanupRow[]): CleanupHeading {
    if (rows.some((r) => r.state === "failed")) {
        return "failed";
    }
    if (rows.some((r) => r.state === "needs")) {
        return "needs";
    }
    if (rows.some((r) => r.state === "running" || r.state === "todo")) {
        return "running";
    }
    return "done";
}
