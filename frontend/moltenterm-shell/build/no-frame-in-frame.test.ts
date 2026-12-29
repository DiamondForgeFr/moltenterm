// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// No frame inside a frame (#2753, #2760, epic #2638). A surface that is framed already (a SectionBlock, a dialog, a popover, a
// panel's card) holds flat content: rows divided by the block's hairlines (BlockRows), groups headed by GroupHeader, never
// another bordered, rounded box. What keeps its own outline is not a frame: a button, an input, a tag or a count badge, a
// key, a swatch or a tile of a fixed size, an image, a code well and a surface that floats (a popover, a toast, a toolbar
// over a page). A banner tinted by its state (Callout) keeps its box only on a page's ground: inside a block, a popover or a
// confirm it is a flat row told by the rail on its left (suite/labels.css).
//
// The guard reads the class lists of the shell's components and the shell's stylesheets (no-frame-in-frame-css.ts), and
// fails when one draws a bordered, rounded box that is none of these. It cannot know in which surface a component is hosted,
// so it reads a box wherever it is drawn. A box that is not nested (it stands on a page's ground, or it is a field with its
// own outline) goes in `Allowed` (class lists) or `AllowedCss` (stylesheets) with its reason; both lists say how many boxes a
// file may draw, so a new box fails. A second check fails when an entry is stale. The scan runs while the file is collected
// (AGENTS.md "Whole-tree scans in vitest", #2274).

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";
import { cssFrames, drawsCssFrame, framesOfCss, topLevelLayers } from "./no-frame-in-frame-css";

const Root = resolve(__dirname, "../../..");
const ShellDirs = ["frontend/moltenterm-shell", "frontend/moltenterm-onboarding"];

// A radius that makes a box: the control and panel radii, Tailwind's own. Not a pill (rounded-full), nor a side's.
const Radius = /^rounded(?:-(?:4|6|8|10|12|sm|md|lg|xl|2xl))?$/;
// An outline on every side: the bare `border`, or a colour of it (`border-border`, `border-accent/40`, `border-[var(…)]`).
// A side (`border-b`), a width (`border-2`), a style and a transparent edge are not the outline of a box.
const EdgeColour =
    /^border-(?!(?:b|t|l|r|x|y|s|e|0|2|4|8|dashed|dotted|solid|double|none|hidden|transparent|collapse|separate|spacing)(?:-|$))/;

const EdgeSide = /^border-[btlrxyse](?:-\d+)?$/;
const EdgeInvisible = /^border-(?:transparent|none|0)$/;

// A control or a field keeps its outline.
const Interactive = /cursor-(?:pointer|grab|default)|hover:|focus|disabled:|molten-btn|\bbutton\b|outline-none|placeholder|aria-/;
// A surface that floats is the frame itself: a popover, a toast, a toolbar over a page, a highlight ring.
const Floats = /(?<![\w-])(?:fixed|absolute)(?![\w-])|(?<![\w-])shadow-/;
// A mark of a fixed size: an icon tile, a swatch, a key, a count, a bar's height.
const Sized = /(?<![\w-])(?:h|w|size|min-w)-(?:[1-9]\d*(?:\.\d+)?|\[)/;
// An image or a preview.
const Media = /(?<![\w-])object-/;
// A chip: a box in a line of text (`inline-flex`) is a label or a control, not a block-level frame.
const Inline = /(?<![\w-])inline(?:-flex|-block|-grid)?(?![\w-])/;
// A well of code or output: monospace, sunk, an input's cousin.
const CodeWell = /(?<![\w-])font-mono(?![\w-])/;

const has = (tokens: string[], re: RegExp) => tokens.some((token) => re.test(token));

// A box that frames its content: a radius, an outline on every side, and none of the kinds above. A banner tinted by its
// state is not one of them (#2760): it is a frame inside a block, so it is read like any other box and, on a page's ground,
// listed.
export function drawsFrame(literal: string): boolean {
    const tokens = literal.split(/\s+/).filter(Boolean);
    if (tokens.length < 2 || !has(tokens, Radius)) {
        return false;
    }
    // A colour beside a side (`border-b border-border`) is a divider's, not a box's, and an invisible edge only keeps room.
    const outlined = tokens.includes("border") || (has(tokens, EdgeColour) && !has(tokens, EdgeSide));
    if (!outlined || has(tokens, EdgeInvisible)) {
        return false;
    }
    if (
        Interactive.test(literal) ||
        Floats.test(literal) ||
        Sized.test(literal) ||
        Media.test(literal) ||
        Inline.test(literal) ||
        CodeWell.test(literal)
    ) {
        return false;
    }
    // A tag or a key: a small type with a little padding and no room of a card.
    const small = has(tokens, /^text-1[01]$/) && has(tokens, /^px-(?:0\.5|1|1\.5|2)$/) && !has(tokens, /^p-/);
    return !small;
}

// How many boxes a file may draw, and why.
export type Entry = { count: number; why: string };

const Ground = "on a page's or a panel's ground";

// file → why a box is not nested in a frame: it stands on a page's or a panel's ground, or it is a field with an outline of
// its own. A component that is a card on the ground and a row in a block takes `inBlock` for the row (suite-language.md).
export const Allowed: Record<string, Entry> = {
    "frontend/moltenterm-shell/block-error.tsx": {
        count: 1,
        why: "the crashed panel's own card, the only frame on its screen",
    },
    "frontend/moltenterm-shell/sessions/sessions-view.tsx": {
        count: 1,
        why: "a group of the Sessions table: a card on the view's page",
    },
    "frontend/moltenterm-shell/mission/mission-frame.tsx": {
        count: 1,
        why: "the folder glance on Mission Control's empty page",
    },
    "frontend/moltenterm-shell/browser/annotate-toolbar.tsx": {
        count: 1,
        why: "the comment bar floats over the page it annotates, positioned by its parent",
    },
    "frontend/moltenterm-onboarding/onboarding-parts.tsx": {
        count: 1,
        why: "CopyLine is a copy field: a code line and its button in one outline, an input's cousin",
    },
    "frontend/moltenterm-shell/reviews/reviews-all-sections.tsx": {
        count: 1,
        why: "the problem line of All projects, on the panel's ground above the blocks",
    },
    "frontend/moltenterm-shell/reviews/reviews-owners.tsx": {
        count: 1,
        why: "the line of the hidden pull requests that wait, on the panel's ground under the blocks",
    },
    "frontend/moltenterm-shell/reviews/reviews-launch.tsx": {
        count: 1,
        why: "the launch bar, on the panel's ground above the blocks",
    },
    "frontend/moltenterm-shell/reviews/reviews-forecast.tsx": {
        count: 1,
        why: "the label of a forecast link, drawn over the list",
    },
    "frontend/moltenterm-shell/reviews/reviews-batch.tsx": {
        count: 1,
        why: "the banner of a running group merge heads the panel, on its ground; in a block it is a row (inBlock)",
    },
    "frontend/moltenterm-shell/reviews/reviews-queue.tsx": {
        count: 1,
        why: "the merge queue is a card when no section holds it, on the panel's ground; in a block it is a row (inBlock)",
    },
    "frontend/moltenterm-shell/browser/annotate-review.tsx": {
        count: 2,
        why: `a zone of the annotation report, ${Ground} of the review panel, and the crop of the page it shows: an image keeps its outline`,
    },
    "frontend/moltenterm-shell/companion/companion-files.tsx": {
        count: 1,
        why: "the diff of a file: a well of code, sunk and monospace in its lines, an input's cousin",
    },
    "frontend/moltenterm-shell/learning/learned-section.tsx": {
        count: 1,
        why: `the Learning section is a folding card ${Ground}, under the blocks of the page that shows it`,
    },
    "frontend/moltenterm-shell/learning/prefill-mark.tsx": {
        count: 1,
        why: "a folded step stands in the place of a whole step's block: a dashed row on the page's ground, not a box in a block",
    },
    "frontend/moltenterm-shell/mission/line-map.tsx": {
        count: 1,
        why: "the line map's canvas: a drawing that scrolls, with its own outline like an image",
    },
    "frontend/moltenterm-shell/mission/release-setup-diagram.tsx": {
        count: 1,
        why: "the flow diagram: a drawing that scrolls, with its own outline like an image",
    },
    "frontend/moltenterm-shell/mission/release-setup-describe.tsx": {
        count: 1,
        why: `the folding "All the choices" of the wizard's step, ${Ground} between its blocks`,
    },
    "frontend/moltenterm-shell/mission/release-setup-plain.tsx": {
        count: 1,
        why: `the folding technical details of the wizard's step, ${Ground} between its blocks; its steps inside are flat rows`,
    },
    "frontend/moltenterm-shell/mission/release-setup-prepared.tsx": {
        count: 1,
        why: `the folding sources of the wizard's step, ${Ground} between its blocks`,
    },
    "frontend/moltenterm-shell/mission/release-setup-update.tsx": {
        count: 1,
        why: `the folding "All the choices" of the update step, ${Ground} between its blocks`,
    },
    "frontend/moltenterm-shell/review/review-actions-view.tsx": {
        count: 1,
        why: `the lines a question quotes, a well of the selection in the ask box, which has no frame round it`,
    },
    "frontend/moltenterm-shell/review/review-ai-view.tsx": {
        count: 2,
        why: `the briefing, a card of the Review tab ${Ground}`,
    },
    "frontend/moltenterm-shell/review/review-answers-view.tsx": {
        count: 2,
        why: `a queued question and an answer of the Review tab, cards ${Ground}`,
    },
    "frontend/moltenterm-shell/review/review-comments-view.tsx": {
        count: 1,
        why: `a group of the Review tab's comments, the frame of its comment rows, ${Ground}`,
    },
};

// A card drawn by a stylesheet rule: `path::selector`, why it is not nested, and the framed surface in which a flat form of
// it is written when the same card also stands in one (`flatIn`, the test finds the rule `<flatIn> <selector>`).
type CssCard = { path: string; selector: string; why: string; flatIn?: string };

const Chip = "a chip: a short label with its own outline, like a Tag";
const Key = "a key cap: a keyboard key keeps its outline";
const Onboarding = "a card of the onboarding's page, which has no frame round it: the scene is its ground";
const Illustration =
    "a part of the onboarding's drawing of a view being built: an illustration of the app, not one of its surfaces";

const CssCards: CssCard[] = [
    {
        path: "frontend/moltenterm-shell/boss/brokk-group.css",
        selector: '.mt-brokk-msg[data-role="you"]',
        why: "the bubble of what the developer said: a speech bubble tells who speaks, it holds no content of its own",
    },
    {
        path: "frontend/moltenterm-shell/boss/brokk-queue.css",
        selector: ".mt-qv-slot[data-hole]",
        why: "the place a dragged task leaves in the Queue view's list while it is in the hand: a dashed hole, not a card",
    },
    {
        path: "frontend/moltenterm-shell/brainstorm/brainstorm-launch.css",
        selector: ".mt-bsl-chip",
        why: Chip,
    },
    {
        path: "frontend/moltenterm-shell/brainstorm/brainstorm-panel.css",
        selector: ".mt-bsp-rename-input",
        why: "the rename field's own outline: an input",
    },
    { path: "frontend/moltenterm-shell/browser/bookmarks.css", selector: ".molten-bm-key", why: Key },
    {
        path: "frontend/moltenterm-shell/companion/companion-dashboard.css",
        selector: ".mt-cdash-zone",
        why: "the drop target that shows only while a block is in the hand: a dashed place, not a card",
    },
    { path: "frontend/moltenterm-shell/companion/companion-work.css", selector: ".mt-cwork-tag", why: Chip },
    {
        path: "frontend/moltenterm-shell/library/library.css",
        selector: ".mt-lib-pcard",
        why: "a card of the Library's catalogue, on the page's ground: in a block (the agent chooser) it is a flat row",
        flatIn: ".df-block",
    },
    {
        path: "frontend/moltenterm-shell/library/library.css",
        selector: ".mt-lib-mat-recover",
        why: "the recovery's one line, on the Materials page's ground above the list",
    },
    {
        path: "frontend/moltenterm-shell/library/library.css",
        selector: ".mt-mat-view",
        why: "the viewer's panel, on the Materials page's ground beside the list: its bar, stage, foot and blocks draw no box of their own",
    },
    {
        path: "frontend/moltenterm-shell/shortcuts/shortcut-overlay.css",
        selector: ".mt-sco-card",
        why: "a card of the shortcut overlay: it floats over the app, placed by its parent beside the part it names",
    },
    {
        path: "frontend/moltenterm-shell/sidebar/sidebar.css",
        selector: ".mt-sb-zone.is-target",
        why: "the ring of a drop target while a view is dragged over it: a state of the zone, not a card",
    },
    { path: "frontend/moltenterm-shell/sidebar/sidebar.css", selector: ".mt-sb-dot-pop-keys", why: Key },
    { path: "frontend/moltenterm-shell/usage-week/usage-week.css", selector: ".mt-uw-chip", why: Chip },
    {
        path: "frontend/moltenterm-shell/view360/radar.css",
        selector: ".mt-radar-ticks",
        why: "the ring of the radar's scale: a drawing round the places, not a box that holds content",
    },
    {
        path: "frontend/moltenterm-onboarding/onboarding-pour-brokk.css",
        selector: ".mt-pour-brokk-idea",
        why: Onboarding,
    },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-chip", why: Chip },
    {
        path: "frontend/moltenterm-onboarding/onboarding-pour-build.css",
        selector: ".mt-pb-agents > span",
        why: Chip,
    },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-tile", why: Illustration },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-empty", why: Illustration },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-slot", why: Illustration },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-slot > b", why: Chip },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-panel", why: Illustration },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-noright", why: Illustration },
    {
        path: "frontend/moltenterm-onboarding/onboarding-pour-build.css",
        selector: ".mt-pb-recap > div",
        why: Onboarding,
    },
    { path: "frontend/moltenterm-onboarding/onboarding-pour-build.css", selector: ".mt-pb-next", why: Onboarding },
    { path: "frontend/moltenterm-onboarding/onboarding-pour.css", selector: ".mt-pour-drawer", why: Onboarding },
    {
        path: "frontend/moltenterm-onboarding/onboarding-pour.css",
        selector: ".mt-pour-choose-card",
        why: "a suggestion of the agent chooser; in the drawer that holds the chooser it is a flat row",
        flatIn: ".mt-pour-drawer",
    },
    { path: "frontend/moltenterm-onboarding/onboarding-pour.css", selector: ".mt-pour-match", why: Chip },
];

export const AllowedCss: Record<string, CssCard> = Object.fromEntries(CssCards.map((c) => [`${c.path}::${c.selector}`, c]));

type Hit = { path: string; count: number };

function sourceFiles(): string[] {
    const files: string[] = [];
    for (const dir of ShellDirs) {
        for (const rel of readdirSync(join(Root, dir), { recursive: true }) as string[]) {
            const path = `${dir}/${rel.split("\\").join("/")}`;
            if (!/\.tsx$/.test(path) || /\.test\.tsx$/.test(path) || /\/suite\//.test(path)) {
                continue;
            }
            files.push(path);
        }
    }
    return files;
}

// The string literals of a source, a class list being one: a line-long "..." or '...', and a `...` without a newline.
export function literals(src: string): string[] {
    return [...src.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

function scanFile(path: string): Hit {
    return { path, count: literals(readFileSync(join(Root, path), "utf8")).filter(drawsFrame).length };
}

// The declarations of the first rule of a stylesheet whose selector list holds `selector`, merged.
function rulesOf(path: string, selector: string): Record<string, string>[] {
    const found: Record<string, string>[] = [];
    postcss.parse(readFileSync(join(Root, path), "utf8")).walkRules((rule: Rule) => {
        if (!rule.selectors.some((s) => s.replace(/\s+/g, " ").trim() === selector)) {
            return;
        }
        const decls: Record<string, string> = {};
        rule.each((node) => {
            if (node.type === "decl") {
                decls[node.prop] = node.value;
            }
        });
        found.push(decls);
    });
    return found;
}

const isFlat = (decls: Record<string, string>) =>
    /^0(?:px)?$/.test(decls["border-radius"] ?? "") && !drawsCssFrame({ ...decls, "border-radius": "6px" }, ".x");

describe("no frame inside a frame (#2753)", () => {
    // Scanned while the file is collected: collection has no timeout, and a loaded machine stretches this CPU-bound work
    // past a test's 5 s. The tests below only read the results.
    const hits = sourceFiles()
        .map(scanFile)
        .filter((hit) => hit.count > 0);
    const countOf = (path: string) => hits.find((hit) => hit.path === path)?.count ?? 0;

    it("reads a bordered, rounded box, and not a control, a tag, a mark, a well or a floating surface", () => {
        expect(drawsFrame("flex flex-col gap-2 rounded-4 border border-border px-3 py-2")).toBe(true);
        expect(drawsFrame("rounded-6 border border-dashed border-border p-2 text-12 text-muted")).toBe(true);
        expect(drawsFrame("flex flex-col gap-1.5 rounded-4 border border-accent/50 bg-accent/5 px-3 py-2")).toBe(true);
        expect(drawsFrame("rounded-4 border px-3 py-2 text-12")).toBe(true);
        expect(drawsFrame("flex flex-col overflow-auto rounded-4 border border-line")).toBe(true);
        expect(drawsFrame("cursor-pointer rounded-4 border border-border px-2 py-1 hover:bg-hover")).toBe(false);
        expect(drawsFrame("rounded-4 border border-border bg-transparent px-2 py-1 outline-none")).toBe(false);
        expect(drawsFrame("rounded-4 border border-border px-1.5 text-11 text-muted")).toBe(false);
        expect(drawsFrame("flex h-7 w-7 items-center justify-center rounded-4 border border-border")).toBe(false);
        expect(drawsFrame("max-h-48 overflow-auto rounded-4 border border-border bg-sink/30 px-2 font-mono text-11")).toBe(false);
        expect(drawsFrame("absolute z-30 rounded-4 border border-border bg-surface-3 p-2 shadow-e2")).toBe(false);
        expect(drawsFrame("rounded-4 border border-border object-cover")).toBe(false);
        expect(drawsFrame("rounded-full border border-border px-3 py-2")).toBe(false);
        expect(drawsFrame("inline-flex items-center rounded-4 border border-border leading-4 whitespace-nowrap")).toBe(false);
        expect(drawsFrame("rounded-4 border-b border-border px-3 py-2")).toBe(false);
        expect(drawsFrame("rounded-4 border-l-2 border-accent px-3 py-2")).toBe(false);
        expect(drawsFrame("rounded-4 border border-transparent px-3 py-2")).toBe(false);
        expect(drawsFrame("rounded-4 px-3 py-2 bg-hover")).toBe(false);
    });

    it("reads a banner tinted by its state as a frame, since a block, a popover or a dialog may hold it (#2760)", () => {
        expect(drawsFrame("rounded-4 border border-warning/40 bg-warning/10 px-2 py-1.5")).toBe(true);
        expect(drawsFrame("flex items-start gap-2 rounded-4 border border-error/50 bg-error/10 px-3 py-2")).toBe(true);
        expect(drawsFrame("flex items-start gap-2 rounded-4 border border-success/40 bg-success/10 px-3 py-2")).toBe(true);
        expect(drawsFrame("flex items-start gap-2 border-l-[3px] border-warning py-1.5 pl-2.5")).toBe(false);
    });

    it("draws no bordered, rounded box of its own, but where an exception says why", () => {
        expect(
            hits
                .filter((hit) => hit.count > (Allowed[hit.path]?.count ?? 0))
                .map((hit) => `${hit.path} (${hit.count}, ${Allowed[hit.path]?.count ?? 0} allowed)`)
        ).toEqual([]);
    });

    it("lists only files that still draw as many boxes, each with its reason", () => {
        expect(
            Object.entries(Allowed)
                .filter(([path, entry]) => countOf(path) < entry.count)
                .map(([path, entry]) => `${path} (${countOf(path)}, ${entry.count} listed)`)
        ).toEqual([]);
        for (const entry of Object.values(Allowed)) {
            expect(entry.why.length).toBeGreaterThan(10);
            expect(entry.count).toBeGreaterThan(0);
        }
    });
});

describe("no card drawn in a stylesheet inside a frame (#2760)", () => {
    // Read while the file is collected, like the class lists above.
    const frames = cssFrames();
    const keyOf = (f: { path: string; selector: string }) => `${f.path}::${f.selector}`;
    const found = new Set(frames.map(keyOf));

    it("reads a rule that draws a border or a ring and a card radius, and not a control, a mark or a floating surface", () => {
        const card = { border: "1px solid var(--mt-line-2)", "border-radius": "var(--mt-radius-panel)", padding: "8px" };
        expect(drawsCssFrame(card, ".a-card")).toBe(true);
        expect(drawsCssFrame({ ...card, border: "1px dashed var(--mt-line-2)" }, ".a-zone")).toBe(true);
        expect(
            drawsCssFrame(
                { "border-radius": "var(--mt-radius-panel)", "box-shadow": "inset 0 0 0 1px color-mix(in srgb, var(--mt-veil) 6%, transparent)" },
                ".a-ring-card"
            )
        ).toBe(true);
        expect(drawsCssFrame({ ...card, cursor: "pointer" }, ".a-control")).toBe(false);
        expect(drawsCssFrame(card, ".a-field", [".a-field:hover"])).toBe(false);
        expect(drawsCssFrame(card, ".a-field", [".a-field:focus-visible"])).toBe(false);
        expect(drawsCssFrame({ ...card, position: "absolute" }, ".a-float")).toBe(false);
        expect(drawsCssFrame({ ...card, "box-shadow": "var(--mt-shadow-e2)" }, ".a-popover")).toBe(false);
        expect(drawsCssFrame({ ...card, "box-shadow": "0 4px 12px rgb(0 0 0 / 0.3)" }, ".a-lift")).toBe(false);
        expect(drawsCssFrame({ ...card, width: "22px", height: "22px" }, ".a-tile")).toBe(false);
        expect(drawsCssFrame({ ...card, "font-family": "var(--font-mono)" }, ".a-well")).toBe(false);
        expect(drawsCssFrame(card, "kbd.a-key")).toBe(false);
        expect(drawsCssFrame({ ...card, "border-radius": "9999px" }, ".a-pill")).toBe(false);
        expect(drawsCssFrame({ ...card, "border-radius": "50%" }, ".a-dot")).toBe(false);
        expect(drawsCssFrame({ ...card, border: "1px solid transparent" }, ".a-room")).toBe(false);
        expect(drawsCssFrame({ border: "1px solid var(--mt-line-2)" }, ".a-square")).toBe(false);
        expect(drawsCssFrame({ ...card, border: "0" }, ".a-flat")).toBe(false);
        expect(drawsCssFrame({ "border-radius": "6px", "box-shadow": "var(--mt-selected-line)" }, ".a-selected")).toBe(false);
    });

    it("splits the layers of a shadow at the commas that are not inside a function", () => {
        expect(topLevelLayers("inset 0 0 0 1px color-mix(in srgb, var(--a) 6%, transparent), 0 1px 2px var(--b)")).toEqual([
            "inset 0 0 0 1px color-mix(in srgb, var(--a) 6%, transparent)",
            " 0 1px 2px var(--b)",
        ]);
    });

    it("finds the cards of a sheet by their selector, once per selector of a list", () => {
        const css = `.a, .b { border: 1px solid red; border-radius: 6px; }
.c { border: 1px solid red; border-radius: 6px; }
.c:hover { background: blue; }
@keyframes k { 50% { border: 1px solid red; border-radius: 6px; } }`;
        expect(framesOfCss("x.css", css).map((f) => f.selector)).toEqual([".a", ".b"]);
    });

    it("draws no card of its own in a stylesheet, but where an exception says why", () => {
        expect(frames.filter((f) => !(keyOf(f) in AllowedCss)).map(keyOf)).toEqual([]);
    });

    it("lists only rules that still draw a card, each with its reason", () => {
        expect(Object.keys(AllowedCss).filter((key) => !found.has(key))).toEqual([]);
        for (const card of CssCards) {
            expect(card.why.length).toBeGreaterThan(10);
        }
    });

    it("writes a flat form of a card that also stands in a frame, as a rule of that frame", () => {
        const missing = CssCards.filter((c) => c.flatIn != null).filter((c) => {
            const flat = rulesOf(c.path, `${c.flatIn} ${c.selector}`);
            return flat.length === 0 || !flat.some(isFlat);
        });
        expect(missing.map(keyOf)).toEqual([]);
    });
});

describe("a banner is a flat row inside a block, a popover or a confirm (#2760)", () => {
    const labels = "frontend/moltenterm-shell/suite/labels.css";

    it("takes the box off the callout in a block, and tells its tone by the rail on its left", () => {
        const [flat] = rulesOf(labels, ".df-block .df-callout");
        expect(flat, "the flat callout of a block").toBeDefined();
        expect(flat["border"]).toBe("0");
        expect(flat["border-radius"]).toBe("0");
        expect(flat["background"]).toBe("none");
        const [rail] = rulesOf(labels, ".df-block .df-callout::before");
        expect(rail["position"]).toBe("absolute");
        expect(rail["width"]).toContain("--df-rail-width");
        expect(rail["background"]).toBe("var(--df-callout-icon)");
    });

    it.each([".df-popover .df-callout", ".df-confirm .df-callout"])("%s is flat as well", (selector) => {
        const [flat] = rulesOf(labels, selector);
        expect(flat, selector).toBeDefined();
        expect(flat["border-radius"]).toBe("0");
    });

    it("runs a callout of a block's body flush with the block, between two hairlines, as a row of BlockRows does", () => {
        const [direct] = rulesOf(labels, ".df-block-body > .df-callout");
        expect(direct["margin-inline"]).toContain("--df-block-pad");
        expect(direct["border-block"]).toContain("1px solid");
        const [inRows] = rulesOf(labels, ".df-block-rows > .df-callout");
        expect(inRows["padding-inline"]).toBe("var(--df-block-pad)");
    });
});

describe("the rule is written in the three places (#2753)", () => {
    const read = (path: string) => readFileSync(join(Root, path), "utf8");

    it.each([
        ["frontend/moltenterm-shell/suite/suite-language.md"],
        [".kilocode/rules/rules.md"],
        ["AGENTS.md"],
    ])("%s states the rule and names its guard", (path) => {
        const text = read(path);
        expect(text).toMatch(/frame inside a frame|frames inside frames/i);
        expect(text).toContain("no-frame-in-frame.test.ts");
    });

    it("says where a banner keeps its box, in the language file", () => {
        expect(read("frontend/moltenterm-shell/suite/suite-language.md")).toMatch(/banner[^.]*page's ground/i);
    });
});
