// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Selected = the rounded liseré (DS-SHELL-156, FR-SHELL-114, FR-SHELL-125 AC16, #2189): the selected one among siblings
// (a tab, a segment of a track, a section's entry, a view's tile or row) carries the carpet strip's inset line, defined
// once in moltenterm-shell.css. The guard reads the sources: a second definition of the line fails, so does a straight
// bar left on a selected element, and so does a listed surface that stops taking the shared line. An exception goes in
// the allow-list below with its reason. The agent card of the side panel is the one other kind (#2908, DS-SHELL-160): a
// person, not a sibling view, chosen by its raised card and the ring round its portrait, never by the liseré.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const ShellCss = "frontend/moltenterm-shell/moltenterm-shell.css";

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

function sourceFiles(pattern: RegExp): string[] {
    const files: string[] = [];
    for (const rel of readdirSync(join(Root, "frontend"), { recursive: true }) as string[]) {
        const path = `frontend/${rel.split("\\").join("/")}`;
        if (!pattern.test(path) || /\.test\.tsx?$/.test(path) || path.includes("node_modules")) {
            continue;
        }
        files.push(path);
    }
    return files;
}

// The bodies of the rules that end on `selector` (alone or last of a list), joined.
function ruleBody(css: string, selector: string): string {
    const escaped = selector.replace(/[.()[\]>:*+~=",-]/g, "\\$&");
    return [...css.matchAll(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join("\n");
}

// Surfaces that draw the selected state in CSS take the token itself: file → [selector, token it must hold].
export const CssSurfaces: [string, string, string][] = [
    ["frontend/moltenterm-shell/view360/radar.css", ".mt-strip-tab[data-focus]", "--mt-strip-line: var(--mt-selected-line);"],
    ["frontend/moltenterm-shell/sidebar/sidebar.css", ".mt-sb-selected", "var(--mt-selected-line),"],
    ["frontend/moltenterm-shell/library/library.css", ".mt-lib-ni.is-on", "box-shadow: var(--mt-selected-line-action);"],
    ["frontend/moltenterm-shell/library/library.css", ".mt-lib-tile.is-on", "var(--mt-selected-line),"],
    ["frontend/moltenterm-shell/library/library.css", '.mt-lib-set[aria-current="true"]', "var(--mt-selected-line-action),"],
    ["frontend/moltenterm-shell/library/library.css", ".mt-lib-mrow.is-on", "box-shadow: var(--mt-selected-line);"],
    ["frontend/moltenterm-shell/tab-bar.css", ".tab.molten-tab.active .tab-inner", "box-shadow: var(--mt-selected-line);"],
];

// Surfaces that draw it in a class string take the shared class: file → [classes, one of which it must hold].
export const ClassSurfaces: [string, string[]][] = [
    ["frontend/moltenterm-shell/library/materials-section.tsx", ["mt-selected-action"]],
    ["frontend/moltenterm-shell/sidebar/sidebar-tiles.tsx", ["mt-sb-selected", "mt-selected "]],
    ["frontend/moltenterm-shell/sidebar/sidebar-views.tsx", ["mt-sb-selected", "mt-selected "]],
    ["frontend/moltenterm-shell/sidebar/sidebar-top-row.tsx", ["mt-sb-selected", "mt-selected "]],
    ["frontend/moltenterm-shell/contexts/ribbon-menu.tsx", ['"mt-selected"']],
    ["frontend/moltenterm-shell/contexts/manage-contexts.tsx", ["mt-selected-action"]],
    ["frontend/moltenterm-shell/workspace-views/workspace-views-settings.tsx", ["mt-sb-selected"]],
    ["frontend/moltenterm-shell/settings/settings-screen.tsx", ["mt-selected-action"]],
    ["frontend/moltenterm-shell/browser/version-card.tsx", ["mt-selected-action"]],
    ["frontend/moltenterm-shell/browser/annotate-toolbar.tsx", ["mt-selected-action"]],
    ["frontend/moltenterm-shell/browser/annotate-review.tsx", ["mt-selected-action"]],
    ["frontend/moltenterm-shell/brainstorm/brainstorm-launch.tsx", ["mt-selected-action"]],
    ["frontend/builder/builder-apppanel.tsx", ["mt-selected-action"]],
];

// A pseudo-element bar on a selected element, or a coloured bottom border: the straight marks the liseré replaced.
export const StraightBarPattern = /\b(?:before|after):(?:bg-accent|bg-\(--mt-(?:action|place)\))|\bborder-b-2\b[^"'`]*\bborder-accent\b/;

// file → why its bar is not the mark of a selected tab-like element.
export const StraightBarAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/rail-tools.tsx":
        "the legacy rail's tool is a pressed toggle (aria-pressed: its flyout is open), not one of a set of siblings; the rail shows with the sidebar off",
};

const OwnInsetLine = /inset 0 -2px 0|inset_0_-2px_0|inset 0 calc\(-1 \* 2px\)/;

// The agent card of the side panel (#2908): its stylesheet and the sources that draw it, which carry no liseré, and the
// only stylesheet that draws the ring (the shell's own css defines the token).
export const AgentCardCss = "frontend/moltenterm-shell/sidebar/sidebar-agents.css";
export const AgentCardSources = [
    AgentCardCss,
    "frontend/moltenterm-shell/sidebar/sidebar-agents.tsx",
    "frontend/moltenterm-shell/sidebar/sidebar-agent-card.tsx",
];
const SelectedRing = "--mt-selected-ring";
// The liseré in any of its forms: the line tokens, the shared classes (a class list or a selector).
export const SelectedLineUse = /--mt-selected-line|(?<![\w-])mt-selected(?:-action)?(?![\w-])/;

// All the guards below read every source of the frontend. They are read in one pass, here, while the file is collected:
// collection has no timeout, and a loaded machine stretches this I/O-bound scan past a test's 5 s (#2274). The tests only
// read the results.
function scanSources(): { ownLine: string[]; straightBar: string[]; ring: string[] } {
    const ownLine: string[] = [];
    const straightBar: string[] = [];
    const ring: string[] = [];
    for (const path of sourceFiles(/\.(css|scss|ts|tsx)$/)) {
        const code = read(path);
        if (path !== ShellCss && OwnInsetLine.test(code)) {
            ownLine.push(path);
        }
        if (/\.tsx?$/.test(path) && StraightBarPattern.test(code) && StraightBarAllowed[path] == null) {
            straightBar.push(path);
        }
        if (code.includes(SelectedRing)) {
            ring.push(path);
        }
    }
    return { ownLine, straightBar, ring };
}

const Scan = scanSources();

describe("the selected liseré is defined once (DS-SHELL-156)", () => {
    const shell = read(ShellCss);

    it("holds the two lines and the two classes in moltenterm-shell.css", () => {
        expect(shell).toContain("--mt-selected-line: inset 0 -2px 0 var(--mt-place);");
        expect(shell).toContain("--mt-selected-line-action: inset 0 -2px 0 var(--mt-action);");
        expect(ruleBody(shell, ":where(.mt-selected)")).toContain("box-shadow: var(--mt-selected-line);");
        expect(ruleBody(shell, ":where(.mt-selected-action)")).toContain("box-shadow: var(--mt-selected-line-action);");
    });

    it("is written nowhere else: no surface draws its own inset line along a bottom edge", () => {
        expect(Scan.ownLine).toEqual([]);
    });
});

describe("every selected tab-like surface takes the shared line", () => {
    it.each(CssSurfaces)("%s: %s", (file, selector, token) => {
        const body = ruleBody(read(file), selector);
        expect(body, `${selector} has no rule in ${file}`).not.toBe("");
        expect(body).toContain(token);
    });

    it.each(ClassSurfaces)("%s takes the shared class", (file, classes) => {
        const code = read(file);
        expect(classes.some((cls) => code.includes(cls)), `${file} lost ${classes.join(" or ")}`).toBe(true);
    });

    it("keeps the sidebar's tile in one place: the old bar under it is gone", () => {
        const sidebarCss = read("frontend/moltenterm-shell/sidebar/sidebar.css");
        const sidebar = read("frontend/moltenterm-shell/sidebar/sidebar-tiles.tsx");
        expect(sidebarCss).not.toContain("mt-sb-tile-place");
        expect(sidebar).not.toContain("mt-sb-tile-place");
    });
});

// The suite's segmented control (#2644) is the one track of segments: its chosen segment takes the app's selected line
// through the --df-selected-line slot, which tokens.css maps onto the action liseré. No other surface draws a segment.
describe("the suite's segmented control carries the selected liseré (#2644)", () => {
    it("reads the app's selected line, which tokens.css maps onto the action's", () => {
        const controls = read("frontend/moltenterm-shell/suite/controls.css");
        expect(controls).toMatch(/\.df-seg-btn\[aria-selected="true"\] \{[^}]*box-shadow: var\(--df-selected-line, none\);/);
        expect(read("frontend/moltenterm-shell/tokens.css")).toContain("--df-selected-line: var(--mt-selected-line-action);");
    });
});

// The exception (#2629): a tab in a block's bar (the suite's .df-bar-tab, in the line of a block) is chosen by its fill,
// the same as a hovered button's, and carries no liseré. A tab in a bar is never a place of the workspace, nor a segment
// of a track: it is one of a block's few actions, on the line.
describe("a tab in a block's bar is chosen by its fill, not by the liseré (#2629)", () => {
    const suiteCss = read("frontend/moltenterm-shell/suite/suite.css");

    it("takes the bar's button fill when chosen, and writes no liseré of its own", () => {
        // The hover, pressed and chosen buttons share one rule, a list of selectors.
        const chosen = /[^{}]*\.df-bar-btn\[aria-selected="true"\][^{}]*\{([^}]*)\}/.exec(suiteCss)?.[1] ?? "";
        expect(chosen).toContain("background: color-mix(in srgb, var(--df-text) 12%, transparent);");
        expect(chosen).not.toContain("box-shadow");
        expect(suiteCss).not.toMatch(/\.df-bar[^{]*\{[^}]*--mt-selected-line/);
    });

    it("is marked by no selected class: a block's tabs are the bar's, never mt-selected", () => {
        const tabs = read("frontend/moltenterm-shell/suite/suite.tsx");
        expect(tabs).toContain('className="df-bar-btn df-bar-tab"');
        expect(tabs).not.toMatch(/df-bar-tab[^"]*mt-selected/);
    });
});

// The exception (#2908, DS-SHELL-160): the views and the agents sit one above the other in the side panel, and the same
// mark made an agent read as one more view. An agent card is a person: chosen by its card raised (the e2 elevation on the
// raised surface) and the ring round its portrait, in the action colour, with no liseré. The ring is the agent card's
// alone: a view row, or any other surface, that draws it fails here.
describe("an agent card is chosen by its raised card and the ring (#2908)", () => {
    // The card's own rule carries the selection as a data attribute: aria-current is the head's alone, which the keyboard
    // reaches (one announcement), and the stylesheet reads the outer card's.
    const card = ruleBody(read(AgentCardCss), ".mt-sb-acard[data-current]");
    const portrait = ruleBody(read(AgentCardCss), ".mt-sb-acard[data-current] .mt-sb-portrait::after");

    // #2920: the ring's gap is empty, not painted in a surface's colour, so the card's ground shows there on a themed, tinted
    // or see-through sidebar.
    it("defines the ring once, in the action colour with nothing in its gap, so it follows both themes", () => {
        expect(read(ShellCss)).toContain("--mt-selected-ring: 1.5px solid var(--mt-action);");
        expect(read(ShellCss)).toContain("--mt-selected-ring-reach: 3.5px;");
        expect(read(ShellCss)).not.toMatch(/--mt-selected-ring:[^;]*--mt-surface/);
        expect(read(ShellCss)).toMatch(/:root,\n\.mt-light \[data-mt-dark-surface\] \{[^}]*--mt-action: #[0-9a-f]{6};/);
    });

    it("raises the selected card with a veil under the e2 elevation and puts the ring round its portrait", () => {
        expect(card, "the selected card has no rule").not.toBe("");
        expect(card).toMatch(/background: color-mix\(in srgb, var\(--mt-veil\) \d+%, transparent\);/);
        expect(card).toContain("box-shadow: var(--mt-shadow-e2);");
        expect(portrait, "the selected card's portrait has no ring").not.toBe("");
        expect(portrait).toContain("border: var(--mt-selected-ring);");
        expect(portrait).toContain("inset: calc(-1 * var(--mt-selected-ring-reach));");
    });

    it("keeps the raise while a drag hovers the selected card: the drop marker is added to it, not put in its place", () => {
        for (const side of ["before", "after"]) {
            const drop = ruleBody(read(AgentCardCss), `.mt-sb-acard[data-current].is-drop-${side}`);
            expect(drop, `the selected card has no drop-${side} rule`).toContain("var(--color-accent)");
            expect(drop, `the drop-${side} marker removes the raise`).toContain("var(--mt-shadow-e2)");
        }
    });

    it("draws no liseré: no line token, no mt-selected class, in the card's sources", () => {
        for (const path of AgentCardSources) {
            expect(SelectedLineUse.test(read(path)), `${path} draws the liseré`).toBe(false);
        }
    });

    it("is not among the surfaces that take the shared line", () => {
        expect(CssSurfaces.some(([file]) => file === AgentCardCss)).toBe(false);
        expect(ClassSurfaces.some(([file]) => AgentCardSources.includes(file))).toBe(false);
    });

    it("keeps the ring to the agent card: no other stylesheet or component draws it", () => {
        expect(Scan.ring.sort()).toEqual([AgentCardCss, ShellCss].sort());
    });

    it("recognises the liseré in each of its forms, and not another selected class", () => {
        expect(SelectedLineUse.test("box-shadow: var(--mt-selected-line-action);")).toBe(true);
        expect(SelectedLineUse.test('className="mt-selected bg-veil/15"')).toBe(true);
        expect(SelectedLineUse.test("cn('row', active && 'mt-selected-action')")).toBe(true);
        expect(SelectedLineUse.test("mt-sb-selected")).toBe(false);
        expect(SelectedLineUse.test("border: var(--mt-selected-ring);")).toBe(false);
    });
});

describe("no straight bar marks a selected tab-like element", () => {
    it("leaves no pseudo-element bar or coloured underline outside the allow-list", () => {
        expect(Scan.straightBar).toEqual([]);
    });

    it("keeps every allow-list entry honest: the file still holds the bar it excuses", () => {
        for (const path of Object.keys(StraightBarAllowed)) {
            expect(StraightBarPattern.test(read(path)), `${path} no longer needs its entry`).toBe(true);
        }
    });
});
