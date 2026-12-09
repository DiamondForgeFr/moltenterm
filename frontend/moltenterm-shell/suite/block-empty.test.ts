// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// An empty block's text is centred (#2831): as far under the label chip and the tile as above the bottom border. A browser
// lays the block out; here the stylesheets are read and the tokens resolved, so the geometry is measured the way the
// browser would measure it, in CSS px, for the panel's pad (20 px) and for the companion's two (a 12 px pad, with a top
// pad of 28 px in its dashboard and 30 px in its work area). The rendered measure of the same blocks is the evidence on
// the pull request.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const ShellDir = resolve(__dirname, "..");
const EmptyRule = '.df-block-body > .df-block-rows[data-empty]:first-child > .df-empty-line[data-pad="block"]';
const UntitledEmptyRule =
    '.df-block[data-untitled] > .df-block-body > .df-block-rows[data-empty]:first-child > .df-empty-line[data-pad="block"]';

type Rule = { selector: string; decls: Map<string, string>; inAtRule: boolean };

function rulesOf(css: string): Rule[] {
    const rules: Rule[] = [];
    postcss.parse(css).walkRules((rule) => {
        const decls = new Map<string, string>();
        rule.each((node) => {
            if (node.type === "decl") {
                decls.set(node.prop, node.value);
            }
        });
        let inAtRule = false;
        for (let p = rule.parent; p != null && p.type !== "root"; p = p.parent) {
            // A cascade layer groups rules without conditioning them; a media or container query does.
            if (p.type === "atrule" && (p as postcss.AtRule).name !== "layer") {
                inAtRule = true;
            }
        }
        rules.push({ selector: rule.selector, decls, inAtRule });
    });
    return rules;
}

const oneLine = (selector: string) => selector.replace(/\s+/g, " ").trim();

function ruleFor(rules: Rule[], selector: string): Rule {
    const found = rules.find((r) => oneLine(r.selector) === selector);
    if (found == null) {
        throw new Error(`no rule "${selector}"`);
    }
    return found;
}

// A length in px from a declaration's value: var() read from the scope (with its fallback), calc() with + - * / and
// parentheses, and max().
function lengthOf(value: string, scope: Map<string, string>): number {
    let text = value;
    for (let i = 0; i < 50 && /var\(/.test(text); i++) {
        text = text.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/, (_, name: string, fallback?: string) => {
            const found = scope.get(name) ?? fallback;
            if (found == null) {
                throw new Error(`${name} is not defined`);
            }
            return `(${found})`;
        });
    }
    const tokens = text.match(/max\(|calc\(|\(|\)|,|[+*/]|-(?=\s)|-?\d+(?:\.\d+)?(?:px)?/g) ?? [];
    let at = 0;
    const factor = (): number => {
        const token = tokens[at++];
        if (token === "calc(" || token === "(") {
            const inner = sum();
            at++;
            return inner;
        }
        if (token === "max(") {
            const values = [sum()];
            while (tokens[at] === ",") {
                at++;
                values.push(sum());
            }
            at++;
            return Math.max(...values);
        }
        if (token === "-") {
            return -factor();
        }
        return parseFloat(token);
    };
    const product = (): number => {
        let n = factor();
        while (tokens[at] === "*" || tokens[at] === "/") {
            const op = tokens[at++];
            const m = factor();
            n = op === "*" ? n * m : n / m;
        }
        return n;
    };
    const sum = (): number => {
        let n = product();
        while (tokens[at] === "+" || tokens[at] === "-") {
            const op = tokens[at++];
            const m = product();
            n = op === "+" ? n + m : n - m;
        }
        return n;
    };
    return sum();
}

// The parts of a shorthand, split on the spaces that are not inside a function.
const parts = (value: string) => value.trim().split(/\s+(?![^(]*\))/);

const read = (...names: string[]) => readFileSync(join(ShellDir, ...names), "utf8");

// Read while the file is collected: collection has no timeout (AGENTS.md, "Whole-tree scans in vitest").
const Suite = rulesOf(read("suite", "suite.css"));
const Surfaces = rulesOf(read("suite", "suite-surfaces.css"));
const Tokens = rulesOf(read("tokens.css"));
const Dashboard = rulesOf(read("companion", "companion-dashboard.css"));
const Work = rulesOf(read("companion", "companion-work.css"));
const Stylesheets = (readdirSync(ShellDir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".css"))
    .map((f) => [f.split("\\").join("/"), readFileSync(join(ShellDir, f), "utf8")] as const);
const TokenDefinitions = Stylesheets.flatMap(([file, css]) =>
    rulesOf(css)
        .filter((r) => r.decls.has("--df-block-empty-room"))
        .map((r) => `${file}: ${oneLine(r.selector)}`)
);

const RootScope = new Map<string, string>();
for (const rule of [...Tokens.filter((r) => r.selector === ":root" && !r.inAtRule), ruleFor(Suite, ":where(:root)")]) {
    rule.decls.forEach((v, k) => k.startsWith("--") && RootScope.set(k, v));
}

function scopeOf(rules: Rule[], selector: string): Map<string, string> {
    const scope = new Map(RootScope);
    ruleFor(rules, selector).decls.forEach((v, k) => k.startsWith("--") && scope.set(k, v));
    return scope;
}

// The surfaces that host a block, by the tokens their block reads: the panel's (the suite's own), the companion's
// dashboard and the companion's work area.
const Scopes: [string, Map<string, string>][] = [
    ["a panel's block (pad 20 px)", RootScope],
    ["the companion's dashboard block (pad 12 px)", scopeOf(Dashboard, ".mt-cb")],
    ["the companion's work area (pad 12 px)", scopeOf(Work, ".mt-cwork")],
];

// What lies between the inner edge of the block's line and the empty text's line box, above and below it, for a block
// whose body opens on the rows BlockEmpty draws: the rules read are the ones the browser reads, in their order of effect.
function room(scope: Map<string, string>, untitled: boolean) {
    const pad = lengthOf("var(--df-block-pad)", scope);
    const block = ruleFor(Suite, ".df-block").decls;
    const padTop = lengthOf(
        untitled ? ruleFor(Suite, ".df-block[data-untitled]").decls.get("padding-top") : block.get("padding-top"),
        scope
    );
    const rows = ruleFor(Suite, ".df-block-rows").decls;
    const firstRows = ruleFor(
        Suite,
        untitled
            ? ".df-block[data-untitled] > .df-block-body > .df-block-rows:first-child"
            : ".df-block-body > .df-block-rows:first-child"
    ).decls;
    const empty = ruleFor(Surfaces, untitled ? UntitledEmptyRule : EmptyRule).decls;
    const emptyAlways = ruleFor(Surfaces, EmptyRule).decls;
    const above =
        padTop +
        lengthOf(firstRows.get("margin-top"), scope) +
        lengthOf(empty.get("padding-top") ?? emptyAlways.get("padding-top"), scope);
    // The rows' bottom margin takes the block's bottom padding back (BlockRows own the block's bottom).
    const below =
        lengthOf(emptyAlways.get("padding-bottom"), scope) +
        lengthOf(parts(rows.get("margin"))[2], scope) +
        lengthOf(parts(block.get("padding"))[0], scope);
    return { pad, above, below, chip: lengthOf("var(--df-chip-height)", scope) };
}

describe("an empty block's text is centred under its chip (#2831)", () => {
    it.each(Scopes)("keeps as much room under the chip as above the bottom border in %s", (_name, scope) => {
        const { above, below, chip } = room(scope, false);
        // The chip and the tile are centred on the line: they cover the first half of the chip's height under it.
        expect(above - chip / 2).toBe(below);
        expect(below).toBe(lengthOf("var(--df-block-empty-room)", scope));
    });

    it("keeps the height a panel's empty block had: 14 px above and below the line box, one block pad under the line", () => {
        const { pad, above, below } = room(RootScope, false);
        expect(above + below).toBe(pad + 14 + 14);
    });

    it("gives a block with no chip the same room above the text as below it", () => {
        for (const [name, scope] of Scopes) {
            const { above, below } = room(scope, true);
            expect(above, name).toBe(below);
        }
    });

    it("reads the room from one token, defined once in the suite, 18 px", () => {
        expect(TokenDefinitions).toEqual(["suite/suite.css: :where(:root)"]);
        expect(lengthOf("var(--df-block-empty-room)", RootScope)).toBe(18);
    });

    it("reads the chip's height and the block's pad, never a number of the surface's own", () => {
        const decls = ruleFor(Surfaces, EmptyRule).decls;
        expect(decls.get("padding-top")).toBe(
            "max(0px, calc(var(--df-chip-height) / 2 + var(--df-block-empty-room) - var(--df-block-pad)))"
        );
        expect(decls.get("padding-bottom")).toBe("var(--df-block-empty-room)");
    });

    it("computes the room of a surface whose pad is wider than the room it makes (the rule never goes negative)", () => {
        const wide = new Map(RootScope).set("--df-block-pad", "40px");
        expect(lengthOf(ruleFor(Surfaces, EmptyRule).decls.get("padding-top"), wide)).toBe(0);
    });
});
