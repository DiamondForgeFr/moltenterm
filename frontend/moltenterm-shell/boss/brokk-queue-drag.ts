// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Moving a task in the Queue view (FR-MC-055, #2986): the rules of a drop, by pointer or by Alt+arrow, apart from the window.
// A task dropped among the tasks of its own priority only changes their order. Dropped among another priority's, it changes
// the developer's priorities: its ticket joins them just after the priority above the drop, and the hint says so before the
// pointer lets go. What runs is never moved, a task never goes before the one it waits for, and a run that names no ticket
// can only move inside its priority.

import { MaxEntries, PriorityEntry, QueueRow } from "../agent-queue/queue-model";

export type RefusedReason = "locked" | "before" | "after" | "noticket" | "full";

export type DropPlan =
    | { kind: "none" }
    // Within one priority: the ids of its tasks in the order wanted, for the engine's pin.
    | { kind: "order"; ids: string[]; classIndex: number; place: number }
    // Across priorities: the whole new list. at is where the moved entry stands in it, moved is true when the task's own
    // ticket entry moved instead of a new one being added.
    | { kind: "priority"; entries: PriorityEntry[]; at: number; moved: boolean; place: number }
    | { kind: "refused"; reason: RefusedReason; other?: QueueRow };

export function isMovable(row: QueueRow): boolean {
    return row.locked !== true && row.state !== "starting" && row.developer !== true;
}

function without<T>(list: readonly T[], at: number): T[] {
    return list.filter((_, i) => i !== at);
}

function inserted<T>(list: readonly T[], at: number, item: T): T[] {
    return [...list.slice(0, at), item, ...list.slice(at)];
}

// The task that must be merged before this one starts, when it is in the list.
function predecessorOf(rows: readonly QueueRow[], row: QueueRow): QueueRow {
    if (row.wait !== "after" || (row.waitingfor ?? 0) <= 0) {
        return null;
    }
    return rows.find((r) => r.ticket === row.waitingfor && r.dir === row.dir && r.id !== row.id) ?? null;
}

// to: the place the pointer lets go, as a gap of the list (0 is above the first row, rows.length below the last).
export function planDrop(
    rows: readonly QueueRow[],
    from: number,
    to: number,
    entries: readonly PriorityEntry[]
): DropPlan {
    const dragged = rows[from];
    if (dragged == null || to < 0 || to > rows.length) {
        return { kind: "none" };
    }
    if (!isMovable(dragged)) {
        return { kind: "refused", reason: "locked" };
    }
    const at = to > from ? to - 1 : to;
    if (at === from) {
        return { kind: "none" };
    }
    const next = inserted(without(rows, from), at, dragged);
    const before = predecessorOf(next, dragged);
    if (before != null && next.indexOf(before) > at) {
        return { kind: "refused", reason: "before", other: before };
    }
    const dependent = next.find(
        (r, i) =>
            i < at &&
            r.wait === "after" &&
            r.waitingfor === dragged.ticket &&
            (dragged.ticket ?? 0) > 0 &&
            r.dir === dragged.dir
    );
    if (dependent != null) {
        return { kind: "refused", reason: "after", other: dependent };
    }
    const above = at > 0 ? next[at - 1] : null;
    const below = at < next.length - 1 ? next[at + 1] : null;
    if (above?.class === dragged.class || below?.class === dragged.class) {
        const same = next.filter((r) => r.class === dragged.class).map((r) => r.id);
        const was = rows.filter((r) => r.class === dragged.class).map((r) => r.id);
        if (same.join(" ") === was.join(" ")) {
            return { kind: "none" };
        }
        return { kind: "order", ids: same, classIndex: dragged.class, place: at + 1 };
    }
    return planAcross(dragged, above, entries, at);
}

function planAcross(dragged: QueueRow, above: QueueRow, entries: readonly PriorityEntry[], at: number): DropPlan {
    const own = dragged.by === "ticket" && dragged.class < entries.length;
    if (!own && ((dragged.ticket ?? 0) <= 0 || (dragged.dir ?? "") === "")) {
        return { kind: "refused", reason: "noticket" };
    }
    if (!own && entries.length >= MaxEntries) {
        return { kind: "refused", reason: "full" };
    }
    const target = above == null ? 0 : Math.min(above.class + 1, entries.length);
    if (own) {
        const kept = without(entries, dragged.class);
        const index = Math.min(dragged.class < target ? target - 1 : target, kept.length);
        if (index === dragged.class) {
            return { kind: "none" };
        }
        return {
            kind: "priority",
            entries: inserted(kept, index, entries[dragged.class]),
            at: index,
            moved: true,
            place: at + 1,
        };
    }
    const entry: PriorityEntry = { kind: "ticket", dir: dragged.dir, ticket: dragged.ticket };
    return { kind: "priority", entries: inserted(entries, target, entry), at: target, moved: false, place: at + 1 };
}

// The gap a pointer at y is over: the rows' vertical extents, top to bottom; the gap is above the first row whose middle is
// below the pointer, and below the last row when none is.
export function gapAt(extents: readonly { top: number; bottom: number }[], y: number): number {
    for (let i = 0; i < extents.length; i++) {
        if (y < (extents[i].top + extents[i].bottom) / 2) {
            return i;
        }
    }
    return extents.length;
}

// The gap Alt+ArrowUp or Alt+ArrowDown moves a row to: one place, so over the neighbour it passes.
export function gapOfKey(key: string, from: number, count: number): number {
    if (key === "ArrowUp" && from > 0) {
        return from - 1;
    }
    if (key === "ArrowDown" && from < count - 1) {
        return from + 2;
    }
    return -1;
}
