// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's one line after a change of the order (FR-MC-055, #2986, AC3): what moved, in a sentence, with the way back. It
// reads the queue before and after the change, so it says what happened and not what was meant, and it is never a
// notification: it stands at the head of the list until the next change or the panel's closing.

import { idsOfClass, Priorities, PriorityEntry, QueueManagerSnapshot, QueueRow } from "../agent-queue/queue-model";
import { DropPlan } from "./brokk-queue-drag";
import { entryName, jobText, placeWords, ProjectNames, QueueWords } from "./brokk-queue-model";

// How to take the change back: the priorities as they were, or the order of one priority's tasks as it was.
export type Undo = { kind: "priorities"; priorities: Priorities } | { kind: "order"; ids: string[] };

// undo is missing when the line only says why nothing moved (a refused drop).
export type ChangeLine = { text: string; undo?: Undo; movedIds: string[] };

// "#57" for a task with a ticket, else what it is: "Build", "Local CI".
export function taskName(row: QueueRow, w: QueueWords): string {
    if ((row.ticket ?? 0) > 0) {
        return `#${row.ticket}`;
    }
    return row.kind === "agent" ? w.t("queue.who.agentBare") : jobText(w, row.kind);
}

type Shift = { up: string[]; down: string[] };

// The tasks that stand higher or lower in the list after the change (the ones in both lists, by id).
export function shifts(before: readonly QueueRow[], after: readonly QueueRow[]): Shift {
    const was = new Map(before.map((r, i) => [r.id, i] as const));
    const rtn: Shift = { up: [], down: [] };
    after.forEach((row, i) => {
        const index = was.get(row.id);
        if (index == null || index === i) {
            return;
        }
        (i < index ? rtn.up : rtn.down).push(row.id);
    });
    return rtn;
}

function movedWords(w: QueueWords, shift: Shift, skip: string): string {
    const up = shift.up.filter((id) => id !== skip).length;
    const down = shift.down.filter((id) => id !== skip).length;
    const parts = [up > 0 ? w.tc("queue.moved.up", up) : "", down > 0 ? w.tc("queue.moved.down", down) : ""];
    return parts.filter((p) => p !== "").join(", ");
}

// Where a new or moved priority stands: "first", or "right after Atelier 2.4.0".
function whereWords(entries: readonly PriorityEntry[], at: number, names: ProjectNames, w: QueueWords): string {
    return at <= 0 ? w.t("queue.moved.first") : w.t("queue.moved.after", { name: entryName(entries[at - 1], names) });
}

function priorityWords(row: QueueRow, entries: readonly PriorityEntry[], names: ProjectNames, w: QueueWords): string {
    const entry = entries[row.class];
    return row.by === "rest" || entry == null ? w.t("queue.rest") : entryName(entry, names);
}

export function changeAfterDrop(
    plan: DropPlan,
    dragged: QueueRow,
    before: QueueManagerSnapshot,
    after: QueueManagerSnapshot,
    names: ProjectNames,
    w: QueueWords
): ChangeLine {
    const now = after.waiting.findIndex((r) => r.id === dragged.id) + 1;
    const name = taskName(dragged, w);
    if (plan.kind === "priority") {
        const others = movedWords(w, shifts(before.waiting, after.waiting), dragged.id);
        const text = w.t(others === "" ? "queue.moved.priorityAlone" : "queue.moved.priority", {
            name,
            from: placeWords(before.waiting.findIndex((r) => r.id === dragged.id) + 1, w),
            to: placeWords(now, w),
            where: whereWords(after.priorities.entries, plan.at, names, w),
            others,
        });
        return { text, undo: { kind: "priorities", priorities: before.priorities }, movedIds: [dragged.id] };
    }
    return {
        text: w.t("queue.moved.order", {
            name,
            place: placeWords(now, w),
            priority: priorityWords(dragged, before.priorities.entries, names, w),
        }),
        undo: { kind: "order", ids: idsOfClass(before.waiting, dragged.class) },
        movedIds: [dragged.id],
    };
}

// The line after Apply, or after Brokk's proposal is confirmed: the priorities as the developer left them.
export function changeAfterEdit(before: QueueManagerSnapshot, after: QueueManagerSnapshot, w: QueueWords): ChangeLine {
    const shift = shifts(before.waiting, after.waiting);
    const summary = movedWords(w, shift, "");
    return {
        text: summary === "" ? w.t("queue.moved.editNone") : w.t("queue.moved.edit", { summary }),
        undo: { kind: "priorities", priorities: before.priorities },
        movedIds: [...shift.up, ...shift.down],
    };
}

// What the hint under the dragged row says before the pointer lets go; "" when the drop changes nothing.
export function dropHint(
    plan: DropPlan,
    dragged: QueueRow,
    entries: readonly PriorityEntry[],
    names: ProjectNames,
    w: QueueWords
): string {
    const name = taskName(dragged, w);
    switch (plan.kind) {
        case "none":
            return "";
        case "order":
            return w.t("queue.drop.order", {
                name,
                place: placeWords(plan.place, w),
                priority: priorityWords(dragged, entries, names, w),
            });
        case "priority":
            return w.t("queue.drop.priority", {
                name,
                place: placeWords(plan.place, w),
                where: whereWords(plan.entries, plan.at, names, w),
            });
        case "refused":
            return w.t(`queue.drop.refused.${plan.reason}`, {
                name,
                other: plan.other == null ? "" : taskName(plan.other, w),
            });
    }
}
