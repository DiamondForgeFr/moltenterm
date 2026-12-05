// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One button for the whole app (#2639, "UI kit" of epic #2638): every call to action, secondary, ghost, link and icon
// button of MoltenTerm's own surfaces is a MoltenButton (suite/button.tsx), so a change to the kit changes every surface
// the same way. The guard reads the sources: a surface that writes a button recipe again (a molten-btn class, a bordered
// secondary or a hover-wash ghost or a square icon button written in Tailwind, a local `PlainButton` constant) fails.
// Wave's own files (frontend/app, frontend/builder) are not scanned: they come from upstream and keep Wave's Button.
// A button that is none of the kit's looks (a tab, a tile, a menu row, a status-bar item) is not a recipe: when a string
// reads like one, it goes in Allowed below with its reason, never in a looser pattern.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Scanned = ["frontend/moltenterm-shell/", "frontend/molten/", "frontend/moltenterm-onboarding/", "frontend/preview/"];

// The kit and the Wave mapping own the molten classes.
const Owners = [
    "frontend/moltenterm-shell/suite/button.tsx",
    "frontend/moltenterm-shell/molten-button.tsx",
];

// A string (or a constant) that reads like a button recipe and is none: the file, a piece of the string that names it
// (the constant's name for a constant), and why. A new entry is a decision, never a way round the guard.
export type AllowedEntry = { file: string; match: string; why: string };

const Shell = "frontend/moltenterm-shell/";
const SplitHalf = "one half of a split button: both halves share one bar and one frame, so neither is a button alone";
const Row = "a list row, not a call to action";
const Anchor = "an <a href>: the kit's button is a <button>";

export const Allowed: AllowedEntry[] = [
    { file: `${Shell}status-bar.tsx`, match: "ItemButton", why: "a status-bar item, a segment of the bar" },
    { file: `${Shell}status-bar.tsx`, match: "min-w-0 cursor-pointer items-center gap-1 rounded-6 px-1", why: "a status-bar item" },
    { file: `${Shell}agent-info/subagents-section.tsx`, match: "LineButton", why: Row },
    { file: `${Shell}browser/browser-nav-buttons.tsx`, match: "rounded-l-6", why: SplitHalf },
    { file: `${Shell}browser/browser-nav-buttons.tsx`, match: "rounded-r-6 border-l", why: SplitHalf },
    { file: `${Shell}browser/engine-choice-bar.tsx`, match: "h-full cursor-pointer items-center gap-1.5 px-2", why: SplitHalf },
    { file: `${Shell}browser/engine-choice-bar.tsx`, match: "rounded-r-6 border-l", why: SplitHalf },
    { file: `${Shell}contexts/manage-contexts.tsx`, match: "border-dashed", why: "the dashed '+ New context' row of a navigation list" },
    { file: `${Shell}mission/release-run-panel.tsx`, match: "inline-flex cursor-pointer items-center gap-1 rounded-6 border", why: Anchor },
    { file: `${Shell}mission/release-setup-pr.tsx`, match: "inline-flex cursor-pointer items-center gap-1 rounded-6 border", why: Anchor },
    { file: `${Shell}reviews/merged-history-window.tsx`, match: "flex cursor-pointer snap-start flex-col gap-1 border-b", why: Row },
    { file: `${Shell}reviews/reviews-merged.tsx`, match: "border-b border-border px-3 py-1.5", why: Row },
    { file: `${Shell}reviews/reviews-launch-dialogs.tsx`, match: "rounded-4 border border-border px-1.5", why: "an option of a choice with an accent border when chosen" },
    { file: `${Shell}reviews/reviews-project-mark.tsx`, match: "h-[18px]", why: "a project pill, a mark that opens its project" },
    { file: `${Shell}reviews/reviews-queue.tsx`, match: "rounded-l-4", why: "the left half of a step chip, which has a checkbox on its right" },
];

function allowed(file: string, text: string): boolean {
    return Allowed.some((entry) => entry.file === file && text.includes(entry.match));
}

function sourceFiles(): string[] {
    const files: string[] = [];
    for (const rel of readdirSync(join(Root, "frontend"), { recursive: true }) as string[]) {
        const path = `frontend/${rel.split("\\").join("/")}`;
        if (!/\.tsx?$/.test(path) || /\.test\.tsx?$/.test(path) || path.includes("node_modules")) {
            continue;
        }
        if (!Scanned.some((dir) => path.startsWith(dir)) || path.includes("/build/") || Owners.includes(path)) {
            continue;
        }
        files.push(path);
    }
    return files;
}

const Strings = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;

export type Finding = { file: string; line: number; rule: string; text: string };

const WashHover = /^hover:bg-(hover|surface-2|white\/)/;
const SquareSize = /^(h|w)-(5|6|7|row)$/;

// The rule a string of classes breaks, or null.
export function recipeBroken(text: string): string | null {
    const tokens = text.split(/\s+/).filter((t) => t !== "");
    if (tokens.length < 3) {
        return null;
    }
    const has = (re: RegExp) => tokens.some((t) => re.test(t));
    if (has(/^molten-btn(-(warning|destructive|secondary|ghost|outline|link|icon|wave|sm|md))?$/)) {
        return "writes a molten-btn class: use MoltenButton";
    }
    if (!has(/^cursor-pointer$/)) {
        return null;
    }
    const wash = has(WashHover);
    const row = has(/^(w-full|text-left|justify-between)$/);
    if (has(/^border-(border|line|line-strong)$/) && wash && has(/^px-/)) {
        return "writes a bordered secondary button: use MoltenButton variant=secondary";
    }
    if (wash && has(/^hover:text-primary$/) && has(/^px-/) && !row) {
        return "writes a ghost button: use MoltenButton variant=ghost";
    }
    const square = tokens.filter((t) => SquareSize.test(t)).length;
    if (square >= 2 && wash && has(/^justify-center$/)) {
        return "writes an icon button: use MoltenButton variant=icon";
    }
    return null;
}

const ConstantName = /^(?:export )?const (\w*Button(?:Class(?:es)?)?|ActionPrimaryClass|ActionSecondaryClass|ActionRunningClass|RowButtonClass) =\s*(?:cn\(\s*)?["'`]/gm;

function findings(files: string[]): Finding[] {
    const found: Finding[] = [];
    for (const file of files) {
        const text = readFileSync(join(Root, file), "utf8");
        const lineOf = (index: number) => text.slice(0, index).split("\n").length;
        for (const m of text.matchAll(Strings)) {
            const literal = m[1] ?? m[2] ?? m[3] ?? "";
            const rule = recipeBroken(literal);
            if (rule != null && !allowed(file, literal)) {
                found.push({ file, line: lineOf(m.index), rule, text: literal.slice(0, 90) });
            }
        }
        for (const m of text.matchAll(ConstantName)) {
            if (allowed(file, m[1])) {
                continue;
            }
            found.push({
                file,
                line: lineOf(m.index),
                rule: `keeps a local button constant (${m[1]}): use MoltenButton`,
                text: m[0].slice(0, 90),
            });
        }
    }
    return found;
}

// Scanned while the file is collected: collection has no timeout, and a loaded machine stretches a scan.
const Files = sourceFiles();
const Found = findings(Files);

describe("one MoltenButton for every button (#2639)", () => {
    it("scans MoltenTerm's own surfaces", () => {
        expect(Files.length).toBeGreaterThan(200);
        expect(Files).toContain("frontend/moltenterm-shell/dialog-frame.tsx");
    });

    it("writes no molten-btn class, no bordered secondary, ghost or icon button recipe and no local button constant", () => {
        expect(Found.map((f) => `${f.file}:${f.line} ${f.rule}: ${f.text}`)).toEqual([]);
    });

    it("folds the mission's secondary and row buttons into the kit", () => {
        const sources = Files.map((f) => readFileSync(join(Root, f), "utf8")).join("\n");
        expect(sources).not.toMatch(/\b(ActionSecondaryClass|RowButtonClass)\b/);
    });

    it("draws a dialog's close button as an icon MoltenButton", () => {
        const dialog = readFileSync(join(Root, "frontend/moltenterm-shell/dialog-frame.tsx"), "utf8");
        expect(dialog).toMatch(/<MoltenButton[^>]*variant="icon"/);
    });

    it("draws the companion's tools through BlockTool, never a raw mt-cb-tool button", () => {
        const raw = Files.filter((f) => f.startsWith("frontend/moltenterm-shell/companion/"))
            .filter((f) => f !== "frontend/moltenterm-shell/companion/companion-block.tsx")
            .filter((f) => /["'`][^"'`]*\bmt-cb-tool\b(?!-)[^"'`]*["'`]/.test(readFileSync(join(Root, f), "utf8")));
        expect(raw).toEqual([]);
    });

    it("gives the two molten fills a wave and the other variants none, whatever the surface", () => {
        const kit = readFileSync(join(Root, "frontend/moltenterm-shell/suite/button.tsx"), "utf8");
        expect(kit).toMatch(/WaveVariants = new Set<MoltenButtonVariant>\(\["primary", "warning"\]\)/);
    });

    it("recognises the recipes it forbids", () => {
        expect(recipeBroken("molten-btn cursor-pointer rounded-6 px-3 py-1.5 text-12")).not.toBeNull();
        expect(
            recipeBroken(
                "cursor-pointer rounded-6 border border-border px-3 py-1.5 text-12 text-secondary hover:bg-hover hover:text-primary"
            )
        ).not.toBeNull();
        expect(
            recipeBroken("cursor-pointer rounded-4 px-3 py-1.5 text-12 text-secondary hover:bg-hover hover:text-primary")
        ).not.toBeNull();
        expect(
            recipeBroken(
                "flex h-6 w-6 cursor-pointer items-center justify-center rounded-6 text-muted hover:bg-surface-2 hover:text-primary"
            )
        ).not.toBeNull();
    });

    it("leaves a menu row and a plain layout string alone", () => {
        expect(
            recipeBroken(
                "flex w-full cursor-pointer items-center gap-2 rounded-6 px-2 py-1.5 text-left text-12 text-secondary hover:bg-white/[0.06] hover:text-primary"
            )
        ).toBeNull();
        expect(recipeBroken("flex min-w-0 items-center gap-2 px-3 py-1.5")).toBeNull();
    });
});
