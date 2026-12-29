// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What Brokk puts in his talk window about the queue (FR-MC-055, #2986): the question about a project that joined it with its
// three replies, and the priorities his agent proposed with their Confirm and Cancel. Synthetic queues, rendered statically.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => {} }));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: async () => ({}) },
}));
vi.mock("../ws-resubscribe", () => ({ onEventsResubscribed: () => {} }));
vi.mock("./boss-store", async () => {
    const { atom } = await import("jotai");
    const model = { showPanel: vi.fn(), openCard: vi.fn(), nameAtom: atom("Brokk") };
    return { BossBubbleModel: { getInstance: () => model } };
});

import { globalStore } from "@/app/store/jotaiStore";
import { type QueueManagerSnapshot, type QueueQuestion } from "../agent-queue/queue-model";
import { QueueManager } from "../agent-queue/queue-store";
import { translate, translateCount } from "../i18n/i18n-core";
import { AgentsViewModel } from "./brokk-agents-view";
import { listText, movesText, QueueTalkCard } from "./brokk-queue-card";
import { mockupQueue, Notes, proposalOf, snapshot } from "./brokk-queue-fixtures";

const manager = QueueManager.getInstance();
const view = AgentsViewModel.getInstance();
const en = (key: string, vars?: Record<string, string | number>) => translate("en", key, vars);

const count = (html: string, testId: string) => html.split(`data-testid="${testId}"`).length - 1;
const text = (html: string) => html.replace(/<[^>]*>/g, "");

const NotesQuestion: QueueQuestion = { ask: `project:${Notes}`, dir: Notes, ticket: 12, projects: 1, tasks: 1 };

function show(snap: QueueManagerSnapshot, state: { question?: QueueQuestion; note?: string } = {}) {
    globalStore.set(manager.snapshotAtom, snap);
    globalStore.set(view.questionAtom, state.question ?? null);
    globalStore.set(view.noteAtom, state.note ?? null);
    return renderToStaticMarkup(<QueueTalkCard name="Brokk" />);
}

afterEach(() => {
    globalStore.set(view.questionAtom, null);
    globalStore.set(view.noteAtom, null);
});

describe("the question about a project that joined the queue", () => {
    it("is Brokk's message with the three replies of the mockup", () => {
        const html = show(mockupQueue(), { question: NotesQuestion });
        expect(count(html, "brokk-queue-question")).toBe(1);
        expect(text(html)).toContain(
            "notes #12 just joined the queue, and notes is in none of your priorities. Where does it go?"
        );
        expect(count(html, "brokk-queue-rest")).toBe(1);
        expect(count(html, "brokk-queue-before")).toBe(1);
        expect(count(html, "brokk-queue-edit")).toBe(1);
        expect(text(html)).toContain("With the rest");
        expect(text(html)).toContain("Edit the priorities");
        expect(count(html, "brokk-queue-card")).toBe(0);
    });

    it("offers to place the project before the last of the priorities, naming it", () => {
        const snap = mockupQueue();
        expect(snap.priorities.entries.length).toBeGreaterThan(0);
        const html = show(snap, { question: NotesQuestion });
        expect(text(html)).toMatch(/Before \S/);
    });

    it("offers no place when there is no priority to go before", () => {
        const html = show(snapshot({ at: 5 }), { question: NotesQuestion });
        expect(count(html, "brokk-queue-before")).toBe(0);
        expect(count(html, "brokk-queue-rest")).toBe(1);
    });

    it("draws the replies as the kit's buttons, like the Confirm beside them", () => {
        const html = show(mockupQueue(), { question: NotesQuestion });
        expect(html.match(/class="molten-btn-secondary molten-btn-sm rounded-6"/g)).toHaveLength(3);
        expect(html.match(/type="button"/g)).toHaveLength(3);
        expect(html).not.toMatch(/class="mt-brokk-act"/);
    });
});

describe("the priorities his agent proposed", () => {
    const proposedOf = (snap: QueueManagerSnapshot) => ({
        ...proposalOf(snap, snap.priorities.entries),
        at: 1,
        base: snap.priorities.updatedat,
    });

    it("are asked once more, in his window, with Confirm and Cancel", () => {
        const snap = mockupQueue();
        const html = show({ ...snap, proposed: proposedOf(snap) });
        expect(count(html, "brokk-queue-card")).toBe(1);
        expect(count(html, "brokk-queue-confirm")).toBe(1);
        expect(count(html, "brokk-queue-cancel")).toBe(1);
        expect(html).toContain("molten-btn");
        expect(html.match(/class="molten-btn-secondary molten-btn-sm rounded-6"/g)).toHaveLength(1);
        expect(html).not.toMatch(/class="mt-brokk-act"/);
        expect(text(html)).toContain(
            "proposes to change your priorities to: atelier 2.4.0, billing #93, then the rest."
        );
        expect(text(html)).toContain("nothing running stops");
    });

    it("name the agent that proposed them, never Brokk, who only relays them", () => {
        const snap = mockupQueue();
        const html = show({ ...snap, proposed: { ...proposedOf(snap), by: "Inès" } });
        expect(text(html)).toContain("Inès proposes to change your priorities to: ");
        expect(html).toContain('aria-label="Priorities proposed by Inès"');
        expect(text(html)).not.toContain("Brokk");
    });

    it("say an agent when none can be named", () => {
        const snap = mockupQueue();
        const html = show({ ...snap, proposed: proposedOf(snap) });
        expect(text(html)).toContain("An agent proposes to change your priorities to: ");
        expect(html).toContain('aria-label="Priorities proposed by An agent"');
        expect(text(html)).not.toContain("Brokk");
    });

    it("say how many tasks move up and down", () => {
        const proposed = proposedOf(mockupQueue());
        const move = (from: number, to: number) => ({ ...proposed.moves[0], from, to });
        const t = (key: string) => en(key);
        const tc = (key: string, n: number) => translateCount("en", key, n);
        expect(movesText({ ...proposed, moves: [move(3, 1), move(4, 2), move(1, 3)] }, t, tc)).toBe(
            "2 tasks move up, 1 task moves down"
        );
        expect(movesText({ ...proposed, moves: [move(2, 1)] }, t, tc)).toBe("1 task moves up");
        expect(movesText({ ...proposed, moves: [move(1, 2), move(2, 3)] }, t, tc)).toBe("2 tasks move down");
        expect(movesText({ ...proposed, moves: [] }, t, tc)).toBe("No task changes place");
    });

    it("name the list in order, the rest last, or say there is none", () => {
        const snap = mockupQueue();
        const list = listText(proposedOf(snap).priorities, (key) => en(key));
        expect(list.endsWith("then the rest")).toBe(true);
        expect(list.split(", ").length).toBe(snap.priorities.entries.length + 1);
        expect(listText({ version: 1, entries: [], updatedat: 1 }, (key) => en(key))).toBe(
            "none, everything in turns between projects"
        );
    });

    it("draw nothing of a proposal that is gone", () => {
        const html = show(mockupQueue());
        expect(count(html, "brokk-queue-card")).toBe(0);
        expect(html).toBe("");
    });
});

describe("what Brokk says of the answer", () => {
    it("is a line of his, without the card once the proposal is gone", () => {
        const html = show(mockupQueue(), { note: en("boss.queue.card.applied") });
        expect(count(html, "brokk-queue-note")).toBe(1);
        expect(text(html)).toContain("Done: your priorities are changed.");
        expect(count(html, "brokk-queue-confirm")).toBe(0);
    });

    it("reads in French for each line he can say", () => {
        for (const key of [
            "boss.queue.card.applied",
            "boss.queue.card.kept",
            "boss.queue.card.conflict",
            "boss.queue.ask.changed",
        ]) {
            expect(translate("fr", key), key).not.toBe(translate("en", key));
        }
    });
});

describe("the way into his window", () => {
    it("keeps the project question until it is answered, and the note until the window closes", () => {
        globalStore.set(view.questionAtom, null);
        view.answer(NotesQuestion);
        expect(globalStore.get(view.questionAtom)).toEqual(NotesQuestion);
        view.closeQuestion();
        expect(globalStore.get(view.questionAtom)).toBeNull();
        view.say("noted");
        expect(globalStore.get(view.noteAtom)).toBe("noted");
        view.say(null);
        expect(globalStore.get(view.noteAtom)).toBeNull();
    });

    it("opens the Queue view on the editor when the question is the one about the priorities", () => {
        const before = globalStore.get(view.requestAtom)?.seq ?? 0;
        view.answer({ ask: "priorities", dir: "", ticket: 0, projects: 3, tasks: 9 });
        expect(globalStore.get(view.questionAtom)).toBeNull();
        expect(globalStore.get(view.requestAtom)).toEqual({ seq: before + 1, dir: "", edit: true });
    });
});
