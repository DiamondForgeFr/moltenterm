// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window as three steps, the pure part (FR-REV-038): which step shows, what each node of the stepper says,
// which buttons the footer holds, and the four rows of the Cleanup step with their words. The sentences of the merge and
// of the cleanup's steps are still buildValidateSteps' (review-stepper.ts): this file groups them, it adds no rule.

import type { Phrase } from "../i18n/phrase";
import { serverText } from "../i18n/server-text";
import { isEpicType } from "../reviews/reviews-ticket-families";
import type { ReviewCleanupResult, ReviewCleanupStepResult } from "./review-cleanup";
import type { ReviewMergeMethod, ReviewMergePlan, ReviewMergeRecord } from "./review-client";
import { fateOf } from "./review-cleanup-codes";
import { mergedFooter } from "./review-done";
import type { ExplainFacts } from "./review-explain-facts";
import { canClickMerge, mergeRunning, rebaseRefused, stackedBases } from "./review-merge";
import { methodRuleLine, plural, shortSha, StepRow, StepState, Translate, ValidateStep } from "./review-stepper";
import type { ValidateRebase } from "./review-validate-model";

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
        const bound = t("review.validate.plan.bound", { oid: shortSha(plan.headoid) });
        // The head the merge is bound to matters when the branch is updated first or the method was refused: the
        // developer reads it without unfolding the checks. Otherwise it stays with the details.
        const matters = (plan.behind && !plan.queue) || plan.methodrefused != null || rebaseRefused(plan, method);
        (matters ? notes.inline : notes.details).push(bound);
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

// A cleanup that did not run, or a merge's own step that failed, makes the node as bad as a failed row: the rows of a
// cleanup that did not run are all skipped, which alone would read as done.
function cleanupTone(rows: readonly CleanupRow[] | null, outcome: CleanupOutcome | null): NodeTone {
    if (rows == null) {
        return "todo";
    }
    if (outcome?.notRun || outcome?.state === "failed" || rows.some((r) => r.state === "failed")) {
        return "bad";
    }
    if (outcome?.state === "needs" || rows.some((r) => r.state === "needs")) {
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
    rows: readonly CleanupRow[] | null,
    outcome: CleanupOutcome | null = null
): NodeView[] {
    const active = activeStep(s);
    const locked = navLocked(s);
    const tones: Record<WindowStepId, NodeTone> = {
        explain: active === "explain" ? "todo" : "done",
        merge: mergeTone(s, problem),
        cleanup: s.record?.state === "merged" ? cleanupTone(rows, outcome) : "todo",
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

export type RebaseOfferInput = {
    plan?: ReviewMergePlan;
    method: ReviewMergeMethod;
    override: boolean;
    record: ReviewMergeRecord | null;
    // The click on Merge is on its way, or the PR waits in the merge queue.
    locked: boolean;
    queued: boolean;
    // A group merge runs into the base, with or without this PR.
    held: boolean;
    // An agent has the rebase already: the row's ask for this head, one waiting for a busy agent, or one just made.
    asked: boolean;
    // The host has the panel's gesture for this PR.
    available: boolean;
};

// rebaseOffered (FR-REV-038): "Rebase with the agent" is the way out of a refusal that a rebase mends, a conflict with
// the base or a branch GitHub cannot rebase, and only of that. It never stands next to an enabled Merge, nor for a PR
// an agent is rebasing already, one in the merge queue or in a group merge, or one built on an open PR, whose two ways
// out are its own.
export function rebaseOffered(i: RebaseOfferInput): boolean {
    const plan = i.plan;
    if (!i.available || plan == null || i.record != null || i.locked || i.queued || i.held || i.asked) {
        return false;
    }
    if (stackedBases(plan).length > 0 || canClickMerge(plan, i.override, i.record, i.method)) {
        return false;
    }
    const conflict = plan.checks.some((c) => c.id === "conflict" && c.state === "fail");
    return conflict || rebaseRefused(plan, i.method);
}

// What the window says of Rebase with the agent (FR-REV-038): waiting for the agent or for the developer's choice of how
// one starts, asked to whom, what stopped it, or the ask the Integration panel already holds for this head (so a PR an
// agent is rebasing says so instead of offering it again). null when nothing was asked.
export type RebaseSaid = { phase: ValidateRebase["phase"] | "held"; state: StepState; text: string };

export function rebaseLineOf(
    t: Translate,
    word: (p: Phrase) => string,
    rebase: ValidateRebase | undefined,
    asked: { name?: string; queued?: boolean } | null
): RebaseSaid | null {
    switch (rebase?.phase) {
        case "asking":
            return { phase: "asking", state: "running", text: t("reviews.rebase.asking") };
        case "failed":
            return { phase: "failed", state: "failed", text: word(rebase.text) };
        case "info":
            return { phase: "info", state: "skipped", text: word(rebase.text) };
        case "asked":
            return { phase: "asked", state: "done", text: word(rebase.text) };
    }
    if (asked == null) {
        return null;
    }
    const name = asked.name;
    const key = asked.queued
        ? name
            ? "review.validate.rebaseQueued"
            : "review.validate.rebaseQueuedAnon"
        : name
          ? "reviews.rebase.chip"
          : "review.validate.rebaseAskedAnon";
    return { phase: "held", state: "done", text: t(key, { name }) };
}

// headingTakesFocus: the keyboard follows the step (the heading, which has no ring, never a button that merges, removes
// or stops something). It moves there when the window opens, when the developer goes to another step, and when a
// footer button that held the focus goes away or waits (the footer changed, a read or an ask began), where the dialog
// would otherwise hand the focus to the first button of the footer.
export type FocusMoment = { step: WindowStepId; footer: FooterKind; busy: boolean };

export function headingTakesFocus(before: FocusMoment | null, now: FocusMoment, adrift: boolean): boolean {
    if (before == null || before.step !== now.step) {
        return true;
    }
    return adrift && (before.footer !== now.footer || before.busy !== now.busy);
}

// factsReadAfterCleanup: what GitHub says of the ticket changes when the cleanup closes it, so the facts are read once
// more at that moment. A window that opens on a merge whose cleanup ended already read them in opening (and a Reviews
// sheet whose store answers late finds it ended on its first look): it never reads them a second time. sawRunning is that
// the window saw the merge, or its cleanup, under way.
export function factsReadAfterCleanup(sawRunning: boolean, endedat: number | undefined): boolean {
    return sawRunning && !!endedat;
}

// --- the cleanup's four rows ---

// The tickets of a list, each with its word, as "Ticket #410 and Ticket #411".
function numberList(t: Translate, numbers: readonly number[]): string {
    const tags = numbers.map((n) => t("review.validate.ticketRef", { number: n }));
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

// Whether the ticket moves to Done on a board. wavesrv leaves the step out of a project with no `.saasfoundry.json` and
// tells "nosfworkflow" for one that has the file but no workflow, so a step that is not there is no board either. With no
// step at all (a window reopened with no plan and no cleanup) nothing says, and no sentence may promise Done.
export type Board = "yes" | "no" | "unknown";

export function boardOf(source: readonly ReviewCleanupStepResult[]): Board {
    if (source.length === 0) {
        return "unknown";
    }
    const done = source.find((s) => s.id === "ticket-done");
    return done != null && done.code !== "nosfworkflow" ? "yes" : "no";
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

// The cleanup did not run (FR-REV-038): GitHub does not show the pull request as merged, or could not be read, or the
// steps after the first were skipped for lack of a confirmed merge. Every row then says so instead of "nothing to do",
// and the step keeps wavesrv's sentence and error.
export type NotRun = { kind: "notmerged" | "unreadable" | "unconfirmed"; error?: string };

export function notRunOf(source: readonly ReviewCleanupStepResult[], reported: boolean): NotRun | null {
    if (!reported) {
        return null;
    }
    const pr = source.find((s) => s.id === "pr");
    if (pr?.state === "failed") {
        return {
            kind: pr.code === "notmerged" ? "notmerged" : "unreadable",
            error: pr.error ? serverText(pr.errortext, pr.error) : undefined,
        };
    }
    return source.some((s) => s.code === "prunconfirmed") ? { kind: "unconfirmed" } : null;
}

export function notRunLine(t: Translate, notRun: NotRun): string {
    switch (notRun.kind) {
        case "notmerged":
            return t("review.validate.cleanup.prNotMerged");
        case "unreadable":
            return t("review.validate.cleanup.prUnreadable");
    }
    return t("review.validate.cleanup.notConfirmed");
}

// The errors of every failing row, each under its own label when there are several.
function errorsOf(rows: readonly StepRow[]): string | undefined {
    const failing = rows.filter((r) => r.state === "failed" && !!r.error);
    if (failing.length === 0) {
        return undefined;
    }
    return failing.map((r) => (failing.length > 1 ? `${r.label}: ${r.error}` : r.error)).join("\n");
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
    const failedRows = details.filter((r) => r.state === "failed");
    const closing = input.facts?.closing ?? [];
    const closed = closing.length > 0 ? closing : close?.ticket ? [close.ticket] : [];
    const ticket = close?.ticket ?? closed[0] ?? 0;
    const notRun = notRunOf(input.source, input.cleanup != null);
    if (notRun != null) {
        row.state = "skipped";
        row.title = t("review.validate.row.ticket.notRunTitle");
        row.lines = [];
        return row;
    }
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
    if (failedRows.length > 0) {
        // A ticket that was closed but could not be moved to Done is told as that, never as one that was not closed.
        const closedOnly =
            failedRows.every((r) => r.id === "ticket-done") && (close?.code === "closed" || close?.code === "alreadyclosed");
        const named = ticket > 0;
        if (closedOnly) {
            row.title = named
                ? t("review.validate.row.ticket.doneFailedTitle", { ticket })
                : t("review.validate.row.ticket.doneFailedTitleUnknown");
            row.lines = [t("review.validate.row.ticket.closed"), ...failedRows.flatMap((r) => r.lines)];
        } else {
            row.title = named
                ? t("review.validate.row.ticket.failedTitle", { ticket })
                : t("review.validate.row.ticket.failedTitleUnknown");
            row.lines = failedRows.flatMap((r) => r.lines);
        }
        row.error = errorsOf(failedRows);
        return row;
    }
    if (close == null || (close.state === "planned" && !close.code)) {
        row.title = ticket > 0 ? t("review.validate.row.ticket.waitingNamed", { ticket }) : t("review.validate.row.ticket.waiting");
        // "Then moved to Done" is told only when that is what will happen: the ticket is known and the project has a board.
        const board = boardOf(input.source);
        const waitingKey = {
            yes: "review.validate.row.ticket.waitingText",
            no: "review.validate.row.ticket.waitingTextNoBoard",
            unknown: "review.validate.row.ticket.waitingTextMaybe",
        }[board];
        row.lines = [t(ticket <= 0 ? "review.validate.row.ticket.waitingTextUnknown" : waitingKey)];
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
    const notRun = notRunOf(input.source, true);
    if (notRun != null) {
        row.state = "skipped";
        row.title = t("review.validate.row.folders.notRun");
        row.lines = [];
        return row;
    }
    const failing = details.filter((r) => r.state === "failed");
    if (failing.length > 0) {
        row.state = "failed";
        row.title = t("review.validate.row.folders.failed");
        row.lines = failing.flatMap((r) => r.lines);
        row.error = errorsOf(failing);
        return row;
    }
    // What each step did is told by its code (review-cleanup-codes.ts): a branch kept for later pushes, a branch checked
    // out in the main folder, a locked worktree and the rest are kept, never "removed" and never "nothing to remove".
    const fates = FolderSteps.map((id) => ({ id, fate: fateOf(stepOf(input, id)) }));
    const kept = fates.filter((f) => f.fate === "kept");
    const removed = fates.filter((f) => f.fate === "done");
    if (kept.length > 0) {
        const worktreeKept = kept.some((f) => {
            const code = stepOf(input, f.id)?.code;
            return f.id.endsWith("worktree") && (code === "kept" || code === "inuse");
        });
        row.state = "needs";
        row.title = worktreeKept
            ? t("review.validate.row.folders.kept")
            : t(removed.length > 0 ? "review.validate.row.folders.partial" : "review.validate.row.folders.notRemoved");
        const told = new Set([...removed, ...kept].map((f) => f.id));
        row.lines = details.filter((r) => told.has(r.id as (typeof FolderSteps)[number])).flatMap((r) => r.lines);
        return row;
    }
    const gone = (id: string) => removed.some((f) => f.id === id);
    if (gone("review-worktree") || gone("agent-worktree")) {
        row.state = "done";
        row.title = t("review.validate.row.folders.done");
        row.lines = [t("review.validate.row.folders.doneFolder")];
        return row;
    }
    if (gone("local-branch") || gone("remote-branch")) {
        row.state = "done";
        row.title = t("review.validate.row.folders.done");
        row.lines = [t("review.validate.row.folders.doneBranch")];
        return row;
    }
    row.state = "skipped";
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
    const notRun = notRunOf(input.source, input.cleanup != null);
    if (notRun != null) {
        row.state = "skipped";
        row.title = t("review.validate.row.trunk.notRun", { base });
        row.lines = [];
        return row;
    }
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
    const notRun = notRunOf(input.source, input.cleanup != null);
    if (notRun != null) {
        row.state = "skipped";
        row.title = t("review.validate.row.others.notRun");
        row.lines = [];
        return row;
    }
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

// What comes after the merge, said in the Merge step (FR-REV-038): the plan's cleanup in one line of the form "Then:
// Ticket #414 is closed and moved to Done, the working folder and its branches are removed unless one holds work", true
// for this pull request (a ticket it does not close, no ticket, several, no board, no folder), and the full plan with the
// sentences the five-step stepper told, for Show. null when the plan carries no cleanup.
export type AfterMerge = { line: string; details: { id: string; label: string; lines: string[] }[] };

const PlannedFolders = ["review-worktree", "agent-worktree"] as const;

export function afterMerge(
    t: Translate,
    plan: ReviewMergePlan | undefined,
    steps: readonly ValidateStep[],
    facts: ExplainFacts | null,
    factsFailed = false
): AfterMerge | null {
    const source = plan?.cleanup ?? [];
    if (plan == null || source.length === 0) {
        return null;
    }
    const of = (id: string) => source.find((s) => s.id === id);
    const close = of("ticket-close");
    const board = boardOf(source) === "yes";
    const closing = facts?.ticketsread ? (facts.closing ?? []) : [];
    const tickets = closing.length > 0 ? closing : close?.ticket ? [close.ticket] : [];
    // The plan names one ticket; when the list GitHub holds could not be read, the pull request may close others, and a
    // line naming that one would say it is the only one.
    const listUnread =
        factsFailed || (facts != null && !facts.ticketsread && (facts.ticket ?? 0) + (facts.closing ?? []).length > 0);
    const clauses: string[] = [];
    if (close?.code === "noticket" || (tickets.length === 0 && !close?.ticket && !plan.ticket)) {
        clauses.push(t("review.validate.after.ticket.none"));
    } else if (close?.code === "notclosing") {
        clauses.push(t("review.validate.after.ticket.keeps", { ticket: close.ticket ?? plan.ticket ?? 0 }));
    } else if (listUnread) {
        clauses.push(t(board ? "review.validate.after.ticket.unknownDone" : "review.validate.after.ticket.unknown"));
    } else {
        const list = tickets.length > 0 ? tickets : [close?.ticket ?? plan.ticket ?? 0];
        const many = list.length > 1;
        const key = many
            ? board
                ? "review.validate.after.ticket.manyDone"
                : "review.validate.after.ticket.many"
            : board
              ? "review.validate.after.ticket.oneDone"
              : "review.validate.after.ticket.one";
        clauses.push(t(key, { ticket: list[0], tickets: numberList(t, list) }));
    }
    const folder = PlannedFolders.some((id) => of(id)?.code === "willremove");
    const branches = ["local-branch", "remote-branch"].some((id) => of(id) != null && !of(id).code);
    if (folder && branches) {
        clauses.push(t("review.validate.after.folders.both"));
    } else if (branches) {
        clauses.push(t("review.validate.after.folders.branches"));
    } else if (folder) {
        clauses.push(t("review.validate.after.folders.folder"));
    } else {
        clauses.push(t("review.validate.after.folders.none"));
    }
    const details = steps
        .filter((s) => s.id === "ticket" || s.id === "cleanup" || s.id === "others")
        .flatMap((s) => [
            ...s.lines.map((line, i) => ({ id: `${s.id}-line-${i}`, label: s.title, lines: [line] })),
            ...s.rows.map((r) => ({ id: `${s.id}-${r.id}`, label: r.label, lines: r.lines })),
        ]);
    return { line: t("review.validate.after.line", { what: clauses.join(", ") }), details };
}

export type CleanupHeading = "running" | "done" | "needs" | "failed" | "notrun";

// What the merge itself did, told at the head of the Cleanup (FR-REV-038): its outcome ("Rebased and merged into develop at
// abc1234"), that GitHub updated the branch first, the fetch that failed with its error, and a cleanup that did not run
// with the reason and the error. The merge step's own lines and the cleanup's, kept as the five-step stepper told them.
export type CleanupOutcome = {
    state: StepState;
    lines: string[];
    error?: string;
    notRun: boolean;
};

const NotRunHeads: Record<NotRun["kind"], string> = {
    notmerged: "review.validate.cleanup.mergeNotShown",
    unreadable: "review.validate.cleanup.mergeUnreadable",
    unconfirmed: "review.validate.cleanup.mergeUnconfirmed",
};

export function cleanupOutcome(t: Translate, input: CleanupInput): CleanupOutcome | null {
    if (input.record?.state !== "merged") {
        return null;
    }
    const merge = validateStep(input, "merge");
    const cleanup = validateStep(input, "cleanup");
    const notRun = notRunOf(input.source, input.cleanup != null);
    const fetchFailed = input.cleanup != null && (cleanup?.error ?? "") !== "";
    // "Rebased and merged into develop at abc1234" is told only of a merge GitHub shows: when the cleanup did not run
    // for lack of it, the first row says that instead, in a mark of its own (a warning, not a failure: the merge may
    // be there and GitHub late).
    const mergeLines = notRun != null ? [t(NotRunHeads[notRun.kind])] : (merge?.lines ?? []);
    const lines = [...mergeLines, ...(input.cleanup != null ? (cleanup?.lines ?? []) : [])];
    const errors = [merge?.error, cleanup?.error].filter((e): e is string => !!e);
    const unique = lines.filter((line, i) => lines.indexOf(line) === i);
    // A cleanup that did not run says it in its own sentence, kept as the merge step told it.
    if (notRun != null && !unique.includes(notRunLine(t, notRun))) {
        unique.push(notRunLine(t, notRun));
    }
    const failed = merge?.state === "failed";
    return {
        state: failed ? "failed" : notRun != null || fetchFailed ? "needs" : "done",
        lines: unique,
        error: errors.length > 0 ? errors.join("\n") : (notRun?.error ?? undefined),
        notRun: notRun != null,
    };
}

// The title of the step: it says when a row waits for the developer or failed, and when everything is put away. A
// cleanup that did not run is never "put away".
export function cleanupHeading(rows: readonly CleanupRow[], notRun = false): CleanupHeading {
    if (notRun) {
        return "notrun";
    }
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
