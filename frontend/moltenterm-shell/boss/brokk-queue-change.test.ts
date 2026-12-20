// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's one line after a change of the order, and the hint under a dragged row (FR-MC-055, #2986, AC3): what moved, said from
// the queue before and after, and the way back. The words are the real dictionaries' (English and French).

import { describe, expect, it } from "vitest";
import type { QueueManagerSnapshot } from "../agent-queue/queue-model";
import { changeAfterDrop, changeAfterEdit, dropHint, shifts, taskName } from "./brokk-queue-change";
import { planDrop } from "./brokk-queue-drag";
import { Atelier, mockupQueue, Projects, row, slotRow, withEntries, words } from "./brokk-queue-fixtures";

// French sets a no-break space before a colon; the words below are read with plain spaces.
const plain = (text: string) => text.replace(/\s/g, " ");

// The queue after the engine has put the dragged task in the places given by ids.
function reordered(snap: QueueManagerSnapshot, ids: string[]): QueueManagerSnapshot {
    const byId = new Map(snap.waiting.map((r) => [r.id, r] as const));
    return { ...snap, at: snap.at + 1, waiting: ids.map((id) => byId.get(id)) };
}

describe("the name of a task", () => {
    it("is its ticket, else what it is", () => {
        expect(taskName(row("a", { ticket: 57 }), words())).toBe("#57");
        expect(taskName(row("a"), words())).toBe("Agent");
        expect(taskName(slotRow("a", "moltenci"), words())).toBe("Local CI");
        expect(taskName(slotRow("a", "buildfrontend"), words("fr"))).toMatch(/^Build/);
    });
});

describe("which tasks moved", () => {
    it("lists the tasks that stand higher and lower, by id", () => {
        const before = [row("a"), row("b"), row("c"), row("d")];
        const after = [row("c"), row("a"), row("b"), row("d")];
        expect(shifts(before, after)).toEqual({ up: ["c"], down: ["a", "b"] });
    });

    it("leaves out a task that is in only one of the two lists", () => {
        expect(shifts([row("a"), row("b")], [row("b"), row("x")])).toEqual({ up: ["b"], down: [] });
    });
});

describe("the line after a drop within a priority", () => {
    it("says where the task goes now and within which priority, and how to undo it", () => {
        const before = mockupQueue();
        const dragged = before.waiting[1];
        const after = reordered(before, ["w2", "w1", "w3", "w4", "w5"]);
        const plan = planDrop(before.waiting, 1, 0, before.priorities.entries);
        const line = changeAfterDrop(plan, dragged, before, after, Projects, words());
        expect(line.text).toBe("#418 now goes 1st, within Atelier 2.4.0.");
        expect(line.undo).toEqual({ kind: "order", ids: ["w1", "w2"] });
        expect(line.movedIds).toEqual(["w2"]);
    });

    it("says it in French", () => {
        const before = mockupQueue();
        const after = reordered(before, ["w2", "w1", "w3", "w4", "w5"]);
        const plan = planDrop(before.waiting, 1, 0, before.priorities.entries);
        const line = changeAfterDrop(plan, before.waiting[1], before, after, Projects, words("fr"));
        expect(plain(line.text)).toContain("#418");
        expect(plain(line.text)).toContain("1er");
        expect(plain(line.text)).toContain("Atelier 2.4.0");
    });
});

describe("the line after a drop across priorities", () => {
    it("says what Brokk put in the priorities, where, and that nothing running stopped", () => {
        const before = mockupQueue();
        const dragged = before.waiting[4];
        const plan = planDrop(before.waiting, 4, 0, before.priorities.entries);
        expect(plan.kind).toBe("priority");
        const after = {
            ...reordered(before, ["w5", "w1", "w2", "w3", "w4"]),
            priorities: plan.kind === "priority" ? { ...before.priorities, entries: plan.entries } : before.priorities,
        };
        const line = changeAfterDrop(plan, dragged, before, after, Projects, words());
        expect(line.text).toBe(
            "#57 moved from 5th to 1st: I put it in your priorities first. 4 tasks go down; nothing running stopped."
        );
        expect(line.undo).toEqual({ kind: "priorities", priorities: before.priorities });
        expect(line.movedIds).toEqual(["w5"]);
    });

    it("leaves out the others when none moved", () => {
        const before = withEntries([], { waiting: [row("a", { ticket: 5 }), row("b", { ticket: 6 })] });
        const entries = [{ kind: "ticket" as const, dir: Atelier, ticket: 6 }];
        const plan = { kind: "priority" as const, entries, at: 0, moved: false, place: 1 };
        // The first task started in the meantime: only the dragged one changed place.
        const after = {
            ...before,
            at: before.at + 1,
            waiting: [before.waiting[1]],
            priorities: { ...before.priorities, entries },
        };
        const line = changeAfterDrop(plan, before.waiting[1], before, after, Projects, words());
        expect(line.text).toBe("#6 moved from 2nd to 1st: I put it in your priorities first; nothing running stopped.");
    });
});

describe("the line after the priorities were edited", () => {
    it("sums up the tasks that moved, and can undo", () => {
        const before = mockupQueue();
        const after = reordered(before, ["w3", "w1", "w2", "w4", "w5"]);
        const line = changeAfterEdit(before, after, words());
        expect(line.text).toBe("Your priorities changed: 1 task moves up, 2 tasks go down; nothing running stopped.");
        expect(line.undo).toEqual({ kind: "priorities", priorities: before.priorities });
        expect(line.movedIds.sort()).toEqual(["w1", "w2", "w3"]);
    });

    it("says the order stayed when nothing moved", () => {
        const before = mockupQueue();
        const line = changeAfterEdit(before, reordered(before, ["w1", "w2", "w3", "w4", "w5"]), words());
        expect(line.text).toBe("Your priorities changed; the order stays as it was.");
        expect(line.movedIds).toEqual([]);
    });
});

describe("the hint under a dragged row", () => {
    const before = mockupQueue();

    it("says where it would go within its priority", () => {
        const plan = planDrop(before.waiting, 1, 0, before.priorities.entries);
        expect(dropHint(plan, before.waiting[1], before.priorities.entries, Projects, words())).toBe(
            "Drop here: #418 goes 1st, within Atelier 2.4.0."
        );
    });

    it("says that the task would be added to the priorities, and where", () => {
        const plan = planDrop(before.waiting, 4, 0, before.priorities.entries);
        expect(dropHint(plan, before.waiting[4], before.priorities.entries, Projects, words())).toBe(
            "Drop here: #57 goes 1st. I'll add it to your priorities, first."
        );
    });

    it("says why a drop is refused", () => {
        const rows = [
            row("a", { ticket: 412 }),
            row("x", { ticket: 500, wait: "after", waitingfor: 412 }),
            row("b", { ticket: 418 }),
        ];
        const plan = planDrop(rows, 1, 0, []);
        expect(dropHint(plan, rows[1], [], Projects, words())).toBe(
            "#500 cannot go before #412: it starts after it is merged."
        );
        const locked = planDrop([row("r", { locked: true }), row("s")], 0, 2, []);
        expect(dropHint(locked, row("r", { ticket: 9 }), [], Projects, words())).toBe(
            "#9 is running or starting: it cannot be moved."
        );
    });

    it("is silent for a drop that changes nothing", () => {
        expect(dropHint({ kind: "none" }, before.waiting[0], before.priorities.entries, Projects, words())).toBe("");
    });
});
