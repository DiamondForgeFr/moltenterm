// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account tag and its pieces (FR-ACCT-015, #2906): what AccountTag, AccountNamed, AccountOffMark and AccountSwatch draw, and
// what they leave out. The stylesheet is read as text (no browser here): build/account-tag.test.ts guards its rules.

import { readFileSync } from "fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccountColors, AccountIconNames } from "./account-palette";
import { accountIconGlyph, AccountNamed, AccountOffMark, AccountSwatch, AccountTag } from "./account-tag";

const Css = readFileSync(new URL("./labels.css", import.meta.url), "utf8");

describe("AccountTag", () => {
    it("is a named image holding the label, in the colour of its key", () => {
        const html = renderToStaticMarkup(<AccountTag color="3" label="PRO" aria-label="Account: Pro" />);
        expect(html).toBe('<span aria-label="Account: Pro" class="df-acct-tag" role="img" data-acct="3">PRO</span>');
    });

    it("holds the icon in place of its label when it has one, hidden from assistive technology", () => {
        const html = renderToStaticMarkup(
            <AccountTag color="2" label="W" icon="briefcase" aria-label="Account: Work" />
        );
        expect(html).toContain("<svg");
        expect(html).toContain('aria-hidden="true"');
        expect(html).not.toMatch(/>W</);
        expect(html).toContain('aria-label="Account: Work"');
    });

    it("keeps the label when the icon is none of the list's", () => {
        const html = renderToStaticMarkup(<AccountTag color="2" label="W" icon="rocket" aria-label="Account: Work" />);
        expect(html).not.toContain("<svg");
        expect(html).toContain(">W</span>");
    });

    it("draws a key that is no colour of the palette as the first colour, never as one of its own", () => {
        for (const color of ["0", "9", "#ff0000", "", undefined]) {
            const html = renderToStaticMarkup(<AccountTag color={color} label="A" aria-label="Account: A" />);
            expect(html, String(color)).toContain('data-acct="1"');
            expect(html, String(color)).not.toContain("style=");
        }
    });

    it("is small by default and medium when asked, in the two sizes the stylesheet has", () => {
        const sm = renderToStaticMarkup(<AccountTag color="1" label="A" aria-label="Account: A" />);
        const md = renderToStaticMarkup(<AccountTag color="1" label="A" size="md" aria-label="Account: A" />);
        expect(sm).not.toContain("data-size");
        expect(md).toContain('data-size="md"');
        expect(Css).toMatch(/\.df-acct-tag\s*\{[^}]*height: 16px;/);
        expect(Css).toMatch(/\.df-acct-tag\[data-size="md"\]\s*\{[^}]*height: 20px;/);
    });

    it("keeps the class a surface hands it next to its own", () => {
        const html = renderToStaticMarkup(
            <AccountTag color="1" label="A" className="mt-here" aria-label="Account: A" />
        );
        expect(html).toContain('class="df-acct-tag mt-here"');
    });

    it("has a colour for each key of the palette, and an icon for each name of the list", () => {
        for (const key of AccountColors.filter((k) => k !== "1")) {
            expect(Css, key).toContain(`.df-acct-tag[data-acct="${key}"]`);
        }
        for (const name of AccountIconNames) {
            expect(accountIconGlyph(name), name).not.toBeNull();
        }
        expect(accountIconGlyph("rocket")).toBeNull();
        expect(accountIconGlyph(undefined)).toBeNull();
    });
});

describe("AccountNamed", () => {
    it("is the tag, then the name, and nothing after them on the workspace's own account", () => {
        const html = renderToStaticMarkup(<AccountNamed name="Work" color="2" label="W" aria-label="Account: Work" />);
        expect(html).toBe(
            '<span class="df-acct-named"><span aria-label="Account: Work" class="df-acct-tag" role="img" data-acct="2">W</span><span class="df-acct-name">Work</span></span>'
        );
    });

    it("ends on the warning mark, which says in words that the account is not the workspace's", () => {
        const html = renderToStaticMarkup(
            <AccountNamed
                name="Work"
                color="2"
                label="W"
                aria-label="Account: Work"
                off={{ label: "Not the account of this workspace" }}
            />
        );
        expect(html).toMatch(
            /<span class="df-acct-name">Work<\/span><span aria-label="Not the account of this workspace" class="df-acct-off" role="img"><svg/
        );
    });

    it("takes the name as text, never as markup", () => {
        const html = renderToStaticMarkup(
            <AccountNamed name="<b>Work</b>" color="2" label="W" aria-label="Account: Work" />
        );
        expect(html).toContain("&lt;b&gt;Work&lt;/b&gt;");
        expect(html).not.toContain("<b>");
    });
});

describe("AccountOffMark", () => {
    it("is a named image holding a shape, so the mismatch never rests on a colour alone", () => {
        const html = renderToStaticMarkup(<AccountOffMark aria-label="Not the account of this workspace" />);
        expect(html).toContain('role="img"');
        expect(html).toContain("<svg");
        expect(html).toContain('aria-label="Not the account of this workspace"');
    });

    it("takes the warning tone from the kit's slot", () => {
        expect(Css).toMatch(/\.df-acct-off\s*\{[^}]*color: var\(--df-state-warning\);/);
    });
});

describe("AccountSwatch", () => {
    it("is a radio of its key, checked or not, that a click does not submit", () => {
        const on = renderToStaticMarkup(<AccountSwatch color="4" checked aria-label="Colour 4" />);
        expect(on).toContain('type="button"');
        expect(on).toContain('role="radio"');
        expect(on).toContain('aria-checked="true"');
        expect(on).toContain('data-acct="4"');
        const off = renderToStaticMarkup(<AccountSwatch color="4" checked={false} aria-label="Colour 4" />);
        expect(off).toContain('aria-checked="false"');
    });

    it("is marked when another account has its colour, and still allowed", () => {
        const used = renderToStaticMarkup(<AccountSwatch color="4" checked={false} used aria-label="Colour 4" />);
        expect(used).toContain('data-used=""');
        expect(used).not.toContain("disabled");
        expect(renderToStaticMarkup(<AccountSwatch color="4" checked={false} aria-label="Colour 4" />)).not.toContain(
            "data-used"
        );
    });

    it("rings the chosen swatch and dims a used one, in tokens, with no colour of its own", () => {
        expect(Css).toMatch(/\.df-acct-swatch\[aria-checked="true"\]\s*\{[^}]*var\(--df-text\)/);
        expect(Css).toMatch(/\.df-acct-swatch\[data-used\]\s*\{[^}]*opacity: 0\.45;/);
    });
});
