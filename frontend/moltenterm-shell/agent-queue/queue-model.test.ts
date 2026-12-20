// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The queue manager as the windows read it (FR-MC-055, #2986): the newest look wins, the lists are never missing, and the
// small questions a surface asks of the priorities. Synthetic snapshots, no window.

import { describe, expect, it } from "vitest";
import { Atelier, Billing, row, snapshot, withEntries } from "../boss/brokk-queue-fixtures";
import {
    applyManager,
    askedProject,
    baseName,
    EmptyManager,
    entriesOf,
    hasPriorities,
    idsOfClass,
    ordinalForm,
    questionOf,
    sameEntry,
    samePriorities,
    sameQuestion,
    type PriorityEntry,
    type QueueManagerSnapshot,
} from "./queue-model";

const Milestone: PriorityEntry = { kind: "milestone", dir: Atelier, milestone: "2.4.0", share: 60 };
const Ticket: PriorityEntry = { kind: "ticket", dir: Billing, ticket: 93 };

describe("the newest look wins", () => {
    it("takes a look that is newer, and fills the lists a look leaves out", () => {
        const next = {
            at: 20,
            priorities: { version: 1, updatedat: 3 },
            room: EmptyManager.room,
        } as QueueManagerSnapshot;
        const merged = applyManager(snapshot({ at: 10 }), next);
        expect(merged.at).toBe(20);
        expect(merged.waiting).toEqual([]);
        expect(merged.running).toEqual([]);
        expect(merged.yours).toEqual([]);
        expect(merged.longwait).toEqual([]);
        expect(merged.priorities.entries).toEqual([]);
    });

    it("keeps the look held when the one that arrives is older, and returns the very same object", () => {
        const held = snapshot({ at: 10 });
        expect(applyManager(held, snapshot({ at: 9 }))).toBe(held);
    });

    it("takes a look of the same time, as a change published at once is the newer reading", () => {
        const held = snapshot({ at: 10 });
        const next = snapshot({ at: 10, ask: "priorities" });
        expect(applyManager(held, next).ask).toBe("priorities");
    });

    it("takes the first look whatever its time", () => {
        expect(applyManager(EmptyManager, snapshot({ at: 3 })).at).toBe(3);
    });

    it("ignores a look that is not a queue", () => {
        const held = snapshot({ at: 10 });
        expect(applyManager(held, null)).toBe(held);
        expect(applyManager(held, {} as QueueManagerSnapshot)).toBe(held);
    });
});

describe("the priorities", () => {
    it("are set once the list holds an entry", () => {
        expect(hasPriorities(EmptyManager)).toBe(false);
        expect(hasPriorities(withEntries([Ticket]))).toBe(true);
    });

    it("are the same when each entry names the same thing and takes the same share", () => {
        const a = { version: 1, entries: [Milestone, Ticket], updatedat: 1 };
        expect(samePriorities(a, { ...a, updatedat: 9 })).toBe(true);
        expect(samePriorities(a, { ...a, entries: [Ticket, Milestone] })).toBe(false);
        expect(samePriorities(a, { ...a, entries: [Milestone, { ...Ticket, share: 5 }] })).toBe(false);
        expect(samePriorities(a, { ...a, entries: [Milestone] })).toBe(false);
    });

    it("name the same thing by kind, project, milestone and ticket, not by share", () => {
        expect(sameEntry(Milestone, { ...Milestone, share: 10 })).toBe(true);
        expect(sameEntry(Milestone, { ...Milestone, milestone: "2.5.0" })).toBe(false);
        expect(sameEntry(Ticket, { ...Ticket, dir: Atelier })).toBe(false);
        expect(sameEntry(Ticket, { kind: "project", dir: Billing })).toBe(false);
    });

    it("are copied entry by entry to be edited", () => {
        const prio = { version: 1, entries: [Milestone], updatedat: 1 };
        const copy = entriesOf(prio);
        expect(copy).toEqual(prio.entries);
        expect(copy[0]).not.toBe(prio.entries[0]);
    });

    it("name the project Brokk still has to ask about", () => {
        expect(askedProject(snapshot({ ask: "project:/p/atelier" }))).toBe("/p/atelier");
        expect(askedProject(snapshot({ ask: "priorities" }))).toBe("");
        expect(askedProject(snapshot({ ask: "none" }))).toBe("");
    });
});

describe("the tasks of a priority", () => {
    it("are the ids of the rows it names, in the list's order", () => {
        const rows = [row("a", { class: 0 }), row("b", { class: 1 }), row("c", { class: 0 })];
        expect(idsOfClass(rows, 0)).toEqual(["a", "c"]);
        expect(idsOfClass(rows, 2)).toEqual([]);
    });
});

describe("a folder's name", () => {
    it("is its last part, on either kind of path", () => {
        expect(baseName("/p/atelier")).toBe("atelier");
        expect(baseName("/p/atelier/")).toBe("atelier");
        expect(baseName("C:\\work\\billing")).toBe("billing");
        expect(baseName("")).toBe("");
        expect(baseName(undefined)).toBe("");
    });
});

describe("the ordinal form of a place", () => {
    it("follows the language: English has four forms, French two", () => {
        expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23].map((n) => ordinalForm("en", n))).toEqual([
            "one",
            "two",
            "few",
            "other",
            "other",
            "other",
            "other",
            "one",
            "two",
            "few",
        ]);
        expect([1, 2, 3].map((n) => ordinalForm("fr", n))).toEqual(["one", "other", "other"]);
    });

    it("falls back to English for a language the engine does not know", () => {
        expect(ordinalForm("not a locale", 2)).toBe("two");
    });
});

describe("what Brokk has to ask", () => {
    const waiting = [
        row("a", { dir: Atelier, ticket: 7 }),
        row("b", { dir: Billing, ticket: 93 }),
        row("c", { dir: Billing }),
        row("d", { dir: "/work/notes", ticket: 12 }),
    ];

    it("counts the projects and the tasks that wait when the priorities are what he asks", () => {
        const question = questionOf(snapshot({ ask: "priorities", waiting }));
        expect(question).toEqual({ ask: "priorities", dir: "", ticket: 0, projects: 3, tasks: 4 });
    });

    it("names the project that joined the queue and the first ticket of its tasks", () => {
        const question = questionOf(snapshot({ ask: "project:/work/notes", waiting }));
        expect(question).toEqual({ ask: "project:/work/notes", dir: "/work/notes", ticket: 12, projects: 1, tasks: 1 });
        const noTicket = questionOf(snapshot({ ask: `project:${Billing}`, waiting: [row("c", { dir: Billing })] }));
        expect(noTicket.ticket).toBe(0);
    });

    it("has nothing to ask when the queue says so, and cannot make up a project", () => {
        expect(questionOf(snapshot({ ask: "none", waiting }))).toBeNull();
        expect(questionOf(snapshot({ ask: "project:", waiting }))).toBeNull();
    });

    it("is the same question while only its counts move", () => {
        const first = questionOf(snapshot({ ask: "priorities", waiting }));
        const more = questionOf(snapshot({ ask: "priorities", waiting: [...waiting, row("e", { dir: Atelier })] }));
        expect(sameQuestion(first, more)).toBe(true);
        expect(sameQuestion(first, null)).toBe(false);
        expect(sameQuestion(null, null)).toBe(true);
        expect(sameQuestion(first, questionOf(snapshot({ ask: "project:/work/notes", waiting })))).toBe(false);
    });
});

describe("the proposal that stands before the developer", () => {
    const proposed = { priorities: { version: 1, entries: [Ticket], updatedat: 3 }, moves: [], at: 5, base: 3 };

    it("is kept from a look to the next while it stands, and gone when a look no longer carries it", () => {
        const first = applyManager(snapshot({ at: 10 }), { ...snapshot({ at: 20 }), proposed });
        expect(first.proposed).toEqual(proposed);
        const later = applyManager(first, snapshot({ at: 30 }));
        expect(later.proposed).toBeNull();
    });
});
