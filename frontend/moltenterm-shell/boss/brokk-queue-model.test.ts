// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Queue view says (FR-MC-055, #2986): each task's place, tag, reason and start, what runs, the room, and the queue
// as a proposed list would give it. The words are the real dictionaries' (English and French); the queues are synthetic.

import { describe, expect, it } from "vitest";
import type { PriorityEntry } from "../agent-queue/queue-model";
import type { WorkspaceEntry } from "./brokk-agents-model";
import {
    Atelier,
    Billing,
    mockupQueue,
    Projects,
    proposalOf,
    row,
    running,
    slotRow,
    snapshot,
    withEntries,
    words,
} from "./brokk-queue-fixtures";
import {
    entryName,
    etaOf,
    glyphOf,
    limitRows,
    placesMoved,
    placeWords,
    proposedSnapshot,
    roomLine,
    runningAgents,
    runningViews,
    ShownRows,
    tagOf,
    titlesByTicket,
    viewRow,
    waitingCount,
    whyOf,
} from "./brokk-queue-model";

// French sets a no-break space before a colon; the words below are read with plain spaces.
const plain = (text: string) => text.replace(/\s/g, " ");

const Milestone: PriorityEntry = { kind: "milestone", dir: Atelier, milestone: "2.4.0", share: 60 };
const Ticket: PriorityEntry = { kind: "ticket", dir: Billing, ticket: 93 };

describe("the names of what a priority stands for", () => {
    it("names a project, a milestone of it and a ticket of it by the project's own name", () => {
        expect(entryName({ kind: "project", dir: Atelier }, Projects)).toBe("Atelier");
        expect(entryName(Milestone, Projects)).toBe("Atelier 2.4.0");
        expect(entryName(Ticket, Projects)).toBe("Billing #93");
    });

    it("falls back to the folder's name for a project no workspace carries", () => {
        expect(entryName({ kind: "project", dir: "/somewhere/else/forge" }, Projects)).toBe("forge");
    });
});

describe("the glyph of a task", () => {
    it("is the agent's for a launch and the job's category for a heavy run", () => {
        expect(glyphOf("agent")).toBe("agent");
        expect(glyphOf("moltenci")).toBe("ci");
        expect(glyphOf("vitest")).toBe("tests");
        expect(glyphOf("buildfrontend")).toBe("build");
        expect(glyphOf("npmrun")).toBe("command");
    });
});

describe("when a task should start", () => {
    it("says next when it starts at the next look", () => {
        expect(etaOf(row("a", { etams: 0 }), words())).toEqual({ text: "Next", tone: "next" });
    });

    it("says nothing when nobody can say", () => {
        expect(etaOf(row("a", { etams: -1 }), words())).toEqual({ text: "", tone: "none" });
    });

    it("names the ticket a task waits to see merged, whatever the estimate", () => {
        const waits = row("a", { wait: "after", waitingfor: 410, etams: 120_000 });
        expect(etaOf(waits, words())).toEqual({ text: "after #410", tone: "dep" });
    });

    it("gives an estimate of at least a minute, in the interface language", () => {
        const soon = etaOf(row("a", { etams: 5_000 }), words());
        expect(soon.tone).toBe("plain");
        expect(soon.text.startsWith("≈ ")).toBe(true);
        const later = etaOf(row("a", { etams: 840_000 }), words("fr"));
        expect(later.tone).toBe("plain");
        expect(later.text).toContain("14");
    });
});

describe("the priority a task holds its place from", () => {
    it("is its rank and name when a priority names it", () => {
        const snap = withEntries([Milestone, Ticket]);
        expect(tagOf(row("a", { class: 0, by: "milestone" }), snap, Projects, words())).toEqual({
            rank: 1,
            label: "Atelier 2.4.0",
            tone: "ranked",
        });
        expect(tagOf(row("b", { class: 1, by: "ticket", dir: Billing }), snap, Projects, words())).toEqual({
            rank: 2,
            label: "Billing #93",
            tone: "ranked",
        });
    });

    it("is the rest, after every priority, for a task none names", () => {
        const snap = withEntries([Milestone, Ticket]);
        expect(tagOf(row("a", { class: 2, by: "rest" }), snap, Projects, words())).toEqual({
            rank: 3,
            label: "The rest",
            tone: "rest",
        });
    });

    it("is the arrival order once nothing has to be asked, and no priority yet while Brokk still asks", () => {
        const none = snapshot({ ask: "none" });
        expect(tagOf(row("a", { by: "rest" }), none, Projects, words()).label).toBe("Arrival");
        const asking = snapshot({ ask: "priorities" });
        expect(tagOf(row("a", { by: "rest" }), asking, Projects, words()).label).toBe("No priority yet");
    });
});

describe("why a task stands where it does", () => {
    const snap = withEntries([Milestone, Ticket]);
    const why = (over: Parameters<typeof row>[1], locale = "en") =>
        plain(whyOf(row("a", over), snap, Projects, words(locale)));

    it("puts the developer's own run first, and says so", () => {
        expect(why({ developer: true })).toBe("Your own run: it goes before everything else.");
    });

    it("says what a task waits for before saying anything about its turn", () => {
        expect(why({ wait: "after", waitingfor: 410, why: "share" })).toBe(
            "Starts after #410 is merged; it keeps its place."
        );
        expect(why({ wait: "finishing" })).toBe("Work that finishes goes before a new agent: it waits for that.");
        expect(why({ wait: "retry" })).toBe("Its last start failed: it tries again soon.");
        expect(why({ wait: "ticket" })).toBe("Starts once its ticket is read on GitHub.");
    });

    it("says that finishing work goes first and that the developer placed a task by hand", () => {
        expect(why({ why: "finishing" })).toBe(
            "Its pull request waits for review: work that finishes goes before a new agent."
        );
        expect(why({ why: "pin" })).toBe("You put it here.");
        expect(why({ pinned: true })).toBe("You put it here.");
    });

    it("says whose share a turn is, when a share put it there", () => {
        expect(why({ class: 0, why: "share", by: "milestone" })).toBe(
            "Its turn: Atelier 2.4.0 takes 60 % of the starts, the others share the rest."
        );
        expect(why({ class: 0, why: "share", by: "milestone" }, "fr")).toContain("60 %");
    });

    it("names the priority that holds the share when the task's own holds none, as the mockup says it of #93", () => {
        expect(why({ class: 1, why: "share" })).toBe(
            "Its turn: Atelier 2.4.0 takes 60 % of the starts, the others share the rest."
        );
    });

    it("is silent for a task whose place needs no explaining", () => {
        expect(why({ class: 1, why: "order" })).toBe("");
        const noShare = withEntries([Ticket]);
        expect(plain(whyOf(row("a", { class: 0, why: "share" }), noShare, Projects, words("en")))).toBe("");
    });
});

describe("a task as a row", () => {
    it("is a round seat and the agent's provider for a launch, a square one and its owner for a heavy run", () => {
        const snap = mockupQueue();
        const launch = viewRow(snap.waiting[1], snap, Projects, words());
        expect(launch).toMatchObject({
            seat: "agent",
            glyph: "agent",
            ticket: 418,
            job: "",
            who: "Agent · Claude Code",
            draggable: true,
        });
        expect(launch.project.name).toBe("Atelier");
        const heavy = viewRow(snap.waiting[0], snap, Projects, words());
        expect(heavy).toMatchObject({ seat: "slot", glyph: "ci", job: "Local CI", who: "Hugo's run" });
    });

    it("takes the title of a ticket from another row that carries it", () => {
        const snap = withEntries([], {
            waiting: [row("a", { ticket: 7, title: "Read the logs" }), slotRow("b", "vitest", { ticket: 7 })],
        });
        expect(titlesByTicket(snap).get(`${Atelier}#7`)).toBe("Read the logs");
        expect(viewRow(snap.waiting[1], snap, Projects, words()).title).toBe("Read the logs");
    });

    it("cannot be dragged when it starts, is locked or is the developer's own", () => {
        const snap = snapshot();
        for (const over of [{ state: "starting" }, { locked: true }, { developer: true }]) {
            expect(viewRow(row("a", over), snap, Projects, words()).draggable).toBe(false);
        }
    });

    it("counts every task that waits, the ones that wait for the developer apart", () => {
        expect(waitingCount(mockupQueue())).toBe(5);
    });
});

describe("the room this computer gives", () => {
    it("says the slots taken and why an agent has no room", () => {
        const snap = mockupQueue();
        expect(roomLine(snap, words())).toBe(
            "2 of 2 heavy-work slots taken · no room for an agent: this computer is loaded"
        );
        snap.room.agents.reason = "memory";
        expect(roomLine(snap, words())).toContain("short of memory");
        snap.room.agents.reason = "anything else";
        expect(roomLine(snap, words())).toContain("fill their places");
    });

    it("says how many agents fit when there is room", () => {
        const snap = snapshot();
        snap.room.agents.available = 1;
        expect(roomLine(snap, words())).toBe("2 of 2 heavy-work slots taken · room for 1 agent");
        snap.room.agents.available = 2;
        expect(roomLine(snap, words())).toContain("room for 2 agents");
    });
});

describe("what runs now", () => {
    it("numbers the heavy runs by slot and says how long each has run", () => {
        const snap = mockupQueue();
        const views = runningViews(snap, Projects, words(), 1_000 + 3 * 60_000);
        expect(views[0]).toMatchObject({
            glyph: "tests",
            title: "Tests (vitest)",
            ticket: 407,
            detail: "Inès · #407 · slot 1 of 2",
        });
        expect(views[0].age).toContain("3");
        expect(views[1]).toMatchObject({ glyph: "ci", title: "Local CI", detail: "Inès · #90 · slot 2 of 2" });
    });

    it("says a small test run takes no slot, and numbers the slots without it (#3178)", () => {
        const snap = snapshot({ running: [running("s", { small: true }), running("r")] });
        const [small, heavy] = runningViews(snap, Projects, words(), 5_000);
        expect(small.detail).toContain("small run, no slot taken");
        expect(heavy.detail).toContain("slot 1 of");
    });

    it("says an agent is starting and gives no age before it has a start", () => {
        const snap = snapshot({ running: [running("r", { kind: "agent", since: 0, agent: "" })] });
        const [view] = runningViews(snap, Projects, words(), 5_000);
        expect(view).toMatchObject({ title: "Starting", detail: "#407", age: "" });
    });
});

describe("the agents at work", () => {
    const main = (key: string, bucket: string, over: object = {}) => ({
        key,
        bucket,
        row: { id: `s-${key}`, name: `Agent ${key}`, agentName: "Claude Code", canShow: true },
        stateText: "Working",
        ticket: 407,
        title: "Release line",
        subs: [1, 2],
        mark: "running",
        ...over,
    });
    const entry = (...mains: object[]) => ({ color: "#d9822b", mains }) as unknown as WorkspaceEntry;

    it("lists the main agents that work, with their workspace's colour, and no other", () => {
        const found = runningAgents([
            entry(main("a", "working"), main("b", "idle"), main("c", "waiting")),
            entry(main("d", "working")),
        ]);
        expect(found.map((a) => a.key)).toEqual(["a", "d"]);
        expect(found[0]).toMatchObject({
            sessionId: "s-a",
            name: "Agent a",
            tool: "Claude Code",
            ticket: 407,
            title: "Release line",
            subs: 2,
            color: "#d9822b",
            canShow: true,
        });
    });

    it("lists none when nobody works", () => {
        expect(runningAgents([entry(main("a", "idle"))])).toEqual([]);
        expect(runningAgents([])).toEqual([]);
    });
});

describe("a long queue", () => {
    const many = Array.from({ length: ShownRows + 5 }, (_, i) => i);

    it("lists a screenful and says how many more", () => {
        const { shown, more } = limitRows(many, false);
        expect(shown).toHaveLength(ShownRows);
        expect(more).toBe(5);
    });

    it("lists everything when asked, or when it is short", () => {
        expect(limitRows(many, true)).toEqual({ shown: many, more: 0 });
        expect(limitRows(many.slice(0, 3), false)).toEqual({ shown: [0, 1, 2], more: 0 });
    });
});

describe("the queue as a proposal would give it", () => {
    it("keeps the same tasks, in the proposal's order and under its priorities", () => {
        const snap = mockupQueue();
        const proposal = proposalOf(snap, [Ticket, Milestone]);
        const proposed = proposedSnapshot(snap, proposal);
        expect(proposed.waiting.map((r) => r.id)).toEqual([...snap.waiting.map((r) => r.id)].reverse());
        expect(proposed.waiting.map((r) => r.position)).toEqual([1, 2, 3, 4, 5]);
        expect(proposed.priorities.entries).toEqual([Ticket, Milestone]);
        expect(proposed.waiting).toHaveLength(snap.waiting.length);
    });

    it("keeps the queue as it is, under the new priorities, when the proposal ranks nothing", () => {
        const snap = mockupQueue();
        const proposed = proposedSnapshot(snap, { priorities: { ...snap.priorities, entries: [Ticket] }, moves: [] });
        expect(proposed.waiting).toEqual(snap.waiting);
        expect(proposed.priorities.entries).toEqual([Ticket]);
    });

    it("counts the places each task would move, positive when it goes up", () => {
        const snap = mockupQueue();
        const moved = placesMoved(proposalOf(snap, [Ticket]));
        expect(moved.get("w5")).toBe(4);
        expect(moved.get("w1")).toBe(-4);
        expect(moved.get("w3")).toBe(0);
    });
});

describe("the place of a task in words", () => {
    it("is the ordinal of the language", () => {
        expect([1, 2, 3, 4, 11, 22].map((n) => placeWords(n, words()))).toEqual([
            "1st",
            "2nd",
            "3rd",
            "4th",
            "11th",
            "22nd",
        ]);
        expect(placeWords(1, words("fr"))).toBe("1er");
        expect(placeWords(2, words("fr"))).toBe("2e");
    });
});
