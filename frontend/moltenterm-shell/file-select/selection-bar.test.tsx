// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The selection bar of the file panel (FR-FILE-006 AC-5, TC-FILE-006): what it draws, the names it gives assistive
// technology, how it folds, and that adding an action is a declaration. Rendered to markup, no clock.

import { Trash2 } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SelectionActions, type SelectionActionDecl } from "./selection-actions";
import { keepButtonKeys, SelectionBar, selectionBarCompact } from "./selection-bar";

const context = () => ({
    paths: ["/work/demo/a", "/work/demo/b"],
    entries: [
        { path: "/work/demo/a", name: "a", isDir: false },
        { path: "/work/demo/b", name: "b", isDir: false },
    ],
    conn: "",
    remove: () => {},
});
const noop = () => {};

const ExtraAction: SelectionActionDecl = {
    id: "extra",
    labelKey: "wave.files.delete",
    icon: Trash2,
    run: () => true,
};

function bar(props: Partial<React.ComponentProps<typeof SelectionBar>> = {}): string {
    return renderToStaticMarkup(
        <SelectionBar count={3} actions={SelectionActions} context={context} onClear={noop} {...props} />
    );
}

describe("the bar", () => {
    it("is a toolbar named Selection, with the count, Move to trash, Copy paths and Clear, and nothing else", () => {
        const html = bar();
        expect(html).toContain('role="toolbar"');
        expect(html).toContain('aria-label="Selection"');
        expect(html).toMatch(/data-testid="file-select-count"[^>]*>.*>3<.*selected/);
        expect(html.match(/<button/g)).toHaveLength(3);
        expect(html).toContain('data-testid="file-select-action-trash"');
        expect(html).toContain("Move to trash");
        expect(html).toContain('data-testid="file-select-action-copy-paths"');
        expect(html).toContain("Copy paths");
        expect(html).toContain('data-testid="file-select-clear"');
    });

    // #2899 round 2 (item 1): a question or a report of the panel stands over the bar, which is out of reach until it is gone.
    it("is held out of reach while a question or a report stands over it, and only then", () => {
        expect(bar({ inert: true })).toMatch(/<div[^>]*role="toolbar"[^>]*\binert=""/);
        expect(bar()).not.toContain("inert");
        expect(bar({ inert: false })).not.toContain("inert");
    });

    it("gives every button an accessible name and a tip, and the tips are data-tip, never title", () => {
        const html = bar();
        expect(html).toContain('aria-label="Copy paths"');
        expect(html).toContain('data-tip="One full path per line"');
        expect(html).toContain('aria-label="Clear the selection"');
        expect(html).toContain('data-tip="Clear the selection (Esc)"');
        expect(html).not.toContain("title=");
    });

    it("draws the count as the suite's badge and the buttons as the suite's buttons", () => {
        const html = bar();
        expect(html).toContain("molten-btn-ghost");
        expect(html).toContain("molten-btn-icon");
        expect(html).not.toContain("molten-btn-wave");
    });

    it("floats over the listing, so no row moves when it appears", () => {
        const html = bar();
        expect(html).toMatch(/class="[^"]*\babsolute\b[^"]*\bbottom-1\.5\b/);
        expect(html).toContain("shadow-e2");
    });

    it("says what the filter took out of the selection, beside the count", () => {
        const html = bar({ note: "2 hidden by the filter left the selection" });
        expect(html).toContain('data-testid="file-select-note"');
        expect(html).toContain("2 hidden by the filter left the selection");
        expect(bar()).not.toContain("file-select-note");
    });

    it("draws one button per declared action, in the list's order, before Clear", () => {
        const html = bar({ actions: [...SelectionActions, ExtraAction] });
        expect(html.match(/<button/g)).toHaveLength(4);
        expect(html.indexOf("file-select-action-trash")).toBeLessThan(html.indexOf("file-select-action-copy-paths"));
        expect(html.indexOf("file-select-action-copy-paths")).toBeLessThan(html.indexOf("file-select-action-extra"));
        expect(html.indexOf("file-select-action-extra")).toBeLessThan(html.indexOf("file-select-clear"));
    });

    it("with no action, still has Clear: never an inert button", () => {
        const html = bar({ actions: [] });
        expect(html.match(/<button/g)).toHaveLength(1);
        expect(html).toContain("file-select-clear");
    });
});

describe("folded", () => {
    it("keeps each button's name and puts the label in the tip, with no word beside the icon", () => {
        const html = bar({ compact: true });
        expect(html).toContain("data-compact");
        expect(html).toContain('aria-label="Copy paths"');
        expect(html).toContain('data-tip="Copy paths"');
        expect(html).not.toContain(">Copy paths<");
        expect(html).toContain("molten-btn-icon");
        expect(html).not.toContain("molten-btn-ghost");
    });

    it("is full when asked to be, whatever the width", () => {
        const html = bar({ compact: false });
        expect(html).not.toContain("data-compact");
        expect(html).toContain(">Copy paths<");
    });

    it("folds below the width the labels need, and sooner with more actions or a note", () => {
        expect(selectionBarCompact(0, 1, false)).toBe(false);
        expect(selectionBarCompact(600, 1, false)).toBe(false);
        expect(selectionBarCompact(200, 1, false)).toBe(true);
        const threshold = [...Array(2000).keys()].find((w) => w > 0 && !selectionBarCompact(w, 1, false));
        expect(selectionBarCompact(threshold - 1, 1, false)).toBe(true);
        expect(selectionBarCompact(threshold, 1, false)).toBe(false);
        expect(selectionBarCompact(threshold, 3, false)).toBe(true);
        expect(selectionBarCompact(threshold, 1, true)).toBe(true);
    });
});

describe("the keys of a focused button", () => {
    it("keeps Enter and Space from reaching the listing, which would open the entry or preview it", () => {
        for (const key of ["Enter", " "]) {
            const stop = vi.fn();
            keepButtonKeys({ key, stopPropagation: stop });
            expect(stop).toHaveBeenCalledTimes(1);
        }
    });

    it("lets every other key through, the arrows and Escape included", () => {
        for (const key of ["ArrowDown", "Escape", "Tab", "a"]) {
            const stop = vi.fn();
            keepButtonKeys({ key, stopPropagation: stop });
            expect(stop).not.toHaveBeenCalled();
        }
    });
});
