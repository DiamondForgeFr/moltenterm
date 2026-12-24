// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One column for the conversation and its message field (#3070), after the validated mockup of #3067: the turns and steps of
// the list, the state line under it, the message field, the notice above it and the message on its way share the same left
// and right edges at every width of the panel, and a message that goes from "Sending" to recorded does not move sideways. The
// edges come from two tokens (--mt-conv-column, --mt-conv-gutter), defined once and read by every rule that sets the column:
// two values that merely match drift apart (a max-width that counts its padding, a narrower gutter in a narrow panel). A unit
// run draws nothing, so this guard asserts that cause; the edges themselves are measured in a browser on the preview server.

import { readFileSync } from "fs";
import { join, resolve } from "path";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";

const Shell = resolve(__dirname, "..");

const Column = "var(--mt-conv-column)";
const Gutter = "var(--mt-conv-gutter)";
const ColumnWithGutters = `calc(${Column} + 2 * ${Gutter})`;

const Sheets = {
    tokens: "tokens.css",
    list: "conversation/conversation.css",
    field: "conversation/composer/composer.css",
};

function parse(file: string) {
    return postcss.parse(readFileSync(join(Shell, file), "utf8"));
}

type Placed = { rule: Rule; atRoot: boolean };

function rulesOf(file: string, selector: string): Placed[] {
    const rtn: Placed[] = [];
    parse(file).walkRules((rule: Rule) => {
        if (rule.selectors.some((s) => s.trim() === selector)) {
            rtn.push({ rule, atRoot: rule.parent?.type === "root" });
        }
    });
    return rtn;
}

function valuesOf(file: string, selector: string, prop: string): string[] {
    const rtn: string[] = [];
    for (const { rule } of rulesOf(file, selector)) {
        rule.walkDecls(prop, (decl) => {
            rtn.push(decl.value.replace(/\s+/g, " ").trim());
        });
    }
    return rtn;
}

function declarationsOfToken(file: string, name: string): string[] {
    const rtn: string[] = [];
    parse(file).walkDecls(name, (decl) => {
        rtn.push(decl.value.trim());
    });
    return rtn;
}

// Read while the file is collected: collection has no timeout (#2274).
const ColumnTokens = [Column, Gutter].map((v) => v.slice(4, -1));
const TokenValues = Object.fromEntries(ColumnTokens.map((name) => [name, declarationsOfToken(Sheets.tokens, name)]));
const ColumnRules = [
    { file: Sheets.list, selector: ".mt-conv-scroll", prop: "padding", has: Gutter },
    { file: Sheets.list, selector: ".mt-conv-col", prop: "max-width", is: Column },
    { file: Sheets.list, selector: ".mt-conv-strip", prop: "max-width", is: ColumnWithGutters },
    { file: Sheets.list, selector: ".mt-conv-strip", prop: "padding", has: Gutter },
    { file: Sheets.field, selector: ".mt-composer-col", prop: "max-width", is: ColumnWithGutters },
    { file: Sheets.field, selector: ".mt-composer-col", prop: "padding", has: Gutter },
].map((rule) => ({ ...rule, values: valuesOf(rule.file, rule.selector, rule.prop) }));
const Sources = Object.fromEntries(
    Object.entries(Sheets).map(([key, file]) => [key, readFileSync(join(Shell, file), "utf8")])
);
const Bubbles = {
    recorded: { file: Sheets.list, selector: ".mt-conv-me" },
    onItsWay: { file: Sheets.field, selector: ".mt-composer-sent-text" },
};
const BubbleWidths = Object.fromEntries(
    Object.entries(Bubbles).map(([key, { file, selector }]) => [
        key,
        { max: valuesOf(file, selector, "max-width"), rules: rulesOf(file, selector) },
    ])
);
const FieldRules = Object.fromEntries(
    [".mt-composer", ".mt-composer-col", ".mt-composer-box", ".mt-composer-sent", ".mt-composer-sent-text"].map(
        (selector) => [selector, rulesOf(Sheets.field, selector)]
    )
);

describe("the conversation and its message field are one column (#3070)", () => {
    it("defines the column and its gutter once, as lengths", () => {
        for (const name of ColumnTokens) {
            expect(TokenValues[name], `${name} is declared once in tokens.css`).toHaveLength(1);
            expect(TokenValues[name][0]).toMatch(/^\d+px$/);
        }
    });

    it("has the list, the state line and the field read them, and nothing else", () => {
        for (const { file, selector, prop, is, has, values } of ColumnRules) {
            expect(values, `${selector} sets ${prop} in ${file}`).toHaveLength(1);
            if (is != null) {
                expect(values[0], `${selector} ${prop}`).toBe(is);
            }
            if (has != null) {
                expect(values[0], `${selector} ${prop}`).toContain(has);
            }
        }
    });

    it("draws the column's rules at the root of their stylesheet, never in a media or container query that changes them", () => {
        for (const { file, selector } of ColumnRules) {
            for (const { atRoot } of rulesOf(file, selector)) {
                expect(atRoot, `${selector} in ${file} is inside an at-rule`).toBe(true);
            }
        }
        for (const [selector, placed] of Object.entries(FieldRules)) {
            for (const { atRoot } of placed) {
                expect(atRoot, `${selector} of the field is inside an at-rule`).toBe(true);
            }
        }
    });

    it("writes no width of the column of its own in the two stylesheets", () => {
        for (const key of ["list", "field"]) {
            expect(Sources[key], key).not.toMatch(/\b(720|760)\s?px\b/);
        }
    });

    it("gives the message on its way the recorded message's width, so that it does not move when it is recorded", () => {
        const { recorded, onItsWay } = BubbleWidths;
        expect(recorded.max).toHaveLength(1);
        expect(onItsWay.max).toEqual(recorded.max);
        for (const { atRoot } of [...recorded.rules, ...onItsWay.rules]) {
            expect(atRoot).toBe(true);
        }
    });
});
