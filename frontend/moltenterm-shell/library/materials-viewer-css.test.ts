// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The viewer's stylesheet draws its own layout and leaves the suite kit's pieces as they are (FR-MAT-019, #3004): a
// button is a MoltenButton, whose colour, hover, focus and disabled look are the kit's (suite-language.md, "Buttons").
// The stylesheet is read while the file is collected, as the other whole-file scans of the shell are.

import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

const Css = readFileSync(resolve(__dirname, "materials-viewer.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Rule = { selectors: string[]; properties: string[] };

const Rules: Rule[] = [...Css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1].split(",").map((s) => s.trim()),
    properties: m[2]
        .split(";")
        .map((d) => d.split(":")[0].trim())
        .filter((p) => p !== ""),
}));

function rulesOf(selector: RegExp): Rule[] {
    return Rules.filter((rule) => rule.selectors.some((s) => selector.test(s)));
}

describe("the viewer's stylesheet and the suite's button", () => {
    it("restyles no button of the kit: the foot's buttons keep their size and nothing else of their own", () => {
        const rules = rulesOf(/^\.mt-vw-foot-btn(?![\w-])(?!\s*>)/);
        expect(rules.length).toBeGreaterThan(0);
        for (const rule of rules) {
            expect(rule.selectors).toEqual([".mt-vw-foot-btn"]);
            expect(rule.properties.filter((p) => p !== "width" && p !== "height")).toEqual([]);
        }
    });

    it("sets no hover, focus or disabled look of a kit button", () => {
        expect(rulesOf(/^\.mt-vw-(foot-btn|open)\S*:(hover|focus|disabled|active)/)).toEqual([]);
    });
});
