// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The selection model of the file panel (FR-FILE-006 AC-1 to AC-5, TC-FILE-006): pure functions over synthetic rows.
// Nothing here waits on a clock or touches a file.

import { describe, expect, it } from "vitest";
import {
    actedEntries,
    click,
    collapse,
    isMulti,
    move,
    NoSelection,
    pick,
    prune,
    rowMark,
    selectAll,
    selectedCount,
    selectedEntries,
    selectedPaths,
    toggle,
    toggleCursor,
    type Selection,
    type SelectionRow,
} from "./selection";

const Names = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];

// The listing as the panel shows it: ".." first when asked, then the entries.
function listing(withParent = false, names = Names): SelectionRow[] {
    const rows: SelectionRow[] = names.map((name) => ({ path: `/work/demo/${name}` }));
    return withParent ? [{ path: "/work", up: true }, ...rows] : rows;
}

function names(sel: Selection): string[] {
    return [...sel.paths].map((path) => path.split("/").pop()).sort();
}

const Plain = { shift: false, mod: false };
const Shift = { shift: true, mod: false };
const Mod = { shift: false, mod: true };
const ShiftMod = { shift: true, mod: true };

describe("selecting one entry", () => {
    it("a plain click or a plain arrow selects that entry alone and makes it the anchor", () => {
        const rows = listing();
        const sel = click(NoSelection, rows, 0, 2, Plain);
        expect(names(sel)).toEqual(["charlie"]);
        expect(sel.anchor).toBe("/work/demo/charlie");
        expect(names(move(sel, rows, 2, 3, "single"))).toEqual(["delta"]);
    });

    it("never selects the parent entry, whatever picks it", () => {
        const rows = listing(true);
        expect(pick(rows, 0).paths.size).toBe(0);
        expect(toggle(NoSelection, rows, 1, 0).paths.size).toBe(1);
        expect(click(NoSelection, rows, 0, 0, Mod).paths.size).toBe(0);
        expect(selectAll(NoSelection, rows).paths.has("/work")).toBe(false);
        expect(names(selectAll(NoSelection, rows))).toEqual([...Names].sort());
    });

    it("one entry is today's single selection: the focused row, no explicit selection marks", () => {
        const rows = listing();
        const sel = pick(rows, 1);
        expect(isMulti(sel, rows, 1)).toBe(false);
        expect(rowMark(sel, rows, 1, 1)).toMatchObject({
            focused: true,
            selected: false,
            cursor: false,
            ariaSelected: true,
        });
        expect(rowMark(sel, rows, 1, 2)).toMatchObject({ focused: false, selected: false, ariaSelected: false });
        expect(rowMark(NoSelection, rows, 3, 3)).toMatchObject({ focused: true, ariaSelected: true });
    });

    it("the parent entry can be focused but is not announced as selected", () => {
        const rows = listing(true);
        expect(rowMark(pick(rows, 0), rows, 0, 0)).toMatchObject({ focused: true, ariaSelected: false });
    });
});

describe("clicks", () => {
    it("Cmd or Ctrl click adds an entry, and the focused row counts as selected before it", () => {
        const rows = listing();
        const sel = click(NoSelection, rows, 1, 3, Mod);
        expect(names(sel)).toEqual(["bravo", "delta"]);
        expect(sel.anchor).toBe("/work/demo/delta");
    });

    it("Cmd or Ctrl click on a selected entry removes it", () => {
        const rows = listing();
        let sel = click(NoSelection, rows, 0, 0, Plain);
        sel = click(sel, rows, 0, 2, Mod);
        sel = click(sel, rows, 2, 0, Mod);
        expect(names(sel)).toEqual(["charlie"]);
    });

    it("Shift click takes the range from the anchor, in both directions, and replaces the selection", () => {
        const rows = listing();
        let sel = click(NoSelection, rows, 0, 1, Plain);
        sel = click(sel, rows, 1, 3, Shift);
        expect(names(sel)).toEqual(["bravo", "charlie", "delta"]);
        sel = click(sel, rows, 3, 0, Shift);
        expect(names(sel)).toEqual(["alpha", "bravo"]);
        expect(sel.anchor).toBe("/work/demo/bravo");
    });

    it("Shift click keeps its anchor, so the range follows the last plain pick", () => {
        const rows = listing();
        let sel = click(NoSelection, rows, 0, 4, Plain);
        sel = click(sel, rows, 4, 5, Shift);
        sel = click(sel, rows, 5, 2, Shift);
        expect(names(sel)).toEqual(["charlie", "delta", "echo"]);
    });

    it("Shift click without an anchor starts from the cursor", () => {
        const rows = listing();
        expect(names(click(NoSelection, rows, 1, 3, Shift))).toEqual(["bravo", "charlie", "delta"]);
    });

    it("Cmd or Ctrl with Shift adds the range to what is selected", () => {
        const rows = listing();
        let sel = click(NoSelection, rows, 0, 0, Plain);
        sel = click(sel, rows, 0, 3, Mod);
        sel = click(sel, rows, 3, 5, ShiftMod);
        expect(names(sel)).toEqual(["alpha", "delta", "echo", "foxtrot"]);
    });

    it("a range never takes the parent entry", () => {
        const rows = listing(true);
        const sel = click(NoSelection, rows, 0, 2, Shift);
        expect(sel.paths.has("/work")).toBe(false);
        expect(names(sel)).toEqual(["alpha", "bravo"]);
    });

    it("the anchor is a path: a re-sort does not move the range", () => {
        const rows = listing();
        const sel = click(NoSelection, rows, 0, 1, Plain);
        const reversed = [...rows].reverse();
        const focusOfBravo = reversed.findIndex((row) => row.path.endsWith("/bravo"));
        const range = click(sel, reversed, focusOfBravo, reversed.length - 1, Shift);
        expect(names(range)).toEqual(["alpha", "bravo"]);
    });
});

describe("keys", () => {
    it("Shift with an arrow extends the range from the anchor and shrinks it going back", () => {
        const rows = listing();
        let sel = pick(rows, 1);
        sel = move(sel, rows, 1, 2, "extend");
        sel = move(sel, rows, 2, 3, "extend");
        expect(names(sel)).toEqual(["bravo", "charlie", "delta"]);
        sel = move(sel, rows, 3, 2, "extend");
        expect(names(sel)).toEqual(["bravo", "charlie"]);
        sel = move(sel, rows, 2, 0, "extend");
        expect(names(sel)).toEqual(["alpha", "bravo"]);
    });

    it("Shift with an arrow from an untouched panel starts at the focused row", () => {
        const rows = listing();
        expect(names(move(NoSelection, rows, 2, 3, "extend"))).toEqual(["charlie", "delta"]);
    });

    it("a plain arrow after a selection falls back to one entry", () => {
        const rows = listing();
        const sel = move(pick(rows, 0), rows, 0, 3, "extend");
        expect(selectedCount(sel)).toBe(4);
        expect(names(move(sel, rows, 3, 4, "single"))).toEqual(["echo"]);
    });

    it("the cursor keys move the cursor alone and keep the selection", () => {
        const rows = listing();
        const sel = move(pick(rows, 0), rows, 0, 2, "extend");
        const moved = move(sel, rows, 2, 5, "cursor");
        expect(names(moved)).toEqual(["alpha", "bravo", "charlie"]);
        expect(moved.moved).toBe(true);
    });

    it("the cursor keys from an untouched panel keep the focused row selected", () => {
        const rows = listing();
        const moved = move(NoSelection, rows, 1, 4, "cursor");
        expect(names(moved)).toEqual(["bravo"]);
    });

    it("the toggle key adds or removes the entry under the cursor and keeps the cursor mode", () => {
        const rows = listing();
        let sel = pick(rows, 0);
        sel = toggleCursor(sel, rows, 0);
        expect(sel.paths.size).toBe(0);
        sel = move(sel, rows, 0, 2, "cursor");
        sel = toggleCursor(sel, rows, 2);
        expect(names(sel)).toEqual(["charlie"]);
        expect(sel.moved).toBe(true);
    });

    it("the toggle key on the parent entry changes nothing", () => {
        const rows = listing(true);
        const sel = toggleCursor(pick(rows, 2), rows, 0);
        expect(names(sel)).toEqual(["bravo"]);
    });

    it("select all takes every entry shown", () => {
        const rows = listing(true);
        const sel = selectAll(NoSelection, rows);
        expect(selectedCount(sel)).toBe(Names.length);
        expect(selectedPaths(sel, rows)).toEqual(Names.map((name) => `/work/demo/${name}`));
    });

    it("Escape drops a selection of two or more to the cursor's entry, and leaves one entry to the filter", () => {
        const rows = listing();
        const sel = move(pick(rows, 0), rows, 0, 2, "extend");
        expect(names(collapse(sel, rows, 2))).toEqual(["charlie"]);
        expect(collapse(pick(rows, 2), rows, 2)).toBeNull();
        expect(collapse(NoSelection, rows, 2)).toBeNull();
    });
});

describe("what the listing shows", () => {
    it("keeps what the listing still shows, counts what left and keeps the object when nothing left", () => {
        const rows = listing();
        const sel = selectAll(NoSelection, rows);
        const kept = prune(sel, rows);
        expect(kept.selection).toBe(sel);
        expect(kept.dropped).toBe(0);
        const filtered = rows.filter((row) => /a/.test(row.path.split("/").pop()));
        const pruned = prune(sel, filtered);
        expect(names(pruned.selection)).toEqual(["alpha", "bravo", "charlie", "delta"]);
        expect(pruned.dropped).toBe(2);
    });

    it("forgets an anchor the listing no longer holds", () => {
        const rows = listing();
        const sel = click(NoSelection, rows, 0, 4, Plain);
        const pruned = prune(sel, rows.slice(0, 3));
        expect(pruned.selection.anchor).toBeNull();
        expect(pruned.dropped).toBe(1);
    });

    it("an untouched panel has nothing to prune", () => {
        const rows = listing();
        const pruned = prune(NoSelection, rows.slice(0, 1));
        expect(pruned.selection).toBe(NoSelection);
        expect(pruned.dropped).toBe(0);
    });

    it("lists the selected paths in the order of the listing, not of the picking", () => {
        const rows = listing();
        let sel = click(NoSelection, rows, 0, 4, Mod);
        sel = click(sel, rows, 4, 1, Mod);
        expect(selectedPaths(sel, rows)).toEqual(["/work/demo/alpha", "/work/demo/bravo", "/work/demo/echo"]);
    });

    it("a sort puts the same entries in another order and the selection follows the paths", () => {
        const rows = listing();
        const sel = move(pick(rows, 1), rows, 1, 3, "extend");
        const reversed = [...rows].reverse();
        expect(selectedPaths(sel, reversed)).toEqual(["/work/demo/delta", "/work/demo/charlie", "/work/demo/bravo"]);
    });
});

describe("marks (the mockup's single selection stretched)", () => {
    it("rows that follow each other form one block, rounded at its two ends only", () => {
        const rows = listing();
        const sel = move(pick(rows, 1), rows, 1, 3, "extend");
        const marks = rows.map((_, index) => rowMark(sel, rows, 3, index));
        expect(marks.map((m) => m.selected)).toEqual([false, true, true, true, false, false]);
        expect(marks.map((m) => m.joinUp)).toEqual([false, false, true, true, false, false]);
        expect(marks.map((m) => m.joinDown)).toEqual([false, true, true, false, false, false]);
    });

    it("a gap makes two blocks", () => {
        const rows = listing();
        let sel = click(NoSelection, rows, 0, 0, Plain);
        sel = click(sel, rows, 0, 1, Mod);
        sel = click(sel, rows, 1, 3, Mod);
        const marks = rows.map((_, index) => rowMark(sel, rows, 3, index));
        expect(marks.map((m) => m.joinDown)).toEqual([true, false, false, false, false, false]);
        expect(marks.map((m) => m.selected)).toEqual([true, true, false, true, false, false]);
    });

    it("the focused row's own mark is replaced by the selection's, and the cursor is drawn outside the selection only", () => {
        const rows = listing();
        const sel = move(pick(rows, 0), rows, 0, 2, "extend");
        expect(rowMark(sel, rows, 2, 2)).toMatchObject({ focused: false, selected: true, cursor: false });
        const away = move(sel, rows, 2, 5, "cursor");
        expect(rowMark(away, rows, 5, 5)).toMatchObject({ focused: false, selected: false, cursor: true });
        const over = move(away, rows, 5, 1, "cursor");
        expect(rowMark(over, rows, 1, 1)).toMatchObject({ selected: true, cursor: true });
    });

    it("a selected row over the parent entry does not join it", () => {
        const rows = listing(true);
        const sel = click(NoSelection, rows, 1, 2, Shift);
        expect(rowMark(sel, rows, 2, 0)).toMatchObject({ selected: false, joinDown: false });
        expect(rowMark(sel, rows, 2, 1)).toMatchObject({ selected: true, joinUp: false, joinDown: true });
    });

    it("tells assistive technology which rows are selected", () => {
        const rows = listing();
        const sel = move(pick(rows, 1), rows, 1, 2, "extend");
        expect(rows.map((_, index) => rowMark(sel, rows, 2, index).ariaSelected)).toEqual([
            false,
            true,
            true,
            false,
            false,
            false,
        ]);
    });

    it("one entry selected away from the cursor is marked as a selection with the cursor beside it", () => {
        const rows = listing();
        let sel = pick(rows, 0);
        sel = toggleCursor(move(sel, rows, 0, 1, "cursor"), rows, 1);
        sel = toggleCursor(sel, rows, 1);
        expect(names(sel)).toEqual(["alpha"]);
        expect(isMulti(sel, rows, 1)).toBe(true);
        expect(rowMark(sel, rows, 1, 0)).toMatchObject({ selected: true, focused: false });
        expect(rowMark(sel, rows, 1, 1)).toMatchObject({ selected: false, cursor: true });
    });
});

describe("the entries an action or a key acts on", () => {
    const rows = (): SelectionRow[] => [
        { path: "/work", up: true, name: "..", isDir: true },
        { path: "/work/demo/alpha.md", name: "alpha.md", isDir: false },
        { path: "/work/demo/bravo", name: "bravo", isDir: true },
        { path: "/work/demo/charlie.md" },
    ];

    it("names the selected entries in the order of the listing, with their kind, never the parent entry", () => {
        const sel = selectAll(NoSelection, rows());
        expect(selectedEntries(sel, rows())).toEqual([
            { path: "/work/demo/alpha.md", name: "alpha.md", isDir: false },
            { path: "/work/demo/bravo", name: "bravo", isDir: true },
            { path: "/work/demo/charlie.md", name: "charlie.md", isDir: false },
        ]);
    });

    it("acts on the marked entries when several are marked, whatever the cursor is on", () => {
        const list = rows();
        const sel = click(NoSelection, list, 1, 1, Plain);
        const two = click(sel, list, 1, 3, Shift);
        expect(isMulti(two, list, 1)).toBe(true);
        expect(actedEntries(two, list, 1).map((e) => e.name)).toEqual(["alpha.md", "bravo", "charlie.md"]);
        expect(actedEntries(two, list, 0).map((e) => e.name)).toEqual(["alpha.md", "bravo", "charlie.md"]);
    });

    it("acts on the entry under the cursor when the panel shows today's single selection", () => {
        const list = rows();
        expect(actedEntries(NoSelection, list, 2)).toEqual([{ path: "/work/demo/bravo", name: "bravo", isDir: true }]);
        expect(actedEntries(NoSelection, list, 0)).toEqual([]);
        expect(actedEntries(NoSelection, list, 9)).toEqual([]);
    });
});
