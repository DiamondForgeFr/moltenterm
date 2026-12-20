// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Moving a task in the Queue view (FR-MC-055, #2986): the rules of a drop. Inside a priority only the order changes; across
// priorities the task's ticket joins the developer's priorities just after the one above; what runs, what waits for another
// ticket and what names no ticket keep their rules. Synthetic queues, no window.

import { describe, expect, it } from "vitest";
import { MaxEntries, type PriorityEntry } from "../agent-queue/queue-model";
import { gapAt, gapOfKey, isMovable, planDrop } from "./brokk-queue-drag";
import { Atelier, Billing, row, Site, slotRow } from "./brokk-queue-fixtures";

const Milestone: PriorityEntry = { kind: "milestone", dir: Atelier, milestone: "2.4.0" };
const Own: PriorityEntry = { kind: "ticket", dir: Billing, ticket: 93 };
const Entries = [Milestone, Own];

// Two tasks of the milestone, the one ticket of its own priority, two of the rest.
function queue() {
    return [
        row("a", { ticket: 412, class: 0, by: "milestone" }),
        row("b", { ticket: 418, class: 0, by: "milestone" }),
        row("c", { dir: Billing, ticket: 93, class: 1, by: "ticket" }),
        row("d", { dir: Billing, ticket: 88, class: 2, by: "rest" }),
        row("e", { dir: Site, ticket: 57, class: 2, by: "rest" }),
    ];
}

describe("a drop among the tasks of the same priority", () => {
    it("only changes their order", () => {
        expect(planDrop(queue(), 1, 0, Entries)).toEqual({ kind: "order", ids: ["b", "a"], classIndex: 0, place: 1 });
    });

    it("does nothing when the task stays where it was", () => {
        expect(planDrop(queue(), 0, 0, Entries)).toEqual({ kind: "none" });
        expect(planDrop(queue(), 0, 1, Entries)).toEqual({ kind: "none" });
    });

    it("keeps a heavy run with no ticket inside its own priority", () => {
        const rows = [
            row("a", { class: 0 }),
            slotRow("run", "gotest", { class: 2, by: "rest" }),
            row("e", { class: 2 }),
        ];
        expect(planDrop(rows, 1, 3, Entries)).toEqual({ kind: "order", ids: ["e", "run"], classIndex: 2, place: 3 });
    });
});

describe("a drop among the tasks of another priority", () => {
    it("adds the task's ticket first when it goes above everything", () => {
        const plan = planDrop(queue(), 4, 0, Entries);
        expect(plan).toEqual({
            kind: "priority",
            entries: [{ kind: "ticket", dir: Site, ticket: 57 }, Milestone, Own],
            at: 0,
            moved: false,
            place: 1,
        });
    });

    it("adds it just after the priority above the drop", () => {
        const plan = planDrop(queue(), 4, 1, Entries);
        expect(plan).toMatchObject({ kind: "priority", at: 1, moved: false, place: 2 });
        if (plan.kind === "priority") {
            expect(plan.entries).toEqual([Milestone, { kind: "ticket", dir: Site, ticket: 57 }, Own]);
        }
    });

    it("adds it last after the last row", () => {
        const plan = planDrop(queue(), 0, 5, Entries);
        expect(plan).toMatchObject({ kind: "priority", at: 2, moved: false, place: 5 });
    });

    it("moves the task's own priority instead of adding a second one", () => {
        const plan = planDrop(queue(), 2, 0, Entries);
        expect(plan).toEqual({ kind: "priority", entries: [Own, Milestone], at: 0, moved: true, place: 1 });
    });

    it("does nothing when the move would leave the priorities as they are", () => {
        expect(planDrop(queue(), 2, 4, Entries)).toEqual({ kind: "none" });
    });
});

describe("a drop the queue refuses", () => {
    it("refuses to move what runs, starts or is the developer's", () => {
        for (const over of [{ locked: true }, { state: "starting" }, { developer: true }]) {
            const rows = [row("a", over), row("b")];
            expect(planDrop(rows, 0, 2, [])).toEqual({ kind: "refused", reason: "locked" });
            expect(isMovable(rows[0])).toBe(false);
        }
        expect(isMovable(row("a"))).toBe(true);
    });

    it("refuses to put a task before the one it waits to see merged", () => {
        const rows = [
            row("a", { ticket: 412, class: 0 }),
            row("b", { ticket: 418, class: 0 }),
            row("x", { ticket: 500, class: 0, wait: "after", waitingfor: 412 }),
        ];
        const plan = planDrop(rows, 2, 0, []);
        expect(plan).toMatchObject({ kind: "refused", reason: "before" });
        expect(plan.kind === "refused" && plan.other?.id).toBe("a");
    });

    it("refuses to put a task after one that waits for it", () => {
        const rows = [
            row("a", { ticket: 412, class: 0 }),
            row("b", { ticket: 418, class: 0 }),
            row("x", { ticket: 500, class: 0, wait: "after", waitingfor: 412 }),
        ];
        const plan = planDrop(rows, 0, 3, []);
        expect(plan).toMatchObject({ kind: "refused", reason: "after" });
        expect(plan.kind === "refused" && plan.other?.id).toBe("x");
    });

    it("refuses to name a priority for a run that names no ticket", () => {
        const rows = [
            row("a", { class: 0 }),
            slotRow("run", "gotest", { class: 2, by: "rest" }),
            row("e", { class: 2 }),
        ];
        expect(planDrop(rows, 1, 0, Entries)).toEqual({ kind: "refused", reason: "noticket" });
    });

    it("refuses a twenty-first priority", () => {
        const full: PriorityEntry[] = Array.from({ length: MaxEntries }, (_, i) => ({
            kind: "ticket",
            dir: Site,
            ticket: 1000 + i,
        }));
        const rows = [
            row("p", { dir: Site, ticket: 1000, class: 0, by: "ticket" }),
            row("q", { ticket: 5, class: MaxEntries }),
        ];
        expect(planDrop(rows, 1, 0, full)).toEqual({ kind: "refused", reason: "full" });
    });

    it("says nothing for a drop outside the list", () => {
        expect(planDrop(queue(), 9, 0, Entries)).toEqual({ kind: "none" });
        expect(planDrop(queue(), 0, 9, Entries)).toEqual({ kind: "none" });
        expect(planDrop(queue(), 0, -1, Entries)).toEqual({ kind: "none" });
    });
});

describe("where the pointer is", () => {
    const rows = [
        { top: 0, bottom: 10 },
        { top: 10, bottom: 20 },
        { top: 20, bottom: 30 },
    ];

    it("is over the gap above the first row whose middle is below it", () => {
        expect(gapAt(rows, 2)).toBe(0);
        expect(gapAt(rows, 5)).toBe(1);
        expect(gapAt(rows, 16)).toBe(2);
    });

    it("is below the last row when none is", () => {
        expect(gapAt(rows, 29)).toBe(3);
        expect(gapAt(rows, 400)).toBe(3);
        expect(gapAt([], 5)).toBe(0);
    });
});

describe("a move by keyboard", () => {
    it("goes one place up or down, over the neighbour it passes", () => {
        expect(gapOfKey("ArrowUp", 2, 5)).toBe(1);
        expect(gapOfKey("ArrowDown", 2, 5)).toBe(4);
        expect(planDrop(queue(), 1, gapOfKey("ArrowUp", 1, 5), Entries)).toMatchObject({ kind: "order", place: 1 });
        expect(planDrop(queue(), 0, gapOfKey("ArrowDown", 0, 5), Entries)).toMatchObject({ kind: "order", place: 2 });
    });

    it("stops at the ends of the list and ignores any other key", () => {
        expect(gapOfKey("ArrowUp", 0, 5)).toBe(-1);
        expect(gapOfKey("ArrowDown", 4, 5)).toBe(-1);
        expect(gapOfKey("Enter", 2, 5)).toBe(-1);
    });
});
