// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal's conversation keeps while it is not in front (FR-CONV-001, #3068): the conversation it held, the place
// the developer was at in it, the heights of its rows, and the text they were writing. Pure, no window.

import { afterEach, describe, expect, it } from "vitest";
import {
    anchorAt,
    firstEndingAfter,
    FollowingEnd,
    forgetKept,
    keep,
    keepState,
    keptOf,
    placeRows,
    scrollTopOf,
    sizesOf,
} from "./conversation-kept";
import { emptyConversation } from "./conversation-model";

afterEach(() => {
    forgetKept("b1");
    forgetKept("b2");
});

const rows = [
    { key: "a", start: 0, end: 100 },
    { key: "b", start: 100, end: 260 },
    { key: "c", start: 260, end: 300 },
];

describe("the place the developer was at in the list", () => {
    it("is the end while they follow it, and whatever the scroll when the list is empty", () => {
        expect(anchorAt(rows, 120, true)).toEqual(FollowingEnd);
        expect(anchorAt([], 120, false)).toEqual(FollowingEnd);
    });

    it("is the row at the top and how far past its top the list is scrolled", () => {
        expect(anchorAt(rows, 0, false)).toEqual({ following: false, key: "a", offset: 0 });
        expect(anchorAt(rows, 130, false)).toEqual({ following: false, key: "b", offset: 30 });
        expect(anchorAt(rows, 100, false)).toEqual({ following: false, key: "b", offset: 0 });
    });

    it("comes back to the same scroll position once the rows have their kept heights", () => {
        const anchor = anchorAt(rows, 130, false);
        expect(scrollTopOf(anchor, rows)).toBe(130);
        const taller = [
            { key: "a", start: 0, end: 150 },
            { key: "b", start: 150, end: 310 },
            { key: "c", start: 310, end: 350 },
        ];
        expect(scrollTopOf(anchor, taller)).toBe(180);
    });

    it("starts at the end when the developer was there, or when their row is gone", () => {
        expect(scrollTopOf(FollowingEnd, rows)).toBeNull();
        expect(scrollTopOf(null, rows)).toBeNull();
        expect(scrollTopOf({ following: false, key: "z", offset: 4 }, rows)).toBeNull();
    });
});

describe("finding the row at the top of the list", () => {
    it("is the first row that ends below the scroll position, among all the rows measured", () => {
        expect(firstEndingAfter(rows, 0)).toBe(0);
        expect(firstEndingAfter(rows, 99)).toBe(0);
        expect(firstEndingAfter(rows, 100)).toBe(1);
        expect(firstEndingAfter(rows, 259)).toBe(1);
        expect(firstEndingAfter(rows, 260)).toBe(2);
    });

    it("is the last row when the list is scrolled past them all, and none for no rows", () => {
        expect(firstEndingAfter(rows, 5000)).toBe(2);
        expect(firstEndingAfter([], 10)).toBe(-1);
    });

    it("finds the same row as a walk through the rows, whatever their heights", () => {
        const many = placeRows(
            Array.from({ length: 500 }, (_, n) => `r${n}`),
            Object.fromEntries(Array.from({ length: 500 }, (_, n) => [`r${n}`, 20 + ((n * 37) % 90)])),
            72
        );
        for (let y = 0; y < many[many.length - 1].end + 50; y += 137) {
            const walked = many.findIndex((row) => row.end > y);
            expect(firstEndingAfter(many, y)).toBe(walked === -1 ? many.length - 1 : walked);
        }
    });
});

describe("the heights of the rows", () => {
    it("are kept by row and placed again from the kept heights, the estimate for a row never drawn", () => {
        expect(sizesOf(rows)).toEqual({ a: 100, b: 160, c: 40 });
        expect(placeRows(["a", "b", "d"], { a: 100, b: 160 }, 50)).toEqual([
            { key: "a", start: 0, end: 100 },
            { key: "b", start: 100, end: 260 },
            { key: "d", start: 260, end: 310 },
        ]);
    });
});

describe("what a terminal keeps of its conversation", () => {
    it("keeps a conversation that was read, with the text being written, and forgets it with the terminal", () => {
        expect(keptOf("b1")).toBeNull();
        keepState("b1", { ...emptyConversation("ready"), rev: 4 });
        keep("b1", { draft: "a message not sent" });
        expect(keptOf("b1")).toMatchObject({ state: { rev: 4 }, draft: "a message not sent", anchor: FollowingEnd });
        forgetKept("b1");
        expect(keptOf("b1")).toBeNull();
    });

    it("keeps nothing of a first load or of a reason, which say nothing the next look would not", () => {
        keepState("b1", emptyConversation());
        keepState("b1", emptyConversation("reason"));
        expect(keptOf("b1")).toBeNull();
    });

    it("keeps each terminal's own, and one patch leaves the rest as it was", () => {
        keepState("b1", { ...emptyConversation("ready"), rev: 4 });
        keep("b1", { anchor: { following: false, key: "b", offset: 30 } });
        keep("b1", { sizes: { b: 160 } });
        keep("b2", { draft: "other" });
        expect(keptOf("b1")).toMatchObject({
            state: { rev: 4 },
            anchor: { key: "b", offset: 30 },
            sizes: { b: 160 },
            draft: "",
        });
        expect(keptOf("b2").draft).toBe("other");
    });

    it("keeps nothing for no terminal", () => {
        keep("", { draft: "x" });
        expect(keptOf("")).toBeNull();
    });
});
