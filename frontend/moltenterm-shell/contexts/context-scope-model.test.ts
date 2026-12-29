// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import type { ToHandleItem, ToHandleList } from "../boss/boss-to-handle-model";
import {
    ContextScopeFacts,
    EmptyScopeFacts,
    orderToHandle,
    otherContextOf,
    ownContextFirst,
    rowInContext,
} from "./context-scope-model";

const facts: ContextScopeFacts = {
    loaded: true,
    contextOf: { w1: "work", w2: "work", w3: "book" },
    dirContext: { "/src/forge": "work", "/src/novel": "book" },
};

function item(key: string, over: Partial<ToHandleItem> = {}): ToHandleItem {
    return { key, seen: false, rank: 1, ...over } as ToHandleItem;
}

describe("which rows are the window's context's (FR-BOSS-013)", () => {
    it("tells the rows of the workspaces of the context from the others", () => {
        expect(rowInContext(facts, "work", { workspaceid: "w1" })).toBe(true);
        expect(rowInContext(facts, "work", { workspaceid: "w3" })).toBe(false);
        expect(rowInContext(facts, "book", { workspaceid: "w3" })).toBe(true);
    });

    it("places a pull request's row by its project folder, a trailing slash aside", () => {
        expect(rowInContext(facts, "work", { dir: "/src/forge" })).toBe(true);
        expect(rowInContext(facts, "work", { dir: "/src/forge/" })).toBe(true);
        expect(rowInContext(facts, "work", { dir: "/src/novel" })).toBe(false);
    });

    it("prefers the workspace to the folder when a row names both", () => {
        expect(rowInContext(facts, "work", { workspaceid: "w1", dir: "/src/novel" })).toBe(true);
    });

    it("counts as the window's own what names no workspace and no folder, and what names one nobody knows yet", () => {
        expect(rowInContext(facts, "work", {})).toBe(true);
        expect(rowInContext(facts, "work", { workspaceid: "new" })).toBe(true);
        expect(rowInContext(facts, "work", { dir: "/elsewhere" })).toBe(true);
    });

    it("tells nothing apart before the window knows where the workspaces are", () => {
        expect(rowInContext(EmptyScopeFacts, "work", { workspaceid: "w3" })).toBe(true);
        expect(rowInContext(facts, "", { workspaceid: "w3" })).toBe(true);
    });
});

describe("the rows To handle of a window (FR-BOSS-013)", () => {
    const list: ToHandleList = {
        items: [
            item("a", { workspaceid: "w1" }),
            item("b", { workspaceid: "w3" }),
            item("pr", { dir: "/src/novel" }),
            item("app"),
        ],
        info: [{ key: "done3", workspaceid: "w3" } as ToHandleList["info"][number]],
        parked: 2,
        parkedKeys: ["x"],
    };

    it("lists every context's rows in every window, the window's own first at the same priority", () => {
        const work = orderToHandle(list, otherContextOf(facts, "work"));
        expect(work.items.map((i) => i.key)).toEqual(["a", "app", "b", "pr"]);
        const book = orderToHandle(list, otherContextOf(facts, "book"));
        expect(book.items.map((i) => i.key)).toEqual(["b", "pr", "app", "a"]);
        expect([...work.items.map((i) => i.key)].sort()).toEqual([...book.items.map((i) => i.key)].sort());
    });

    it("leaves what is not rows alone", () => {
        const ordered = orderToHandle(list, otherContextOf(facts, "work"));
        expect(ordered.info).toBe(list.info);
        expect(ordered.parked).toBe(2);
        expect(ordered.parkedKeys).toEqual(["x"]);
    });

    it("never puts a row of the window's context before a more urgent one of another", () => {
        const urgent: ToHandleList = {
            items: [
                item("error-other", { workspaceid: "w3", rank: 0 }),
                item("wait-own", { workspaceid: "w1", rank: 1 }),
                item("ready-own", { workspaceid: "w1", rank: 2 }),
                item("ready-other", { workspaceid: "w3", rank: 2 }),
            ],
            info: [],
            parked: 0,
        };
        expect(orderToHandle(urgent, otherContextOf(facts, "work")).items.map((i) => i.key)).toEqual([
            "error-other",
            "wait-own",
            "ready-own",
            "ready-other",
        ]);
    });

    it("keeps the rows the developer has not looked at before the ones he has", () => {
        const seen: ToHandleList = {
            items: [item("unseen-other", { workspaceid: "w3" }), item("seen-own", { workspaceid: "w1", seen: true })],
            info: [],
            parked: 0,
        };
        expect(orderToHandle(seen, otherContextOf(facts, "work")).items.map((i) => i.key)).toEqual([
            "unseen-other",
            "seen-own",
        ]);
    });

    it("keeps the order the rows had within each context", () => {
        const many: ToHandleList = {
            items: [
                item("o1", { workspaceid: "w3" }),
                item("m1", { workspaceid: "w1" }),
                item("o2", { workspaceid: "w3" }),
                item("m2", { workspaceid: "w1" }),
            ],
            info: [],
            parked: 0,
        };
        expect(orderToHandle(many, otherContextOf(facts, "work")).items.map((i) => i.key)).toEqual([
            "m1",
            "m2",
            "o1",
            "o2",
        ]);
    });

    it("gives the list back as it is when no row moves, so nothing reads it again", () => {
        const own: ToHandleList = { items: [item("a", { workspaceid: "w1" })], info: [], parked: 0 };
        expect(orderToHandle(own, otherContextOf(facts, "work"))).toBe(own);
        expect(orderToHandle(list, otherContextOf(EmptyScopeFacts, "work"))).toBe(list);
        const ordered: ToHandleList = {
            items: [item("a", { workspaceid: "w1" }), item("b", { workspaceid: "w3" })],
            info: [],
            parked: 0,
        };
        expect(orderToHandle(ordered, otherContextOf(facts, "work"))).toBe(ordered);
    });
});

describe("the rows of any list, by band", () => {
    const rows = [
        { id: "other-first", workspaceid: "w3", band: 0 },
        { id: "own-first", workspaceid: "w1", band: 0 },
        { id: "other-second", workspaceid: "w3", band: 1 },
        { id: "own-second", workspaceid: "w1", band: 1 },
    ];

    it("puts the window's own first inside each band, and never across two", () => {
        const ordered = ownContextFirst(rows, otherContextOf(facts, "work"), (row) => row.band);
        expect(ordered.map((row) => row.id)).toEqual(["own-first", "other-first", "own-second", "other-second"]);
    });

    it("gives the same rows back when every row is of the window's context", () => {
        const own = rows.filter((row) => row.workspaceid === "w1");
        expect(ownContextFirst(own, otherContextOf(facts, "work"), (row) => row.band)).toBe(own);
    });
});
