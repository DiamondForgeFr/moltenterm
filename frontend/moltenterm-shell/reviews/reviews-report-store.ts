// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge report of the Integration panel (#3122), by project folder: the one message that tells what a merge did, fed
// by GitHub's list (noteRead) and by the merge queue's run (noteRun), in whichever order and as often as they speak. What
// the developer read is kept per merge, per queue run and per rebase need (reviews-report-ledger.ts), in every view of the
// app: a source that speaks late brings back only what was not read, and a rebase need found after its merge was read is
// a message of its own. A queue run the developer read is dismissed at wavesrv too, so it does not come back after a
// restart either; putting a rebase off or handing it over reads the rebase only, and a queue run that asks something
// stays, unread, until the developer closes it. Only the merges of a queue run still running wait for its end (they are in the run, which a restart
// reports as interrupted); what asks something of the developer is shown as soon as it is known.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import type { Phrase } from "../i18n/phrase";
import { BatchRuns } from "./reviews-batch-client";
import { batchActive, type BatchRun } from "./reviews-batch-model";
import type { Forecast } from "./reviews-forecast-model";
import {
    answeredOf,
    joinReports,
    mergedSince,
    pruneReport,
    readOf,
    reportIsEmpty,
    reportOfRead,
    reportOfRun,
    runAsks,
    sameReport,
    splitByRun,
    withoutRead,
    withoutTold,
    type MergeReport,
} from "./reviews-merge-report";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import {
    forgetMerged,
    queueMemory,
    type AfterMergeNeed,
    type MergeQueue,
    type QueueMemory,
} from "./reviews-queue-model";
import { ReportLedger, watchLedger } from "./reviews-report-ledger";
import { ReviewsModel } from "./reviews-store";

// A run the developer read whose dismissal wavesrv did not take is asked again when the run is next seen, this many
// times at most.
export const DismissTries = 2;

// A queue that ended longer ago than this is no news to a face that smiles, whenever its message is shown.
export const JustHappenedMs = 5 * 60 * 1000;

// What the merges seen in this session keep per project: a bound, the oldest go first.
const HappenedKept = 200;

export type ReportsEnv = {
    ledger?: ReportLedger;
    now?: () => number;
};

export class MergeReports {
    private static instance: MergeReports = null;

    // The message of each project, once one exists.
    reportsAtom = atom({}) as PrimitiveAtom<Record<string, MergeReport>>;
    // The merges that just happened, as this session saw them, whether their message waits for a queue's end or not:
    // what Brokk smiles at. A merge that was already told when the app opened is not among them.
    happenedAtom = atom({}) as PrimitiveAtom<Record<string, { merged: number[] }>>;
    // The queue each project's last read showed, which the next read is compared with.
    memories: Record<string, QueueMemory> = {};
    // The merges a read said of PRs a queue still running merged: held, so that one message tells the whole run once it
    // ends. Nothing that asks something of the developer is held.
    held: Record<string, MergeReport> = {};
    // The list of each project's last read, which a run that ends is compared with.
    listedOf: Record<string, readonly ReviewPr[]> = {};
    ledger: ReportLedger;
    dismissTries = new Map<string, number>();
    private nowOf: () => number;
    private startedAt: number;
    private stopWatching: () => void = null;

    private constructor(env: ReportsEnv = {}) {
        this.ledger = env.ledger ?? new ReportLedger();
        this.nowOf = env.now ?? Date.now;
        this.startedAt = this.nowOf();
    }

    // make: a store of its own, for a test that plays two views of the app.
    static make(env?: ReportsEnv): MergeReports {
        return new MergeReports(env);
    }

    static getInstance(env?: ReportsEnv): MergeReports {
        if (MergeReports.instance == null) {
            MergeReports.instance = MergeReports.make(env);
        }
        return MergeReports.instance;
    }

    static resetInstance(): void {
        MergeReports.instance?.stop();
        MergeReports.instance = null;
    }

    stop() {
        this.stopWatching?.();
        this.stopWatching = null;
    }

    // Another view of the app read a report: what it read goes from this one too.
    private ensureWatch() {
        if (this.stopWatching == null) {
            this.stopWatching = watchLedger(() => this.dropRead());
        }
    }

    dropRead() {
        const view = this.ledger.view();
        const shown = globalStore.get(this.reportsAtom);
        const next: Record<string, MergeReport> = {};
        let changed = false;
        for (const [dir, report] of Object.entries(shown)) {
            const rest = withoutRead(report, dir, view);
            if (rest == null || !sameReport(rest, report)) {
                changed = true;
            }
            if (rest != null) {
                next[dir] = sameReport(rest, report) ? report : rest;
            }
        }
        if (changed) {
            globalStore.set(this.reportsAtom, next);
        }
        for (const [dir, report] of Object.entries(this.held)) {
            const rest = withoutRead(report, dir, view);
            if (rest == null) {
                delete this.held[dir];
            } else {
                this.held[dir] = rest;
            }
        }
    }

    // noteHappened: merges this session saw happen, for Brokk's face.
    private noteHappened(dir: string, numbers: readonly number[]) {
        const shown = globalStore.get(this.happenedAtom);
        const known = shown[dir]?.merged ?? [];
        const fresh = numbers.filter((n, i) => !known.includes(n) && numbers.indexOf(n) === i);
        if (fresh.length === 0) {
            return;
        }
        globalStore.set(this.happenedAtom, { ...shown, [dir]: { merged: [...known, ...fresh].slice(-HappenedKept) } });
    }

    // noteRead: a new read of a project's list against the queue the last one showed. takenByQueue: the PRs the running
    // merge queue rebases itself. inRun: the PRs of the merge queue that still runs, whose merges are told once it ends.
    noteRead(
        dir: string,
        answer: ReviewsAnswer,
        listed: readonly ReviewPr[],
        queue: MergeQueue,
        forecast: Forecast,
        takenByQueue: (number: number) => boolean,
        inRun: (number: number) => boolean
    ) {
        this.ensureWatch();
        this.listedOf[dir] = listed;
        let memory = this.memories[dir];
        const read = reportOfRead(memory, answer, listed, takenByQueue);
        if (read != null) {
            this.noteHappened(dir, read.merged);
            const { free, held } = splitByRun(read, inRun ?? (() => false));
            if (held != null) {
                this.held[dir] = joinReports(this.held[dir], held);
            }
            this.add(dir, free);
            memory = forgetMerged(memory, read.merged);
        }
        this.memories[dir] = queueMemory(queue, forecast, listed) ?? memory;
        this.prune(dir, listed);
    }

    // noteRun: the merge queue's run of a project changed. A run that ends gives the message its account, with what the
    // reads said of its merges meanwhile; one the developer read (here or in another view) takes its message away.
    noteRun(dir: string, run: BatchRun) {
        this.ensureWatch();
        if (run == null || batchActive(run)) {
            return;
        }
        if (run.dismissed) {
            this.dropRun(dir, run);
            return;
        }
        this.retryDismiss(dir, run);
        const held = this.held[dir];
        delete this.held[dir];
        const listed = this.listedOf[dir];
        const heldNow = held != null && listed != null ? pruneReport(held, listed) : held;
        const account = reportOfRun(run, this.nowOf());
        if (account != null && this.justEnded(run)) {
            this.noteHappened(dir, mergedSince(run, this.startedAt));
        }
        this.add(dir, joinReports(heldNow, account));
    }

    // A queue that ended a moment ago: its message tells it, and Brokk smiles at the merges made while this session was
    // open, not at those of a queue that was resumed after a restart and made before it, or that ended while the app was
    // closed.
    private justEnded(run: BatchRun): boolean {
        return this.nowOf() - (run.endedat ?? 0) <= JustHappenedMs;
    }

    private add(dir: string, report: MergeReport) {
        const unread = withoutRead(report, dir, this.ledger.view());
        if (unread == null) {
            return;
        }
        const shown = globalStore.get(this.reportsAtom);
        const joined = joinReports(shown[dir], unread);
        if (joined === shown[dir]) {
            return;
        }
        globalStore.set(this.reportsAtom, { ...shown, [dir]: joined });
    }

    private prune(dir: string, listed: readonly ReviewPr[]) {
        const shown = globalStore.get(this.reportsAtom);
        const report = shown[dir];
        const pruned = pruneReport(report, listed);
        if (pruned !== report) {
            this.replace(dir, pruned);
        }
        if (this.held[dir] != null) {
            this.held[dir] = pruneReport(this.held[dir], listed);
        }
    }

    // replace: the message of a project becomes this one, or goes when nothing is left of it.
    private replace(dir: string, report: MergeReport) {
        if (reportIsEmpty(report)) {
            this.remove(dir);
            return;
        }
        globalStore.set(this.reportsAtom, { ...globalStore.get(this.reportsAtom), [dir]: report });
    }

    private remove(dir: string): MergeReport {
        const shown = globalStore.get(this.reportsAtom);
        const report = shown[dir];
        if (report == null) {
            return null;
        }
        const next = { ...shown };
        delete next[dir];
        globalStore.set(this.reportsAtom, next);
        return report;
    }

    // A run another view of the app dismissed: its message and what was held for it go.
    private dropRun(dir: string, run: BatchRun) {
        const numbers = new Set(run.items.map((it) => it.number));
        const held = this.held[dir];
        if (held != null && held.merged.every((n) => numbers.has(n))) {
            delete this.held[dir];
        }
        const shown = globalStore.get(this.reportsAtom)[dir];
        if (shown?.run?.id === run.id) {
            this.remove(dir);
        }
    }

    // close: the developer read it, or it was in front of them for long enough. What it told is read, here and in every
    // view, and the run it told of is dismissed at wavesrv.
    close(dir: string) {
        const report = this.remove(dir);
        if (report == null) {
            return;
        }
        this.ledger.markRead(dir, readOf(report));
        if (report.run != null) {
            this.dismissRun(dir, report.run.id, report.run.base);
        }
    }

    // later: "Later" on a rebase to hand over answers the rebase needs, and nothing else: they and the merges the message
    // told are read and leave, here and in every view. A queue run that asks something stays, unread and not dismissed,
    // with its own buttons: putting a rebase off does not read a stop. Without such a run, it closes the message.
    later(dir: string) {
        const report = globalStore.get(this.reportsAtom)[dir];
        if (report == null) {
            return;
        }
        if (!runAsks(report)) {
            this.close(dir);
            return;
        }
        this.ledger.markRead(dir, answeredOf(report));
        this.replace(dir, withoutTold(report, report));
    }

    // The run is dismissed only while it is still the project's current one: wavesrv dismisses the current run of the
    // folder and the base whatever id is sent, so an older run's message must not dismiss a newer queue's.
    private dismissRun(dir: string, id: string, base: string) {
        const key = `${dir}\u0001${id}`;
        const runs = BatchRuns.getInstance();
        const current = runs.runOf(dir, base);
        if (current == null || current.id !== id || batchActive(current) || current.dismissed) {
            return;
        }
        const tries = this.dismissTries.get(key) ?? 0;
        if (tries >= DismissTries) {
            return;
        }
        this.dismissTries.set(key, tries + 1);
        runs.dismiss(current).catch((e) => console.log("reviews: merge queue dismiss", e));
    }

    // A run read here whose dismissal did not land stays at wavesrv as it was: asked again once it is seen again.
    private retryDismiss(dir: string, run: BatchRun) {
        const read = this.ledger.view().runRead(dir, run.id);
        if (!read || run.dismissed) {
            return;
        }
        const key = `${dir}\u0001${run.id}`;
        const tries = this.dismissTries.get(key) ?? 0;
        if (tries === 0 || tries >= DismissTries) {
            return;
        }
        this.dismissRun(dir, run.id, run.base);
    }

    // handOver: "Hand the rebase over": each PR named goes to its agent, as Ask for a rebase does (a busy agent gets it
    // after its task, the card says so). When every one went, the message the developer clicked on is read and leaves;
    // what joined it while an agent was being chosen stays, unread. One that could not be asked stays with a line that
    // says why, and the ones that went leave it. The developer who gives up the choice of an agent has sent nothing:
    // nothing leaves.
    async handOver(dir: string, repo: string, listed: readonly ReviewPr[]): Promise<void> {
        const told = globalStore.get(this.reportsAtom)[dir];
        if (told == null) {
            return;
        }
        const model = ReviewsModel.getInstance();
        const handed: AfterMergeNeed[] = [];
        const lines: Phrase[] = [];
        let gaveUp = false;
        for (const need of told.needs) {
            const pr = listed.find((p) => p.number === need.number);
            if (pr == null) {
                continue;
            }
            const outcome = await model.askRebase(dir, pr, repo, need.after);
            if (outcome == null) {
                gaveUp = true;
                break;
            }
            if (outcome.busy != null) {
                model.queueAsk(dir, pr, repo, "rebase", outcome.busy, need.after);
                handed.push(need);
            } else if (outcome.kind === "asked") {
                handed.push(need);
            } else {
                lines.push(outcome.text);
            }
        }
        this.settleHandOver(dir, told, handed, lines, gaveUp);
    }

    // The message as it is now, not as it was at the click: what the click told leaves it, the rest stays. A queue run
    // that asks something stays too, unread and not dismissed: a rebase handed over is not a stop read.
    private settleHandOver(dir: string, told: MergeReport, handed: AfterMergeNeed[], lines: Phrase[], gaveUp: boolean) {
        const whole = lines.length === 0 && !gaveUp;
        this.ledger.markRead(dir, whole ? answeredOf(told) : { needs: handed });
        if (whole && told.run != null && !runAsks(told)) {
            this.dismissRun(dir, told.run.id, told.run.base);
        }
        const current = globalStore.get(this.reportsAtom)[dir];
        if (current == null || (!whole && handed.length === 0 && lines.length === 0)) {
            return;
        }
        if (whole) {
            this.replace(dir, withoutTold(current, told));
            return;
        }
        this.replace(dir, {
            ...current,
            needs: current.needs.filter((n) => !handed.some((h) => h.number === n.number && h.after === n.after)),
            failures: lines.length > 0 ? lines : current.failures,
            seq: current.seq + 1,
        });
    }
}
