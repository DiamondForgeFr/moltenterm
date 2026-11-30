// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The select's frame on a button that opens a menu (#2688): the kit's field for a choice whose rows say more than an option.

import { readFileSync } from "fs";
import { join, resolve } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MenuSelectField, SelectField } from "./fields";

const Root = resolve(__dirname, "../../..");

describe("MenuSelectField", () => {
    it("is a button in the select's frame, that opens a menu, with the value then a chevron", () => {
        const html = renderToStaticMarkup(<MenuSelectField aria-label="Account">Pro</MenuSelectField>);
        expect(html).toMatch(
            /^<button aria-label="Account" type="button" aria-haspopup="menu" aria-expanded="false" class="df-select df-select-menu">/
        );
        expect(html).toContain('<span class="df-select-value">Pro</span>');
        expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
    });

    it("says it is open, so the frame takes the accent as a focused field does", () => {
        expect(renderToStaticMarkup(<MenuSelectField open>Pro</MenuSelectField>)).toContain('aria-expanded="true"');
        const css = readFileSync(join(Root, "frontend/moltenterm-shell/suite/fields.css"), "utf8");
        expect(css).toMatch(
            /\.df-select-menu\[aria-expanded="true"\] \{\s*border-color: var\(--df-accent-ink, var\(--df-accent\)\);/
        );
    });

    it("takes the size and the fill of the kit's fields, and never submits a form", () => {
        const html = renderToStaticMarkup(
            <MenuSelectField size="lg" fill="sunk" className="min-w-[210px]">
                Pro
            </MenuSelectField>
        );
        expect(html).toContain('data-size="lg"');
        expect(html).toContain('data-fill="sunk"');
        expect(html).toContain('class="df-select df-select-menu min-w-[210px]"');
        expect(html).toContain('type="button"');
    });

    it("leaves the native select as it was", () => {
        const html = renderToStaticMarkup(
            <SelectField>
                <option>a</option>
            </SelectField>
        );
        expect(html).toContain('class="df-select"');
        expect(html).not.toContain("df-select-menu");
    });
});
