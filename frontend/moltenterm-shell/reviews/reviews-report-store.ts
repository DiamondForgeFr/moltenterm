// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merge report of the Integration panel (#3122), by project folder: the one message that tells what a merge did, fed
// by GitHub's list (noteRead) and by the merge queue's run (noteRun), in whichever order and as often as they speak. It
// is read once: when it leaves, by the developer or by the time it was in front of them, what it told is marked read
// (reviews-report-ledger.ts), in every view of the app, and a source that speaks late brings nothing back. A queue run
// the developer read is dismissed at wavesrv, so it does not come back after a restart either.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import type { Phrase } from "../i18n/phrase";
import { BatchRuns } from "./reviews-batch-client";
import { batchActive, type BatchRun } from "./reviews-batch-model";
import type { Forecast } from "./reviews-forecast-model";
import {
    joinReports,
    pruneReport,
    readOf,
    reportOfRead,
    reportOfRun,
    sameReport,
    splitByRun,
    withoutRead,
    type MergeReport,
} from "./reviews-merge-report";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import { forgetMerged, queueMemory, type MergeQueue, type QueueMemory } from "./reviews-queue-model";
import { ReportLedger, watchLedger } from "./reviews-report-ledger";
import { ReviewsModel } from "./reviews-store";

// A run the developer read whose dismissal wavesrv did not take is asked again when the run is next seen, this many
// times at most.
export const DismissTries = 2;

export type ReportsEnv = {
    ledger?: ReportLedger;
    now?: () => number;
};

export class MergeReports {
    private static instance: MergeReports = null;

    // The message of each project, once one exists.
    reportsAtom = atom({}) as PrimitiveAtom<Record<string, MergeReport>>;
    // The queue each project's last read showed, which the next read is compared with.
    memories: Record<string, QueueMemory> = {};
    // What a read said of PRs a queue still running merged: held, so that the message tells the whole run once it ends.
    held: Record<string, MergeReport> = {};
    // The list of each project's last read, which a run that ends is compared with.
    listedOf: Record<string, readonly ReviewPr[]> = {};
    ledger: ReportLedger;
    dismissTries = new Map<string, number>();
    private nowOf: () => number;
    private stopWatching: () => void = null;

    private constructor(env: ReportsEnv = {}) {
        this.ledger = env.ledger ?? new ReportLedger();
        this.nowOf = env.now ?? Date.now;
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
        this.add(dir, joinReports(heldNow, reportOfRun(run, this.nowOf())));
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
            globalStore.set(this.reportsAtom, { ...shown, [dir]: pruned });
        }
        if (this.held[dir] != null) {
            this.held[dir] = pruneReport(this.held[dir], listed);
        }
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
        const read = readOf(report);
        this.ledger.markRead(dir, read.merged, read.run);
        if (report.run != null) {
            this.dismissRun(dir, report.run.id, report.run.base);
        }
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
    // after its task, the card says so); what could not be asked stays on the message.
    async handOver(dir: string, repo: string, listed: readonly ReviewPr[]): Promise<void> {
        const report = globalStore.get(this.reportsAtom)[dir];
        if (report == null) {
            return;
        }
        const model = ReviewsModel.getInstance();
        const failures: Phrase[] = [];
        for (const need of report.needs) {
            const pr = listed.find((p) => p.number === need.number);
            if (pr == null) {
                continue;
            }
            const outcome = await model.askRebase(dir, pr, repo, need.after);
            if (outcome?.busy != null) {
                model.queueAsk(dir, pr, repo, "rebase", outcome.busy, need.after);
            } else if (outcome?.kind === "failed") {
                failures.push(outcome.text);
            }
        }
        if (failures.length === 0) {
            this.close(dir);
            return;
        }
        const shown = globalStore.get(this.reportsAtom);
        const current = shown[dir] ?? report;
        globalStore.set(this.reportsAtom, {
            ...shown,
            [dir]: { ...current, needs: [], failures, seq: current.seq + 1 },
        });
    }
}
