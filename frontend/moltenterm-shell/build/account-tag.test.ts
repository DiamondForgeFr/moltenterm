// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account tag (FR-ACCT-015, #2906, AC-3 and AC-4): the identity of an account is eight palette colours written once in
// tokens.css, in both themes, and one component, AccountTag (suite/account-tag.tsx), drawn by every surface. The guard reads
// the sources: a surface that draws an account mark by hand, a stylesheet that recolours the tag, and a raw colour on it all
// fail, and so does a palette that holds the action's orange, a state colour of the heat scale or a text that cannot be read
// on its fill, and so does a startup chunk that carries the tag (it loads through settings/agent-accounts-lazy.tsx). An
// exception goes in the allow-lists below with its reason.

import { generate, parse, walk } from "css-tree";
import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseColor } from "../accent";
import { AccountColors } from "../suite/account-palette";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";
const TokensCss = `${Shell}/tokens.css`;
const LabelsCss = `${Shell}/suite/labels.css`;
const TagTsx = `${Shell}/suite/account-tag.tsx`;
const LazyTsx = `${Shell}/settings/agent-accounts-lazy.tsx`;

// Where each theme writes the palette: dark in the root, light on the root with .mt-light, and the dark island that the light
// theme keeps for the surfaces that stay dark.
const Scopes = {
    dark: ":root",
    light: ":root.mt-light",
    island: ":root.mt-light [data-mt-dark-surface]",
};

// The marks: a class that only AccountTag, AccountOffMark and AccountSwatch draw, and the rules for them that only labels.css
// writes. The name classes (df-acct-named, df-acct-name) are layout around a tag and may be placed by a surface.
const MarkClasses = ["df-acct-tag", "df-acct-swatch", "df-acct-off"];
const NameClasses = ["df-acct-named", "df-acct-name"];

// A property that paints a mark or its name: a surface may place a name, never paint one.
const Paints = /^(?:background(?:-color|-image)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|fill|stroke|box-shadow|filter|--acct(?:-fg)?|--df-acct-.*|--mt-acct-.*)$/;

// file → why it may name an account mark or slot though it is no part of the tag.
export const MarkupAllowed: Record<string, string> = {};
export const StyleAllowed: Record<string, string> = {};

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

function filesOf(pattern: RegExp): string[] {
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

// Comments name what they explain: a guard reads the code.
function code(path: string): string {
    return read(path)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

type Rule = { file: string; selector: string; classes: string[]; declarations: Map<string, string> };

function rulesOf(file: string, css: string): Rule[] {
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
                const classes: string[] = [];
                walk(selector, {
                    visit: "ClassSelector",
                    enter(cls) {
                        classes.push(cls.name);
                    },
                });
                rules.push({ file, selector: generate(selector), classes, declarations });
            });
        },
    });
    return rules;
}

// Read while the file is collected: collection has no timeout, and a loaded machine stretches a whole-tree scan past a
// test's 5 s (#2274). The tests only read the results.
const Sources = Object.fromEntries(filesOf(/\.tsx?$/).map((path) => [path, code(path)]));
const Rules = filesOf(/\.css$/).flatMap((file) => rulesOf(file, read(file)));
const TokenRules = rulesOf(TokensCss, read(TokensCss));

function scopeValues(selector: string): Map<string, string> {
    const values = new Map<string, string>();
    for (const rule of TokenRules) {
        if (rule.selector.replace(/\s+/g, " ") === selector) {
            rule.declarations.forEach((value, property) => values.set(property, value));
        }
    }
    return values;
}

function hueOf(hex: string): number {
    const { r, g, b } = parseColor(hex);
    const [rn, gn, bn] = [r / 255, g / 255, b / 255];
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    if (max === min) {
        return 0;
    }
    const d = max - min;
    const h = max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
    return (h * 60 + 360) % 360;
}

describe("the palette is eight colours, written once, in both themes (AC-3)", () => {
    it.each(Object.entries(Scopes))("%s: holds a fill and its text for each of the eight keys", (_theme, selector) => {
        const values = scopeValues(selector);
        for (const key of AccountColors) {
            expect(values.get(`--mt-acct-${key}`), `--mt-acct-${key} in ${selector}`).toMatch(/^#[0-9a-f]{6}$/i);
            expect(values.get(`--mt-acct-${key}-fg`), `--mt-acct-${key}-fg in ${selector}`).toMatch(/^#[0-9a-f]{6}$/i);
        }
        const keys = [...values.keys()].filter((k) => /^--mt-acct-/.test(k));
        expect(keys).toHaveLength(AccountColors.length * 2);
    });

    it("keeps the dark island of the light theme on the dark theme's own palette", () => {
        const dark = scopeValues(Scopes.dark);
        const island = scopeValues(Scopes.island);
        for (const key of AccountColors) {
            expect(island.get(`--mt-acct-${key}`)).toBe(dark.get(`--mt-acct-${key}`));
            expect(island.get(`--mt-acct-${key}-fg`)).toBe(dark.get(`--mt-acct-${key}-fg`));
        }
    });

    it.each(Object.entries(Scopes))("%s: reads its text on its fill at 4.5:1 at least (NFR-ACCT-007)", (_theme, selector) => {
        const values = scopeValues(selector);
        for (const key of AccountColors) {
            const ratio = contrastRatio(parseColor(values.get(`--mt-acct-${key}`)), parseColor(values.get(`--mt-acct-${key}-fg`)));
            expect(ratio, `colour ${key} in ${selector}`).toBeGreaterThanOrEqual(4.5);
        }
    });

    it.each(Object.entries(Scopes))("%s: holds eight colours that differ from one another", (_theme, selector) => {
        const values = scopeValues(selector);
        const fills = AccountColors.map((key) => values.get(`--mt-acct-${key}`).toLowerCase());
        expect(new Set(fills).size).toBe(AccountColors.length);
    });

    it.each(Object.entries(Scopes))("%s: holds no state colour of the heat scale and no orange", (_theme, selector) => {
        const values = scopeValues(selector);
        const own = scopeValues(selector === Scopes.island ? Scopes.dark : selector);
        const states = [...own.entries()]
            .filter(([property]) => /^--mt-(?:state-(?:blocked|running|ready|draft|waiting|warning)|action(?:-text)?|accent)$/.test(property))
            .map(([, value]) => value.toLowerCase())
            .filter((value) => /^#[0-9a-f]{6}$/.test(value));
        expect(states.length).toBeGreaterThan(0);
        for (const key of AccountColors) {
            const fill = values.get(`--mt-acct-${key}`).toLowerCase();
            expect(states, `colour ${key} in ${selector}`).not.toContain(fill);
            // The action's orange and the heat scale's running and warning sit between 10 and 55 degrees of hue.
            const hue = hueOf(fill);
            expect(hue < 10 || hue > 55, `colour ${key} (${fill}) is orange or amber`).toBe(true);
        }
    });

    it("reaches the kit by slots: --df-acct-N is --mt-acct-N, and nothing else writes the palette", () => {
        const writers = Rules.filter((rule) =>
            [...rule.declarations.keys()].some((property) => /^--(?:mt|df)-acct-\d/.test(property))
        ).map((rule) => rule.file);
        expect([...new Set(writers)]).toEqual([TokensCss]);
        const slots = scopeValues(":root");
        for (const key of AccountColors) {
            expect(slots.get(`--df-acct-${key}`)).toBe(`var(--mt-acct-${key})`);
            expect(slots.get(`--df-acct-${key}-fg`)).toBe(`var(--mt-acct-${key}-fg)`);
        }
    });

    it("lets no free colour be typed: the palette's keys are the only ones the model accepts", () => {
        expect(AccountColors).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
        const typed = Object.entries(Sources)
            .filter(([path]) => path.startsWith(`${Shell}/settings/agent-accounts`) || path === TagTsx)
            .filter(([, text]) => /type="color"|input\[type=color\]/.test(text))
            .map(([path]) => path);
        expect(typed).toEqual([]);
    });
});

describe("the tag is one component, drawn by every surface (AC-4)", () => {
    it("is written in suite/account-tag.tsx: the tag, the off mark, the name and the swatch", () => {
        const kit = Sources[TagTsx];
        for (const name of ["AccountTag", "AccountOffMark", "AccountNamed", "AccountSwatch"]) {
            expect(kit, name).toMatch(new RegExp(`export function ${name}\\b`));
        }
        expect(kit).toContain('"df-acct-tag"');
        expect(kit).toContain("data-acct={");
    });

    it.each([...MarkClasses, "data-acct"])("%s is named by no source of a surface", (name) => {
        const offenders = Object.entries(Sources)
            .filter(([path, text]) => path !== TagTsx && MarkupAllowed[path] == null && text.includes(name))
            .filter(([path]) => !/\.test\.tsx?$/.test(path))
            .map(([path]) => path);
        expect(offenders).toEqual([]);
    });

    it("lets no surface write a colour slot of the palette: the tag reads them, nothing else does", () => {
        const offenders = Object.entries(Sources)
            .filter(([path, text]) => path !== TagTsx && /--(?:mt|df)-acct-|--acct(?:-fg)?\b/.test(text))
            .map(([path]) => path);
        expect(offenders).toEqual([]);
    });

    it("lets no surface take a palette colour into a class or a style of its own", () => {
        const offenders = Object.entries(Sources)
            .filter(([path]) => path !== TagTsx && /\.tsx$/.test(path))
            .filter(([, text]) =>
                /(?:className|style)=\{[^}\n]*\b(?:account|acct|ident)\w*\.(?:color|colour)\b/i.test(text) ||
                /\b(?:bg|text|border|fill|stroke|ring)-(?:acct|account)\b/.test(text)
            )
            .map(([path]) => path);
        expect(offenders).toEqual([]);
    });

    // The surfaces of the mockup, each drawing the account through the suite's components and by no mark of its own.
    it.each([
        [`${Shell}/settings/settings-accounts.tsx`, "AccountTag", "a row of Settings"],
        [`${Shell}/settings/agent-accounts-ui.tsx`, "AccountTag", "the add form and the field's value"],
        [`${Shell}/settings/agent-accounts-identity.tsx`, "AccountSwatch", "the editor's swatches"],
        [`${Shell}/header/header-account.tsx`, "AccountTag", "a pane's header"],
        [`${Shell}/sidebar/sidebar-agent-account.tsx`, "AccountTag", "the agent's card"],
        [`${Shell}/companion/companion-place.tsx`, "AccountNamed", "the companion's main agent"],
    ])("%s draws %s, for %s", (path, component) => {
        expect(Sources[path]).toMatch(new RegExp(`\\b${component}\\b`));
        expect(Sources[path]).toMatch(/from "(?:\.\.?\/)+(?:suite\/)?account-tag"/);
    });

    it("draws the menus' rows through the lazy shim, which is the kit's AccountNamed once loaded", () => {
        const menu = Sources[`${Shell}/menu/menu-surface.tsx`];
        expect(menu).toMatch(/\bAccountNamed\b/);
        expect(menu).toMatch(/import \{ AccountNamed \} from "\.\.\/settings\/agent-accounts-lazy"/);
        expect(Sources[LazyTsx]).toMatch(/<surfaces\.AccountNamed \{\.\.\.props\} \/>/);
    });

    it("hands an account's identity to the tag through accountTagProps, with its name for assistive technology", () => {
        const model = Sources[`${Shell}/settings/agent-accounts-model.ts`];
        expect(model).toMatch(/"aria-label": t\("accounts\.tag\.label", \{ name: account\.name \}\)/);
        const kit = Sources[TagTsx];
        expect(kit).toMatch(/role="img"/);
    });

    it("never leaves a tag without a name: the tag's aria-label is required by its props", () => {
        const kit = read(TagTsx);
        expect(kit).toMatch(/AccountTagProps = [\s\S]*?"aria-label": string/);
    });
});

describe("the tag stays off the startup JavaScript (FR-PERF-007)", () => {
    const importersOf = (needle: RegExp) =>
        Object.entries(Sources)
            .filter(([, text]) => needle.test(text))
            .map(([path]) => path)
            .sort();

    it("loads as one chunk, which only agent-accounts-lazy.tsx imports, and dynamically", () => {
        expect(importersOf(/agent-accounts-surfaces"/)).toEqual([LazyTsx]);
        expect(Sources[LazyTsx]).toMatch(/import\("\.\/agent-accounts-surfaces"\)/);
        expect(Sources[LazyTsx]).not.toMatch(/^import [^\n]* from "\.\/agent-accounts-surfaces"/m);
    });

    it("is imported by the surfaces of the chunk and by the lazy views, never by a file the entry loads", () => {
        const lazyViews = [
            `${Shell}/companion/companion-place.tsx`,
            `${Shell}/header/header-account.tsx`,
            `${Shell}/settings/agent-accounts-identity.tsx`,
            `${Shell}/settings/agent-accounts-surfaces.tsx`,
            `${Shell}/settings/agent-accounts-ui.tsx`,
            `${Shell}/settings/settings-accounts.tsx`,
            `${Shell}/sidebar/sidebar-agent-account.tsx`,
        ];
        const importers = importersOf(/\/account-tag"/).filter(
            (path) => !path.startsWith("frontend/preview/") && path !== LazyTsx
        );
        expect(importers).toEqual([...lazyViews].sort());
    });

    it("lets the lazy shims know the tag's props as a type only, which the build erases", () => {
        expect(Sources[LazyTsx]).toMatch(/import type \{ AccountNamedProps \} from "\.\.\/suite\/account-tag"/);
        expect(Sources[LazyTsx].match(/\/account-tag"/g)).toHaveLength(1);
    });
});

describe("the tag's stylesheet (AC-4)", () => {
    it("is written in suite/labels.css only: no other stylesheet has a rule for a mark", () => {
        const offenders = Rules.filter(
            (rule) => rule.file !== LabelsCss && StyleAllowed[rule.file] == null && rule.classes.some((c) => MarkClasses.includes(c))
        ).map((rule) => `${rule.file}: ${rule.selector}`);
        expect(offenders).toEqual([]);
    });

    it("lets a surface place a name, never paint a mark or a name", () => {
        const offenders = Rules.filter(
            (rule) => rule.file !== LabelsCss && rule.classes.some((c) => NameClasses.includes(c))
        )
            .filter((rule) => [...rule.declarations.keys()].some((property) => Paints.test(property)))
            .map((rule) => `${rule.file}: ${rule.selector}`);
        expect(offenders).toEqual([]);
    });

    it("fills the tag and the swatch from the palette's slots, and writes no colour of its own", () => {
        const marks = Rules.filter((rule) => rule.file === LabelsCss && rule.classes.some((c) => MarkClasses.includes(c)));
        expect(marks.length).toBeGreaterThan(0);
        for (const rule of marks) {
            for (const [property, value] of rule.declarations) {
                expect(value, `${rule.selector} { ${property} }`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(?:white|black)(?![\w-])/);
            }
        }
        const tag = marks.find((rule) => rule.selector === ".df-acct-tag");
        expect(tag.declarations.get("background")).toBe("var(--acct)");
        expect(tag.declarations.get("color")).toBe("var(--acct-fg)");
        const swatch = marks.find((rule) => rule.selector === ".df-acct-swatch");
        expect(swatch.declarations.get("background")).toBe("var(--acct)");
    });

    it("maps each key of the palette to its own slots, for the tag and the swatch alike", () => {
        for (const key of AccountColors.filter((k) => k !== "1")) {
            for (const mark of ["df-acct-tag", "df-acct-swatch"]) {
                const rule = Rules.find((r) => r.file === LabelsCss && r.selector === `.${mark}[data-acct="${key}"]`);
                expect(rule, `${mark} ${key}`).toBeDefined();
                expect(rule.declarations.get("--acct")).toContain(`var(--df-acct-${key},`);
                expect(rule.declarations.get("--acct-fg")).toContain(`var(--df-acct-${key}-fg,`);
            }
        }
    });

    it("reads its type size from a slot of the kit, in tokens", () => {
        const tag = Rules.find((r) => r.file === LabelsCss && r.selector === ".df-acct-tag");
        expect(tag.declarations.get("font-size")).toBe("var(--df-text-acct)");
        expect(tag.declarations.get("font-weight")).toBe("var(--df-weight-semibold)");
    });
});
