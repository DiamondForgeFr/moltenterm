// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One focus ring per suite field (#2752): a field marks its focus with its frame's accent border, and nothing else. The app's
// keyboard ring is an unlayered :focus-visible rule (moltenterm-shell.css), and an unlayered rule outranks every rule of a
// cascade layer whatever its specificity: the kit's `outline: none` inside @layer components lost to it, and the search field
// showed a second, square outline round its bare input. The guard reads the two stylesheets and plays that part of the
// cascade: the kit's reset must be unlayered and at least as specific as the app's ring.

import { readFileSync } from "fs";
import { join, resolve } from "path";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";

const Shell = resolve(__dirname, "..");

type FocusRule = { selector: string; outline: string; layered: boolean; source: string };

function focusRules(file: string): FocusRule[] {
    const root = postcss.parse(readFileSync(join(Shell, file), "utf8"));
    const rtn: FocusRule[] = [];
    root.walkRules((rule: Rule) => {
        const outline = rule.nodes.find((n) => n.type === "decl" && n.prop === "outline");
        if (outline == null || outline.type !== "decl") {
            return;
        }
        let layered = false;
        for (let p = rule.parent; p != null && p.type !== "root"; p = p.parent) {
            if (p.type === "atrule" && (p as any).name === "layer") {
                layered = true;
            }
        }
        for (const selector of rule.selectors) {
            if (selector.includes(":focus-visible")) {
                rtn.push({ selector: selector.trim(), outline: outline.value, layered, source: file });
            }
        }
    });
    return rtn;
}

// Read while the file is collected: collection has no timeout (#2274).
const AppRules = focusRules("moltenterm-shell.css");
const KitRules = focusRules("suite/fields.css");

// The bare focusable elements of the kit's fields: TextField and TextArea, SelectField and MenuSelectField, the input
// inside SearchField.
const Fields = [".df-input", ".df-select", ".df-search-input"];

describe("a suite field draws one focus ring (#2752)", () => {
    it("the app's keyboard ring is the unlayered :focus-visible rule the kit must outrank", () => {
        const ring = AppRules.find((r) => r.selector === ":where(:focus-visible)");
        expect(ring, "the app's ring moved: update this guard").toBeDefined();
        expect(ring.layered).toBe(false);
        expect(ring.outline).not.toBe("none");
    });

    it.each(Fields)("%s drops the app's ring, outside any layer", (field) => {
        const reset = KitRules.find((r) => r.selector === `${field}:focus-visible` && r.outline === "none");
        expect(reset, `${field}:focus-visible { outline: none } in suite/fields.css`).toBeDefined();
        expect(reset.layered, `${field}'s reset sits in a layer, where the app's unlayered ring wins`).toBe(false);
    });
});
