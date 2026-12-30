// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FoldLabelsMaxPx, FoldLastMaxPx, FoldNavMaxPx, FoldPairMaxPx } from "../browser/browser-row-folds";
import {
    FoldMagnifyPx,
    FoldViewButtonsPx,
    type FoldableButton,
    foldHeader,
    headerFoldLevel,
    moreMenuEntries,
} from "./header-fold";

// A narrow panel folds its header from the right, never the close button (#1439). The folds live in container queries
// (CSS cannot read a constant), so the widths the "⋯" menus test in code must equal the ones the stylesheets use.
function read(path: string): string {
    return readFileSync(new URL(path, import.meta.url), "utf8");
}

function constant(source: string, name: string): number {
    const match = source.match(new RegExp(`const ${name} = (\\d+);`));
    expect(match, `${name} is declared`).not.toBeNull();
    return Number(match[1]);
}

function maxWidths(css: string): number[] {
    return [...css.matchAll(/@container [\w-]+ \(max-width: (\d+)px\)/g)].map((m) => Number(m[1]));
}

describe("a narrow panel header folds in a stable order and keeps close", () => {
    // #2489: the row's four folds are in browser-row-folds.ts, which its "⋯" menu reads; browser-row-folds.test.ts
    // evaluates the stylesheet at widths.
    it("the browser row's folds are the widths its menu tests", () => {
        const widths = maxWidths(read("../browser/browser.css"));
        expect(widths).toEqual([FoldLabelsMaxPx, FoldPairMaxPx, FoldNavMaxPx, FoldLastMaxPx]);
        expect(widths).toEqual([...widths].sort((a, b) => b - a));
    });

    it("the panel header's title shrinks at the width its buttons fold", () => {
        const widths = maxWidths(read("./header.css"));
        expect(widths).toEqual([FoldViewButtonsPx - 1]);
    });

    // #1586: a stylesheet showed the "⋯" (and lost to Wave's header rules) while the menu was built from another
    // width; the header now takes the fold, the "⋯" and its rows from the same rule.
    it("the panel header decides its folds and its menu in one place", () => {
        const header = read("../../app/block/blockframe-header.tsx");
        expect(header).toContain("foldHeader(foldableDecls, foldLevel, canFoldMagnify)");
        expect(header).toContain("if (moreEntries.length > 0)");
        expect(header).not.toMatch(/molten-fold-/);
        expect(read("./header.css")).not.toMatch(/molten-fold-/);
    });

    it("close, the carpet button and the command panel trigger are never folded", () => {
        const css = [read("../browser/browser.css"), read("./header.css")].join("\n");
        const folded = [...css.matchAll(/\.molten-fold-[\w-]+/g)].map((m) => m[0]);
        expect(folded.length).toBeGreaterThan(0);
        const sources = [
            read("../browser/browser-nav-bar.tsx"),
            read("../browser/browser-nav-buttons.tsx"),
            read("../browser/browser-view.tsx"),
            read("../../app/block/blockframe-header.tsx"),
        ].join("\n");
        for (const line of sources.split("\n")) {
            if (/molten-fold-/.test(line)) {
                expect(line).not.toMatch(/HeaderCloseButton|CarpetHeaderButton|command-panel-trigger/);
            }
        }
    });

    // #1585: shown alone, the carpet button floated in an empty header; it fades with the other end buttons, they all
    // come back while the header is hovered, and only the "pinned" state mark stays. #2207: so does the Integration
    // panel's owners funnel while a filter is on, since a narrowed list is never an invisible state. #2489: the browser
    // panel's row is the exception, it keeps its tools shown and fades only what it marks mt-focus-only. #3159: the
    // Terminal / Conversation switch fades with its frame, which its segments alone left empty in the bar.
    it("the carpet button fades with the other end buttons in a panel that is not focused", () => {
        const css = read("../moltenterm-shell.css");
        const fade = css.slice(0, css.indexOf("opacity: 0;", css.indexOf('Store on the carpet" with them')));
        const rule = fade.slice(fade.lastIndexOf("*/") + 2);
        expect(rule).toMatch(
            /\.block-frame-default-header:not\(:hover\)\s+\.block-frame-end-icons\s+:is\(button, \.wave-iconbutton, \.iconbutton, \.mt-look-switch\):not\(\s*\.block-frame-default-close,\s*\.mt-carpet-button\.is-open,\s*\.mt-owners-filter\.is-on\s*\)/
        );
        expect(rule).toMatch(/\.mt-focus-only:not\(\.molten-browser-row:is\(:hover, :focus-within\) \.mt-focus-only\)/);
        expect(rule).not.toMatch(/molten-browser-panel-buttons/);
        expect(rule).not.toMatch(/mt-pinned-badge/);
        expect(css).not.toMatch(/:not\([^)]*\.mt-carpet-button(?!\.is-open)/);
        const browserCss = read("../browser/browser.css");
        expect(browserCss).not.toMatch(/:not\(\.block-focused\)[^{]*\.mt-carpet-button[^{]*\{\s*order/);
    });
});

describe('the header\'s fold rule decides the folds, the "⋯" and its menu (#1586)', () => {
    const view: FoldableButton = { icon: "eye", title: "Show hidden", click: () => {} };
    const drawn: FoldableButton = { icon: { drawn: true }, title: "Shell ready", noAction: true };
    const untitled: FoldableButton = { icon: "bug", click: () => {} };

    function menu(width: number, buttons: FoldableButton[], canFoldMagnify = true) {
        return moreMenuEntries(foldHeader(buttons, headerFoldLevel(width), canFoldMagnify));
    }

    it('folds nothing at a medium or wide width, nor before the header is measured: no "⋯"', () => {
        for (const width of [0, FoldViewButtonsPx, 670]) {
            const fold = foldHeader([view, drawn], headerFoldLevel(width), true);
            expect(fold.shown).toEqual([view, drawn]);
            expect(moreMenuEntries(fold)).toEqual([]);
        }
    });

    it("lists every folded button once the header is narrow, a drawn icon included without its icon", () => {
        const entries = menu(FoldViewButtonsPx - 1, [view, drawn]);
        expect(entries).toEqual([
            { kind: "button", button: view, label: "Show hidden", icon: "eye", enabled: true },
            { kind: "button", button: drawn, label: "Shell ready", icon: undefined, enabled: false },
        ]);
    });

    it("adds Magnify under its own width, only when the panel can magnify", () => {
        expect(menu(FoldMagnifyPx, [])).toEqual([]);
        expect(menu(FoldMagnifyPx - 1, [])).toEqual([{ kind: "magnify" }]);
        expect(menu(FoldMagnifyPx - 1, [], false)).toEqual([]);
        expect(foldHeader([], headerFoldLevel(FoldMagnifyPx - 1), true).foldMagnify).toBe(true);
    });

    it("keeps a button its menu row could not name in the header", () => {
        const fold = foldHeader([view, untitled], headerFoldLevel(200), false);
        expect(fold.shown).toEqual([untitled]);
        expect(moreMenuEntries(fold).map((e) => (e.kind === "button" ? e.label : e.kind))).toEqual(["Show hidden"]);
    });

    it('never shows a "⋯" whose menu is empty, at any width', () => {
        for (let width = 0; width <= 800; width += 5) {
            for (const buttons of [[], [view], [drawn], [untitled], [view, drawn, untitled]]) {
                for (const canFoldMagnify of [true, false]) {
                    const fold = foldHeader(buttons, headerFoldLevel(width), canFoldMagnify);
                    const folds = fold.folded.length > 0 || fold.foldMagnify;
                    expect(moreMenuEntries(fold).length > 0).toBe(folds);
                    expect(fold.shown.length + fold.folded.length).toBe(buttons.length);
                }
            }
        }
    });
});
