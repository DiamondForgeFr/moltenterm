// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rules of a step timeline (#2430, moved from the companion's plan in #2694): which steps show, which fold, and where
// the rail changes colour, between the steps done and those to do. Pure, so they are tested without a window, and they
// know no app: a step is anything with a status.

// completed, in_progress and pending are the names an agent's task list uses; waiting (a step that waits for someone)
// and failed (a step that stopped the run) are the two more a pipeline run has.
export type StepStatus = "pending" | "in_progress" | "completed" | "waiting" | "failed";

export type StepRowKind = "done" | "current" | "waiting" | "failed" | "todo";

export type StepRow<T extends { status: StepStatus }> = { kind: StepRowKind; step: T; index: number };

export type StepView<T extends { status: StepStatus }> = {
    // How many done steps the fold line counts (0 when none folds).
    folded: number;
    rows: StepRow<T>[];
};

// The done steps a timeline lists when it is asked for the usual few; the earlier ones fold into one line.
export const StepDoneShown = 3;

const RowKinds: Record<StepStatus, StepRowKind> = {
    completed: "done",
    in_progress: "current",
    waiting: "waiting",
    failed: "failed",
    pending: "todo",
};

export function stepRowKind(status: StepStatus): StepRowKind {
    return RowKinds[status] ?? "todo";
}

// The steps to list: every step that is not done always, the last `doneShown` done steps, the earlier done ones folded.
export function stepView<T extends { status: StepStatus }>(steps: T[], doneShown: number = StepDoneShown): StepView<T> {
    const list = steps ?? [];
    const done = list.flatMap((step, index) => (step.status === "completed" ? [index] : []));
    const folded = new Set(done.slice(0, Math.max(0, done.length - doneShown)));
    const rows: StepRow<T>[] = [];
    list.forEach((step, index) => {
        if (!folded.has(index)) {
            rows.push({ kind: stepRowKind(step.status), step, index });
        }
    });
    return { folded: folded.size, rows };
}

// The bar above the list: one segment per step, in order.
export function stepStrip(steps: { status: StepStatus }[]): StepStatus[] {
    return (steps ?? []).map((step) => step.status);
}

export function stepCounts(steps: { status: StepStatus }[]): { done: number; total: number } {
    const list = steps ?? [];
    return { done: list.filter((step) => step.status === "completed").length, total: list.length };
}

// Where the rail turns from done to to do, in percent of its height. The fold line is the first slot when steps fold;
// the boundary is the middle of the step that runs (or waits, or failed), or the end of the done steps when none does.
export function stepRailStop<T extends { status: StepStatus }>(view: StepView<T>): number {
    const slots = view.rows.length + (view.folded > 0 ? 1 : 0);
    if (slots === 0) {
        return 0;
    }
    const offset = view.folded > 0 ? 1 : 0;
    const current = view.rows.findIndex((row) => row.kind !== "done" && row.kind !== "todo");
    let boundary: number;
    if (current >= 0) {
        boundary = offset + current + 0.5;
    } else {
        const doneRows = view.rows.filter((row) => row.kind === "done").length;
        boundary = offset + doneRows;
    }
    return Math.round((boundary / slots) * 1000) / 10;
}
