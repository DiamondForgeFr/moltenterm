// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel's Move to trash and Delete permanently, as the listing holds them (FR-FILE-006 AC-6, AC-7, AC-11). The
// rules are file-remove.ts and the runner is bulk.ts; this controller keeps where the action stands:
//
//   idle      nothing asked
//   asking    the question is open over the listing; nothing has been touched, and what it holds is the plan, frozen
//   running   the entries go one after the other; Stop takes effect between two of them
//   report    the run is over and something did not go through (or it was stopped): the list, until OK
//
// Escape, closing the question, showing another folder and losing the panel all answer Cancel. While one of the first
// three holds, the listing's keys are the question's, not the listing's: an arrow, a letter or Enter does nothing to it.
//
// The controller reads its state from fields it updates as it goes, as the selection does, so a handler registered once
// always sees where the action stands now.

import { fireAndForget } from "@/util/util";
import { useEffect, useRef, useState } from "react";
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

export type FileRemoveOptions = {
    // Changes when the panel shows another folder or another connection: a question that is open is answered Cancel.
    folderKey: string;
    // The connection the panel shows, empty or "local" for this computer.
    conn: string;
    services: RemoveServices;
};

const ModifierKeys = ["Shift", "Control", "Alt", "Meta"];

export class FileRemove {
    state: RemovalState = IdleRemoval;
    opts: FileRemoveOptions;
    setState: (state: RemovalState) => void = () => {};
    running: BulkCancel = null;

    get phase(): RemovalState["phase"] {
        return this.state.phase;
    }

    // The question or the run holds the panel: its keys are not the listing's.
    get busy(): boolean {
        return this.state.phase !== "idle";
    }

    commit(next: RemovalState) {
        this.state = next;
        this.setState(next);
    }

    // The entries an action or a key wants removed. Asked about, or run at once when the rule allows it. A second request
    // while one is open or running is not queued: the first one is the developer's current question.
    ask(entries: readonly SelectionEntry[]) {
        if (this.state.phase !== "idle" || entries.length === 0) {
            return;
        }
        const plan = planRemoval(this.opts.conn, entries);
        if (needsQuestion(plan)) {
            this.commit({ phase: "asking", plan });
            return;
        }
        this.start(plan);
    }

    // The run that began last, which a test waits for. It never rejects: a run reports what went wrong by its report.
    settled: Promise<void> = Promise.resolve();

    start(plan: RemovePlan) {
        fireAndForget(() => (this.settled = this.run(plan)));
    }

    // Cancel: nothing was touched, and nothing will be.
    cancelQuestion() {
        if (this.state.phase === "asking") {
            this.commit(IdleRemoval);
        }
    }

    // The answer: what is run is the plan the question showed.
    confirm() {
        if (this.state.phase !== "asking") {
            return;
        }
        this.start(this.state.plan);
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
            report = await runRemoval(plan, this.opts.services, { cancel, onProgress });
        } catch (e) {
            console.error("A removal ended unexpectedly:", e instanceof Error ? e.message : String(e));
        } finally {
            this.running = null;
        }
        if (report == null || hasNothingToReport(report)) {
            this.commit(IdleRemoval);
            return;
        }
        this.commit({ phase: "report", plan, report });
    }

    // Stop: the entry in progress finishes, the ones after it are not touched.
    stop() {
        const current = this.state;
        if (current.phase !== "running" || current.stopping) {
            return;
        }
        this.running?.cancel();
        this.commit({ ...current, stopping: true });
    }

    dismissReport() {
        if (this.state.phase === "report") {
            this.commit(IdleRemoval);
        }
    }

    // Another folder: a question that was asked is Cancel. A run goes on with its own list.
    reset() {
        this.cancelQuestion();
    }

    // The panel is gone: nobody can answer or watch. A question is Cancel, a run stops between two entries.
    endAll() {
        this.running?.cancel();
        if (this.state.phase === "asking") {
            this.state = IdleRemoval;
        }
    }

    // True when the key was the question's: the listing must not see it. A null answer leaves the key to the listing.
    // Escape answers Cancel, Stop or OK; Tab and the modifiers move on as they do; every other key is held.
    keyWhileBusy(e: { key: string }): boolean | null {
        switch (this.state.phase) {
            case "idle":
                return null;
            case "asking":
                if (e.key === "Escape") {
                    this.cancelQuestion();
                    return true;
                }
                break;
            case "running":
                if (e.key === "Escape") {
                    this.stop();
                    return true;
                }
                break;
            case "report":
                if (e.key === "Escape") {
                    this.dismissReport();
                    return true;
                }
                break;
        }
        return e.key === "Tab" || ModifierKeys.includes(e.key) ? false : true;
    }
}

export function useFileRemove(opts: FileRemoveOptions): FileRemove {
    const [state, setState] = useState<RemovalState>(IdleRemoval);
    const ref = useRef<FileRemove>(null);
    if (ref.current == null) {
        ref.current = new FileRemove();
    }
    const removal = ref.current;
    removal.opts = opts;
    removal.state = state;
    removal.setState = setState;
    useEffect(() => removal.reset(), [opts.folderKey]);
    useEffect(() => () => removal.endAll(), []);
    return removal;
}
