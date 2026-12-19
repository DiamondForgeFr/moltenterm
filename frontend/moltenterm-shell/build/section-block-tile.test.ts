// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The app's one icon tile (#2611, "Section blocks" in AGENTS.md): a block's icon tile (.df-icon-tile, the companion's
// included since #2640) and a page header's (.mt-icon-tile) are brass, each painted from the four --df-tile-* slots that
// tokens.css writes once, in both themes. The guard reads the sources: a stylesheet that recolours a tile on its own
// fails, so does a second copy of the recipe, and so does a component that draws a tile of its own. An exception goes in
// the allow-lists below with its reason.

import { generate, parse, walk } from "css-tree";
import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const TokensCss = "frontend/moltenterm-shell/tokens.css";
const SuiteCss = "frontend/moltenterm-shell/suite/suite.css";
const CompanionCss = "frontend/moltenterm-shell/companion/companion-dashboard.css";

export const TileSlots = ["--df-tile-edge", "--df-tile-from", "--df-tile-to", "--df-tile-fg"];

// The tile classes. Each is painted by exactly one rule, listed in PaintRules, from the slots.
export const TileClasses = ["df-icon-tile", "mt-icon-tile"];

// file → the selector of its tile's paint rule.
export const PaintRules: [string, string][] = [
    [SuiteCss, ".df-icon-tile"],
    [TokensCss, ".mt-icon-tile"],
];

// What recolours an element: a fill, a border colour, the text colour, a glyph's paint, a shadow or a filter, and the
// accent and the slots a tile is painted from.
const Recolours =
    /^(?:background(?:-color|-image)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|color|fill|stroke|box-shadow|filter|--df-accent(?:-fg|-ink)?|--df-tile-(?:edge|from|to|fg))$/;

// Class → the files that may name it in markup (draw it, or look it up), each with its reason.
export const MarkupOwners: Record<string, Record<string, string>> = {
    "df-icon-tile": { "frontend/moltenterm-shell/suite/suite.tsx": "BlockTile draws it, for SectionBlock and CompanionBlock" },
    "mt-icon-tile": { "frontend/moltenterm-shell/settings/settings-page.tsx": "PageHeader's icon" },
};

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

export type Rule = {
    file: string;
    selector: string;
    // The tile classes the selector names outside a :has(), :not() or :is() (a rule about a block that has a tile is not
    // a rule about the tile).
    tileClasses: string[];
    // The selector's subject is a pseudo-element: a ring or a badge drawn on a tile, not the tile.
    onPseudoElement: boolean;
    declarations: Map<string, string>;
};

// Every rule of a stylesheet, flattened out of its @layer and @media blocks, one entry per selector of a list.
export function rulesOf(file: string, css: string): Rule[] {
    const rules: Rule[] = [];
    walk(parse(css), {
        visit: "Rule",
        enter(node) {
            if (node.prelude.type !== "SelectorList") {
                return;
            }
            const declarations = new Map<string, string>();
            node.block.children.forEach((child) => {
                if (child.type === "Declaration") {
                    declarations.set(child.property, generate(child.value).trim());
                }
            });
            node.prelude.children.forEach((selector) => {
                if (selector.type !== "Selector") {
                    return;
                }
                const parts = selector.children.toArray();
                const subject = parts.slice(parts.map((p) => p.type).lastIndexOf("Combinator") + 1);
                rules.push({
                    file,
                    selector: generate(selector),
                    tileClasses: parts.flatMap((p) => (p.type === "ClassSelector" && TileClasses.includes(p.name) ? [p.name] : [])),
                    onPseudoElement: subject.some((p) => p.type === "PseudoElementSelector"),
                    declarations,
                });
            });
        },
    });
    return rules;
}

// The rules that set a colour on a tile, or inside one, other than the tiles' own paint rules.
export function recoloured(rules: Rule[]): string[] {
    const found: string[] = [];
    for (const rule of rules) {
        if (rule.tileClasses.length === 0 || rule.onPseudoElement) {
            continue;
        }
        if (PaintRules.some(([file, selector]) => file === rule.file && selector === rule.selector)) {
            continue;
        }
        const set = [...rule.declarations.keys()].filter((property) => Recolours.test(property));
        if (set.length > 0) {
            found.push(`${rule.file}: ${rule.selector} sets ${set.join(", ")}`);
        }
    }
    return found;
}

function ruleOf(file: string, selector: string): Rule {
    const rule = rulesOf(file, read(file)).find((r) => r.selector === selector);
    expect(rule, `${selector} has no rule in ${file}`).toBeDefined();
    return rule;
}

// The rule of a selector whatever the spacing of its combinators: the generator's choice, not the stylesheet's.
function ruleLike(file: string, selector: string): Rule {
    const bare = (text: string) => text.replace(/\s+/g, "");
    const rule = rulesOf(file, read(file)).find((r) => bare(r.selector) === bare(selector));
    expect(rule, `${selector} has no rule in ${file}`).toBeDefined();
    return rule;
}

// Read while the file is collected: collection has no timeout, and a loaded machine stretches a whole-tree scan past a
// test's 5 s (#2274). The tests only read the results.
function scan() {
    const rules = sourceFiles(/\.css$/).flatMap((file) => rulesOf(file, read(file)));
    const slotWriters = Object.fromEntries(TileSlots.map((slot) => [slot, new Set<string>()]));
    for (const rule of rules) {
        for (const slot of TileSlots) {
            if (rule.declarations.has(slot)) {
                slotWriters[slot].add(rule.file);
            }
        }
    }
    const markup: string[] = [];
    const heatNamed: string[] = [];
    const hostMarks: string[] = [];
    // A class list that makes an element a host of blocks and gives it a fill of its own (#2675).
    const hostFills: string[] = [];
    for (const path of sourceFiles(/\.tsx$/)) {
        const code = read(path);
        for (const cls of code.match(/["'`][^"'`]*\bdf-tile-room\b[^"'`]*["'`]/g) ?? []) {
            if (/(?:^|[\s"'`])bg-/.test(cls)) {
                hostFills.push(`${path}: ${cls}`);
            }
        }
        if (/--df-host\b|--mt-cdash-halo/.test(code)) {
            hostMarks.push(path);
        }
        for (const cls of TileClasses) {
            if (new RegExp(`["'\`\\s]${cls}(?=["'\`\\s])`).test(code) && MarkupOwners[cls][path] == null) {
                markup.push(`${path} names ${cls}`);
            }
        }
        if (code.includes("data-tile-heat")) {
            heatNamed.push(path);
        }
    }
    return { rules, slotWriters, recoloured: recoloured(rules), markup, heatNamed, hostMarks, hostFills };
}

const Scan = scan();

describe("the icon tile's recipe is written once (#2611)", () => {
    // The rule that writes the slots: the root block, which also serves a dark panel in the light theme and a block that
    // stands for a state (#2613).
    const writer = Scan.rules.find((r) => r.file === TokensCss && r.declarations.has("--df-tile-edge"));

    it("lives in tokens.css, in the block that also serves a dark panel in the light theme and a block with a heat", () => {
        expect(writer, "tokens.css writes no --df-tile-edge").toBeDefined();
        expect(Scan.rules.filter((r) => r.file === TokensCss && r.declarations.has("--df-tile-edge")).map((r) => r.selector)).toEqual([
            ":root",
            ".mt-light [data-mt-dark-surface]",
            "[data-tile-heat]",
        ]);
        for (const slot of TileSlots) {
            expect(writer.declarations.has(slot), `${slot} is not written with the others`).toBe(true);
        }
    });

    it("is written by no other stylesheet but the kit's own default for the text colour", () => {
        for (const slot of TileSlots) {
            const files = [...Scan.slotWriters[slot]].filter((f) => !(f === SuiteCss && slot === "--df-tile-fg"));
            expect(files, slot).toEqual([TokensCss]);
        }
        // The kit's default is Notulia's white, under :where() so any app rule wins.
        expect(ruleOf(SuiteCss, ":where(:root)").declarations.get("--df-tile-fg")).toBe("#ffffff");
    });

    it("is the heat scale's running colour over the surfaces, never a colour of its own", () => {
        for (const slot of TileSlots) {
            const value = writer.declarations.get(slot);
            expect(value, slot).toContain("var(--mt-state-running)");
            expect(value, slot).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(|hsla?\(/i);
        }
    });

    it("takes its colour from --df-tile-heat, which falls back to the running colour and is set from the heat scale only (#2613)", () => {
        for (const slot of TileSlots) {
            expect(writer.declarations.get(slot), slot).toContain("var(--df-tile-heat, var(--mt-state-running))");
        }
        const heats = Scan.rules.filter((r) => r.declarations.has("--df-tile-heat"));
        expect(heats.length).toBeGreaterThan(0);
        for (const rule of heats) {
            expect(rule.file, rule.selector).toBe(TokensCss);
            expect(rule.selector, "a heat is a state of the block, never a tile's own rule").toMatch(/^\[data-tile-heat="[a-z]+"\]$/);
            expect([...rule.declarations.keys()]).toEqual(["--df-tile-heat"]);
            expect(rule.declarations.get("--df-tile-heat")).toMatch(/^var\(--mt-state-(?:running|waiting|blocked)\)$/);
        }
    });

    it("is not the chips' neutral wash: the grey override reaches the chip alone", () => {
        const chip = Scan.rules.filter((r) => r.file === TokensCss && r.selector.includes(".df-chip"));
        expect(chip.map((r) => r.selector)).toEqual([".df-chip"]);
        expect(chip[0].declarations.has("--df-accent")).toBe(true);
        for (const rule of Scan.rules) {
            if (rule.file === TokensCss && rule.tileClasses.includes("df-icon-tile")) {
                expect([...rule.declarations.keys()]).toEqual(["--df-tile-ring"]);
            }
        }
    });
});

describe("every tile is painted from the slots", () => {
    it.each(PaintRules)("%s: %s", (file, selector) => {
        const rule = ruleOf(file, selector);
        expect(rule.declarations.get("border")).toContain("var(--df-tile-edge");
        expect(rule.declarations.get("background")).toContain("var(--df-tile-from");
        expect(rule.declarations.get("background")).toContain("var(--df-tile-to");
        expect(rule.declarations.get("color")).toContain("var(--df-tile-fg");
        for (const property of ["border", "background", "color"]) {
            expect(rule.declarations.get(property), `${selector} ${property}`).not.toMatch(/--mt-state-running|#[0-9a-f]{3,8}\b/i);
        }
    });

    it("names the overhang a surface that hosts blocks leaves room for, and the class that does", () => {
        expect(ruleOf(SuiteCss, ":where(:root)").declarations.get("--df-tile-overhang")).toBe("calc(-1 * var(--df-tile-offset) - 1px)");
        expect(ruleOf(SuiteCss, ".df-tile-room").declarations.get("padding-inline")).toBe(
            "calc(var(--df-tile-overhang) + var(--df-tile-room, 12px))"
        );
    });
});

describe("no stylesheet recolours a tile on its own", () => {
    it("sets no colour on a tile or inside one, outside the three paint rules", () => {
        expect(Scan.recoloured).toEqual([]);
    });

    it.each([
        [".df-block .df-icon-tile { background: red; }", 1],
        [".df-block .df-icon-tile svg { color: red; }", 1],
        [".df-chip, .df-icon-tile { --df-accent: grey; }", 1],
        [".mt-icon-tile { border-color: red; }", 1],
        [".mt-cb > .df-icon-tile { background: red; }", 1],
        [".df-block > .df-icon-tile { --df-tile-from: red; }", 1],
        [".df-block:has(> .df-icon-tile) { background: red; }", 0],
        [".df-icon-tile { --df-tile-ring: 0 0 0 0 transparent; }", 0],
        [".df-icon-tile > svg { width: 1em; }", 0],
        [".mt-cb > .df-icon-tile { z-index: 3; }", 0],
        [".mt-cb > .df-icon-tile[data-pressing]::after { background: red; }", 0],
    ])("reads %s as %i recolouring rule(s)", (css, count) => {
        expect(recoloured(rulesOf("x.css", css))).toHaveLength(count);
    });
});

describe("no component draws its own icon tile", () => {
    it("names the tile classes only where they are drawn or looked up", () => {
        expect(Scan.markup).toEqual([]);
    });

    it("keeps every allow-list entry honest: the file still names its class", () => {
        for (const [cls, files] of Object.entries(MarkupOwners)) {
            for (const file of Object.keys(files)) {
                expect(read(file).includes(cls), `${file} no longer names ${cls}`).toBe(true);
            }
        }
    });

    it("draws the settings page header's icon with the shared tile, not a fill of its own", () => {
        const page = read("frontend/moltenterm-shell/settings/settings-page.tsx");
        expect(page.includes("mt-icon-tile"), "PageHeader lost the shared tile").toBe(true);
        expect(/h-8 w-8[^"]*bg-surface-2/.test(page), "PageHeader draws a fill of its own").toBe(false);
    });
});

describe("a block's heat is the band's alone, and the portrait of a failed agent has it too (#2613, #2091)", () => {
    // file → why it may carry data-tile-heat.
    const HeatOwners: Record<string, string> = {
        "frontend/moltenterm-shell/agent-queue/agent-mini.tsx": "a failed agent's portrait in Brokk's Agents panel takes the blocked state (#2091)",
        "frontend/moltenterm-shell/project/running-band-view.tsx": "the Project's In progress band takes its hottest row's state",
    };

    it("names data-tile-heat only where a block stands for a state", () => {
        expect(Scan.heatNamed).toEqual(Object.keys(HeatOwners));
    });
});

describe("surfaces that host blocks leave room for the tiles", () => {
    // file → what it must carry: the popover, the suite dialog's body, the settings page and the Project view's content pad by
    // the overhang.
    it.each([
        ["frontend/moltenterm-shell/browser/bookmark-popover.tsx", "molten-bm-popover df-tile-room"],
        ["frontend/moltenterm-shell/dialog-frame.tsx", "df-tile-room [--df-tile-room:9px]"],
        ["frontend/moltenterm-shell/settings/settings-page.tsx", "df-tile-room flex w-full"],
        ["frontend/moltenterm-shell/project/project-view.tsx", "df-tile-room flex flex-col gap-3 py-3"],
        ["frontend/moltenterm-shell/reviews/reviews-view.tsx", "df-tile-room relative flex min-h-0 flex-1 flex-col"],
        ["frontend/moltenterm-shell/reviews/reviews-projects.tsx", "df-tile-room flex min-h-0 flex-1 flex-col"],
        ["frontend/moltenterm-shell/library/agents-section.tsx", "mt-lib-agpage df-tile-room"],
        ["frontend/moltenterm-shell/library/features-in-test-section.tsx", "mt-lib-agpage df-tile-room"],
    ])("%s carries %s", (file, classes) => {
        expect(read(file).includes(classes), `${file} lost ${classes}`).toBe(true);
    });

    it.each([
        ["frontend/moltenterm-shell/browser/bookmark-popover.tsx", /molten-bm-popover[^"]*\bpx-\d/],
        ["frontend/moltenterm-shell/dialog-frame.tsx", /df-tile-room[^"]*\bpx-\d/],
        ["frontend/moltenterm-shell/settings/settings-page.tsx", /df-tile-room[^"]*\bpx-\d/],
        ["frontend/moltenterm-shell/project/project-view.tsx", /df-tile-room[^"]*\bpx-\d/],
        ["frontend/moltenterm-shell/reviews/reviews-view.tsx", /df-tile-room[^"]*\bpx-\d/],
        ["frontend/moltenterm-shell/reviews/reviews-projects.tsx", /df-tile-room[^"]*\bpx-\d/],
        ["frontend/moltenterm-shell/library/agents-section.tsx", /df-tile-room[^"]*\bpx-\d/],
    ])("%s keeps a side padding of its own off the same element, which would win over the room", (file, ownPadding) => {
        expect(ownPadding.test(read(file)), `${file} pads its sides itself`).toBe(false);
    });
});

// #2675: a block rises from its host. The host's ground and the block's fill come from the kit's slots (--df-ground,
// --df-surface), the host's ground a step below the fill in every theme, as Settings shows it: a sheet painted in the
// block's colour (Manage contexts on the dialog's raised surface, white on white in light) loses the gutter cut round the
// tile, the chip and the pill, and the block's top.
const HostThemes: [string, string][] = [
    ["dark", ":root"],
    ["light", ":root.mt-light"],
    ["a dark panel in light", ":root.mt-light [data-mt-dark-surface]"],
];

// The slot's token in tokens.css's suite mapping, then its colour in a theme's rule (the theme first, the dark root under).
function tokenColour(slot: string, theme: string): string {
    const rules = rulesOf(TokensCss, read(TokensCss));
    const mapping = rules.find((r) => r.selector === ":root" && r.declarations.has(slot));
    const token = mapping?.declarations.get(slot)?.match(/^var\((--mt-[a-z0-9-]+)\)$/)?.[1];
    expect(token, `${slot} is not mapped to one --mt-* token in tokens.css`).toBeDefined();
    for (const selector of [theme, ":root"]) {
        const value = rules
            .filter((r) => r.selector === selector)
            .map((r) => r.declarations.get(token))
            .find((v) => v != null);
        if (value != null) {
            return value.toLowerCase();
        }
    }
    throw new Error(`${token} has no colour for ${theme}`);
}

function luminance(hex: string): number {
    const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/);
    expect(m, `${hex} is not a #rrggbb colour`).not.toBeNull();
    const [r, g, b] = m.slice(1).map((h) => {
        const c = parseInt(h, 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("a block's host is never painted in the block's fill (#2675)", () => {
    it("paints every host of blocks (.df-tile-room) from the host slot, a step below the kit's surface by default", () => {
        expect(ruleOf(SuiteCss, ".df-tile-room").declarations.get("background")).toBe("var(--df-ground)");
        expect(ruleOf(SuiteCss, ":where(:root)").declarations.get("--df-ground")).toBe("var(--df-page)");
        expect(ruleOf(SuiteCss, ".df-block::before").declarations.get("background")).toBe("var(--df-surface)");
    });

    it.each(HostThemes)("keeps the host's ground darker than the block's fill in %s", (_name, theme) => {
        const host = tokenColour("--df-ground", theme);
        const block = tokenColour("--df-surface", theme);
        expect(host, "the host is painted in the block's fill").not.toBe(block);
        expect(luminance(host), `host ${host} does not sit below block ${block}`).toBeLessThan(luminance(block));
        // The step Settings shows (about 9 % in light, half again in dark): never less than 5 %.
        expect(luminance(block) / luminance(host)).toBeGreaterThan(1.05);
    });

    it("maps the host slot for a dark panel in the light theme too, with the block's fill", () => {
        const darkPanel = ruleOf(TokensCss, ".mt-light [data-mt-dark-surface]").declarations;
        expect(darkPanel.get("--df-ground")).toBeDefined();
        expect(darkPanel.get("--df-ground")).not.toBe(darkPanel.get("--df-surface"));
    });

    // A host whose ground must lie under a layer of its stage (the library's settings page, under the molten reveal's
    // channels, #2681) moves the ground to its ::before, a negative layer: the same slot over the same box, only lower.
    // file → the host's selector there, with its reason.
    const GroundMovedUnder: Record<string, [string, string]> = {
        "frontend/moltenterm-shell/library/library.css": [
            ".mt-lib-setpage>.df-tile-room",
            "the reveal's channels run between the stage's ground and the blocks (settings-reveal-ground.test.ts)",
        ],
    };

    it("lets no stylesheet repaint a host's ground on its own", () => {
        const moved = (r: { file: string; selector: string }) =>
            GroundMovedUnder[r.file] != null && r.selector.replace(/::before$/, "") === GroundMovedUnder[r.file][0];
        const repainted = Scan.rules
            .filter((r) => /\.df-tile-room\b/.test(r.selector) && !(r.file === SuiteCss && r.selector === ".df-tile-room"))
            .filter((r) => [...r.declarations.keys()].some((p) => /^background(?:-color)?$/.test(p)))
            .filter((r) => !moved(r))
            .map((r) => `${r.file}: ${r.selector}`);
        expect(repainted).toEqual([]);
    });

    it.each(Object.entries(GroundMovedUnder))(
        "%s moves its host's ground under a layer, from the same slot, never another colour",
        (file, [selector]) => {
            const rules = rulesOf(file, read(file));
            const host = rules.find((r) => r.selector === selector)?.declarations;
            const ground = rules.find((r) => r.selector === `${selector}::before`)?.declarations;
            expect(host?.get("background"), `${selector} still paints its own ground`).toBe("transparent");
            expect(host?.get("position")).toBe("relative");
            expect(ground?.get("background"), `${selector}::before is not the host's ground`).toBe("var(--df-ground)");
            expect(ground?.get("inset")).toBe("0");
            expect(Number(ground?.get("z-index"))).toBeLessThan(0);
        }
    );

    it("puts no fill of its own on an element that hosts blocks, in any component", () => {
        expect(Scan.hostFills).toEqual([]);
    });

    it("stands a suite dialog and the companion on the same ground", () => {
        expect(read("frontend/moltenterm-shell/dialog-frame.tsx")).toMatch(
            /SuiteDialogFrameClass = "[^"]*\bbg-\(--df-ground\)[^"]*"/
        );
        expect(read("frontend/moltenterm-shell/dialog-frame.tsx")).toContain("suite ? SuiteDialogFrameClass : DialogFrameClass");
        expect(ruleOf(CompanionCss, ".mt-cdash").declarations.get("--mt-cdash-page")).toBe("var(--df-ground)");
    });

    it.each([
        [".df-tile-room { background: var(--mt-surface-2); }", 1],
        [".mt-sheet .df-tile-room { background-color: white; }", 1],
        [".df-tile-room { padding-top: 4px; }", 0],
    ])("reads %s as %i repaint(s) of a host", (css, count) => {
        const found = rulesOf("x.css", css).filter(
            (r) =>
                /\.df-tile-room\b/.test(r.selector) &&
                [...r.declarations.keys()].some((p) => /^background(?:-color)?$/.test(p))
        );
        expect(found).toHaveLength(count);
    });
});

// #2625, the mockup validated on the ticket: the chip and everything else sit on the block's line, cut out of it by a
// halo of the host's background, and the line is never notched. The tile is 30 px at -13 px, the companion's included
// (it is the suite's tile since #2640: companion-suite-block.test.ts).
describe("labels sit on the line, with no notch (#2625)", () => {
    // A notch is a mask cut out of a block's fill, a pocket's U frame or a frame drawn round the chips of a notch.
    const Notches = Scan.rules.filter(
        (r) =>
            [...r.declarations.keys()].some((p) => /^--df-notch-/.test(p)) ||
            [...r.declarations.values()].some((v) => /var\(--df-notch-/.test(v)) ||
            /\.(?:df-pocket-bottom|mt-cb-notch)::before/.test(r.selector)
    );

    it("cuts no notch out of a block in any stylesheet", () => {
        expect(Notches.map((r) => `${r.file}: ${r.selector}`)).toEqual([]);
    });

    it("sizes the one tile 30 px at -13 px with a 15 px icon, and the companion's block draws that tile", () => {
        const root = ruleOf(SuiteCss, ":where(:root)").declarations;
        expect([root.get("--df-tile-size"), root.get("--df-tile-offset"), root.get("--df-text-tile-icon")]).toEqual([
            "30px",
            "-13px",
            "15px",
        ]);
        const tile = ruleOf(SuiteCss, ".df-icon-tile").declarations;
        for (const [property, value] of [
            ["width", "var(--df-tile-size)"],
            ["height", "var(--df-tile-size)"],
            ["top", "var(--df-tile-offset)"],
            ["left", "var(--df-tile-offset)"],
            ["font-size", "var(--df-text-tile-icon)"],
        ]) {
            expect(tile.get(property), `.df-icon-tile ${property}`).toBe(value);
        }
        expect(read("frontend/moltenterm-shell/companion/companion-block.tsx")).toMatch(/<BlockTile[\s>]/);
    });

    it("starts the label one tile label gap after the tile, the suite's block and the companion's alike (#2629)", () => {
        const after = "calc(var(--df-tile-offset) + var(--df-tile-size) + var(--df-tile-label-gap))";
        expect(ruleOf(SuiteCss, ".df-pocket").declarations.get("--df-pocket-at")).toContain(after);
        expect(ruleOf(SuiteCss, ":where(:root)").declarations.get("--df-tile-label-gap")).toBe("16px");
    });

    it("cuts the line where its items sit, and paints the rule in the line's colour only (#2629)", () => {
        const piece = ruleOf(SuiteCss, ".df-pocket::before").declarations;
        expect(piece.get("clip-path")).toBe("var(--df-rule-clip, none)");
        expect(piece.has("mask-image")).toBe(false);
        expect(piece.get("background")).toBe("var(--df-rule-color, var(--df-line))");
        expect(ruleOf(SuiteCss, ".df-block[data-line]::before").declarations.get("border-top-color")).toBe("transparent");
        expect(ruleOf(SuiteCss, ".df-block[data-footer]::before").declarations.get("border-bottom-color")).toBe(
            "transparent"
        );
        // The block's outline and its line take one colour, which a block that waits sets through the slot (#2640).
        expect(ruleOf(SuiteCss, ".df-block::before").declarations.get("border")).toBe(
            "1px solid var(--df-rule-color, var(--df-line))"
        );
        // A clip path, never a mask image: an image is scaled into the box snapped to the pixel grid, which moves a hole's
        // edge off the grid and shows a line of the border in the gutter at some widths.
        const declarations = ruleOf(SuiteCss, ".df-block::before").declarations;
        expect(declarations.get("clip-path")).toBe("var(--df-block-clip, none)");
        expect(declarations.has("mask-image")).toBe(false);
    });

    it("keeps the line's items above the turning light, which has the same gutter cut out of it (#2629)", () => {
        // The light (z-index 1) runs along the border: an item hides it where it sits, as the old head did at z-index 2, and
        // the rule stays under it. A clip like the surface's stops it short of an item by the gutter.
        for (const selector of [".df-pocket > *", ".df-pocket > .df-pocket-group > *"]) {
            expect(ruleLike(SuiteCss, selector).declarations.get("z-index"), selector).toBe("2");
        }
        expect(ruleOf(SuiteCss, ".df-pocket::before").declarations.has("z-index")).toBe(false);
        expect(ruleOf(SuiteCss, ".df-glow").declarations.get("clip-path")).toBe("var(--df-glow-clip, none)");
        expect(ruleOf(SuiteCss, ".df-pocket-group").declarations.get("display")).toBe("contents");
        expect(read("frontend/moltenterm-shell/suite/suite.tsx")).toMatch(/setProperty\(\s*"--df-glow-clip"/);
    });

    it("measures the gaps in layout pixels, the transform scale divided out, with the tile's clearance at 3 px (#2629)", () => {
        const suiteTsx = read("frontend/moltenterm-shell/suite/suite.tsx");
        const geometry = read("frontend/moltenterm-shell/suite/line-geometry.ts");
        expect(suiteTsx).toContain("measureFrame");
        expect(suiteTsx).toMatch(/setProperty\(\s*"--df-block-clip"/);
        expect(suiteTsx).toMatch(/setProperty\(\s*"--df-rule-clip"/);
        expect(geometry).toContain("snapEdge");
        expect(ruleOf(SuiteCss, ":where(:root)").declarations.get("--df-tile-halo-width")).toBe("3px");
        expect(ruleOf(SuiteCss, ".df-bar").declarations.get("background")).toBe("var(--df-line-fill)");
    });

    it("paints no halo in a host colour round the chip, the bar, the count or the tile (#2629)", () => {
        expect(ruleOf(SuiteCss, ".df-chip").declarations.get("box-shadow")).not.toContain("--df-host");
        expect(ruleOf(SuiteCss, ".df-bar").declarations.get("background")).toBe("var(--df-line-fill)");
        expect(ruleOf(SuiteCss, ".df-bar").declarations.has("box-shadow")).toBe(false);
        expect(ruleOf(SuiteCss, ".df-count").declarations.get("background")).toBe("var(--df-line-fill)");
        expect(ruleOf(TokensCss, ".df-icon-tile").declarations.get("--df-tile-ring")).toBe("0 0 0 0 transparent");
    });

    it("names no host colour in any stylesheet's shadow or fill, nor in any component (#2629)", () => {
        const painted = Scan.rules
            .filter((r) =>
                [...r.declarations.entries()].some(
                    ([prop, value]) => /^(?:box-shadow|background)/.test(prop) && /--df-host\b|--mt-cdash-halo/.test(value)
                )
            )
            .map((r) => `${r.file}: ${r.selector}`);
        expect(painted).toEqual([]);
        expect(Scan.hostMarks).toEqual([]);
    });
});

// The block's line is one component (#2629): the suite's BlockLine, its bar and its tabs, drawn by every block, the
// companion's included. A block that puts an action on the left, or draws a line of its own, fails here.
describe("the block's line is one component (#2629)", () => {
    const SourceFiles = sourceFiles(/\.tsx?$/).map((file) => ({ file, text: read(file) }));
    // The line's old markup, which no block may draw again: the companion's head and notches, its own tools and cap
    // bands, and the label-place tabs of the suite (a tab sits in the bar now).
    const OldLine = /\b(?:mt-cb-head|mt-cb-notch|mt-cb-tools|df-pocket-tabs|df-chip-tab|df-chip-off)\b/;

    it("draws no line of its own: no stylesheet or component names the old line's markup", () => {
        const css = [SuiteCss, CompanionCss, TokensCss].map((f) => read(f)).join("\n");
        expect(css.match(new RegExp(OldLine.source, "g")) ?? []).toEqual([]);
        expect(SourceFiles.filter((s) => OldLine.test(s.text)).map((s) => s.file)).toEqual([]);
    });

    it("keeps the bar on the right of the line: margin-left auto, out to the block's right border", () => {
        expect(ruleOf(SuiteCss, ".df-bar").declarations.get("margin-left")).toBe("auto");
        expect(ruleOf(SuiteCss, ".df-pocket").declarations.get("right")).toBe("-1px");
        expect(ruleOf(SuiteCss, ".df-pocket").declarations.has("padding")).toBe(false);
    });

    it("sets the bar's button 3 px from the bar's edge on every side, with a 20 px button in a 28 px bar", () => {
        const root = ruleOf(SuiteCss, ":where(:root)").declarations;
        expect([root.get("--df-bar-height"), root.get("--df-bar-pad"), root.get("--df-bar-btn-height")]).toEqual([
            "28px",
            "3px",
            "20px",
        ]);
        expect(ruleOf(SuiteCss, ".df-bar").declarations.get("padding")).toBe("var(--df-bar-pad)");
    });

    it("gives a tab in a bar the button fill and no liseré, and a thin separator between two neighbours", () => {
        const selected = ruleOf(SuiteCss, '.df-bar-btn[aria-selected="true"]');
        expect(selected.declarations.get("background")).toMatch(/^color-mix\(in srgb,\s*var\(--df-text\) 12%,\s*transparent\)$/);
        expect(selected.declarations.has("box-shadow")).toBe(false);
        const separator = ruleLike(SuiteCss, ".df-bar-tab+.df-bar-tab::before").declarations;
        expect(separator.get("width")).toBe("1px");
        expect(separator.get("background")).toMatch(/^color-mix\(in srgb,\s*var\(--df-text\) 18%,\s*transparent\)$/);
        // A pipe between every two tabs, the chosen one included: none is hidden (#2629).
        expect(ruleLike(SuiteCss, ".df-bar-tab+.df-bar-tab::before").declarations.get("left")).toBe("-4px");
        expect(ruleLike(SuiteCss, ".df-bar-tabs").declarations.get("gap")).toBe("7px");
        expect(
            read(SuiteCss).includes('.df-bar-tab[aria-selected="true"]::before'),
            "no pipe is hidden next to the chosen tab"
        ).toBe(false);
        for (const r of Scan.rules.filter((rule) => rule.selector.includes("df-bar-tab"))) {
            expect(r.declarations.get("box-shadow") ?? "", `${r.file} ${r.selector}`).not.toMatch(
                /--df-tab-selected-line|mt-selected-line/
            );
        }
    });
});

// Nothing on a block's line casts a drop shadow (#2677): the chip, the count, the tag, the bar with its buttons and tabs,
// the tile and the line's pocket are separated from the line by the holes alone. A shadow layer with a blur radius fails;
// a zero-blur ring or halo (a spread, a gutter) passes. A layer starts the value or follows a comma, a var() list included.
describe("no drop shadow on the block's line (#2677)", () => {
    const LineItems = /\.(?:df-chip|df-icon-tile|df-count|df-count-badge|df-tag|df-bar|df-bar-btn|df-bar-tab|df-bar-tabs|df-pocket)(?![\w-])/;
    const BlurredLayer = /(?:^|,)\s*-?[\d.]+(?:px)?\s+-?[\d.]+(?:px)?\s+[\d.]*[1-9][\d.]*px\b/;
    // Read while the file is collected, as the whole-tree scans above are (#2274).
    const NamedShadowSlot = sourceFiles(/\.(?:css|tsx?)$/).filter((file) => /--(?:df|mt-cdash)-chip-shadow\b/.test(read(file)));

    it("tells a blurred drop shadow from a ring, a halo and no shadow", () => {
        expect(BlurredLayer.test("0 2px 6px color-mix(in srgb, black 35%, transparent)")).toBe(true);
        expect(BlurredLayer.test("var(--df-chip-shadow, 0 2px 6px color-mix(in srgb, black 35%, transparent))")).toBe(true);
        expect(BlurredLayer.test("0 0 0 2px var(--df-badge-ring)")).toBe(false);
        expect(BlurredLayer.test("var(--df-tile-ring, 0 0 0 0 transparent)")).toBe(false);
        expect(BlurredLayer.test("-4px 0 0 0 var(--df-surface), 4px 0 0 0 var(--df-surface)")).toBe(false);
        expect(BlurredLayer.test("none")).toBe(false);
    });

    it("gives no line item a blurred shadow in any stylesheet", () => {
        const drop = Scan.rules
            .filter((r) => LineItems.test(r.selector) && [...r.declarations].some(([p, v]) => p === "box-shadow" && BlurredLayer.test(v)))
            .map((r) => `${r.file}: ${r.selector}`);
        expect(drop).toEqual([]);
    });

    it("writes the chip's shadow slot nowhere: no stylesheet or component names --df-chip-shadow", () => {
        expect(NamedShadowSlot).toEqual([]);
    });
});

// The pieces that sit in a block (#2694, epic #2638): a bar of BarTools that fits its line, the band that heads a group of
// rows, and the rows that stand under it. They are the block's own: the line, the bar and the rows stay the kit's, and a
// surface adds none of its own.
describe("the block's bar fits its line, and its bands and rows are the block's (#2694)", () => {
    const SurfacesCss = "frontend/moltenterm-shell/suite/suite-surfaces.css";

    it("hides what a bar gave up in the bar: a label is removed, a place mark only visually, still read by assistive technology", () => {
        expect(ruleOf(SuiteCss, ".df-bar [data-bar-label][data-fit-hidden]").declarations.get("display")).toBe("none");
        const place = ruleOf(SuiteCss, ".df-bar [data-bar-place][data-fit-hidden]").declarations;
        expect(place.has("display")).toBe(false);
        expect(place.get("position")).toBe("absolute");
        expect(place.get("clip-path")).toBe("inset(50%)");
        expect(ruleOf(SuiteCss, ".df-bar-icon").declarations.get("width")).toBe("14px");
        expect(ruleOf(SuiteCss, ".df-bar-mark").declarations.get("width")).toBe("12px");
        expect(ruleOf(SuiteCss, ".df-bar-place").declarations.get("padding")).toBe("0 4px");
    });

    it("keeps a bar's buttons whole while it fits: a tool is never narrowed under its text, the line's label side gives way", () => {
        expect(ruleLike(SuiteCss, ".df-bar>*").declarations.get("flex")).toBe("none");
    });

    it("lets no stylesheet hide or show a bar's label or place mark by itself: a bar measures its line, it has no breakpoint", () => {
        const writers = Scan.rules
            .filter((r) => /data-bar-(?:label|place)|df-bar-place/.test(r.selector) && r.declarations.has("display"))
            .filter((r) => !(r.file === SuiteCss && (r.selector.includes("data-fit-hidden") || r.selector === ".df-bar-place")))
            .map((r) => `${r.file}: ${r.selector}`);
        expect(writers).toEqual([]);
    });

    it("sets a band flush with the block's edges and under the rows' hairline, as the rows are, and the first one where the rows start", () => {
        const bare = (text: string | undefined) => (text ?? "").replace(/\s+/g, "");
        const band = ruleOf(SurfacesCss, '.df-group-header[data-form="band"]').declarations;
        expect(bare(band.get("margin"))).toBe(bare("14px calc(var(--df-block-pad) * -1) 0"));
        expect(bare(band.get("border-top"))).toBe(bare("1px solid color-mix(in srgb, var(--df-line) 60%, transparent)"));
        expect(band.get("background")).toBe("var(--df-hover)");
        const rows = ruleOf(SuiteCss, ".df-block-rows").declarations;
        expect(bare(rows.get("margin"))).toContain(bare("calc(var(--df-block-pad) * -1)"));
        expect(bare(rows.get("border-top"))).toBe(bare(band.get("border-top")));
        expect(ruleLike(SurfacesCss, '.df-group-header[data-form="band"][data-first]').declarations.get("margin-top")).toBe(
            ruleLike(SuiteCss, ".df-block-body>.df-block-rows:first-child").declarations.get("margin-top")
        );
    });

    it("closes the gap between a band and the rows it heads, and draws no second hairline between them", () => {
        const rows = ruleLike(SurfacesCss, '.df-block-body>.df-group-header[data-form="band"]+.df-block-rows').declarations;
        expect(rows.get("margin-top")?.replace(/\s+/g, "")).toBe("calc(var(--df-block-content-gap)*-1)");
        expect(rows.get("border-top")).toBe("0");
    });

    it("stands a fact row's text on the band's column: 16 px each, from the one slot's default", () => {
        const band = ruleOf(SurfacesCss, '.df-group-header[data-form="band"]').declarations.get("padding");
        expect(band).toContain("var(--df-row-inset, 16px)");
        expect(ruleOf(SurfacesCss, ".df-fact-row").declarations.get("padding")).toBe("14px 16px");
    });
});
