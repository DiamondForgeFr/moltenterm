// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's panel toolbar, group header and option tile (#2656, epic #2638): the bar under a panel's header, the head of
// a group of rows and one tile of an exclusive set live in suite/, and every surface of the app goes through them, so a
// change to one changes them all the same way. The guard reads the sources: a surface that draws a toolbar by hand, writes
// a group head's recipe again, or gives a selected tile an edge in the accent instead of the liseré fails. An exception goes
// in the allow-lists below with its reason, and a second check fails when an exception is stale. The scans run while the
// file is collected (AGENTS.md "Whole-tree scans in vitest", #2274).

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";

type Source = { path: string; text: string };

function sources(pattern: RegExp): Source[] {
    const found: Source[] = [];
    for (const rel of readdirSync(join(Root, Shell), { recursive: true }) as string[]) {
        const path = `${Shell}/${rel.split("\\").join("/")}`;
        if (!pattern.test(path) || /\.test\.tsx?$/.test(path) || path.includes("node_modules")) {
            continue;
        }
        found.push({ path, text: readFileSync(join(Root, path), "utf8") });
    }
    return found;
}

const Kit = `${Shell}/suite/`;
const Components = sources(/\.tsx$/).filter((s) => !s.path.startsWith(Kit));
const Stylesheets = sources(/\.css$/).filter((s) => !s.path.startsWith(Kit));

// Every double-quoted string of a source that holds several class names: a class attribute, a constant, a cn() argument.
function classStrings(text: string): string[] {
    return [...text.matchAll(/"([^"\n]*)"/g)].map((m) => m[1]).filter((s) => /\S\s+\S/.test(s));
}

function tokens(classes: string): Set<string> {
    return new Set(classes.split(/\s+/).filter(Boolean));
}

const has = (classes: Set<string>, pattern: RegExp) => [...classes].some((c) => pattern.test(c));

// A bar on its own line under a panel's header: a flex line that keeps its items on one line or wraps them, with a line
// under it and a room of its own at the sides. A row of a list (last:border-b-0), a column, a grid and a sticky head are
// not a bar.
function drawsToolbar(classes: string): boolean {
    const c = tokens(classes);
    return (
        c.has("flex") &&
        c.has("border-b") &&
        (c.has("items-center") || c.has("flex-wrap")) &&
        has(c, /^px-/) &&
        !c.has("flex-col") &&
        !has(c, /^last:/) &&
        !has(c, /^(?:grid|sticky|cursor-pointer)$/)
    );
}

// A tile that says it is chosen with an edge in the accent and a wash or a neutral fill: the ring the liseré replaced
// (DS-SHELL-156). An edge at part of the accent (border-accent/60) belongs to a chip or a card, not to a tile.
function drawsTileRing(classes: string): boolean {
    const c = tokens(classes);
    return c.has("border-accent") && (has(c, /^bg-accent\/\d+$/) || c.has("bg-hover"));
}

// What may draw a bar of its own, with why. Each is a surface that is not a panel's sub-header: a header row of its own, a
// banner, or a bar another ticket moves.
export const OtherBars: Record<string, string> = {
    [`${Shell}/command-panel/command-panel.tsx`]:
        "a command surface: the palette's own header row and its chips, with the command surface's fainter line",
    [`${Shell}/settings/settings-view.tsx`]: "the settings header row: a fixed row height and the surface's fainter line",
    [`${Shell}/palette/command-palette.tsx`]: "a command surface: the palette's input row",
    [`${Shell}/mission/cicd-panels.tsx`]: "a group head of the CI/CD list, which #2641 moves onto the suite's blocks",
    [`${Shell}/browser/browser-nav-bar.tsx`]: "the browser's own toolbar (browser-view.tsx before #2648 split it)",
    [`${Shell}/browser/browser-info-bars.tsx`]:
        "the browser's two notice bars (browser-view.tsx before #2648 split it), which are the InfoBar's",
    [`${Shell}/browser/annotate-review.tsx`]: "the annotation panel's own <header>, not a bar under one",
    [`${Shell}/reviews/merged-history-window.tsx`]: "the history window's filter bar: 16 px of room and a gap of 8 px",
    [`${Shell}/review/review-done-view.tsx`]: "a banner tinted by its state with its own action: a callout's family (#2645)",
};

// What may give a chosen tile an edge in the accent: a row to pick one of a few certificates, which is not a tile.
export const OtherTileRings: Record<string, string> = {
    [`${Shell}/browser/client-certificate-bar.tsx`]: "a certificate to pick in an info bar, one row each, not a tile",
};

// The surfaces that moved onto the kit's tile, each with a trace that it did, and the tiles it draws are the kit's.
export const TileSurfaces: Record<string, string> = {
    [`${Shell}/contexts/shape-picker.tsx`]: "the ribbon's shapes",
    [`${Shell}/contexts/emblem-picker.tsx`]: "the emblems",
    [`${Shell}/workspace-edit-sheet.tsx`]: "the workspace's symbols and the project's images",
    [`${Shell}/newview/favorites-row.tsx`]: "the new view chooser's favourites",
    [`${Shell}/sidebar/view-popover.tsx`]: "the view's icon choices",
};

// The two places that draw the head of a group of rows.
export const GroupSurfaces: Record<string, string> = {
    [`${Shell}/sessions/sessions-view.tsx`]: "the Sessions table",
    [`${Shell}/boss/brokk-rows-panels.tsx`]: "Brokk's Agents and Sessions panels",
};

type Rule = { what: string; writes: (classes: string) => boolean; allowed: Record<string, string> };

const Rules: Rule[] = [
    {
        what: "draws a bar under a panel's header by hand: a flex line with a line under it and room at the sides (PanelToolbar does)",
        writes: drawsToolbar,
        allowed: OtherBars,
    },
    {
        what: "gives a chosen tile an edge in the accent over a wash (OptionTile carries the selected liseré)",
        writes: drawsTileRing,
        allowed: OtherTileRings,
    },
];

const Writers = Rules.map((rule) => ({
    rule,
    writers: [
        ...new Set(Components.filter((f) => classStrings(f.text).some(rule.writes)).map((f) => f.path)),
    ],
}));

describe("the suite's panel toolbar and option tile are the only ones (#2656)", () => {
    for (const { rule, writers } of Writers) {
        it(`no surface ${rule.what}, but those the rule lists`, () => {
            expect(writers.filter((path) => !(path in rule.allowed))).toEqual([]);
        });

        it(`lists, for the rule that finds no surface ${rule.what.split(" (")[0]}, only files that still need it`, () => {
            expect(Object.keys(rule.allowed).filter((path) => !writers.includes(path))).toEqual([]);
        });
    }

    it.each(Object.keys(TileSurfaces))("%s draws its tiles with OptionTile", (path) => {
        const text = readFileSync(join(Root, path), "utf8");
        expect(text).toMatch(/import \{ OptionTile \} from "\.{1,2}\/(?:suite\/)?option-tile";/);
        expect(text).toContain("<OptionTile");
    });
});

describe("the suite's group header is the head of every group of rows (#2656)", () => {
    it.each(Object.keys(GroupSurfaces))("%s draws its group heads with GroupHeader", (path) => {
        const text = readFileSync(join(Root, path), "utf8");
        expect(text).toMatch(/import \{ GroupHeader[^}]*\} from "\.\.\/suite\/group-header";/);
        expect(text).toContain("<GroupHeader");
    });

    it("leaves no stylesheet with the small-caps head of a group: a flex line in capitals with the head's tracking", () => {
        const writers = Stylesheets.filter((f) =>
            [...f.text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\{([^{}]*)\}/g)].some(
                (m) =>
                    /display:\s*flex/.test(m[1]) &&
                    /text-transform:\s*uppercase/.test(m[1]) &&
                    /letter-spacing:\s*0\.06em/.test(m[1])
            )
        ).map((f) => f.path);
        expect(writers).toEqual([]);
    });

    it("keeps the count of a panel's own header apart: it is not a group's count", () => {
        const frame = readFileSync(join(Root, `${Shell}/boss/brokk-panel-frame.tsx`), "utf8");
        expect(frame).toContain("mt-brokk-gp-count");
        const css = readFileSync(join(Root, `${Shell}/boss/brokk-group.css`), "utf8");
        expect(css).not.toContain(".mt-brokk-gh");
    });
});

// The pieces the CI/CD redesign added to the kit (#2694, epic #2638): the step bar and timeline, the bar's tools, the band
// head of a group, the compact segmented control and the fact row. Each is drawn once, in suite/, and a surface that writes
// its recipe again, or its classes, fails here. An exception goes in the allow-list with its reason, and a second check
// fails when it is stale.
describe("the CI/CD kit pieces are written once (#2694)", () => {
    // The classes and data attributes only the kit may name, each with the piece that draws it.
    const KitMarkup: Record<string, string> = {
        "df-steps": "the step timeline",
        "df-step-bar": "the step bar",
        "df-step-seg": "the step bar's segment",
        "df-step-pick": "a pickable segment of the step bar",
        "df-step-item": "a named segment of the step bar",
        "df-step-check": "the timeline's done mark",
        "df-fact-row": "the fact row",
        "df-fact-title": "the fact row",
        "df-seg-label": "the compact segmented control's words",
        "df-group-actions": "the band's action",
        "df-bar-place": "a bar's place mark",
        "df-bar-mark": "a bar tool's state mark",
        "df-bar-icon": "a bar tool's icon",
        "data-bar-label": "the label a bar gives up",
        "data-bar-place": "the place mark a bar gives up",
        "data-fit-hidden": "what a bar gave up",
    };
    // A file outside the kit that may name one, with why.
    const KitNamedOutside: Record<string, string> = {
        [`${Shell}/moltenterm-shell.css`]: "stills the kit's step pulse under MoltenTerm's own reduced-motion setting",
    };
    const named = (text: string, name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text);
    const namers = [...Components, ...Stylesheets]
        .filter((f) =>
            Object.keys(KitMarkup).some((name) => named(f.text.replace(/\/\*[\s\S]*?\*\//g, ""), name))
        )
        .map((f) => f.path);

    it("keeps the step bar, the timeline, the fact row and the bar's marks in the kit: no surface names their classes", () => {
        expect(namers.filter((path) => !(path in KitNamedOutside))).toEqual([]);
    });

    it("lists, for the kit's own markup named outside it, only files that still need it", () => {
        expect(Object.keys(KitNamedOutside).filter((path) => !namers.includes(path))).toEqual([]);
    });

    it("draws no bar of steps by the heat scale's fills, and keeps no copy of the companion plan's classes", () => {
        // A mark or a dot takes one state's fill; a bar of steps is a file that fills by three or more of them.
        const states = (text: string) =>
            new Set(
                [...text.matchAll(/bg-\[var\(--(?:mt|df)-state-(ready|running|waiting|blocked)\)\]/g)].map((m) => m[1])
            );
        const writers = Components.filter((f) => states(f.text).size >= 3);
        expect(writers.map((f) => f.path)).toEqual([]);
        const old = [...Components, ...Stylesheets].filter((f) => /(?<![\w-])mt-plan(?:-[\w]+)?(?![\w-])/.test(f.text));
        expect(old.map((f) => f.path)).toEqual([]);
    });

    it("draws no head of a group of rows on a raised band by hand: capitals, the hover fill and room beyond the block's edges", () => {
        const band = (classes: string) => {
            const c = tokens(classes);
            return (
                c.has("uppercase") &&
                (c.has("bg-hover") || has(c, /^bg-veil\/\d+$/)) &&
                has(c, /^tracking-/) &&
                has(c, /^-?mx-/)
            );
        };
        const writers = Components.filter((f) => classStrings(f.text).some(band)).map((f) => f.path);
        expect(writers).toEqual([]);
    });

    it("leaves the band's own recipe to GroupHeader: no other stylesheet is a band across a block", () => {
        const writers = Stylesheets.filter((f) => /\[data-form=["']band["']\]/.test(f.text)).map((f) => f.path);
        expect(writers).toEqual([]);
    });

    it("turns the tabs of a panel's header into icons with SegmentedControl compact, never with words hidden by hand", () => {
        const writers = Components.filter((f) =>
            classStrings(f.text).some((s) => /\bsr-only\b/.test(s) && /@min-\[\d+rem\]:hidden/.test(s))
        );
        expect(writers.map((f) => f.path)).toEqual([]);
    });

    it("draws the companion's tools through BarTool, which holds the bar button's names, tips and states", () => {
        const companion = readFileSync(join(Root, `${Shell}/companion/companion-block.tsx`), "utf8");
        expect(companion).toContain('import { BarTool, type BarToolProps } from "../suite/bar-tool";');
        expect(companion).not.toMatch(/aria-haspopup=\{opens/);
    });

    it("fits a bar to its line in BlockBar itself, so every bar of BarTools fits and no surface measures it", () => {
        const suite = readFileSync(join(Root, `${Shell}/suite/suite.tsx`), "utf8");
        expect(suite).toContain("watchFitBar(");
        const writers = Components.filter((f) => /\bwatchFitBar\b|\bfitBar\b/.test(f.text)).map((f) => f.path);
        expect(writers).toEqual([]);
    });
});
