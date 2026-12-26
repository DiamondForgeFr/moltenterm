// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's shared surfaces (#2646, epic #2638): the popover card, the inline confirm and the pane overlay live in
// suite/ and every surface of the app goes through them, so a change to one changes them all the same way. The guard
// reads the sources: a surface that places a floating card on its own, draws the card's recipe again, writes a hand-made
// alert dialog or covers a pane with a ground of its own fails. An exception goes in the allow-lists below with its
// reason. The scans run while the file is collected (AGENTS.md "Whole-tree scans in vitest", #2274).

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
const Components = sources(/\.tsx?$/).filter((s) => !s.path.startsWith(Kit));
const Stylesheets = sources(/\.css$/).filter((s) => !s.path.startsWith(Kit));

// What may name a floating-ui hook or portal itself: the context menu's own tree and the command surface (its look is
// the palette's, DS-SHELL-096). The tooltips are the suite's (suite/tips.tsx, #2642).
export const PlacesItself: Record<string, string> = {
    [`${Shell}/menu/menu-surface.tsx`]: "the context menu's own tree of submenus",
    [`${Shell}/command-panel/command-panel.tsx`]: "a command surface: the palette's look, not a card",
};

// What may portal a card itself: the same, minus the command surface, which is not portalled.
export const PortalsItself: Record<string, string> = Object.fromEntries(
    Object.entries(PlacesItself).filter(([path]) => !path.endsWith("command-panel.tsx"))
);

// Surfaces that draw the card's recipe (a border, the surface-3 fill and a floating elevation) and are not a popover.
export const OtherSurfaces: Record<string, string> = {
    [`${Shell}/toast-stack.tsx`]: "a toast",
    [`${Shell}/rail-connect-ui.tsx`]: "a banner",
    [`${Shell}/palette/command-palette.tsx`]: "a command surface",
    [`${Shell}/hold-to-confirm.tsx`]: "a hint that follows a held key",
    [`${Shell}/term-copy/selection-toolbar.tsx`]: "the terminal's selection toolbar",
    [`${Shell}/file-select/selection-bar.tsx`]:
        "the file panel's selection bar (FR-FILE-006): a bar that floats over the listing's last rows, not a popover",
    [`${Shell}/file-select/file-remove-views.tsx`]:
        "the file panel's run line (FR-FILE-006): it takes the selection bar's place while a long run goes on, with the bar's own surface",
    [`${Shell}/file-select/file-transfer-views.tsx`]:
        "the file panel's run line and drag hint (FR-FILE-006): they take the selection bar's place with the bar's own surface",
    [`${Shell}/browser/annotate-layer.tsx`]: "the annotation layer's comment card, laid on the page",
    [`${Shell}/browser/annotate-review.tsx`]: "the annotation review panel, a side panel of the page",
    [`${Shell}/browser/annotate-toolbar.tsx`]: "the annotation toolbars, laid on the page",
};

// Stylesheets whose rules draw a floating card of their own, each with what it is.
export const OtherSurfaceRules: Record<string, string> = {
    [`${Shell}/moltenterm-shell.css`]: "the rail's tray, anchored by CSS (rail-tray.test.tsx pins its recipe)",
    [`${Shell}/menu/menu.css`]: "the context menu itself",
    [`${Shell}/sidebar/sidebar.css`]: "the top field's results, which carry their own shadow and entrance (#1187)",
    [`${Shell}/split/drop-zones.css`]: "the drop zones of a split",
    [`${Shell}/sidebar/view-list-drag.css`]: "the view being dragged",
    [`${Shell}/sidebar/view-folders.css`]: "the view being dragged",
    [`${Shell}/brainstorm/brainstorm-project.css`]: "a plate of the brainstorm board",
    [`${Shell}/boss/brokk-hello-bubble.css`]: "Brokk's speech bubble",
    [`${Shell}/boss/brokk-group.css`]: "Brokk's group: its squares and its own cards",
    [`${Shell}/library/library.css`]: "the library's own panels and its drawer",
    [`${Shell}/library/materials-viewer.css`]:
        "the quick look of a material (#3004): a card over the section with its own scrim, that holds a file's stage and the section's keys, not a popover or a dialog of buttons",
    [`${Shell}/companion/companion-dashboard.css`]: "the companion's own cards",
    [`${Shell}/boss/brokk-queue.css`]:
        "the Queue view (FR-MC-055, #2986): the row being dragged, lifted over the others, and the add field's results, laid under their field like the top field's",
};

// What each surface that moved onto the kit passes as its layer, so its stacking is what it was: the popover layer is
// the kit's default (z 9500), hint is 1000 and flyout is 50.
export const Layers: Record<string, string> = {
    [`${Shell}/menu/menu-popover.tsx`]: "popover",
    [`${Shell}/rail-tools.tsx`]: 'layer="flyout"',
    [`${Shell}/sidebar/workspace-dot-popover.tsx`]: 'layer="hint"',
    [`${Shell}/activity/activity-icon.tsx`]: 'layer="hint"',
    [`${Shell}/contexts/ribbon-menu.tsx`]: 'layer="hint"',
    [`${Shell}/sidebar/view-popover.tsx`]: 'layer="hint"',
    [`${Shell}/reviews/reviews-owners-menu.tsx`]: 'layer="hint"',
    [`${Shell}/reviews/reviews-legend.tsx`]: 'layer="hint"',
    [`${Shell}/view360/view360-places-chooser.tsx`]: 'layer="hint"',
};

// The markup that may draw a full-pane cover with a ground of its own.
export const OtherCovers: Record<string, string> = {
    [`${Shell}/browser/browser-pages.tsx`]: "the placeholder of a page that reloads, over the webview",
    [`${Shell}/rail-product.tsx`]: "the + over a workspace tile, a wash and not a pane's cover",
};

// Alert dialogs written by hand: the inline confirm draws the card; these are not a card.
export const AlertDialogs: Record<string, string> = {
    [`${Shell}/file-confine/file-confine-confirm.tsx`]: "a dialog card (DialogFrameClass) over a pane overlay",
    [`${Shell}/file-select/file-remove-views.tsx`]:
        "the file panel's question and report of Move to trash and Delete permanently (FR-FILE-006): the suite's card (PopoverSurface, dialog elevation) over a pane overlay, which InlineConfirm cannot be: it has no fill",
    [`${Shell}/file-select/file-transfer-views.tsx`]:
        "the file panel's two questions of copy, cut, paste and drop, about a name that clashes and about a destination outside the project (FR-FILE-006): the suite's card (PopoverSurface, dialog elevation) over a pane overlay, as the removal's question is",
    [`${Shell}/browser/lookalike-page.tsx`]: "a whole page over the pane, drawn on a pane overlay",
};

// Bars that are not an info bar: none today.
export const OtherBars: Record<string, string> = {};

// Empty places that are not a muted line: the library's, a block centred in its page.
export const OtherEmptyLines: Record<string, string> = {
    [`${Shell}/library/library.css`]: ".mt-lib-empty: a centred block with its own room, not a line",
    [`${Shell}/boss/brokk-queue.css`]:
        ".mt-qv-empty: the empty queue, a title and a line centred in the view as the validated mockup draws it, not a line of a block; .mt-qv-menu-none: the line of the add field's results",
};

// Rooms of rows to come that are not a block's rows: none today.
export const OtherPlaceholders: Record<string, string> = {};

const ClassNames = /(?:className|class)\s*=\s*(?:"([^"]*)"|\{`([^`]*)`\}|\{cn\(([^)]*)\)\})/g;

function classStrings(text: string): string[] {
    return [...text.matchAll(ClassNames)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

function ruleBlocks(css: string): { selector: string; body: string }[] {
    const blocks: { selector: string; body: string }[] = [];
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        blocks.push({ selector: m[1].trim().split("\n").pop().trim(), body: m[2] });
    }
    return blocks;
}

const FloatingShadow = /var\(--mt-shadow-(?:command|e2|e3)\)/;
const SurfaceFill = /background(?:-color)?:[^;]*var\(--mt-surface-[0-3]\)/;

type Rule = { what: string; files: Source[]; writes: (file: Source) => boolean; allowed: Record<string, string> };

const Tsx = Components.filter((f) => f.path.endsWith(".tsx"));

const Rules: Rule[] = [
    {
        what: "places a floating card with floating-ui itself (usePopover and Popover do)",
        files: Components,
        writes: (f) => /\buseFloating(?:InPlace)?\(/.test(f.text),
        allowed: PlacesItself,
    },
    {
        what: "portals a floating card itself (PopoverSurface and Popover do)",
        files: Components,
        writes: (f) => /\bFloatingPortal\b/.test(f.text),
        allowed: PortalsItself,
    },
    {
        what: "draws the card's recipe in a class: a border, the surface-3 fill and a floating shadow (PopoverSurface does)",
        files: Tsx,
        writes: (f) =>
            classStrings(f.text).some(
                (c) => /\bbg-surface-3\b/.test(c) && /\bshadow-(?:command|e2|e3)\b/.test(c) && /\bborder\b/.test(c)
            ),
        allowed: OtherSurfaces,
    },
    {
        what: "writes the card's recipe in a stylesheet: a floating shadow over a surface fill (.df-popover does)",
        files: Stylesheets,
        writes: (f) => ruleBlocks(f.text).some((r) => FloatingShadow.test(r.body) && SurfaceFill.test(r.body)),
        allowed: OtherSurfaceRules,
    },
    {
        what: "writes an alert dialog by hand (InlineConfirm does)",
        files: Tsx,
        writes: (f) => /role=["']alertdialog["']|role: ["']alertdialog["']/.test(f.text),
        allowed: AlertDialogs,
    },
    {
        what: "covers a pane with a ground or a scrim of its own (PaneOverlay does)",
        files: Tsx,
        writes: (f) =>
            classStrings(f.text).some(
                (c) =>
                    /\babsolute\b/.test(c) && /\binset-0\b/.test(c) && /\bbg-(?:surface-\d|background|\[color-mix)/.test(c)
            ),
        allowed: OtherCovers,
    },
    {
        what: "draws a bar under a page's own bar: a wrapping flex line with a bottom border (InfoBar does)",
        files: Tsx,
        writes: (f) =>
            classStrings(f.text).some(
                (c) =>
                    /\bflex-wrap\b/.test(c) && /\bgap-x-\d/.test(c) && /\bborder-b\b/.test(c) && /\bshrink-0\b/.test(c)
            ),
        allowed: OtherBars,
    },
    {
        what: "writes the muted line of a list with no rows in a stylesheet: a muted colour and a size on an empty or none class (EmptyLine does)",
        files: Stylesheets,
        writes: (f) =>
            ruleBlocks(f.text).some(
                (r) =>
                    /(?:-|\.)(?:empty|none)$/.test(r.selector) &&
                    /color:\s*var\(--mt-(?:text-3|lib-fg-3)\)/.test(r.body) &&
                    /font-size:/.test(r.body)
            ),
        allowed: OtherEmptyLines,
    },
    {
        what: "stands the card-size dominoes alone in a busy room of rows to come (LoadingState does)",
        files: Tsx,
        writes: (f) => /aria-busy="true"[^>]*>\s*<DominoLoader size="card"/.test(f.text),
        allowed: OtherPlaceholders,
    },
];

describe("the suite's popover, inline confirm and pane overlay are the only ones (#2646)", () => {
    // Every recipe is found where it is written; each file that writes one is in the rule's allow-list, with its reason.
    const found = Rules.map((rule) => ({
        rule,
        writers: rule.files.filter(rule.writes).map((f) => f.path),
    }));

    for (const { rule, writers } of found) {
        it(`no surface ${rule.what}, but those the rule lists`, () => {
            expect(writers.filter((path) => !(path in rule.allowed))).toEqual([]);
        });

        it(`lists, for the rule that finds no surface ${rule.what.split(" (")[0]}, only files that still need it`, () => {
            expect(Object.keys(rule.allowed).filter((path) => !writers.includes(path))).toEqual([]);
        });
    }

    it("keeps each moved surface at the layer it had", () => {
        for (const [path, layer] of Object.entries(Layers)) {
            const text = readFileSync(join(Root, path), "utf8");
            if (layer === "popover") {
                expect(text, path).not.toMatch(/layer=/);
                continue;
            }
            expect(text, path).toContain(layer);
        }
    });
});
