// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { FakeNode } from "./tips-fixture";
import {
    contentsRect,
    describe as describeElement,
    focusVisible,
    TipAccentAttr,
    TipAccentColourAttr,
    tipAccentOf,
    tipAdds,
    TipAnchorAttr,
    tipAnchorOf,
    TipAttr,
    TipBoundaryAttr,
    tipClaimed,
    TipOwnAttr,
    tipParts,
    TipPlacementAttr,
    tipRepeats,
    tipStandsOn,
    tipTargetOf,
    undescribe,
} from "./tips-model";

const Cut = { scrollWidth: 240, clientWidth: 120, scrollHeight: 20, clientHeight: 20 };
const Clamped = { scrollWidth: 120, clientWidth: 120, scrollHeight: 51, clientHeight: 34 };

describe("which element asks for a tip (#2455, #2642)", () => {
    const always = () => true;
    const page = new FakeNode();
    const row = page.add(new FakeNode({ [TipAttr]: "Branch: feature/1" }, "Fix the total"));
    const word = row.add(new FakeNode());

    it("reads the nearest element above the pointer", () => {
        expect(tipTargetOf(word as any, always)).toEqual({ kind: "text", element: row, text: "Branch: feature/1" });
        expect(tipTargetOf(row as any, always)?.kind).toBe("text");
    });

    it("asks for nothing over text without a tip, with an empty tip or without a target", () => {
        expect(tipTargetOf(page as any, always)).toBeNull();
        expect(tipTargetOf(null, always)).toBeNull();
        const empty = page.add(new FakeNode({ [TipAttr]: "" }));
        expect(tipTargetOf(empty as any, always)).toBeNull();
    });

    it("serves an element wherever it is drawn: there is no panel it has to stand in", () => {
        const portal = new FakeNode();
        const inside = portal.add(new FakeNode({ [TipAttr]: "At least one row stays shown" }, "Week"));
        expect(tipTargetOf(inside as any, always)).toEqual({
            kind: "text",
            element: inside,
            text: "At least one row stays shown",
        });
    });

    it("passes over a tip that adds nothing and asks the element above that has one", () => {
        const list = new FakeNode();
        const group = list.add(new FakeNode({ [TipAttr]: "The whole group, with its branch" }, "Group"));
        const title = group.add(new FakeNode({ [TipAttr]: "Search the settings" }, "Search the settings"));
        expect(tipTargetOf(title as any)).toEqual({
            kind: "text",
            element: group,
            text: "The whole group, with its branch",
        });
        const alone = new FakeNode();
        const lone = alone.add(new FakeNode({ [TipAttr]: "Search the settings" }, "Search the settings"));
        expect(tipTargetOf(lone as any)).toBeNull();
    });

    it("carries the figure an element asks to colour, with its colour (#2473)", () => {
        const ring = page.add(
            new FakeNode({
                [TipAttr]: "Session used: 72 %\nResets in 1 h 48 min (at 15:20)",
                [TipAccentAttr]: "72 %",
                [TipAccentColourAttr]: "var(--color-warning)",
            })
        );
        expect(tipTargetOf(ring as any, always)).toEqual({
            kind: "text",
            element: ring,
            text: "Session used: 72 %\nResets in 1 h 48 min (at 15:20)",
            accent: { text: "72 %", colour: "var(--color-warning)" },
        });
        // Neither half alone is an accent.
        const half = page.add(new FakeNode({ [TipAttr]: "A text", [TipAccentAttr]: "A" }));
        expect(tipTargetOf(half as any, always)).toEqual({ kind: "text", element: half, text: "A text" });
        expect(tipAccentOf(half as any)).toBeUndefined();
    });

    it("cuts the text in what comes before the accent, the accent and what follows it", () => {
        const accent = { text: "72 %", colour: "red" };
        expect(tipParts("Session used: 72 %\nResets in 1 h", accent)).toEqual([
            "Session used: ",
            "72 %",
            "\nResets in 1 h",
        ]);
        expect(tipParts("72 % and 72 %", accent)).toEqual(["", "72 %", " and 72 %"]);
        expect(tipParts("Session used", accent)).toEqual(["Session used"]);
        expect(tipParts("Session used", undefined)).toEqual(["Session used"]);
    });

    it("reads where an element asks its tip to stand, and ignores a place it does not know", () => {
        const left = page.add(new FakeNode({ [TipAttr]: "Name", [TipPlacementAttr]: "left" }));
        expect(tipTargetOf(left as any, always)).toEqual({
            kind: "text",
            element: left,
            text: "Name",
            placement: "left",
        });
        const odd = page.add(new FakeNode({ [TipAttr]: "Name", [TipPlacementAttr]: "diagonal" }));
        expect(tipTargetOf(odd as any, always)).toEqual({ kind: "text", element: odd, text: "Name" });
    });

    it("stands the tip against the part that holds the element when the element asks for it (#2661)", () => {
        const tray = page.add(new FakeNode({ "data-tray": "" }));
        const button = tray.add(new FakeNode({ [TipAttr]: "Edit Client A", [TipAnchorAttr]: "[data-tray]" }));
        expect(tipTargetOf(button as any, always)).toEqual({
            kind: "text",
            element: button,
            text: "Edit Client A",
            anchor: tray,
        });
        expect(tipAnchorOf(button as any)).toBe(tray);
        const lone = page.add(new FakeNode({ [TipAttr]: "Edit", [TipAnchorAttr]: "[data-tray]" }));
        expect(tipAnchorOf(lone as any)).toBeUndefined();
        expect(tipTargetOf(lone as any, always)).toEqual({ kind: "text", element: lone, text: "Edit" });
        expect(tipAnchorOf(row as any)).toBeUndefined();
    });

    it("keeps the tip of an element inside the part of the page that asks for it, the panel of the companion", () => {
        const panel = new FakeNode({ [TipBoundaryAttr]: "" });
        const inside = panel.add(new FakeNode({ [TipAttr]: "Session history" }));
        expect(tipTargetOf(inside as any, always)).toEqual({
            kind: "text",
            element: inside,
            text: "Session history",
            boundary: panel,
        });
        expect(tipTargetOf(row as any, always)).not.toHaveProperty("boundary");
    });

    it("leaves an element another host draws a popover for, and the tip of the element around it", () => {
        const chip = row.add(new FakeNode({ "data-image": "4", [TipOwnAttr]: "" }, "Image #4"));
        expect(tipTargetOf(chip as any, always)).toBeNull();
        expect(tipClaimed(chip as any)).toBe(true);
        expect(tipClaimed(word as any)).toBe(false);
        expect(tipClaimed(null)).toBe(false);
    });
});

// A row of the usage grid is display: contents: its own rectangle is empty and at the page's corner (#2458).
describe("the box a tip stands on", () => {
    type Box = { left: number; top: number; right: number; bottom: number };
    class FakeBox {
        children: FakeBox[] = [];
        isConnected = true;
        constructor(
            public display: string,
            private box: Box = null
        ) {}
        add(child: FakeBox): FakeBox {
            this.children.push(child);
            return child;
        }
        getBoundingClientRect() {
            const b = this.box ?? { left: 0, top: 0, right: 0, bottom: 0 };
            return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top };
        }
        getClientRects() {
            return this.box == null ? [] : [this.getBoundingClientRect()];
        }
    }
    const displayOf = (e: unknown) => (e as FakeBox).display;

    it("is the union of the boxes of what a display: contents element holds, nested ones too", () => {
        const row = new FakeBox("contents");
        row.add(new FakeBox("block", { left: 40, top: 100, right: 140, bottom: 113 }));
        row.add(new FakeBox("block", { left: 144, top: 102, right: 300, bottom: 108 }));
        const group = row.add(new FakeBox("contents"));
        group.add(new FakeBox("flex", { left: 304, top: 98, right: 360, bottom: 116 }));
        row.add(new FakeBox("block", { left: 144, top: 118, right: 300, bottom: 130 }));
        expect(contentsRect(row as any, displayOf)).toEqual({
            x: 40,
            y: 98,
            width: 320,
            height: 32,
            top: 98,
            right: 360,
            bottom: 130,
            left: 40,
        });
    });

    it("leaves out what has no box and says there is none when nothing holds one", () => {
        const row = new FakeBox("contents");
        row.add(new FakeBox("block"));
        expect(contentsRect(row as any, displayOf)).toBeNull();
        row.add(new FakeBox("block", { left: 5, top: 6, right: 25, bottom: 16 }));
        expect(contentsRect(row as any, displayOf)).toMatchObject({ left: 5, top: 6, width: 20, height: 10 });
    });

    it("is something to stand on while the element is in the page and has a box, or holds some", () => {
        const shown = new FakeBox("block", { left: 0, top: 0, right: 10, bottom: 10 });
        expect(tipStandsOn(shown as any, displayOf)).toBe(true);
        expect(tipStandsOn(new FakeBox("block") as any, displayOf)).toBe(false);
        const detached = new FakeBox("block", { left: 0, top: 0, right: 10, bottom: 10 });
        detached.isConnected = false;
        expect(tipStandsOn(detached as any, displayOf)).toBe(false);
        const row = new FakeBox("contents");
        expect(tipStandsOn(row as any, displayOf)).toBe(false);
        row.add(new FakeBox("block", { left: 5, top: 6, right: 25, bottom: 16 }));
        expect(tipStandsOn(row as any, displayOf)).toBe(true);
    });
});

describe("a tip opens only when it adds something (#2455)", () => {
    it("compares the lines of the tip with what the element shows", () => {
        expect(tipRepeats("Imported settings keep their order", "Imported settings keep their order")).toBe(true);
        expect(tipRepeats("#824Imported settings", "#824 Imported settings")).toBe(true);
        expect(tipRepeats("Redo it like Image #1: now", "Redo it like [Image #1]: now")).toBe(true);
        expect(tipRepeats("Imported settings", "Ticket title: Imported settings")).toBe(false);
        expect(tipRepeats("Week 63 %", "This week: 62.8 % used\nResets Fri 10:00")).toBe(false);
        expect(tipRepeats("Fix the total · 2 files", "Fix the total\nBranch: feature/41")).toBe(false);
        expect(tipRepeats("", "Refresh")).toBe(false);
        expect(tipRepeats("anything", "")).toBe(false);
    });

    it("gives no tip to a row title shown in full with nothing more to say", () => {
        const row = new FakeNode(
            { [TipAttr]: "Imported settings keep their order" },
            "Imported settings keep their order"
        );
        expect(tipAdds(row as any, "Imported settings keep their order")).toBe(false);
    });

    it("gives one to a title that is cut: by an ellipsis, by a clamped line count or inside the element", () => {
        const cutRow = new FakeNode({}, "Imported settings keep their order", Cut);
        expect(tipAdds(cutRow as any, "Imported settings keep their order")).toBe(true);
        const clamped = new FakeNode({}, "A long prompt that takes three lines", Clamped);
        expect(tipAdds(clamped as any, "A long prompt that takes three lines")).toBe(true);
        const li = new FakeNode();
        li.add(new FakeNode({}, "A long prompt", Clamped));
        li.add(new FakeNode({}, " · 2 files"));
        expect(tipAdds(li as any, "A long prompt")).toBe(true);
    });

    it("gives one that says more than the element shows", () => {
        const row = new FakeNode({}, "Imported settings keep their order");
        expect(tipAdds(row as any, "Ticket title: Imported settings keep their order")).toBe(true);
        const week = new FakeNode({}, "Week 63 %");
        expect(tipAdds(week as any, "This week: 62.8 % used\nResets Fri 10:00\nPer day: Mon 0 %")).toBe(true);
        const path = new FakeNode({}, "settings/search-index.ts");
        expect(tipAdds(path as any, "/work/lantern/src/settings/search-index.ts")).toBe(true);
    });

    it("gives one to an icon alone: the name of its action", () => {
        const tool = new FakeNode({}, "");
        expect(tipAdds(tool as any, "Copy the answer as markdown")).toBe(true);
    });

    it("does not count what only a screen reader gets as shown", () => {
        const note = new FakeNode({}, "Plan usage: Kimi");
        note.add(new FakeNode({}, ": Behind another provider, so not this agent's usage", undefined, true));
        expect(tipAdds(note as any, "Behind another provider, so not this agent's usage")).toBe(true);
    });
});

describe("the element a tip describes (#2642)", () => {
    it("names the tip as a description next to what already describes it, and gives it back", () => {
        const button = new FakeNode({ "aria-describedby": "hint" });
        describeElement(button as any, "tip-1");
        expect(button.getAttribute("aria-describedby")).toBe("hint tip-1");
        describeElement(button as any, "tip-1");
        expect(button.getAttribute("aria-describedby")).toBe("hint tip-1");
        undescribe(button as any, "tip-1");
        expect(button.getAttribute("aria-describedby")).toBe("hint");
        undescribe(button as any, "hint");
        expect(button.getAttribute("aria-describedby")).toBeNull();
    });

    it("describes an element that had no description, and leaves none behind", () => {
        const button = new FakeNode();
        describeElement(button as any, "tip-2");
        expect(button.getAttribute("aria-describedby")).toBe("tip-2");
        undescribe(button as any, "tip-2");
        expect(button.getAttribute("aria-describedby")).toBeNull();
    });

    it("opens on a focus the keyboard made, not on a click into a field that takes text", () => {
        const focus = (matches: (selector: string) => boolean) => ({ matches }) as any;
        expect(focusVisible(focus((s) => s === ":focus-visible"))).toBe(true);
        expect(focusVisible(focus(() => false))).toBe(false);
        expect(focusVisible(focus(() => true))).toBe(false);
    });

    it("counts a focus as visible when the browser cannot say", () => {
        expect(
            focusVisible({
                matches: () => {
                    throw new Error("no :focus-visible");
                },
            } as any)
        ).toBe(true);
    });
});
