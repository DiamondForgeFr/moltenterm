// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import { OwnedFrontendDirs, stripCssComments } from "./token-lint";

// #2849: an infinite CSS animation costs a frame at every display refresh and, when it animates a filter or a
// background, a repaint, wherever nobody looks. Every one in MoltenTerm's stylesheets has a rule that pauses it: while
// the view is out of sight (`data-mt-sight="away"`, tab-activity.ts: another tab or workspace on screen, a hidden or
// minimised window), or, for the working indicators the developer decided on (#455, #473), while the view is not the
// active one (`data-mt-motion="still"`). A new infinite animation fails here until it has such a rule.

const FrontendDir = resolve(__dirname, "../..");

// A loop that is not paused by a rule of the two kinds above, each with the reason it needs none.
const NotPaused = [
    {
        file: "moltenterm-shell/suite/button.css",
        selector: ".molten-btn > .molten-btn-wave::before",
        reason:
            "The button's wave is declared `paused` and runs only while the pointer hovers the button (`:hover` sets " +
            "animation-play-state: running): a view that nobody sees has no pointer over it.",
    },
    {
        file: "moltenterm-shell/suite/button.css",
        selector: ".molten-btn > .molten-btn-wave::after",
        reason: "The same wave, the second blob: paused until the button is hovered.",
    },
];

// What keeps going in a window that shows without the focus, as it did before #2849: the still rule, which pauses on
// the focus too, must not name any of these.
const KeepsGoingWhileShown = [
    ".mt-brokk-scan",
    ".mt-brokk-scene-glow",
    ".mt-brokk-scene-embers",
    ".mt-sb-dot.has-ring",
    ".mt-sb-dot.is-working",
    ".mt-radar-tick",
    ".mt-strip-attention",
    ".mt-uw-cell.is-reset",
    ".mt-cdash-flow[data-arranging]",
    ".molten-browser-progress-bar",
    ".df-step-seg",
    ".df-glow",
];

type Rule = { file: string; selectors: string[]; body: string; nested: boolean };

function matchingBrace(src: string, open: number): number {
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (ch === '"' || ch === "'") {
            for (i++; i < src.length && src[i] !== ch; i++) {
                if (src[i] === "\\") i++;
            }
            continue;
        }
        if (ch === "{") depth++;
        if (ch === "}" && --depth === 0) return i;
    }
    return src.length - 1;
}

function splitSelectors(prelude: string): string[] {
    const selectors: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < prelude.length; i++) {
        const ch = prelude[i];
        if (ch === "(" || ch === "[") depth++;
        if (ch === ")" || ch === "]") depth--;
        if (ch === "," && depth === 0) {
            selectors.push(prelude.slice(start, i).trim());
            start = i + 1;
        }
    }
    selectors.push(prelude.slice(start).trim());
    return selectors.filter((s) => s !== "").map((s) => s.replace(/\s+/g, " "));
}

// The style rules of a stylesheet, those inside @media, @supports, @layer and @container included; @keyframes and the
// other at-rules that hold no style rule are skipped. `body` is the rule's own declarations, nested rules cut out.
function styleRules(src: string, file: string, into: Rule[] = [], nested = false): Rule[] {
    let start = 0;
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (ch === ";") {
            start = i + 1;
            continue;
        }
        if (ch !== "{") continue;
        const prelude = src.slice(start, i).trim();
        const end = matchingBrace(src, i);
        const inside = src.slice(i + 1, end);
        if (prelude.startsWith("@")) {
            if (/^@(media|supports|layer|container|scope)\b/.test(prelude)) {
                styleRules(inside, file, into, nested);
            }
        } else {
            const own: string[] = [];
            let cut = 0;
            for (let j = 0; j < inside.length; j++) {
                if (inside[j] !== "{") continue;
                const close = matchingBrace(inside, j);
                const innerStart = Math.max(inside.lastIndexOf(";", j), inside.lastIndexOf("}", j)) + 1;
                own.push(inside.slice(cut, innerStart));
                styleRules(inside.slice(innerStart, close + 1), file, into, true);
                cut = close + 1;
                j = close;
            }
            own.push(inside.slice(cut));
            into.push({ file, selectors: splitSelectors(prelude), body: own.join(""), nested });
        }
        i = end;
        start = end + 1;
    }
    return into;
}

function cssFiles(): string[] {
    const files: string[] = [];
    for (const dir of OwnedFrontendDirs) {
        const root = join(FrontendDir, dir);
        for (const rel of readdirSync(root, { recursive: true }) as string[]) {
            if (/\.css$/.test(rel)) {
                files.push(join(root, rel));
            }
        }
    }
    return files;
}

const InfiniteRe = /(?:^|;)\s*(?:animation\s*:[^;]*\binfinite\b|animation-iteration-count\s*:[^;]*\binfinite\b)/;
const PausesRe = /(?:^|;)\s*(?:animation-play-state\s*:\s*paused|animation\s*:\s*none|animation-name\s*:\s*none)\s*(?:;|$)/;
const StillRe = /\[data-mt-motion="still"\]/;
const AwayRe = /\[data-mt-sight="away"\]/;

// What the selector selects: the compound after its last combinator (`.mt-act[data-state="running"] .mt-act-ring` is
// `.mt-act-ring`), pseudo-element included.
function lastCompound(selector: string): string {
    let depth = 0;
    let start = 0;
    for (let i = 0; i < selector.length; i++) {
        const ch = selector[i];
        if (ch === "(" || ch === "[") depth++;
        if (ch === ")" || ch === "]") depth--;
        if (depth === 0 && (ch === " " || ch === ">" || ch === "+" || ch === "~")) {
            start = i + 1;
        }
    }
    return selector.slice(start);
}

function lastClass(selector: string): string {
    const classes = [...selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]);
    return classes[classes.length - 1];
}

// A pause rule covers an animated selector when it selects the same thing, whatever ancestors it names, and names the
// animated selector's last class (an `i` or a `span` is told apart by the class before it).
function covers(pause: string, animated: string): boolean {
    if (lastCompound(pause) !== lastCompound(animated)) {
        return false;
    }
    const cls = lastClass(animated);
    return cls == null || new RegExp(`\\.${cls}(?![\\w-])`).test(pause);
}

// The whole tree is scanned here, while the file is collected: collection has no timeout, and a loaded machine stretches
// a scan 10 times past a test's 5 s (#2274). The tests below only read the results.
const Rules: Rule[] = cssFiles().flatMap((file) =>
    styleRules(stripCssComments(readFileSync(file, "utf8")), file.slice(FrontendDir.length + 1))
);
const Loops = Rules.filter((rule) => InfiniteRe.test(rule.body)).flatMap((rule) =>
    rule.selectors.map((selector) => ({ file: rule.file, selector }))
);
const PauseRules = Rules.filter((rule) => PausesRe.test(rule.body)).flatMap((rule) =>
    rule.selectors.filter((s) => StillRe.test(s) || AwayRe.test(s))
);
const StillRules = Rules.flatMap((rule) => rule.selectors.filter((s) => StillRe.test(s)));
const Unpaused = Loops.filter(
    (loop) =>
        !PauseRules.some((pause) => covers(pause, loop.selector)) &&
        !NotPaused.some((n) => n.file === loop.file && n.selector === loop.selector)
).map((loop) => `${loop.file}: ${loop.selector}`);

describe("infinite animations out of sight (#2849)", () => {
    it("finds the loops it is meant to guard", () => {
        const selectors = Loops.map((loop) => loop.selector);
        for (const known of [
            ".mt-brokk-scan",
            ".mt-brokk-scene-glow",
            ".mt-sb-dot.has-ring::after",
            ".mt-sb-dot.is-working:not(.has-ring)::before",
            ".mt-radar-hit[data-attention] .mt-radar-tick::after",
            ".mt-act[data-state=\"running\"] .mt-act-ring",
        ]) {
            expect(selectors, known).toContain(known);
        }
        expect(Loops.length).toBeGreaterThan(20);
    });

    it("pauses every infinite animation of MoltenTerm's stylesheets while the view is out of sight or not active", () => {
        expect(Unpaused).toEqual([]);
    });

    it("keeps an animation without a pause rule to the ones that give a reason", () => {
        const found = new Set(Loops.map((loop) => `${loop.file}: ${loop.selector}`));
        for (const entry of NotPaused) {
            expect(entry.reason.length, entry.selector).toBeGreaterThan(40);
            expect(found, `${entry.file}: ${entry.selector} is no loop any more`).toContain(`${entry.file}: ${entry.selector}`);
            expect(
                PauseRules.some((pause) => covers(pause, entry.selector)),
                `${entry.selector} has a pause rule now`
            ).toBe(false);
        }
    });

    it("pauses what Brokk, the sidebar and the other loops of a shown window draw by the sight, never by the focus", () => {
        const stillOnes = StillRules.filter((selector) => KeepsGoingWhileShown.some((name) => selector.includes(name)));
        expect(stillOnes).toEqual([]);
        for (const name of KeepsGoingWhileShown) {
            const loop = Loops.find((l) => l.selector.includes(name));
            expect(loop, name).toBeDefined();
            expect(
                PauseRules.some((pause) => AwayRe.test(pause) && covers(pause, loop.selector)),
                `${name} stands still out of sight`
            ).toBe(true);
        }
    });
});
