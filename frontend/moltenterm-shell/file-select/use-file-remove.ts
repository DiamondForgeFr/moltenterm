// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel's Move to trash and Delete permanently, as the panel holds them (FR-FILE-006 AC-6, AC-7, AC-11). The
// rules are file-remove.ts and the runner is bulk.ts; this controller keeps where the action stands:
//
//   idle      nothing asked
//   asking    the question is open over the listing; nothing has been touched, and what it holds is the plan, frozen
//   running   the entries go one after the other; Stop takes effect between two of them
//   report    the run is over and something did not go through (or it was stopped): the list, until OK
//
// It lives on the panel's model, not on the listing's view: the view is made again for each folder it shows, and a run
// that is going on must not end because the developer went to another folder. So a folder change answers Cancel to a
// question that is open (the entries it names are in the folder that was left), and a run and its report stay, drawn by
// the view of the folder that is shown now. Closing the panel (the model's disposal) ends the run between two entries.
//
// Escape, closing the question, showing another folder and losing the panel all answer Cancel. While one of the first
// three holds, the listing's keys are the question's, not the listing's: an arrow, a letter or Enter does nothing to it.
// That hold is the handler's own (keyWhileBusy): it stands whether or not the window also keeps the keys from the panel
// while one of its dialogs has the focus.
//
// One press is one action: an auto-repeat of a key never opens a question, starts a run or answers one. And nothing is
// asked while the listing is not the one the developer sees now (another connection or folder loading, or the refresh a
// run asked for not yet back), so a key never acts on rows that slid.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { atom, useAtomValue, type PrimitiveAtom } from "jotai";
import { makeBulkCancel, type BulkCancel, type BulkProgress, type BulkReport } from "./bulk";
import {
    hasNothingToReport,
    needsQuestion,
    planRemoval,
    runRemoval,
    type RemovePlan,
    type RemoveServices,
} from "./file-remove";
import type { SelectionEntry } from "./selection";

export type RemovalState =
    | { phase: "idle" }
    | { phase: "asking"; plan: RemovePlan }
    | { phase: "running"; plan: RemovePlan; index: number; total: number; stopping: boolean }
    | { phase: "report"; plan: RemovePlan; report: BulkReport<SelectionEntry> };

export const IdleRemoval: RemovalState = { phase: "idle" };

// The question and the report stand over the listing: while one is open, the listing under it, its bar and its line are
// out of reach (inert) for the keyboard, the pointer and assistive technology, and the focus goes back to it once it is
// gone. The panel's header, the other panels and the window's shortcuts stay live, so the dialog is not modal.
export function coversListing(state: RemovalState): boolean {
    return state.phase === "asking" || state.phase === "report";
}

// How long Stop waits for the entry in progress before it stops waiting: an entry that answers quickly is reported as it
// went, one that never answers is reported as unknown and the panel is released.
export const StopGraceMs = 4000;

// What the panel's listing is, read when something is asked.
export type ListingFacts = {
    // The connection the rows came with, empty or "local" for this computer: not the one the panel names now, when that
    // changed and the new listing is not there yet.
    conn: string;
    // The rows are the listing of the connection and the folder the panel shows now, and no refresh is pending.
    current: boolean;
};

// What a listing was read for: the connection and the folder it names and the refresh it answers.
export type ListingStamp = { conn: string; dirPath: string; version: number };

// The facts about the rows the panel holds, against what the panel shows now. `ready` is false while the rows are being
// computed (a recursive filter waiting for its matches).
export function listingFacts(rows: ListingStamp, shown: ListingStamp & { ready?: boolean }): ListingFacts {
    const current =
        shown.ready !== false &&
        rows.conn === shown.conn &&
        rows.dirPath === shown.dirPath &&
        rows.version === shown.version;
    return { conn: rows.conn ?? "", current };
}

const ModifierKeys = ["Shift", "Control", "Alt", "Meta"];

export class FileRemove {
    stateAtom = atom<RemovalState>(IdleRemoval) as PrimitiveAtom<RemovalState>;
    services: RemoveServices;
    graceMs: number;
    // The view of the folder shown sets it on each render.
    listing: () => ListingFacts = () => ({ conn: "", current: false });
    running: BulkCancel = null;
    graceTimer: ReturnType<typeof setTimeout> = null;
    // The run that began last, which a test waits for. It never rejects: a run reports what went wrong by its report.
    settled: Promise<void> = Promise.resolve();
    // The panel was closed: no view will show a report, so a run that ends tells the developer by the app's own notice.
    closed = false;
    // The connection and folder the panel shows now, as the view of the folder last said (shownFolder).
    shown: string = null;

    constructor(services: RemoveServices, graceMs: number = StopGraceMs) {
        this.services = services;
        this.graceMs = graceMs;
    }

    get state(): RemovalState {
        return globalStore.get(this.stateAtom);
    }

    get phase(): RemovalState["phase"] {
        return this.state.phase;
    }

    // The question or the run holds the panel: its keys are not the listing's.
    get busy(): boolean {
        return this.phase !== "idle";
    }

    commit(next: RemovalState) {
        globalStore.set(this.stateAtom, next);
    }

    // The entries an action or a key wants removed, with the connection of the rows they come from. Asked about, or run at
    // once when the rule allows it. Nothing happens while the listing is not the one shown or another action holds the
    // panel: a second request is not queued, the first one is the developer's current question.
    ask(entries: readonly SelectionEntry[]) {
        const facts = this.listing();
        if (!facts.current || this.phase !== "idle" || entries.length === 0) {
            return;
        }
        const plan = planRemoval(facts.conn, entries);
        if (plan.entries.length === 0) {
            return;
        }
        if (needsQuestion(plan)) {
            this.commit({ phase: "asking", plan });
            return;
        }
        this.start(plan);
    }

    start(plan: RemovePlan) {
        fireAndForget(() => (this.settled = this.run(plan)));
    }

    // Cancel: nothing was touched, and nothing will be.
    cancelQuestion() {
        if (this.phase === "asking") {
            this.commit(IdleRemoval);
        }
    }

    // The answer: what is run is the plan the question showed.
    confirm() {
        const state = this.state;
        if (state.phase !== "asking") {
            return;
        }
        this.start(state.plan);
    }

    async run(plan: RemovePlan) {
        const cancel = makeBulkCancel();
        this.running = cancel;
        this.commit({ phase: "running", plan, index: 0, total: plan.entries.length, stopping: false });
        const onProgress = ({ index, total }: BulkProgress<SelectionEntry>) => {
            const current = this.state;
            if (current.phase === "running") {
                this.commit({ ...current, index, total });
            }
        };
        let report: BulkReport<SelectionEntry> = null;
        try {
            report = await runRemoval(plan, this.services, { cancel, onProgress });
        } catch (e) {
            console.error("A removal ended unexpectedly:", e instanceof Error ? e.message : String(e));
        } finally {
            this.running = null;
            this.clearGrace();
        }
        if (this.closed) {
            this.commit(IdleRemoval);
            if (report != null) {
                this.services.closedRun?.(plan, report);
            }
            return;
        }
        if (report == null || hasNothingToReport(report)) {
            this.commit(IdleRemoval);
            return;
        }
        this.commit({ phase: "report", plan, report });
    }

    clearGrace() {
        clearTimeout(this.graceTimer);
        this.graceTimer = null;
    }

    // After this long without an answer the entry in progress is given up on, which ends the run. One timer at most: a Stop
    // that was pressed before the panel was closed keeps its own.
    armGrace(cancel: BulkCancel) {
        if (this.graceTimer != null || cancel == null) {
            return;
        }
        this.graceTimer = setTimeout(() => {
            this.graceTimer = null;
            cancel.abandon();
        }, this.graceMs);
    }

    // Stop: the entry in progress is waited for a little, the ones after it are not touched. An entry that does not answer
    // by then is given up on: it is reported as unknown, and whatever it answers later changes nothing.
    stop() {
        const current = this.state;
        if (current.phase !== "running" || current.stopping) {
            return;
        }
        const cancel = this.running;
        cancel?.cancel();
        this.commit({ ...current, stopping: true });
        this.armGrace(cancel);
    }

    dismissReport() {
        if (this.phase === "report") {
            this.commit(IdleRemoval);
        }
    }

    // The view of the folder that was shown is gone, because the panel shows another folder or for any other reason: a
    // question that was asked is Cancel (it names entries of the folder that was left). A run and a report stay.
    viewGone() {
        this.cancelQuestion();
    }

    // The view of the folder says which connection and folder the panel shows: a question asked for the one before is Cancel,
    // the connection included (the same path on another connection keeps the same view, so nothing else would end it). A run
    // and a report stay.
    shownFolder(key: string) {
        if (key === this.shown) {
            return;
        }
        this.shown = key;
        this.cancelQuestion();
    }

    // The panel is gone: nobody can answer or watch. A question is Cancel, a run stops between two entries, and its end is
    // told by the app's own notice since no report will be read. The grace of a Stop already pressed is kept, and one is
    // started when there was none, so an entry that never answers does not leave the run, and its notice, hanging.
    endAll() {
        this.closed = true;
        this.running?.cancel();
        this.armGrace(this.running);
        this.cancelQuestion();
    }

    // True when the key was the question's: the listing must not see it. A null answer leaves the key to the listing.
    // Escape answers Cancel, Stop or OK; Tab and the modifiers move on as they do; every other key is held, and so is every
    // auto-repeat, Escape's included: one press answers once.
    keyWhileBusy(e: { key: string; repeat?: boolean }): boolean | null {
        const phase = this.phase;
        if (phase === "idle") {
            return null;
        }
        if (e.key === "Tab" || ModifierKeys.includes(e.key)) {
            return false;
        }
        if (e.repeat || e.key !== "Escape") {
            return true;
        }
        if (phase === "asking") {
            this.cancelQuestion();
        } else if (phase === "running") {
            this.stop();
        } else {
            this.dismissReport();
        }
        return true;
    }
}

// The controller of a panel's model: it ends a run when the model is disposed (the panel is closed), which no view's
// unmounting can say, since the view is also made again for each folder. The model's own file holds one line for it.
export function attachFileRemove(model: { dispose: () => void }, services: RemoveServices): FileRemove {
    const removal = new FileRemove(services);
    const dispose = model.dispose.bind(model);
    model.dispose = () => {
        removal.endAll();
        dispose();
    };
    return removal;
}

export function useRemovalState(removal: FileRemove): RemovalState {
    return useAtomValue(removal.stateAtom);
}
