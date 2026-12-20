// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The priority editor's rules (FR-MC-055, #2986, AC1 and AC3): the list the developer builds, the shares that must add up, what
// Apply waits for, and what the add field offers. Synthetic queues, no window.

import { describe, expect, it } from "vitest";
import { MaxEntries, type Priorities, type PriorityEntry } from "../agent-queue/queue-model";
import {
    addEntry,
    answeredWithRest,
    canApply,
    candidatesOf,
    moveEntry,
    placedBeforeLast,
    removeEntry,
    search,
    setShare,
    shareProblem,
    sharesTotal,
    waitingFor,
} from "./brokk-queue-edit";
import { Atelier, Billing, mockupQueue, Notes, Projects, row, Site } from "./brokk-queue-fixtures";

const Milestone: PriorityEntry = { kind: "milestone", dir: Atelier, milestone: "2.4.0", share: 60 };
const Ticket: PriorityEntry = { kind: "ticket", dir: Billing, ticket: 93 };
const Project: PriorityEntry = { kind: "project", dir: Site };

const saved = (entries: PriorityEntry[]): Priorities => ({ version: 1, entries, updatedat: 7 });

describe("the answers to Brokk's question about a project that joined the queue", () => {
    it("remembers 'With the rest' for the project and leaves the list as it is", () => {
        const prio = saved([Milestone, Ticket]);
        const answered = answeredWithRest(prio, Notes);
        expect(answered.entries).toEqual(prio.entries);
        expect(answered.asked).toEqual({ [Notes]: "rest" });
        expect(answeredWithRest(answered, Site).asked).toEqual({ [Notes]: "rest", [Site]: "rest" });
        expect(prio.asked).toBeUndefined();
    });

    it("puts the project before the last priority, which goes down one, so the rest stays last", () => {
        const placed = placedBeforeLast(saved([Milestone, Ticket]), Notes);
        expect(placed.entries).toEqual([Milestone, { kind: "project", dir: Notes }, Ticket]);
        expect(placedBeforeLast(saved([Ticket]), Notes).entries).toEqual([{ kind: "project", dir: Notes }, Ticket]);
    });

    it("adds nothing the list already holds, and nothing past the most the engine takes", () => {
        const holds = saved([Milestone, { kind: "project", dir: Notes }]);
        expect(placedBeforeLast(holds, Notes).entries).toEqual(holds.entries);
        const full = saved(
            Array.from(
                { length: MaxEntries },
                (_, i) => ({ kind: "ticket", dir: Billing, ticket: i + 1 }) as PriorityEntry
            )
        );
        expect(placedBeforeLast(full, Notes).entries).toHaveLength(MaxEntries);
    });
});

describe("the shares", () => {
    it("add up to what the starts are shared by", () => {
        expect(sharesTotal([Milestone, Ticket, { ...Project, share: 20 }])).toBe(80);
        expect(sharesTotal([])).toBe(0);
    });

    it("are right up to ninety percent in all, so the rest always moves", () => {
        expect(shareProblem([Milestone, { ...Project, share: 30 }])).toBe("");
        expect(shareProblem([Milestone, { ...Project, share: 31 }])).toBe("total");
    });

    it("are whole percents of ninety at most each", () => {
        expect(shareProblem([{ ...Project, share: 91 }])).toBe("range");
        expect(shareProblem([{ ...Project, share: -1 }])).toBe("range");
    });

    it("are typed as digits, and none removes the share", () => {
        const list = [Milestone, Ticket];
        expect(setShare(list, 1, "25")[1]).toEqual({ ...Ticket, share: 25 });
        expect(setShare(list, 1, "2x5 %")[1]).toEqual({ ...Ticket, share: 25 });
        expect(setShare(list, 0, "")[0]).toEqual({ kind: "milestone", dir: Atelier, milestone: "2.4.0" });
        expect(setShare(list, 0, "0")[0]).not.toHaveProperty("share");
        expect(setShare(list, 1, "12345")[1].share).toBe(123);
    });

    it("leave the other entries as they are", () => {
        const list = [Milestone, Ticket];
        const next = setShare(list, 1, "10");
        expect(next[0]).toBe(Milestone);
        expect(list[1]).toBe(Ticket);
    });
});

describe("the list", () => {
    it("adds an entry last, once", () => {
        expect(addEntry([Milestone], Ticket)).toEqual([Milestone, Ticket]);
        expect(addEntry([Milestone, Ticket], { ...Ticket, share: 5 })).toEqual([Milestone, Ticket]);
    });

    it("holds twenty entries at most", () => {
        const full: PriorityEntry[] = Array.from({ length: MaxEntries }, (_, i) => ({
            kind: "ticket",
            dir: Site,
            ticket: i + 1,
        }));
        expect(addEntry(full, Ticket)).toEqual(full);
    });

    it("removes the entry at an index", () => {
        expect(removeEntry([Milestone, Ticket, Project], 1)).toEqual([Milestone, Project]);
        expect(removeEntry([Milestone], 4)).toEqual([Milestone]);
    });

    it("moves an entry to an index of the list as it is after the move", () => {
        const list = [Milestone, Ticket, Project];
        expect(moveEntry(list, 0, 2)).toEqual([Ticket, Project, Milestone]);
        expect(moveEntry(list, 2, 0)).toEqual([Project, Milestone, Ticket]);
        expect(moveEntry(list, 1, 1)).toEqual(list);
        expect(moveEntry(list, 1, 7)).toEqual(list);
        expect(moveEntry(list, -1, 0)).toEqual(list);
    });

    it("never changes the list it is given", () => {
        const list = [Milestone, Ticket];
        moveEntry(list, 0, 1);
        removeEntry(list, 0);
        addEntry(list, Project);
        expect(list).toEqual([Milestone, Ticket]);
    });
});

describe("what Apply waits for", () => {
    it("is a change, with every share right", () => {
        const base = saved([Milestone]);
        expect(canApply([Milestone], base)).toBe(false);
        expect(canApply([Milestone, Ticket], base)).toBe(true);
        expect(canApply([{ ...Milestone, share: 95 }], base)).toBe(false);
        expect(canApply([Milestone, { ...Ticket, share: 40 }], base)).toBe(false);
    });

    it("is a change of order, too", () => {
        const base = saved([Milestone, Ticket]);
        expect(canApply([Ticket, Milestone], base)).toBe(true);
    });

    it("lets the developer empty the list", () => {
        expect(canApply([], saved([Milestone]))).toBe(true);
    });
});

describe("how many tasks a priority names", () => {
    const rows = [
        row("a", { ticket: 412, milestone: "2.4.0" }),
        row("b", { ticket: 418, milestone: "2.4.0" }),
        row("c", { ticket: 99, milestone: "2.5.0" }),
        row("d", { dir: Billing, ticket: 93 }),
    ];

    it("counts a project's, a milestone's and a ticket's", () => {
        expect(waitingFor({ kind: "project", dir: Atelier }, rows)).toBe(3);
        expect(waitingFor(Milestone, rows)).toBe(2);
        expect(waitingFor(Ticket, rows)).toBe(1);
        expect(waitingFor({ kind: "ticket", dir: Atelier, ticket: 99 }, rows)).toBe(1);
        expect(waitingFor({ kind: "project", dir: Notes }, rows)).toBe(0);
    });
});

describe("what the add field offers", () => {
    const snap = mockupQueue();

    it("lists the projects, milestones and tickets, those with work waiting first", () => {
        const found = candidatesOf(snap, [Atelier, Billing, Site, Notes], [], Projects);
        const names = found.map((c) => c.name);
        expect(names).toContain("Atelier");
        expect(names).toContain("Atelier 2.4.0");
        expect(names).toContain("Billing #93");
        expect(names.indexOf("Notes")).toBe(names.length - 1);
        expect(found[0].waiting).toBeGreaterThanOrEqual(found[found.length - 1].waiting);
    });

    it("gives a ticket its title as detail and counts what waits under a project", () => {
        const found = candidatesOf(snap, [], [], Projects);
        expect(found.find((c) => c.name === "Billing #93")?.detail).toBe("Monthly statement e-mail");
        expect(found.find((c) => c.name === "Billing")?.waiting).toBe(3);
    });

    it("leaves out what is a priority already", () => {
        const found = candidatesOf(snap, [Atelier], [{ kind: "project", dir: Atelier }, Ticket], Projects);
        const names = found.map((c) => c.name);
        expect(names).not.toContain("Atelier");
        expect(names).not.toContain("Billing #93");
        expect(names).toContain("Atelier 2.4.0");
    });

    it("finds by every word, in any order, in the name or the detail", () => {
        const found = candidatesOf(snap, [Atelier, Billing, Site, Notes], [], Projects);
        expect(search(found, "billing statement", 8).map((c) => c.name)).toEqual(["Billing #93"]);
        expect(search(found, "STATEMENT billing", 8).map((c) => c.name)).toEqual(["Billing #93"]);
        expect(search(found, "milestone 2.4", 8).map((c) => c.name)).toEqual(["Atelier 2.4.0"]);
        expect(search(found, "nothing like it", 8)).toEqual([]);
    });

    it("lists the first ones for an empty query, up to the limit", () => {
        const found = candidatesOf(snap, [Atelier, Billing, Site, Notes], [], Projects);
        expect(search(found, "  ", 3)).toEqual(found.slice(0, 3));
    });
});
