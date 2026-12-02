// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// No frame inside a frame (#2753, epic #2638). A surface that is framed already (a SectionBlock, a dialog, a popover, a
// panel's card) holds flat content: rows divided by the block's hairlines (BlockRows), groups headed by GroupHeader, never
// another bordered, rounded box. What keeps its own outline is not a frame: a button, an input, a tag or a count badge, a
// key, a swatch or a tile of a fixed size, an image, a code well, a banner tinted by its state (Callout) and a surface
// that floats (a popover, a toast, a toolbar over a page). The guard reads the class lists of the shell's components and
// fails when one draws a bordered, rounded box that is none of these. A stylesheet's own card is the same rule, and is
// left to the review.
//
// It cannot know in which surface a component is hosted, so it reads a box wherever it is drawn. A box that is not nested
// (it stands on a page's ground, or it is a field with its own outline) goes in `Allowed` with its reason; a box another
// ticket is moving goes in `OwnedElsewhere`; a box of a surface not yet flattened goes in `Remaining`. Both lists say how
// many boxes a file may draw, so a new box fails and `Remaining` only shrinks. A second check fails when an entry is stale. The scan runs while the file is collected
// (AGENTS.md "Whole-tree scans in vitest", #2274).

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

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
// A banner tinted by its state: the Callout's family (small-labels.test.ts reads it). An accent tint is a card or a choice,
// not a message, so it is not exempt.
const Tinted = /border-(?:error|warning|danger|success)\/\d+/;

const has = (tokens: string[], re: RegExp) => tokens.some((token) => re.test(token));

// A box that frames its content: a radius, an outline on every side, and none of the kinds above.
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
        CodeWell.test(literal) ||
        Tinted.test(literal)
    ) {
        return false;
    }
    // A tag or a key: a small type with a little padding and no room of a card.
    const small = has(tokens, /^text-1[01]$/) && has(tokens, /^px-(?:0\.5|1|1\.5|2)$/) && !has(tokens, /^p-/);
    return !small;
}

// How many boxes a file may draw, and why.
export type Entry = { count: number; why: string };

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
        count: 2,
        why: "the problem line and the no-pull-request line of All projects, on the panel's ground above the blocks",
    },
    "frontend/moltenterm-shell/reviews/reviews-project-tail.tsx": {
        count: 1,
        why: "the no-pull-request line, on the panel's ground above the blocks",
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
};

// file → the ticket that moves the box. Never counted stale: the ticket removes its entry when it lands.
export const OwnedElsewhere: Record<string, string> = {
    "frontend/moltenterm-shell/reviews/reviews-security-fix.tsx": "fixed by #2748",
    "frontend/moltenterm-shell/reviews/merged-history-window.tsx": "fixed by #2752",
};

// The surfaces #2753 did not reach: the Integration panel and the CI/CD view are flat, these are next. Each reason names the
// surface; whether a frame holds the box is audited when it is flattened.
const Wizard = "a card of the release setup wizard";
const ReviewTab = "a card of the Review tab";
const Settings = "a card or a list drawn in a Settings block";
const Brokk = "a card of Brokk's or the brainstorm panel";
const Companion = "a card of the companion's blocks";
const Browser = "a card of the browser's panels";
const Dialog = "a card in a dialog's body";

// file → how many boxes remain, and in which surface. A count only goes down: a new box fails the guard.
export const Remaining: Record<string, Entry> = {
    "frontend/moltenterm-shell/workspace-edit-sheet.tsx": { count: 1, why: Dialog },
    "frontend/moltenterm-shell/worktree-close.tsx": { count: 1, why: Dialog },
    "frontend/moltenterm-shell/logwatch/logwatch-pick.tsx": { count: 1, why: `${Dialog}: the log picker's option list` },
    "frontend/moltenterm-shell/learning/learned-section.tsx": { count: 1, why: "the Learning section's card, shown in the wizard and Settings" },
    "frontend/moltenterm-shell/learning/prefill-mark.tsx": { count: 1, why: "the dashed placeholder of a folded learning step" },
    "frontend/moltenterm-shell/morph-design/morph-design-steps.tsx": { count: 2, why: "the dashed placeholders of the Morph design steps" },
    "frontend/moltenterm-shell/mission/line-map.tsx": { count: 1, why: "the line map's canvas frame, inside the Project view's card" },
    "frontend/moltenterm-shell/mission/release-resolve.tsx": { count: 1, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-analyse.tsx": { count: 2, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-board.tsx": { count: 2, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-describe.tsx": { count: 1, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-diagram.tsx": { count: 1, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-plain.tsx": { count: 2, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-prepared.tsx": { count: 3, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-proposal.tsx": { count: 1, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-template.tsx": { count: 3, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup-update.tsx": { count: 2, why: Wizard },
    "frontend/moltenterm-shell/mission/release-setup.tsx": { count: 1, why: Wizard },
    "frontend/moltenterm-shell/review/review-actions-view.tsx": { count: 1, why: ReviewTab },
    "frontend/moltenterm-shell/review/review-ai-view.tsx": { count: 2, why: ReviewTab },
    "frontend/moltenterm-shell/review/review-answers-view.tsx": { count: 2, why: ReviewTab },
    "frontend/moltenterm-shell/review/review-comments-view.tsx": { count: 3, why: ReviewTab },
    "frontend/moltenterm-shell/review/review-publish-sheet.tsx": { count: 3, why: ReviewTab },
    "frontend/moltenterm-shell/settings/agent-accounts-ui.tsx": { count: 1, why: Settings },
    "frontend/moltenterm-shell/settings/settings-site-lists.tsx": { count: 1, why: Settings },
    "frontend/moltenterm-shell/workspace-views/workspace-views-settings.tsx": { count: 2, why: Settings },
    "frontend/moltenterm-shell/boss/boss-handoff-row.tsx": { count: 1, why: Brokk },
    "frontend/moltenterm-shell/boss/brokk-permission.tsx": { count: 1, why: Brokk },
    "frontend/moltenterm-shell/brainstorm/brainstorm-prompts.tsx": { count: 1, why: Brokk },
    "frontend/moltenterm-shell/companion/companion-files.tsx": { count: 1, why: Companion },
    "frontend/moltenterm-shell/companion/companion-task.tsx": { count: 1, why: Companion },
    "frontend/moltenterm-shell/browser/annotate-review.tsx": { count: 2, why: Browser },
    "frontend/moltenterm-shell/browser/version-card.tsx": { count: 2, why: Browser },
};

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

describe("no frame inside a frame (#2753)", () => {
    // Scanned while the file is collected: collection has no timeout, and a loaded machine stretches this CPU-bound work
    // past a test's 5 s. The tests below only read the results.
    const hits = sourceFiles()
        .map(scanFile)
        .filter((hit) => hit.count > 0);
    const countOf = (path: string) => hits.find((hit) => hit.path === path)?.count ?? 0;
    const listed = { ...Remaining, ...Allowed };
    const excused = (path: string) => path in OwnedElsewhere;

    it("reads a bordered, rounded box, and not a control, a tag, a mark, a well, a banner or a floating surface", () => {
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
        expect(drawsFrame("rounded-4 border border-warning/40 bg-warning/10 px-2 py-1.5")).toBe(false);
        expect(drawsFrame("absolute z-30 rounded-4 border border-border bg-surface-3 p-2 shadow-e2")).toBe(false);
        expect(drawsFrame("rounded-4 border border-border object-cover")).toBe(false);
        expect(drawsFrame("rounded-full border border-border px-3 py-2")).toBe(false);
        expect(drawsFrame("inline-flex items-center rounded-4 border border-border leading-4 whitespace-nowrap")).toBe(false);
        expect(drawsFrame("rounded-4 border-b border-border px-3 py-2")).toBe(false);
        expect(drawsFrame("rounded-4 border-l-2 border-accent px-3 py-2")).toBe(false);
        expect(drawsFrame("rounded-4 border border-transparent px-3 py-2")).toBe(false);
        expect(drawsFrame("rounded-4 px-3 py-2 bg-hover")).toBe(false);
    });

    it("draws no bordered, rounded box of its own, but where an exception says why", () => {
        expect(
            hits
                .filter((hit) => !excused(hit.path) && hit.count > (listed[hit.path]?.count ?? 0))
                .map((hit) => `${hit.path} (${hit.count}, ${listed[hit.path]?.count ?? 0} allowed)`)
        ).toEqual([]);
    });

    it("lists, for the boxes that are not nested or that remain, only files that still draw as many", () => {
        expect(
            Object.entries(listed)
                .filter(([path, entry]) => countOf(path) < entry.count)
                .map(([path, entry]) => `${path} (${countOf(path)}, ${entry.count} listed)`)
        ).toEqual([]);
    });

    it("keeps a file in one list only, each entry with its reason", () => {
        const all = [...Object.keys(Allowed), ...Object.keys(OwnedElsewhere), ...Object.keys(Remaining)];
        expect(all.filter((path, i) => all.indexOf(path) !== i)).toEqual([]);
        for (const why of Object.values(OwnedElsewhere)) {
            expect(why.length).toBeGreaterThan(5);
        }
        for (const entry of Object.values(listed)) {
            expect(entry.why.length).toBeGreaterThan(10);
            expect(entry.count).toBeGreaterThan(0);
        }
    });

    it("leaves the Integration panel and the CI/CD view flat: none of their files remains", () => {
        const surfaces = Object.keys(Remaining).filter((path) =>
            /\/(?:reviews\/(?:reviews-|agent-)|mission\/(?:cicd-|ci-|run-|release-run))/.test(path)
        );
        expect(surfaces).toEqual([]);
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
});
