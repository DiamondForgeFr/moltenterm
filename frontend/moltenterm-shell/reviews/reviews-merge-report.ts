// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge report (#3122): the one message that tells the developer what a merge did, in the Integration panel. Two
// sources know it, each in its own time: GitHub's list (a queued PR left the list and is among the merged ones, with the
// PRs its merge puts in conflict) and wavesrv's merge queue run (what the queue merged, stopped, did not reach). The
// report is what both say, joined: either one first gives the message, the second adds to it, and a source that comes
// late, once the message was read, brings nothing back (reviews-report-ledger.ts holds what was read). Pure: the store,
// the view and the tests read the same functions; the sentences are worded where they show, from the data kept here.
//
// What is called a PR here carries the PR's own number, never its ticket's (#3122): "PR #4412".

import { wordPhrase, type Phrase } from "../i18n/phrase";
import { batchActive, batchIsGroup, batchReasonText, type BatchItem, type BatchRun } from "./reviews-batch-model";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import type { AfterMergeNeed, QueueMemory, ShownNumbers } from "./reviews-queue-model";
import { LedgerMaxAgeMs, type LedgerView } from "./reviews-report-ledger";

// What a merge queue run left of its PRs, kept as the run said it (the reasons are worded where they show).
export type ReportRun = {
    id: string;
    base: string;
    group: boolean;
    state: "done" | "cancelled" | "interrupted";
    merged: number[];
    left: BatchItem[];
    endedat: number;
};

export type MergeReport = {
    // The PRs merged, whichever source said so, in the order they were said.
    merged: number[];
    // The open PRs a merge now puts in conflict, and the drafts (said apart: nothing is asked of them).
    needs: AfterMergeNeed[];
    drafts: AfterMergeNeed[];
    // The GitHub read that showed it: the merged steps stay struck through while it is the list's.
    read: number;
    // The number each listed PR showed (for the struck steps of the queue block); never used in a sentence.
    ids?: ShownNumbers;
    titles?: Record<number, string>;
    failures?: Phrase[];
    run?: ReportRun;
    base: string;
    // Grows each time the message gains something: a second merge joined it, a run ended on it.
    seq: number;
};

export type ReportWords = {
    t: (key: string, vars?: Record<string, string | number>) => string;
    tc: (key: string, count: number, vars?: Record<string, string | number>) => string;
};

// ---- What the sources say ----

// A PR its merge may have put in conflict stays on the message while GitHub says it conflicts or has not computed yet.
function mayConflict(pr: ReviewPr): boolean {
    return pr.merge === "conflicts" || pr.merge === "unknown";
}

// reportOfRead: the steps of the remembered queue the new read lists as merged, the PRs still waiting for review their
// merge puts in conflict (those the running merge queue already takes left out), and the drafts apart. null when no step
// was merged.
export function reportOfRead(
    memory: QueueMemory,
    answer: ReviewsAnswer,
    listed: readonly ReviewPr[],
    takenByQueue?: (number: number) => boolean
): MergeReport {
    if (memory == null || answer == null) {
        return null;
    }
    const byNumber = new Map((listed ?? []).map((pr) => [pr.number, pr]));
    const mergedNow = new Map((answer.merged ?? []).map((pr) => [pr.number, pr]));
    const merged = memory.numbers.filter((n) => !byNumber.has(n) && mergedNow.has(n));
    if (merged.length === 0) {
        return null;
    }
    const needs: AfterMergeNeed[] = [];
    const drafts: AfterMergeNeed[] = [];
    for (const m of merged) {
        for (const impact of memory.impacts[m] ?? []) {
            const pr = byNumber.get(impact.number);
            if (pr == null || !mayConflict(pr) || takenByQueue?.(impact.number)) {
                continue;
            }
            const into = pr.draft ? drafts : needs;
            if (into.some((n) => n.number === impact.number)) {
                continue;
            }
            into.push({ number: impact.number, after: m, paths: impact.paths, pathcount: impact.pathcount });
        }
    }
    const titles: Record<number, string> = {};
    for (const m of merged) {
        const title = mergedNow.get(m)?.title;
        if (title) {
            titles[m] = title;
        }
    }
    return {
        merged,
        needs,
        drafts,
        read: answer.githubat ?? 0,
        ids: memory.ids,
        titles,
        base: answer.target ?? "",
        seq: 1,
    };
}

function mergedItem(item: BatchItem): boolean {
    return item.state === "merged" || (item.state === "skipped" && item.reason === "mergedaway");
}

// The developer took it out of the queue themselves: nothing to say about it.
function withdrawnByYou(item: BatchItem): boolean {
    return item.reason === "withdrawn" || (item.state === "withdrawn" && item.byyou === true);
}

const NotReachedReasons = ["notreached", "cancelled", "interrupted"];

// A PR the run set aside for a reason of its own (a failing check, a conflict, a rule), against one it never got to.
export function stoppedForReason(item: BatchItem): boolean {
    if (!item.reason || NotReachedReasons.includes(item.reason)) {
        return false;
    }
    return ["stopped", "failed", "voided", "skipped", "withdrawn"].includes(item.state);
}

// reportOfRun: what an ended queue did: the PRs it merged and the ones it left. null while it runs, once the developer
// dismissed it, when it ended long ago, and when it only holds what the developer took out themselves.
export function reportOfRun(run: BatchRun, now: number): MergeReport {
    if (run == null || batchActive(run) || run.dismissed) {
        return null;
    }
    if ((run.endedat ?? 0) > 0 && now - run.endedat > LedgerMaxAgeMs) {
        return null;
    }
    const merged = run.items.filter(mergedItem).map((it) => it.number);
    const left = run.items.filter((it) => !mergedItem(it) && !withdrawnByYou(it));
    if (merged.length === 0 && left.length === 0) {
        return null;
    }
    const titles: Record<number, string> = {};
    for (const it of run.items) {
        if (mergedItem(it) && it.title) {
            titles[it.number] = it.title;
        }
    }
    const state = run.state === "cancelled" || run.state === "interrupted" ? run.state : "done";
    return {
        merged,
        needs: [],
        drafts: [],
        read: 0,
        titles,
        base: run.base,
        run: { id: run.id, base: run.base, group: batchIsGroup(run), state, merged, left, endedat: run.endedat ?? 0 },
        seq: 1,
    };
}

// ---- Joining, pruning, what was read ----

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
    return a.length === b.length && a.every((n) => b.includes(n));
}

function sameNeeds(a: readonly AfterMergeNeed[], b: readonly AfterMergeNeed[]): boolean {
    return a.length === b.length && a.every((n) => b.some((o) => o.number === n.number && o.after === n.after));
}

function sameRun(a: ReportRun, b: ReportRun): boolean {
    if (a == null || b == null) {
        return a == b;
    }
    return (
        a.id === b.id &&
        a.state === b.state &&
        sameNumbers(a.merged, b.merged) &&
        a.left.length === b.left.length &&
        a.left.every((it, i) => it.number === b.left[i].number && it.state === b.left[i].state)
    );
}

// sameReport: nothing the developer reads differs.
export function sameReport(a: MergeReport, b: MergeReport): boolean {
    if (a == null || b == null) {
        return a == b;
    }
    return (
        sameNumbers(a.merged, b.merged) &&
        sameNeeds(a.needs, b.needs) &&
        sameNeeds(a.drafts, b.drafts) &&
        sameRun(a.run, b.run) &&
        (a.failures?.length ?? 0) === (b.failures?.length ?? 0)
    );
}

function union(a: readonly number[], b: readonly number[]): number[] {
    return [...new Set([...a, ...b])];
}

function unionNeeds(a: readonly AfterMergeNeed[], b: readonly AfterMergeNeed[], merged: readonly number[]) {
    return [...a, ...b].filter(
        (n, i, all) => !merged.includes(n.number) && all.findIndex((o) => o.number === n.number) === i
    );
}

// joinReports: a second source, or a second merge, before the message was read adds to it. It is the shown one itself
// when it adds nothing, so a source that says again what it said changes nothing and starts nothing again.
export function joinReports(shown: MergeReport, next: MergeReport): MergeReport {
    if (shown == null) {
        return next;
    }
    if (next == null) {
        return shown;
    }
    const merged = union(shown.merged, next.merged);
    const run = newerRun(shown.run, next.run);
    const joined: MergeReport = {
        merged,
        needs: unionNeeds(shown.needs, next.needs, merged),
        drafts: unionNeeds(shown.drafts, next.drafts, merged),
        read: Math.max(shown.read, next.read),
        ids: { ...shown.ids, ...next.ids },
        titles: { ...shown.titles, ...next.titles },
        failures: shown.failures,
        run,
        base: run?.base || next.base || shown.base,
        seq: shown.seq,
    };
    if (sameReport(joined, shown)) {
        return joined.read === shown.read ? shown : { ...shown, read: joined.read };
    }
    return { ...joined, seq: shown.seq + 1 };
}

function newerRun(a: ReportRun, b: ReportRun): ReportRun {
    if (a == null || b == null) {
        return a ?? b;
    }
    if (a.id === b.id) {
        return b;
    }
    return b.endedat >= a.endedat ? b : a;
}

// pruneReport: the PRs that stopped being a need after a new read (merged, closed, rebased, or no longer in conflict) go
// from the message, so it never says what is no longer so. listed: the PRs of the read.
export function pruneReport(report: MergeReport, listed: readonly ReviewPr[]): MergeReport {
    if (report == null || (report.needs.length === 0 && report.drafts.length === 0)) {
        return report;
    }
    const byNumber = new Map((listed ?? []).map((pr) => [pr.number, pr]));
    const needs = report.needs.filter((n) => {
        const pr = byNumber.get(n.number);
        return pr != null && !pr.draft && mayConflict(pr);
    });
    const drafts = report.drafts.filter((n) => {
        const pr = byNumber.get(n.number);
        return pr != null && pr.draft && mayConflict(pr);
    });
    if (needs.length === report.needs.length && drafts.length === report.drafts.length) {
        return report;
    }
    return { ...report, needs, drafts };
}

// withoutRead: what the developer has not read yet of the report; null when nothing is left of it. A fact is spent once
// the merge it comes from was read, and a run once it was: a rebase need goes with the merge it follows. A run that
// asks something of the developer (it stopped, was cancelled or interrupted) stays until it is read, whatever else was.
export function withoutRead(report: MergeReport, dir: string, view: LedgerView): MergeReport {
    if (report == null) {
        return null;
    }
    const merged = report.merged.filter((n) => !view.mergedRead(dir, n));
    const unspent = (n: AfterMergeNeed) => !view.mergedRead(dir, n.after);
    const unread: MergeReport = {
        ...report,
        merged,
        needs: report.needs.filter(unspent),
        drafts: report.drafts.filter(unspent),
        run: report.run != null && !view.runRead(dir, report.run.id) ? report.run : undefined,
    };
    if (merged.length === 0 && (unread.run == null || reportLeavesAlone(unread))) {
        return null;
    }
    return unread;
}

// What the developer read when the message left: the merges, and the run.
export function readOf(report: MergeReport): { merged: number[]; run?: string } {
    return { merged: report.merged, run: report.run?.id };
}

// splitByRun: the part of a GitHub read that belongs to a merge queue still running, held until it ends so that one
// message tells the whole run, and the part that does not.
export function splitByRun(
    report: MergeReport,
    inRun: (number: number) => boolean
): { free: MergeReport; held: MergeReport } {
    if (report == null) {
        return { free: null, held: null };
    }
    const part = (keep: (n: number) => boolean): MergeReport => {
        const merged = report.merged.filter(keep);
        if (merged.length === 0) {
            return null;
        }
        return {
            ...report,
            merged,
            needs: report.needs.filter((n) => keep(n.after)),
            drafts: report.drafts.filter((n) => keep(n.after)),
        };
    };
    return { free: part((n) => !inRun(n)), held: part((n) => inRun(n)) };
}

// ---- What the message asks of the developer ----

// reportLeavesAlone: nothing asks anything of the developer: the PRs were merged, no PR needs a rebase, and a queue that
// ran ended whole. Such a message goes by itself once read; any other stays until the developer closes it.
export function reportLeavesAlone(report: MergeReport): boolean {
    if (report == null) {
        return false;
    }
    if (report.needs.length > 0 || (report.failures?.length ?? 0) > 0) {
        return false;
    }
    return report.run == null || (report.run.state === "done" && report.run.left.length === 0);
}

export type ReportAction = "handOver" | "later" | "goTo" | "close";

// reportActions: the buttons of a message that stays. A message that leaves by itself has only its cross. goTo: the PR the
// queue left that asks for the developer, to go to.
export function reportActions(report: MergeReport): { actions: ReportAction[]; goTo?: number } {
    if (report == null || reportLeavesAlone(report)) {
        return { actions: [] };
    }
    if (report.needs.length > 0) {
        return { actions: ["handOver", "later"] };
    }
    const left = report.run?.left ?? [];
    const target = (left.find(stoppedForReason) ?? left[0])?.number;
    return target != null ? { actions: ["goTo", "close"], goTo: target } : { actions: ["close"] };
}

// ---- The words ----

// A clause that finishes "PR #4415 is not merged: …" for the reasons a queue stops on most; any other reason is worded as
// a sentence of its own, as the queue words it everywhere else.
const WhyClauses = ["failing", "blocked", "conflict", "citimeout", "draft", "closed", "headmoved", "pushed"];

function whyClause(words: ReportWords, item: BatchItem, base: string): string {
    if (!WhyClauses.includes(item.reason)) {
        return "";
    }
    if (item.reason === "failing") {
        const names = (item.names ?? []).join(", ");
        return names
            ? words.t("reviews.mergeReport.why.failing", { names })
            : words.t("reviews.mergeReport.why.failingNoNames");
    }
    return words.t(`reviews.mergeReport.why.${item.reason}`, { base });
}

function asSentence(text: string): string {
    const trimmed = (text ?? "").trim();
    return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function listWords(words: ReportWords, items: string[]): string {
    if (items.length <= 1) {
        return items[0] ?? "";
    }
    return words.t("reviews.queue.listAnd", { head: items.slice(0, -1).join(", "), last: items[items.length - 1] });
}

export type ReportText = {
    text: string;
    // The title of the one PR merged, under the sentence.
    sub: string;
    // The words that name a PR in the text, which the message strengthens.
    prs: string[];
};

// reportText: what the message says, in the interface language. Every PR is "PR #number" with its own number.
export function reportText(words: ReportWords, report: MergeReport): ReportText {
    if (report == null) {
        return { text: "", sub: "", prs: [] };
    }
    const base = report.run?.base || report.base || "";
    const prs: string[] = [];
    const pr = (number: number): string => {
        const word = words.t("reviews.words.pr", { number });
        if (!prs.includes(word)) {
            prs.push(word);
        }
        return word;
    };
    const list = (numbers: number[]) => listWords(words, numbers.map(pr));
    const mergedSentence = (numbers: number[]) =>
        words.tc("reviews.mergeReport.merged", numbers.length, { prs: list(numbers), base });
    const sentences: string[] = [];
    const run = report.run;
    if (run != null) {
        // A queue of one PR that could not merge has nothing to sum up: it says what happened to that PR.
        const single = !run.group && run.state === "done" && run.merged.length === 0 && run.left.length === 1;
        const stopSentence = (item: BatchItem, key: "stopped" | "failed") => {
            const clause = whyClause(words, item, run.base);
            return clause
                ? words.t(`reviews.mergeReport.left.${key}`, { pr: pr(item.number), why: clause })
                : words.t(`reviews.mergeReport.left.${key}Text`, {
                      pr: pr(item.number),
                      why: asSentence(batchReasonText(item, run.base)),
                  });
        };
        if (single && stoppedForReason(run.left[0])) {
            sentences.push(stopSentence(run.left[0], "failed"));
        } else {
            const what: string[] = [
                run.merged.length > 0 ? mergedSentence(run.merged) : words.t("reviews.mergeReport.none"),
            ];
            for (const item of run.left.filter(stoppedForReason)) {
                what.push(stopSentence(item, "stopped"));
            }
            const notReached = run.left.filter((it) => !stoppedForReason(it)).map((it) => it.number);
            if (notReached.length > 0) {
                what.push(
                    words.tc("reviews.mergeReport.left.notReached", notReached.length, { prs: list(notReached) })
                );
            }
            const state = run.state === "done" && run.left.length > 0 ? "stopped" : run.state;
            const kind = run.group ? "group" : "queue";
            sentences.push(words.t(`reviews.mergeReport.run.${kind}.${state}`, { what: what.join(" ") }));
        }
    }
    const others = run != null ? report.merged.filter((n) => !run.merged.includes(n)) : report.merged;
    if (others.length > 0) {
        sentences.push(mergedSentence(others));
    }
    for (const need of report.needs) {
        sentences.push(
            words.t(need.paths.length > 0 ? "reviews.mergeReport.needs" : "reviews.mergeReport.needsNoPaths", {
                pr: pr(need.number),
                after: pr(need.after),
            })
        );
    }
    if (report.drafts.length > 0) {
        sentences.push(
            words.tc("reviews.mergeReport.drafts", report.drafts.length, {
                prs: list(report.drafts.map((d) => d.number)),
                base,
            })
        );
    }
    for (const failure of report.failures ?? []) {
        sentences.push(wordPhrase(failure));
    }
    const only = report.run == null && report.merged.length === 1 ? report.merged[0] : null;
    return { text: sentences.join(" "), sub: only != null ? (report.titles?.[only] ?? "") : "", prs };
}

export type ReportSegment = { text: string; strong: boolean };

// strongSegments: the text cut where it names a PR, for the numbers to be drawn stronger.
export function strongSegments(text: string, prs: readonly string[]): ReportSegment[] {
    if (prs.length === 0 || text === "") {
        return [{ text, strong: false }];
    }
    const escaped = [...prs].sort((a, b) => b.length - a.length).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(`(${escaped.join("|")})(?!\\d)`, "g");
    const rtn: ReportSegment[] = [];
    let at = 0;
    for (const match of text.matchAll(pattern)) {
        if (match.index > at) {
            rtn.push({ text: text.slice(at, match.index), strong: false });
        }
        rtn.push({ text: match[0], strong: true });
        at = match.index + match[0].length;
    }
    if (at < text.length) {
        rtn.push({ text: text.slice(at), strong: false });
    }
    return rtn;
}
