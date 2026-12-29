// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A card whose source is in view is seen (FR-BOSS-014, FR-BOSS-009 AC120).

import { atom, createStore, PrimitiveAtom } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSeenView } from "../agent-state-model";
import { NothingInView } from "../source-in-view";
import type { HandledRow } from "./boss-handled";
import type { CardMarks, PrGroup } from "./boss-pr-cards";
import type { InfoItem, ToHandleItem, ToHandleList } from "./boss-to-handle-model";
import { hideSeen, infoSeenInView, rowSeenInView, seenMarks, startCardMarks, startSeenRows } from "./brokk-seen";

const Dir = "/work/app";
const InPane: AgentSeenView = { active: true, blockIds: ["blockA"], focusedBlockId: "blockA" };
const InIntegration: AgentSeenView = { active: true, blockIds: ["review"], focusedBlockId: "review", prDirs: [Dir] };

function row(key: string, over: Partial<ToHandleItem> = {}): ToHandleItem {
    return { key, since: 7, tone: "waiting", seen: false, ...over } as ToHandleItem;
}

function info(key: string, over: Partial<InfoItem> = {}): InfoItem {
    return { key, name: "Ada", place: "w1", blockid: "blockA", since: 9, ...over } as InfoItem;
}

function listOf(items: ToHandleItem[], infos: InfoItem[] = []): ToHandleList {
    return { items, info: infos } as ToHandleList;
}

describe("rowSeenInView", () => {
    it("is true for a failing CI or a pull request ready whose project's Integration panel is in view", () => {
        expect(rowSeenInView(row("ci:/work/app:7", { tone: "error" }), InIntegration)).toBe(true);
        expect(rowSeenInView(row("ready:/work/app:7", { tone: "success" }), InIntegration)).toBe(true);
    });

    it("is false for a source that is not in view", () => {
        expect(rowSeenInView(row("ci:/work/other:7"), InIntegration)).toBe(false);
        expect(rowSeenInView(row("ci:/work/app:7"), InPane)).toBe(false);
        expect(rowSeenInView(row("ci:/work/app:7"), { ...InIntegration, active: false })).toBe(false);
        expect(rowSeenInView(row("ci:/work/app:7"), NothingInView)).toBe(false);
    });

    it("never settles an agent that waits or stopped, with a question or without, whatever is in view", () => {
        const everything = { ...InPane, prDirs: [Dir] };
        expect(rowSeenInView(row("agent:blockA"), everything)).toBe(false);
        expect(rowSeenInView(row("agent:blockA", { tone: "error" }), everything)).toBe(false);
        expect(rowSeenInView(row("agent:blockA", { notice: { id: "n1" } } as Partial<ToHandleItem>), everything)).toBe(
            false
        );
    });

    it("leaves what asks for an answer: a hand-off request, a notification", () => {
        expect(rowSeenInView(row("handoff:r1"), { ...InPane, prDirs: [Dir] })).toBe(false);
        expect(rowSeenInView(row("notif:n1"), { ...InPane, prDirs: [Dir] })).toBe(false);
    });

    it("never settles a row whose moment is unknown, or that is seen already", () => {
        expect(rowSeenInView(row("ci:/work/app:7", { since: 0 }), InIntegration)).toBe(false);
        expect(rowSeenInView(row("ci:/work/app:7", { since: -1 }), InIntegration)).toBe(false);
        expect(rowSeenInView(row("ci:/work/app:7", { seen: true }), InIntegration)).toBe(false);
    });
});

describe("infoSeenInView", () => {
    it("sees the card of an agent that finished while its pane is in view, only with a known finish", () => {
        expect(infoSeenInView(info("done:blockA"), InPane)).toBe(true);
        expect(infoSeenInView(info("done:blockA"), NothingInView)).toBe(false);
        expect(infoSeenInView(info("done:blockB", { blockid: "blockB" }), InPane)).toBe(false);
        expect(infoSeenInView(info("done:blockA", { since: 0 }), InPane)).toBe(false);
        expect(infoSeenInView(info("done:blockA", { since: undefined }), InPane)).toBe(false);
    });
});

describe("hideSeen", () => {
    it("returns the very same list when nothing is in view or nothing is seen", () => {
        const list = listOf([row("agent:blockA"), row("ci:/work/app:7")], [info("done:blockA")]);
        expect(hideSeen(list, NothingInView)).toBe(list);
        expect(hideSeen(list, { active: false, blockIds: ["blockA"], focusedBlockId: "blockA" })).toBe(list);
        const elsewhere = listOf(
            [row("agent:blockB"), row("ci:/work/other:7")],
            [info("done:blockB", { blockid: "blockB" })]
        );
        expect(hideSeen(elsewhere, { ...InPane, prDirs: [Dir] })).toBe(elsewhere);
        const waiting = listOf([row("agent:blockA")]);
        expect(hideSeen(waiting, InPane)).toBe(waiting);
    });

    it("takes out the pull request rows and the finished agents that are in view, and keeps the others in order", () => {
        const list = listOf(
            [
                row("agent:blockB"),
                row("agent:blockA"),
                row("agent:blockA", { notice: { id: "n1" } } as Partial<ToHandleItem>),
                row("ci:/work/app:7"),
                row("ready:/work/app:8"),
                row("ci:/work/other:9"),
                row("handoff:r1"),
            ],
            [info("done:blockA"), info("done:blockB", { blockid: "blockB" })]
        );
        const shown = hideSeen(list, { ...InPane, prDirs: [Dir] });
        expect(shown.items.map((item) => item.key)).toEqual([
            "agent:blockB",
            "agent:blockA",
            "agent:blockA",
            "ci:/work/other:9",
            "handoff:r1",
        ]);
        expect(shown.items[2].notice).toEqual({ id: "n1" });
        expect(shown.info.map((item) => item.key)).toEqual(["done:blockB"]);
    });
});

function card(kind: "prUnblock" | "prMerge", over: Partial<ToHandleItem> = {}): ToHandleItem {
    return row(`card:${kind}:${Dir}`, {
        dir: Dir,
        card: { kind, dir: Dir, members: [], news: [1, 2] },
        ...over,
    });
}

describe("a card of pull requests whose place is in view (FR-BOSS-016, FR-BOSS-014)", () => {
    it("stays listed and is seen, so that it no longer counts, while the Integration panel of its place is in view", () => {
        const list = listOf([
            card("prUnblock"),
            card("prMerge", {
                dir: "/work/other",
                card: { kind: "prMerge", dir: "/work/other", members: [], news: [3] },
            }),
        ]);
        const shown = hideSeen(list, InIntegration);
        expect(shown.items.map((item) => item.key)).toEqual([`card:prUnblock:${Dir}`, `card:prMerge:${Dir}`]);
        expect(shown.items[0].seen).toBe(true);
        expect(shown.items[0].card.news).toEqual([]);
        expect(shown.items[1].seen).toBe(false);
        expect(shown.items[1].card.news).toEqual([3]);
    });

    it("is the very same list when the card is seen already, or its place is not in view", () => {
        const seen = listOf([card("prUnblock", { seen: true })]);
        expect(hideSeen(seen, InIntegration)).toBe(seen);
        const unseen = listOf([card("prUnblock")]);
        expect(hideSeen(unseen, InPane)).toBe(unseen);
        expect(hideSeen(unseen, NothingInView)).toBe(unseen);
    });

    it("is never settled by looking: no mark for what asks for the developer", () => {
        expect(rowSeenInView(card("prUnblock"), InIntegration)).toBe(false);
        expect(seenMarks(listOf([card("prUnblock"), card("prMerge")]), InIntegration)).toEqual([]);
    });

    it("hides a single pull request of the same place as it always did, a waiting one included", () => {
        expect(rowSeenInView(row(`unblock:${Dir}:7`, { tone: "waiting" }), InIntegration)).toBe(true);
    });
});

describe("startCardMarks", () => {
    let stop: () => void;

    afterEach(() => stop?.());

    const Group = (members: number[]): PrGroup => ({
        cardKey: `card:prMerge:${Dir}`,
        kind: "prMerge",
        dir: Dir,
        members: members.map(
            (number) =>
                ({
                    key: `ready:${Dir}:${number}`,
                    dir: Dir,
                    since: number,
                    pr: { number, title: "", state: "ready", reason: { text: "" } },
                }) as ToHandleItem
        ),
    });

    function setup(groups: PrGroup[], view: AgentSeenView = NothingInView, marks: CardMarks = {}) {
        const store = createStore();
        const listAtom = atom({
            items: [],
            info: [],
            parked: 0,
            groups,
            loadedDirs: [Dir],
        }) as PrimitiveAtom<ToHandleList>;
        const viewAtom = atom(view) as PrimitiveAtom<AgentSeenView>;
        const marksAtom = atom(marks) as PrimitiveAtom<CardMarks>;
        const writes: number[] = [];
        stop = startCardMarks({
            store,
            listAtom,
            viewAtom,
            marksAtom,
            now: () => 1000,
            write: (change) => {
                writes.push(writes.length);
                // The marks follow the write at once, as the shared marks do.
                store.set(marksAtom, change(store.get(marksAtom), 1000));
            },
        });
        return { store, listAtom, viewAtom, marksAtom, writes };
    }

    it("writes nothing for a card that holds one pull request and was never grouped", () => {
        const { writes } = setup([Group([1])]);
        expect(writes).toHaveLength(0);
    });

    it("groups a card for good once it holds two, and writes once", () => {
        const { store, marksAtom, writes } = setup([Group([1, 2])]);
        expect(writes).toHaveLength(1);
        expect(store.get(marksAtom)[`card:prMerge:${Dir}`]).toMatchObject({ grouped: true, seen: {} });
    });

    it("marks the card seen once its place comes in view, and keeps it seen after the developer leaves", () => {
        const { store, viewAtom, marksAtom } = setup([Group([1, 2])]);
        store.set(viewAtom, InIntegration);
        expect(store.get(marksAtom)[`card:prMerge:${Dir}`].seen).toEqual({ "1": "ready", "2": "ready" });
        store.set(viewAtom, NothingInView);
        expect(store.get(marksAtom)[`card:prMerge:${Dir}`].seen).toEqual({ "1": "ready", "2": "ready" });
    });

    it("does not see a pull request that joins while the developer is away, and drops the card when it holds none", () => {
        const { store, listAtom, viewAtom, marksAtom } = setup([Group([1, 2])], InIntegration);
        store.set(viewAtom, NothingInView);
        store.set(listAtom, { items: [], info: [], parked: 0, groups: [Group([1, 2, 3])], loadedDirs: [Dir] });
        expect(store.get(marksAtom)[`card:prMerge:${Dir}`].seen).toEqual({ "1": "ready", "2": "ready" });
        store.set(listAtom, { items: [], info: [], parked: 0, groups: [], loadedDirs: [Dir] });
        expect(store.get(marksAtom)).toEqual({});
    });

    it("keeps the mark of a project whose pull requests are not read, and stops once stopped", () => {
        const { store, listAtom, marksAtom } = setup([Group([1, 2])]);
        store.set(listAtom, { items: [], info: [], parked: 0, groups: [], loadedDirs: [] });
        expect(Object.keys(store.get(marksAtom))).toEqual([`card:prMerge:${Dir}`]);
        stop();
        store.set(listAtom, { items: [], info: [], parked: 0, groups: [], loadedDirs: [Dir] });
        expect(Object.keys(store.get(marksAtom))).toEqual([`card:prMerge:${Dir}`]);
    });
});

describe("seenMarks", () => {
    it("writes one mark per card that is seen, for the episode it shows", () => {
        const list = listOf(
            [
                row("agent:blockA", { since: 7, tone: "waiting" }),
                row("ci:/work/app:7", { since: 11, tone: "error" }),
                row("ready:/work/app:8", { since: 12, tone: "success" }),
                row("ci:/work/other:9"),
                row("agent:blockA", { notice: { id: "n1" } } as Partial<ToHandleItem>),
            ],
            [info("done:blockA", { since: 9 })]
        );
        const marks = seenMarks(list, { ...InPane, prDirs: [Dir] });
        expect(marks).toEqual([
            { key: "ci:/work/app:7", since: 11, tone: "error" },
            { key: "ready:/work/app:8", since: 12, tone: "success" },
            { key: "done:blockA", since: 9, tone: "done" },
        ]);
    });

    it("writes nothing for a window that is not in front", () => {
        const list = listOf([row("ci:/work/app:7")], [info("done:blockA")]);
        expect(seenMarks(list, { ...InPane, active: false })).toEqual([]);
        expect(seenMarks(list, NothingInView)).toEqual([]);
    });
});

describe("startSeenRows", () => {
    let stop: () => void;

    afterEach(() => stop?.());

    function setup(list: ToHandleList, view: AgentSeenView = NothingInView) {
        const store = createStore();
        const listAtom = atom(list) as PrimitiveAtom<ToHandleList>;
        const viewAtom = atom(view) as PrimitiveAtom<AgentSeenView>;
        const written: HandledRow[][] = [];
        stop = startSeenRows({ store, listAtom, viewAtom, settle: (rows) => written.push(rows) });
        return { store, listAtom, viewAtom, written };
    }

    it("marks nothing while nothing is in view", () => {
        const { written } = setup(listOf([row("ci:/work/app:7")]));
        expect(written).toEqual([]);
    });

    it("marks what is in view when the view changes, and again for a row that arrives in view", () => {
        const { store, listAtom, viewAtom, written } = setup(listOf([row("ci:/work/app:7", { tone: "error" })]));
        store.set(viewAtom, InIntegration);
        expect(written).toEqual([[{ key: "ci:/work/app:7", since: 7, tone: "error" }]]);
        store.set(listAtom, listOf([row("ci:/work/app:7", { since: 20, tone: "error" })]));
        expect(written[1]).toEqual([{ key: "ci:/work/app:7", since: 20, tone: "error" }]);
    });

    it("marks what is in view at the start", () => {
        const { written } = setup(listOf([row("ready:/work/app:8", { tone: "success" })], [info("done:blockA")]), {
            ...InPane,
            prDirs: [Dir],
        });
        expect(written).toEqual([
            [
                { key: "ready:/work/app:8", since: 7, tone: "success" },
                { key: "done:blockA", since: 9, tone: "done" },
            ],
        ]);
    });

    it("writes nothing for an agent that waits or stopped, and nothing more once stopped", () => {
        const { store, listAtom, viewAtom, written } = setup(
            listOf([
                row("agent:blockA"),
                row("agent:blockB", { tone: "error", notice: { id: "n1" } } as Partial<ToHandleItem>),
            ])
        );
        store.set(viewAtom, { ...InPane, blockIds: ["blockA", "blockB"] });
        expect(written).toEqual([]);
        stop();
        store.set(listAtom, listOf([row("ci:/work/app:7")]));
        store.set(viewAtom, InIntegration);
        expect(written).toEqual([]);
    });
});
