// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Small labels (#2645): a state mark, the count on an icon, a short label and a banner are the suite's components
// (suite/labels.tsx), drawn once. The guard reads the sources of the shell and fails when a surface writes one of the
// recipes again: a dot made of a size, `rounded-full` and a state colour, a count badge, a bordered chip, a tinted
// message box, or one of the names the old copies had. An exception goes in the allow-lists below with its reason.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const ShellDirs = ["frontend/moltenterm-shell", "frontend/moltenterm-onboarding"];

// A hand-drawn state dot: a small round box coloured by a state (Wave's bg-success, bg-warning and bg-error, or a heat
// token). A dot of a place colour, of the primary text (an unread mark) or of the current colour is not a state.
const DotHeight = /(?<![\w-])h-(?:1|1\.5|2|2\.5|\[[4-9]px\])(?![\w.-])/;
const DotWidth = /(?<![\w-])w-(?:1|1\.5|2|2\.5|\[[4-9]px\])(?![\w.-])/;
const DotSquare = /(?<![\w-])size-(?:1|1\.5|2|2\.5|\[[4-9]px\])(?![\w.-])/;
const StateFill =
    /(?<![\w-])bg-(?:success|warning|error)(?![\w/-])|bg-(?:\[var\(|\(|\[)--mt-state-(?:ready|blocked|waiting|running|working|error|done|draft|warning)/;
// The count badge of an icon's corner.
const BadgeRecipe = /min-w-\[14px\][^"'`]*leading-\[14px\]|leading-\[14px\][^"'`]*min-w-\[14px\]/;
// A short label: a bordered or washed small box with its padding and a small type, and nothing that makes it a control.
const TagBox = /(?<![\w-])rounded(?:-4|-full)?(?![\w-])/;
const TagPad = /(?<![\w-])px-(?:1|1\.5|2)(?![\w.-])/;
const TagType = /(?<![\w-])text-1[01](?![\w-])/;
const TagEdge = /(?<![\w-])border(?![\w-])|(?<![\w-])bg-(?:hover|surface-2|accent|success|warning|error)\b/;
const Control = /cursor-pointer|hover:|focus|disabled:|molten-btn|\bbutton\b/;
// A box taller than a tag, a block of code or a key, a counter: not a short label.
const NotLabel = /(?<![\w-])py-(?:1|1\.5|2)(?![\w.-])|font-mono|overflow|whitespace-pre|select-text|shadow-|(?<![\w-])(?:h|min-w)-\d/;
// A message box: a border and a wash of a state or the accent, with its padding.
const BoxEdge = /border-(?:error|warning|danger|accent)\/\d+/;
const BoxWash = /(?<![\w:-])bg-(?:error|warning|danger|accent)\/\d+/;
const BoxPad = /(?<![\w-])p[xy]?-\d/;
// What the old copies were called: a component that draws a message box or a dot by hand.
const OldNames = [
    /\bfunction (?:Problem|ErrorLine|PanelProblem|WorkspaceTag)\b/,
    /\b(?:ConnDotClasses|AgentStateDotClasses|BadgeToneClasses|WorstDotClasses)\b/,
    /\bmt-state-mark\b/,
    /\bBlockTagClass\b/,
];

// file -> why a hand-drawn dot is not a state mark.
export const DotAllowed: Record<string, string> = {};

// file -> why a round counter is not a CountBadge.
export const BadgeAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/sidebar/project-chips.tsx":
        "an inline count inside a chip: it has no ring and is not on an icon's corner",
};

// file -> why a bordered small box is not a tag (a control, a title, a hint, a chip in the colour of what carries it).
export const TagAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/worktree-ui.tsx": "WorktreeChip takes the worktree's own colour, not a tone",
    "frontend/moltenterm-shell/file-filter/file-filter-bar.tsx":
        "the set-by chip sits on the filled warning bar and takes the bar's text colour",
    "frontend/moltenterm-shell/sidebar/workspace-sidebar.tsx":
        "the letter chip is a key-like indicator in the main text colour",
    "frontend/moltenterm-shell/mission/release-setup-detect.tsx":
        "ChipClass titles a block of the release setup; the suite's section block replaces it (#2641)",
    "frontend/moltenterm-shell/mission/release-setup-update.tsx": "ChipClass titles a block of the release setup (#2641)",
    "frontend/moltenterm-shell/mission/release-setup-analyse.tsx": "ChipClass titles a block of the release setup (#2641)",
    "frontend/moltenterm-shell/reviews/merged-history-window.tsx":
        "Chip is the base class of the window's button chips (a filter, a link), which are controls",
};

// file -> why a tinted box is not a callout (a selection, a status card, a panel with its own buttons).
export const BoxAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/mission/branch-cleanup.tsx":
        "the confirm panel holds its own destructive buttons, which #2639 migrates",
    "frontend/moltenterm-shell/mission/branch-cleanup-actions.tsx":
        "the confirm panel holds its own destructive buttons, which #2639 migrates",
    "frontend/moltenterm-shell/mission/ci-row-actions.tsx": "a warning panel that holds the action buttons of a row",
    "frontend/moltenterm-shell/mission/release-setup-board.tsx": "the board's change card, an accent-washed card",
    "frontend/moltenterm-shell/mission/release-setup-template.tsx":
        "the chosen place of the template step: a selected option card, not a message",
    "frontend/moltenterm-shell/review/review-validate.tsx":
        "the override box holds the checkbox that overrides the check: a control",
};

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

export function isDot(literal: string): boolean {
    const sized = DotSquare.test(literal) || (DotHeight.test(literal) && DotWidth.test(literal));
    return /rounded-full/.test(literal) && sized && StateFill.test(literal);
}

export function isBadge(literal: string): boolean {
    return BadgeRecipe.test(literal) && /rounded-full/.test(literal);
}

export function isTag(literal: string): boolean {
    return (
        TagBox.test(literal) &&
        TagPad.test(literal) &&
        TagType.test(literal) &&
        TagEdge.test(literal) &&
        !Control.test(literal) &&
        !NotLabel.test(literal)
    );
}

export function isBox(literal: string): boolean {
    return (
        BoxEdge.test(literal) &&
        BoxWash.test(literal) &&
        BoxPad.test(literal) &&
        !Control.test(literal) &&
        !/(?<![\w-])(?:h|min-w)-\d/.test(literal)
    );
}

type Scan = { path: string; dots: number; badges: number; tags: number; boxes: number; names: string[] };

function scanFile(path: string): Scan {
    const src = readFileSync(join(Root, path), "utf8");
    const own = literals(src);
    return {
        path,
        dots: own.filter(isDot).length,
        badges: own.filter(isBadge).length,
        tags: own.filter(isTag).length,
        boxes: own.filter(isBox).length,
        names: OldNames.filter((re) => re.test(src)).map((re) => re.source),
    };
}

describe("small labels are the suite's components (#2645)", () => {
    // Scanned while the file is collected: collection has no timeout, and a loaded machine stretches this CPU-bound work
    // past a test's 5 s. The tests below only read the results.
    const scans = sourceFiles().map(scanFile);
    const offenders = (key: keyof Omit<Scan, "path" | "names">, allowed: Record<string, string>) =>
        scans.filter((s) => s[key] > 0 && allowed[s.path] == null).map((s) => `${s.path} (${s[key]})`);

    it("reads a hand-drawn dot, a badge, a chip and a box, and not a control or a selection", () => {
        expect(isDot('inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-success')).toBe(true);
        expect(isDot('h-[6px] w-[6px] rounded-full bg-[var(--mt-state-waiting)]')).toBe(true);
        expect(isDot("h-2 w-2 rounded-full bg-primary ring-2")).toBe(false);
        expect(isDot("h-2 w-2 rounded-full bg-(--mt-place)")).toBe(false);
        expect(isDot("h-full rounded-full bg-success")).toBe(false);
        expect(isBadge("absolute min-w-[14px] rounded-full px-[3px] text-11 leading-[14px] font-semibold")).toBe(true);
        expect(isTag("rounded-4 border border-border px-1 text-11 text-muted")).toBe(true);
        expect(isTag("rounded-full border border-success/50 px-1.5 text-11 leading-4 text-success")).toBe(true);
        expect(isTag("cursor-pointer rounded-4 border border-border px-1.5 text-11 hover:bg-hover")).toBe(false);
        expect(isTag("inline-flex h-4 min-w-4 rounded-4 border border-accent/50 px-1 text-10")).toBe(false);
        expect(isBox("rounded-4 border border-error/40 bg-error/10 px-3 py-2 text-12 text-danger")).toBe(true);
        expect(isBox("rounded-4 border border-warning/40 bg-warning/10 px-2 py-1.5")).toBe(true);
        expect(isBox("border-accent/60 bg-accent/10")).toBe(false);
        expect(isBox("cursor-pointer rounded-6 border border-error/60 bg-error/15 px-3 py-1 hover:bg-error/25")).toBe(
            false
        );
    });

    it("draws no state dot by hand: it is a StateMark", () => {
        expect(offenders("dots", DotAllowed)).toEqual([]);
    });

    it("draws no count badge by hand: it is a CountBadge", () => {
        expect(offenders("badges", BadgeAllowed)).toEqual([]);
    });

    it("draws no tag by hand: it is a Tag", () => {
        expect(offenders("tags", TagAllowed)).toEqual([]);
    });

    it("draws no message box by hand: it is a Callout", () => {
        expect(offenders("boxes", BoxAllowed)).toEqual([]);
    });

    it("keeps none of the old copies: Problem, ErrorLine, PanelProblem, WorkspaceTag, the dot tables", () => {
        expect(scans.filter((s) => s.names.length > 0).map((s) => `${s.path}: ${s.names.join(", ")}`)).toEqual([]);
    });

    it("keeps every allow-list entry honest: the file still has what it is excused for", () => {
        const stale = (key: keyof Omit<Scan, "path" | "names">, allowed: Record<string, string>) =>
            Object.keys(allowed).filter((path) => (scans.find((s) => s.path === path)?.[key] ?? 0) === 0);
        expect(stale("dots", DotAllowed)).toEqual([]);
        expect(stale("badges", BadgeAllowed)).toEqual([]);
        expect(stale("tags", TagAllowed)).toEqual([]);
        expect(stale("boxes", BoxAllowed)).toEqual([]);
    });
});

describe("the surfaces the audit names draw their labels with the kit (#2645)", () => {
    const read = (path: string) => readFileSync(join(Root, path), "utf8");
    const Uses: Record<string, string[]> = {
        "frontend/moltenterm-shell/rail-tools.tsx": ["CountBadge"],
        "frontend/moltenterm-shell/reviews/reviews-rail-badge.tsx": ["CountBadge"],
        "frontend/moltenterm-shell/settings/settings-scope.tsx": ["BlockCount"],
        "frontend/moltenterm-shell/state-mark.tsx": ["StatusDot"],
        "frontend/moltenterm-shell/sessions/sessions-view.tsx": ["StateMark", "Tag"],
        "frontend/moltenterm-shell/boss/brokk-rows-panels.tsx": ["StateMark", "Callout"],
        "frontend/moltenterm-shell/agent-info/agent-info-window.tsx": ["StateMark"],
        "frontend/moltenterm-shell/project/overview-cards.tsx": ["StateMark"],
        "frontend/moltenterm-shell/mission/cicd-panels.tsx": ["Tag", "Callout"],
        "frontend/moltenterm-shell/reviews/reviews-view.tsx": ["Callout"],
        "frontend/moltenterm-shell/review/review-publish-sheet.tsx": ["Callout"],
        "frontend/moltenterm-shell/settings/settings-secrets.tsx": ["Callout"],
        "frontend/moltenterm-shell/mission/release-setup-prepared.tsx": ["Tag", "Callout"],
    };

    it.each(Object.entries(Uses))("%s uses %s", (path, names) => {
        const src = read(path);
        for (const name of names) {
            expect(src, name).toMatch(new RegExp(`\\b${name}\\b`));
        }
    });

    it("has one workspace chip: WorkspaceTag is gone", () => {
        expect(() => readFileSync(join(Root, "frontend/moltenterm-shell/boss/brokk-workspace-tag.tsx"), "utf8")).not.toThrow();
        expect(read("frontend/moltenterm-shell/boss/brokk-workspace-tag.tsx")).not.toMatch(/export function WorkspaceTag\b/);
    });

    it("draws the count pill once: .df-count, with BlockTag and BlockScopeTag built on BlockCount", () => {
        const scope = read("frontend/moltenterm-shell/settings/settings-scope.tsx");
        expect(scope).toMatch(/export function BlockTag[\s\S]*<BlockCount/);
        expect(scope).toMatch(/export function BlockScopeTag[\s\S]*<BlockCount/);
        expect(scope).not.toContain("rounded-full");
    });
});
