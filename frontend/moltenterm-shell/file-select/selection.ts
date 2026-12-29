// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The file panel's selection (FR-FILE-006, DS-FILE-012): the entries picked in a listing, keyed by their path, never by
// their place in it, so a sort, a filter or a refresh cannot move a selection onto another file. Everything here is
// pure: the listing is passed as its rows in the order shown, the cursor (the focused row, which the panel keeps as an
// index) as an index, and each function answers the selection that follows.
//
// One entry selected is today's panel: the focused row, with no bar. The explicit selection starts when the developer
// picks more than one, and the parent entry ("..") is never in it, whatever picked it.

export type SelectionRow = {
    path: string;
    // The ".." entry: it can be focused and opened, never selected.
    up?: boolean;
    // What the listing shows of the entry, for the actions that name it (the name column, and whether it is a folder).
    name?: string;
    isDir?: boolean;
};

// A selected entry as an action receives it: its path, the name the listing shows (the relative path in a flat list)
// and whether it is a folder.
export type SelectionEntry = {
    path: string;
    name: string;
    isDir: boolean;
};

export type Selection = {
    paths: ReadonlySet<string>;
    // The row a range starts from: the last one picked without Shift. A path, so it survives a re-sort.
    anchor: string;
    // The cursor was moved alone (Option or Ctrl with an arrow): it shows as an outline even over a selected row.
    moved: boolean;
    // False until the developer acts: the focused row is then the one selected entry, as today, without being in paths.
    touched: boolean;
};

export const NoSelection: Selection = { paths: new Set<string>(), anchor: null, moved: false, touched: false };

// How a key moves the cursor: to one entry, extending the range from the anchor, or alone (the selection stays).
export type MoveHow = "single" | "extend" | "cursor";

export type ClickModifiers = {
    // Shift: a range from the anchor.
    shift: boolean;
    // The platform's modifier (Command on macOS, Ctrl elsewhere): add or remove, or with Shift add the range.
    mod: boolean;
};

function selectable(row: SelectionRow): boolean {
    return row != null && !row.up;
}

function indexOfPath(rows: SelectionRow[], path: string): number {
    if (path == null) {
        return -1;
    }
    return rows.findIndex((row) => row.path === path);
}

// What is selected right now, in paths: the explicit selection, or, before the developer acted, the focused row.
function currentPaths(sel: Selection, rows: SelectionRow[], focus: number): Set<string> {
    if (sel.touched) {
        return new Set(sel.paths);
    }
    const row = rows[focus];
    return selectable(row) ? new Set([row.path]) : new Set<string>();
}

// The index a range starts from: the anchor when the listing still shows it, else the cursor.
function anchorIndex(sel: Selection, rows: SelectionRow[], focus: number): number {
    const at = indexOfPath(rows, sel.anchor);
    return at >= 0 ? at : focus;
}

function rangePaths(rows: SelectionRow[], from: number, to: number): string[] {
    const lo = Math.max(0, Math.min(from, to));
    const hi = Math.min(rows.length - 1, Math.max(from, to));
    return rows
        .slice(lo, hi + 1)
        .filter(selectable)
        .map((row) => row.path);
}

// One entry and nothing else: a plain click, a plain arrow.
export function pick(rows: SelectionRow[], index: number): Selection {
    const row = rows[index];
    return {
        paths: selectable(row) ? new Set([row.path]) : new Set<string>(),
        anchor: row?.path ?? null,
        moved: false,
        touched: true,
    };
}

// Adds the entry or removes it (Cmd/Ctrl-click, the toggle key). The parent entry is not toggled.
export function toggle(sel: Selection, rows: SelectionRow[], focus: number, index: number): Selection {
    const paths = currentPaths(sel, rows, focus);
    const row = rows[index];
    if (!selectable(row)) {
        return { paths, anchor: sel.anchor, moved: false, touched: true };
    }
    if (paths.has(row.path)) {
        paths.delete(row.path);
    } else {
        paths.add(row.path);
    }
    return { paths, anchor: row.path, moved: false, touched: true };
}

// A click: Shift takes the range from the anchor (replacing the selection, or added to it with the modifier), the
// modifier toggles one entry, a plain click takes that entry alone, as today.
export function click(
    sel: Selection,
    rows: SelectionRow[],
    focus: number,
    index: number,
    mods: ClickModifiers
): Selection {
    if (mods.shift) {
        const from = anchorIndex(sel, rows, focus);
        const range = rangePaths(rows, from, index);
        const paths = mods.mod ? currentPaths(sel, rows, focus) : new Set<string>();
        for (const path of range) {
            paths.add(path);
        }
        return { paths, anchor: rows[from]?.path ?? null, moved: false, touched: true };
    }
    if (mods.mod) {
        return toggle(sel, rows, focus, index);
    }
    return pick(rows, index);
}

// A key moved the cursor from `focus` to `target`.
export function move(sel: Selection, rows: SelectionRow[], focus: number, target: number, how: MoveHow): Selection {
    if (how === "single") {
        return pick(rows, target);
    }
    if (how === "extend") {
        const from = anchorIndex(sel, rows, focus);
        return {
            paths: new Set(rangePaths(rows, from, target)),
            anchor: rows[from]?.path ?? null,
            moved: false,
            touched: true,
        };
    }
    return {
        paths: currentPaths(sel, rows, focus),
        anchor: sel.anchor ?? rows[focus]?.path ?? null,
        moved: true,
        touched: true,
    };
}

// The toggle key adds or removes the entry under the cursor.
export function toggleCursor(sel: Selection, rows: SelectionRow[], focus: number): Selection {
    return { ...toggle(sel, rows, focus, focus), moved: sel.moved };
}

// Select all: every entry the listing shows, never "..".
export function selectAll(sel: Selection, rows: SelectionRow[]): Selection {
    return {
        paths: new Set(rows.filter(selectable).map((row) => row.path)),
        anchor: sel.anchor,
        moved: sel.moved,
        touched: true,
    };
}

export function selectedCount(sel: Selection): number {
    return sel.paths.size;
}

// Escape: a selection of two or more falls back to the cursor's entry alone. Null when there is nothing to clear, so
// the key keeps its other meaning (clearing the filter).
export function collapse(sel: Selection, rows: SelectionRow[], focus: number): Selection {
    if (selectedCount(sel) < 2) {
        return null;
    }
    return pick(rows, focus);
}

// The listing changed (a filter, a refresh, a re-sort): the selection keeps what the listing still shows. Same object
// when nothing was lost, so a render has nothing to redo; `dropped` counts the entries that left.
export function prune(sel: Selection, rows: SelectionRow[]): { selection: Selection; dropped: number } {
    if (!sel.touched) {
        return { selection: sel, dropped: 0 };
    }
    const shown = new Set(rows.filter(selectable).map((row) => row.path));
    const kept = [...sel.paths].filter((path) => shown.has(path));
    const dropped = sel.paths.size - kept.length;
    const anchor = sel.anchor != null && rows.some((row) => row.path === sel.anchor) ? sel.anchor : null;
    if (dropped === 0 && anchor === sel.anchor) {
        return { selection: sel, dropped: 0 };
    }
    return { selection: { ...sel, paths: new Set(kept), anchor }, dropped };
}

// The selected entries in the order of the listing.
export function selectedPaths(sel: Selection, rows: SelectionRow[]): string[] {
    return rows.filter((row) => selectable(row) && sel.paths.has(row.path)).map((row) => row.path);
}

function entryOf(row: SelectionRow): SelectionEntry {
    return { path: row.path, name: row.name ?? row.path.replace(/\/+$/, "").split("/").pop(), isDir: row.isDir === true };
}

// The selected entries in the order of the listing, with what an action needs to name them.
export function selectedEntries(sel: Selection, rows: SelectionRow[]): SelectionEntry[] {
    return rows.filter((row) => selectable(row) && sel.paths.has(row.path)).map(entryOf);
}

export type RowMark = {
    // Today's single selection: the raised row with the neutral bar.
    focused: boolean;
    selected: boolean;
    // The row above (below) is selected too: they are one block, with one bar, rounded at its two ends only.
    joinUp: boolean;
    joinDown: boolean;
    // The fine outline: the cursor, outside the selection or once moved alone.
    cursor: boolean;
    ariaSelected: boolean;
};

// Several entries are marked as a selection, or one that is not under the cursor. Anything else is today's single
// selection: the focused row.
export function isMulti(sel: Selection, rows: SelectionRow[], focus: number): boolean {
    const focusRow = rows[focus];
    return sel.paths.size >= 2 || (sel.paths.size === 1 && !(focusRow != null && sel.paths.has(focusRow.path)));
}

export function rowMark(sel: Selection, rows: SelectionRow[], focus: number, index: number): RowMark {
    const row = rows[index];
    const isFocus = index === focus;
    if (!isMulti(sel, rows, focus)) {
        return {
            focused: isFocus,
            selected: false,
            joinUp: false,
            joinDown: false,
            cursor: false,
            ariaSelected: isFocus && selectable(row),
        };
    }
    const isSelected = (at: number) => selectable(rows[at]) && sel.paths.has(rows[at].path);
    const selected = isSelected(index);
    return {
        focused: false,
        selected,
        joinUp: selected && index > 0 && isSelected(index - 1),
        joinDown: selected && index < rows.length - 1 && isSelected(index + 1),
        cursor: isFocus && (sel.moved || !selected),
        ariaSelected: selected,
    };
}

// What a key or a menu line acts on: the entries the marks show as selected, or, when the panel shows today's single
// selection, the focused entry. Never the parent entry.
export function actedEntries(sel: Selection, rows: SelectionRow[], focus: number): SelectionEntry[] {
    if (isMulti(sel, rows, focus)) {
        return selectedEntries(sel, rows);
    }
    const row = rows[focus];
    return selectable(row) ? [entryOf(row)] : [];
}
