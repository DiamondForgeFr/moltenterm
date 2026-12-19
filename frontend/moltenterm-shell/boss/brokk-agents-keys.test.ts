// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { opensSearch, treeMove, type TreeItem } from "./brokk-agents-keys";

const Items: TreeItem[] = [
    { key: "ws1", kind: "ws", parent: "", expandable: true, expanded: true },
    { key: "a1", kind: "agent", parent: "ws1", expandable: true, expanded: false },
    { key: "a2", kind: "agent", parent: "ws1", expandable: true, expanded: true },
    { key: "s1", kind: "sub", parent: "a2", expandable: false, expanded: false },
    { key: "a3", kind: "agent", parent: "ws1", expandable: false, expanded: false },
    { key: "ws2", kind: "ws", parent: "", expandable: true, expanded: false },
];

describe("the Agents panel's keyboard (AC129)", () => {
    it("goes through the visible lines with the arrows, and stops at both ends", () => {
        expect(treeMove(Items, "ws1", "ArrowDown")).toEqual({ kind: "focus", key: "a1" });
        expect(treeMove(Items, "a2", "ArrowDown")).toEqual({ kind: "focus", key: "s1" });
        expect(treeMove(Items, "a1", "ArrowUp")).toEqual({ kind: "focus", key: "ws1" });
        expect(treeMove(Items, "ws1", "ArrowUp")).toEqual({ kind: "none" });
        expect(treeMove(Items, "ws2", "ArrowDown")).toEqual({ kind: "none" });
    });

    it("jumps to the first and the last line", () => {
        expect(treeMove(Items, "a2", "Home")).toEqual({ kind: "focus", key: "ws1" });
        expect(treeMove(Items, "a2", "End")).toEqual({ kind: "focus", key: "ws2" });
    });

    it("enters the list from nothing at its first line", () => {
        expect(treeMove(Items, "", "ArrowDown")).toEqual({ kind: "focus", key: "ws1" });
        expect(treeMove([], "", "ArrowDown")).toEqual({ kind: "none" });
    });

    it("opens with Right, and goes into an open line", () => {
        expect(treeMove(Items, "a1", "ArrowRight")).toEqual({ kind: "toggle", key: "a1", open: true });
        expect(treeMove(Items, "ws2", "ArrowRight")).toEqual({ kind: "toggle", key: "ws2", open: true });
        expect(treeMove(Items, "a2", "ArrowRight")).toEqual({ kind: "focus", key: "s1" });
        expect(treeMove(Items, "ws1", "ArrowRight")).toEqual({ kind: "focus", key: "a1" });
        expect(treeMove(Items, "a3", "ArrowRight")).toEqual({ kind: "none" });
    });

    it("folds with Left, and goes up to the parent from a line that is shut or has no children", () => {
        expect(treeMove(Items, "a2", "ArrowLeft")).toEqual({ kind: "toggle", key: "a2", open: false });
        expect(treeMove(Items, "ws1", "ArrowLeft")).toEqual({ kind: "toggle", key: "ws1", open: false });
        expect(treeMove(Items, "a1", "ArrowLeft")).toEqual({ kind: "focus", key: "ws1" });
        expect(treeMove(Items, "s1", "ArrowLeft")).toEqual({ kind: "focus", key: "a2" });
        expect(treeMove(Items, "ws2", "ArrowLeft")).toEqual({ kind: "none" });
    });

    it("goes to the view of an agent or a sub-agent on Enter, and folds or opens a workspace", () => {
        expect(treeMove(Items, "a1", "Enter")).toEqual({ kind: "go", key: "a1" });
        expect(treeMove(Items, "s1", "Enter")).toEqual({ kind: "go", key: "s1" });
        expect(treeMove(Items, "ws1", "Enter")).toEqual({ kind: "toggle", key: "ws1", open: false });
        expect(treeMove(Items, "ws2", " ")).toEqual({ kind: "toggle", key: "ws2", open: true });
    });

    it("ignores every other key", () => {
        expect(treeMove(Items, "a1", "a")).toEqual({ kind: "none" });
        expect(treeMove(Items, "a1", "Tab")).toEqual({ kind: "none" });
    });
});

describe("the key that opens the search", () => {
    it("is the slash, alone, outside a field", () => {
        expect(opensSearch({ key: "/" }, false)).toBe(true);
        expect(opensSearch({ key: "/" }, true)).toBe(false);
        expect(opensSearch({ key: "/", metaKey: true }, false)).toBe(false);
        expect(opensSearch({ key: "/", ctrlKey: true }, false)).toBe(false);
        expect(opensSearch({ key: "/", isComposing: true }, false)).toBe(false);
        expect(opensSearch({ key: "a" }, false)).toBe(false);
    });
});
