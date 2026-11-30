// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's edit mode follows the block line rule (#2666, #2629, "UI kit" of epic #2638): what the mode adds to a
// block is drawn on the suite's pieces, never on shapes of its own. The tile is the block's handle, the eye, full width and
// the gear are buttons of the block's bar (BlockTool, which is the suite's BlockBarButton), the main agent's own bar holds
// what the mode says and does (its name, Reset and Done, a MoltenButton), and the usage attached to the main agent has a
// tag and a bar. The guard reads the sources: a stylesheet that draws a round button, a pill handle or a bar of its own again,
// or a component that writes a bar button by hand, fails.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Companion = "frontend/moltenterm-shell/companion";

const read = (path: string) => readFileSync(join(Root, path), "utf8");

type Rule = { file: string; selector: string; props: string[] };

function rulesOf(file: string, css: string): Rule[] {
    const rules: Rule[] = [];
    postcss.parse(css).walkRules((rule) => {
        const props: string[] = [];
        rule.each((node) => {
            if (node.type === "decl") {
                props.push(node.prop);
            }
        });
        for (const selector of rule.selectors) {
            rules.push({ file, selector: selector.replace(/\s+/g, " ").trim(), props });
        }
    });
    return rules;
}

// The last compound of a selector: the element the rule styles.
const subjectOf = (selector: string) => selector.split(/\s*[>+~\s]\s*/).pop() ?? selector;

// A button of a bar keeps the suite's size, shape and gap: a companion rule on it sets none of these. Its state may set a
// fill and a colour, which is the pressed look of the suite's own rule.
const ButtonShape = /^(?:width|height|min-height|padding(?:-.+)?|border(?:-.+)?|box-shadow|gap)$/;
// A bar is the suite's too: the companion places it, and sets none of its box.
const BarBox = /^(?:width|height|padding(?:-.+)?|border(?:-.+)?|border-radius|gap|overflow)$/;
// The kit's Tag is the suite's too (#2669): the companion places it and cuts the row's line out round it with a halo, and sets
// the fill through the tag's own slot (--df-tag-fill), never its box, its type, its colours or a background.
const TagBox = /^(?:width|height|min-height|padding(?:-.+)?|border(?:-.+)?|gap|font(?:-.+)?|line-height|color|background(?:-.+)?)$/;

// What a stylesheet writes again of the bar's buttons or of the bar. The rules of the list are decisions, each with its why.
const AllowedButtons: Record<string, string> = {
    ".df-bar .mt-arr-done": "Done, the molten action, is sized to the bar's buttons",
};
const AllowedBars: Record<string, string> = {};

export function redrawn(rules: Rule[]): string[] {
    const found: string[] = [];
    for (const rule of rules) {
        const subject = subjectOf(rule.selector);
        if (/\.(?:mt-cb-tool|df-bar-btn)(?![\w-])/.test(subject)) {
            const shape = rule.props.filter((p) => ButtonShape.test(p));
            const key = rule.selector.replace(/\[[^\]]*\]/g, "");
            if (shape.length > 0 && AllowedButtons[key] == null) {
                found.push(`${rule.file}: ${rule.selector} sets ${shape.join(", ")}`);
            }
        }
        if (/\.df-bar(?![\w-])/.test(subject)) {
            const box = rule.props.filter((p) => BarBox.test(p));
            if (box.length > 0 && AllowedBars[rule.selector] == null) {
                found.push(`${rule.file}: ${rule.selector} sets ${box.join(", ")}`);
            }
        }
        if (/\.df-tag(?![\w-])/.test(subject)) {
            const own = rule.props.filter((p) => TagBox.test(p));
            if (own.length > 0) {
                found.push(`${rule.file}: ${rule.selector} sets ${own.join(", ")}`);
            }
        }
    }
    return found;
}

// Read while the file is collected: collection has no timeout, and a loaded machine stretches a scan past a test's 5 s
// (#2274). The tests only read the results.
function scan() {
    const names = readdirSync(join(Root, Companion));
    const styles = names.filter((n) => n.endsWith(".css")).map((n) => `${Companion}/${n}`);
    const sources = names.filter((n) => /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)).map((n) => `${Companion}/${n}`);
    const rules = styles.flatMap((file) => rulesOf(file, read(file)));
    const text = (files: string[]) => files.map((f) => ({ file: f, text: read(f) }));
    return { rules, styles: text(styles), sources: text(sources) };
}

const Scan = scan();

describe("the companion's edit mode draws no shape of its own on a block's line (#2666)", () => {
    it("sets no size, border, shadow or gap on a bar button, and no box on a bar: they are the suite's", () => {
        expect(redrawn(Scan.rules)).toEqual([]);
    });

    it("has no pill handle, no round button and no strip over the companion: no stylesheet and no component names them", () => {
        const named = [...Scan.styles, ...Scan.sources]
            .filter((f) => /\bmt-cb-grip\b|mt-cdash-arrbar|mt-cdash-attached-tools|fa-ellipsis/.test(f.text))
            .map((f) => f.file);
        expect(named).toEqual([]);
    });

    it.each([
        [".mt-cb-tool { width: 26px; }", 1],
        [".mt-cdash-flow[data-arranging] .df-pocket .mt-cb-tool { border-radius: 9999px; border: 1px solid red; }", 1],
        [".mt-cb-tool { min-width: 20px; color: red; }", 0],
        [".df-bar > .mt-cb-tool[data-arrange=\"show\"][aria-pressed=\"true\"]:not(:hover) { background: none; }", 0],
        [".df-bar .mt-arr-done { height: var(--df-bar-btn-height); padding: 0 10px; }", 0],
        [".mt-cdash-flow[data-arranging] .df-pocket > .df-bar { height: 26px; gap: 6px; }", 1],
        [".mt-cdash-attached-chrome > .df-bar { background: var(--df-surface); }", 0],
        [".mt-cdash-attached-chrome > .df-tag { --df-tag-fill: var(--df-surface); box-shadow: -4px 0 0 0 red; }", 0],
        [".mt-cdash-attached-chrome > .df-tag { gap: 5px; font-weight: 500; }", 1],
        [".mt-cdash-attached-chrome > .df-tag { background: var(--df-surface); }", 1],
        [".mt-cb-handle { width: var(--df-tile-size); }", 0],
    ])("reads %s as %i redrawing rule(s)", (css, count) => {
        expect(redrawn(rulesOf("companion-x.css", css))).toHaveLength(count);
    });
});

describe("the companion's edit mode is built on the suite's components (#2666)", () => {
    const chrome = read(`${Companion}/companion-arrange-chrome.tsx`);
    const block = read(`${Companion}/companion-block.tsx`);
    const hero = read(`${Companion}/companion-hero.tsx`);
    const dashboard = read(`${Companion}/companion-dashboard.tsx`);

    it("draws the block's controls with BlockTool, which is the suite's BlockBarButton, and writes no bar button by hand", () => {
        expect(block).toMatch(/import \{[^}]*\bBlockBarButton\b[^}]*\} from "\.\.\/suite\/suite"/);
        const hand = Scan.sources
            .filter((f) => f.file !== `${Companion}/companion-block.tsx`)
            .filter((f) => /["'`][^"'`]*\bdf-bar-btn\b[^"'`]*["'`]/.test(f.text))
            .map((f) => f.file);
        expect(hand).toEqual([]);
        expect(chrome).toMatch(/import \{[^}]*\bBlockBarButton\b[^}]*\} from "\.\.\/suite\/suite"/);
        expect(chrome).toMatch(/import \{[^}]*\bBlockBar\b[^}]*\} from "\.\.\/suite\/suite"/);
    });

    it("makes the tile the handle: the block marks its tile held and draws the keyboard's button over it", () => {
        expect(block).toMatch(/<BlockTile data-handle=/);
        expect(block).toContain("chrome?.handle");
        // The one raw button of the chrome is that handle, a transparent button over the tile.
        expect(chrome.match(/<button\b/g)).toHaveLength(1);
        expect(chrome).toContain('className="mt-cb-handle"');
        expect(chrome).toContain('data-arrange="handle"');
    });

    it("puts the mode's name, Reset and Done in the main agent's own bar, Done as the kit's primary MoltenButton", () => {
        expect(chrome).toMatch(/<MoltenButton[^>]*variant="primary"[^>]*data-testid="companion-arrange-done"/);
        expect(chrome).not.toMatch(/\bArrangeBar\b/);
        expect(dashboard).toContain("<ArrangeModeBar");
        expect(dashboard).toContain("arrangeBar={");
        expect(hero).toMatch(/arranging && props\.arrangeBar != null/);
    });

    it("gives the attached usage the kit's Tag and a bar, with Detach named in full and shown in a word", () => {
        expect(chrome).toMatch(/import \{[^}]*\bTag\b[^}]*\} from "\.\.\/suite\/labels"/);
        expect(chrome).toMatch(/<Tag\b[^>]*\bicon=\{Paperclip\}/);
        expect(chrome).not.toContain("mt-cdash-tag");
        expect(chrome).toMatch(/<BlockBar>[^]*marker="detach"[^]*<\/BlockBar>/);
        expect(chrome).toContain('t("companion.arrange.detachShort")');
    });
});
