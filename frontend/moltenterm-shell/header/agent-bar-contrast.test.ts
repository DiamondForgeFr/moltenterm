// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What an agent's bar says on a fill of its own colour (the state, a remote connection, a way out) reads at 4.5:1 in both
// themes, at rest and under the pointer (WCAG 1.4.3, #3159). The colours are the stylesheets' own: the rules and the tokens are
// read from disk and mixed as a browser mixes them.

import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, mixColor, parseColor } from "../accent";

type Rgb = ReturnType<typeof parseColor>;
type Theme = Map<string, string>;

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\/\*[^]*?\*\//g, "");
const barCss = read("./agent-bar.css");
const headerCss = read("./header.css");
const tokensCss = read("../tokens.css");
// Its rules sit in a layer, one level in.
const labelsCss = read("../suite/labels.css").replace(/\n +/g, "\n");

function rulesOf(css: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return [...css.matchAll(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, "g"))].map((m) => m[1]).join("");
}

const tokensOf = (selector: string): [string, string][] =>
    [...rulesOf(tokensCss, selector).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]);
// The second selector holds the slots of the suite's kit.
const dark: Theme = new Map([...tokensOf(":root,\n.mt-light [data-mt-dark-surface]"), ...tokensOf(":root")]);
const light: Theme = new Map([...dark, ...tokensOf(":root.mt-light")]);

// "a, b(c, d), e" in its three parts.
function args(list: string): string[] {
    const rtn = [""];
    let depth = 0;
    for (const char of list) {
        depth += char === "(" ? 1 : char === ")" ? -1 : 0;
        if (char === "," && depth === 0) {
            rtn.push("");
        } else {
            rtn[rtn.length - 1] += char;
        }
    }
    return rtn.map((arg) => arg.trim());
}

// The colour a value draws over a ground. text: what currentColor stands for.
function colourOf(theme: Theme, value: string, ground: Rgb, text?: Rgb): Rgb {
    const call = /^([\w-]+)\(([^]*)\)$/.exec(value);
    if (call == null) {
        const named: Record<string, Rgb> = { transparent: ground, currentColor: text };
        return named[value] ?? parseColor(value);
    }
    if (call[1] === "var") {
        const [name, fallback] = args(call[2]);
        return colourOf(theme, theme.get(name) ?? fallback, ground, text);
    }
    const [, first, second] = args(call[2]);
    const [, colour, share] = /^([^]*) (\d+)%$/.exec(first);
    return mixColor(colourOf(theme, colour, ground, text), colourOf(theme, second, ground, text), Number(share));
}

function property(css: string, selector: string, name: string): string {
    const found = new RegExp(`(?:^|\\s)${name}:\\s*([^;]+);`).exec(rulesOf(css, selector));
    if (found == null) {
        throw new Error(`${selector} has no ${name}`);
    }
    return found[1];
}

type Mark = { colour: string; rest: string; hover: string };

const Marks: Record<string, Mark> = {
    "an agent that waits": {
        colour: property(headerCss, ".molten-pill.is-waiting", "color"),
        rest: property(barCss, ".mt-bar-lead .molten-pill.is-waiting", "background"),
        hover: property(barCss, ".mt-bar-lead button.molten-pill.is-waiting:hover", "background"),
    },
    "an error": {
        colour: property(headerCss, ".molten-pill.is-danger", "color"),
        rest: property(headerCss, ".molten-pill.is-danger", "background"),
        hover: property(headerCss, "button.molten-pill.is-danger:hover", "background"),
    },
    "a warning": {
        colour: property(headerCss, ".molten-pill.is-warning", "color"),
        rest: property(headerCss, ".molten-pill.is-warning", "background"),
        hover: property(headerCss, "button.molten-pill.is-warning:hover", "background"),
    },
    "a remote connection": {
        colour: property(barCss, ".mt-bar-remote", "color"),
        rest: property(barCss, ".mt-bar-remote", "background"),
        hover: property(barCss, ".mt-bar-remote:hover", "background"),
    },
    // The suite's own tag, which has no hover.
    "a check that failed": {
        colour: property(labelsCss, '.df-tag[data-tone="danger"]', "--df-tag-fg"),
        rest: property(labelsCss, '.df-tag[data-tone="danger"]', "--df-tag-fill"),
        hover: property(labelsCss, '.df-tag[data-tone="danger"]', "--df-tag-fill"),
    },
};
const Action = {
    rest: property(headerCss, ".molten-pill-action", "background"),
    hover: property(headerCss, ".molten-pill-action:hover", "background"),
};

describe.each([
    ["dark", dark],
    ["light", light],
])("the words of the bar in the %s theme", (_, theme) => {
    const bar = colourOf(theme, "var(--mt-surface-1)", null);

    it.each(Object.entries(Marks))("%s reads at 4.5:1 at rest and under the pointer", (_name, mark) => {
        const words = colourOf(theme, mark.colour, bar);
        expect(contrastRatio(words, colourOf(theme, mark.rest, bar)), "at rest").toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(words, colourOf(theme, mark.hover, bar)), "under the pointer").toBeGreaterThanOrEqual(4.5);
    });

    // The worktree that is gone is the only pill of the bar with a button of its own (Unlink).
    it("the button in a warning reads at 4.5:1 at rest and under the pointer", () => {
        const words = colourOf(theme, Marks["a warning"].colour, bar);
        const pill = colourOf(theme, Marks["a warning"].rest, bar);
        expect(contrastRatio(words, colourOf(theme, Action.rest, pill, words)), "at rest").toBeGreaterThanOrEqual(4.5);
        expect(
            contrastRatio(words, colourOf(theme, Action.hover, pill, words)),
            "under the pointer"
        ).toBeGreaterThanOrEqual(4.5);
    });
});

describe("the bar's own ground and tints", () => {
    it("are the panels' first surface, and the states' own colours in the dark theme", () => {
        expect(barCss).toMatch(/\[data-mt-agent-bar\] \{[^}]*background: var\(--mt-surface-1\);/);
        const state = (name: string) => colourOf(dark, `var(${name})`, null);
        expect(colourOf(dark, Marks["an agent that waits"].colour, null)).toEqual(state("--mt-state-waiting"));
        expect(colourOf(dark, Marks["an error"].colour, null)).toEqual(state("--mt-danger-text"));
        expect(colourOf(dark, Marks["a remote connection"].colour, null)).toEqual(state("--mt-state-warning"));
    });
});
