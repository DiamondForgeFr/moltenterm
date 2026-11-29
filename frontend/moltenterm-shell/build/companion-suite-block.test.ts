// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's block is the suite's block (#2640, audit of #2638, "Section blocks"): CompanionBlock draws a
// .df-block with the suite's tile, label chip, count pill and line, and what is the companion's own (the flow's place,
// the cap, the arranging mode, the grip, a block that waits) is laid on top of them in companion-*.css. The recipe of
// the block, its tile, its chip and its count is written once, in suite/suite.css, so a change there reaches every
// surface the same way and the kit can move into the library the DiamondForge apps share. The guard reads the sources:
// a stylesheet or a component that draws the recipe again fails, and so does the suite naming a companion class.

import { generate, parse, walk } from "css-tree";
import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";
const SuiteCss = `${Shell}/suite/suite.css`;
const SuiteTsx = `${Shell}/suite/suite.tsx`;
const CompanionBlockTsx = `${Shell}/companion/companion-block.tsx`;

// The classes the companion's block used to draw itself with, copied from the suite's.
export const CopiedClasses = /\bmt-cb-(?:tile|chip)\b/;

// What draws a piece of the block, by the suite's class. A rule outside the suite may place a piece (a z-index, a
// min-width, a margin) or give it a state's colour; it never sets its size, its outline, its fill or its type.
export const Drawing: Record<string, RegExp> = {
    "df-block": /^(?:border|background|box-shadow|color|isolation)(?:-.+)?$/,
    "df-icon-tile": /^(?:width|height|top|left|display|border-radius|font-size|box-shadow)$/,
    "df-chip": /^(?:height|padding|border-radius|font.*|letter-spacing|text-transform|line-height|box-shadow|gap)$/,
    "df-count": /^(?:height|padding|border|border-radius|background|color|font.*)$/,
};

// The companion's own block, written `.mt-cb` with attribute states only (no combinator, no other class): it carries
// the companion's layout, never the block's surface, its inset or its stacking.
const OwnBlock = /^\.mt-cb(?:\[[^\]]+\])*(?:::?[\w-]+)?$/;
const OwnBlockDrawing = /^(?:border|background|box-shadow|color|padding|position|isolation)(?:-.+)?$/;

const ClipSlots = /--df-(?:block|rule|glow)-clip/;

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

export type StyleRule = {
    file: string;
    selector: string;
    // The classes of the selector's subject (its last compound): the element the rule styles.
    subject: string[];
    onPseudoElement: boolean;
    declarations: Map<string, string>;
};

// Every rule of a stylesheet, flattened out of its @layer, @media and @container blocks, one entry per selector.
export function rulesOf(file: string, css: string): StyleRule[] {
    const rules: StyleRule[] = [];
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
                    subject: subject.flatMap((p) => (p.type === "ClassSelector" ? [p.name] : [])),
                    onPseudoElement: subject.some((p) => p.type === "PseudoElementSelector"),
                    declarations,
                });
            });
        },
    });
    return rules;
}

// The rules outside the suite and tokens.css that draw a piece of the block (see Drawing), or the companion's own
// block, as the suite does.
export function redrawn(rules: StyleRule[]): string[] {
    const found: string[] = [];
    for (const rule of rules) {
        if (rule.file.endsWith("suite/suite.css") || rule.file.endsWith("/tokens.css")) {
            continue;
        }
        const props = [...rule.declarations.keys()];
        if (OwnBlock.test(rule.selector.replace(/\s+/g, ""))) {
            const drawn = props.filter((p) => OwnBlockDrawing.test(p));
            if (drawn.length > 0) {
                found.push(`${rule.file}: ${rule.selector} sets ${drawn.join(", ")}`);
            }
            continue;
        }
        if (rule.onPseudoElement) {
            continue;
        }
        for (const [cls, drawing] of Object.entries(Drawing)) {
            if (!rule.subject.includes(cls)) {
                continue;
            }
            const drawn = props.filter((p) => drawing.test(p));
            if (drawn.length > 0) {
                found.push(`${rule.file}: ${rule.selector} sets ${drawn.join(", ")}`);
            }
        }
    }
    return found;
}

// Read while the file is collected: collection has no timeout, and a loaded machine stretches a whole-tree scan past a
// test's 5 s (#2274). The tests only read the results.
function scan() {
    const styleFiles = sourceFiles(/\.css$/);
    const rules = styleFiles.flatMap((file) => rulesOf(file, read(file)));
    const companionStyles = styleFiles.filter((f) => f.startsWith(`${Shell}/companion/`));
    const copied: string[] = [];
    for (const path of [...styleFiles, ...sourceFiles(/\.tsx?$/)]) {
        if (CopiedClasses.test(read(path))) {
            copied.push(path);
        }
    }
    const clips = companionStyles.filter((f) => ClipSlots.test(read(f)));
    return { rules, companionStyles, copied, clips };
}

const Scan = scan();

describe("the companion's block draws no copy of the suite's recipe (#2640)", () => {
    it("names the tile and the chip classes it used to copy in no stylesheet and no component", () => {
        expect(Scan.copied).toEqual([]);
    });

    it("sets no surface, outline, tile, chip or count of its own: only what is the companion's, on top", () => {
        expect(redrawn(Scan.rules)).toEqual([]);
    });

    it("leaves the gutter's clip to the suite: no companion stylesheet reads or writes it", () => {
        expect(Scan.clips).toEqual([]);
    });

    it.each([
        [".mt-cb { border: 1px solid red; }", 1],
        [".mt-cb::before { background: red; }", 1],
        [".mt-cb[data-tone=\"waiting\"] { padding: 0; }", 1],
        [".mt-cb { display: flex; margin: 0; container-type: inline-size; --df-block-pad: 12px; }", 0],
        [".mt-cb[data-capped] { max-height: 500px; }", 0],
        [".mt-cdash-flow > .mt-cb { position: absolute; }", 0],
        [".mt-cb .df-icon-tile { width: 20px; }", 1],
        [".mt-cb > .df-icon-tile { z-index: 3; }", 0],
        [".mt-cb > .df-icon-tile[data-pressing]::after { position: absolute; }", 0],
        [".mt-cb .df-pocket .df-chip { min-width: 6em; }", 0],
        [".mt-cb .df-pocket .df-chip { padding: 0 12px; }", 1],
        [".mt-cdash-hero[data-autonomous] .df-pocket .df-chip { border-color: blue; color: blue; }", 0],
        [".mt-cb .df-count { font-size: 12px; }", 1],
        [".mt-cb .df-bar { gap: 6px; }", 0],
    ])("reads %s as %i redrawing rule(s)", (css, count) => {
        expect(redrawn(rulesOf("companion-x.css", css))).toHaveLength(count);
    });
});

describe("CompanionBlock is drawn on the suite's components (#2640)", () => {
    const code = read(CompanionBlockTsx);

    it("draws a .df-block with the suite's tile and chip, and keeps its own class for the companion's rules", () => {
        expect(code).toMatch(/import \{[^}]*\bBlockTile\b[^}]*\} from "\.\.\/suite\/suite"/);
        expect(code).toMatch(/import \{[^}]*\bBlockChip\b[^}]*\} from "\.\.\/suite\/suite"/);
        expect(code).toMatch(/import \{[^}]*\bBlockLine\b[^}]*\} from "\.\.\/suite\/suite"/);
        expect(code).toContain('cn("df-block mt-cb", className)');
        expect(code).toMatch(/<BlockTile[\s>]/);
        expect(code).toContain("<BlockChip ");
    });

    it("has no count pill of its own: a count is the suite's BlockCount, passed in as the block's chips", () => {
        expect(code).not.toMatch(/CountChip|mt-cb-chip/);
    });
});

describe("the suite names no companion class (#2640)", () => {
    const squash = (selector: string) => selector.replace(/\s+/g, "");
    // The companion's own raw tool buttons, which a bar styles like its buttons until they are BlockTool (audit of #2638,
    // "Companion buttons that skip BlockTool"): the one exception, to be deleted with them.
    const Exceptions = [".df-bar > button.mt-cb-tool", ".df-bar > button.mt-cb-tool:hover:not(:disabled)"].map(squash);

    it("keeps the component free of the companion's classes", () => {
        expect(read(SuiteTsx)).not.toMatch(/\bmt-c(?:b|dash|work)\b|\.mt-c(?:b|dash|work)-/);
    });

    it("keeps the stylesheet free of them but the one listed exception", () => {
        const named = Scan.rules
            .filter((r) => r.file === SuiteCss && /mt-c(?:b|dash|work)\b/.test(r.selector))
            .map((r) => squash(r.selector));
        expect(named).toEqual(Exceptions);
    });
});
