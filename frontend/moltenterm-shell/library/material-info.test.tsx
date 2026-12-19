// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The viewer's information column (FR-MAT-020 AC1 to AC5, AC8): two blocks of flat rows, the keywords with their remove
// control and their "Add" control, the rows that are not shown when there is nothing to show, and no first block for a
// file refused for a possible secret.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { MaterialInfo, MaterialInfoToggle } from "./material-info";
import { MaterialKeywords } from "./material-keywords";
import type { Material } from "./materials-model";

function material(over: Partial<Material> = {}): Material {
    return {
        id: "m1",
        project: "p1",
        title: "Mockup of the groups",
        kind: "page",
        source: "work",
        agent: "Arthur",
        original: "/work/2969-work-folder/mockup.html",
        copy: "kept",
        size: 38000,
        versions: [{ n: 1, at: 1_000_000, size: 38000 }],
        ticket: 2969,
        tickettitle: "Work folder in Materials",
        about: "Mockup of the groups by ticket.",
        tags: ["mockup", "grouping"],
        index: { version: 1, words: 4812, headings: 7, lead: "Mockup #2969" },
        created: 1_000_000,
        updated: 1_000_000,
        ...over,
    };
}

const known = [
    { keyword: "mockup", count: 2 },
    { keyword: "preview", count: 1 },
];

const render = (m: Material, props: Partial<Parameters<typeof MaterialInfo>[0]> = {}) =>
    renderToStaticMarkup(<MaterialInfo material={m} known={known} currentWorkspaceId="ws-1" {...props} />);

describe("the information column (AC1)", () => {
    it("holds the two blocks, 'To find it again' first, as flat rows", () => {
        const html = render(material());
        expect(html).toContain('data-testid="material-info-find"');
        expect(html).toContain('data-testid="material-info-from"');
        expect(html.indexOf("material-info-find")).toBeLessThan(html.indexOf("material-info-from"));
        expect(html).toContain("To find it again");
        expect(html).toContain("Where it comes from");
        expect(html).toContain("df-block-rows");
        expect(html).toContain("df-tile-room");
    });

    it("draws nothing when it is folded, which the (i) button of the viewer's bar does", () => {
        expect(render(material(), { open: false })).toBe("");
    });

    it("has an (i) button that says what it does and whether the column is open", () => {
        const open = renderToStaticMarkup(<MaterialInfoToggle open onToggle={() => {}} />);
        expect(open).toContain('aria-pressed="true"');
        expect(open).toContain('aria-label="Information"');
        expect(open).toContain('data-tip="Hide the information"');
        const folded = renderToStaticMarkup(<MaterialInfoToggle open={false} onToggle={() => {}} />);
        expect(folded).toContain('aria-pressed="false"');
        expect(folded).toContain('data-tip="Show the information"');
    });

    it("lists what the registry already knew in 'Where it comes from'", () => {
        const html = render(material({ versions: [{ n: 1, at: 1_000_000, size: 38000, files: 3 }], files: 3 }));
        const from = html.slice(html.indexOf("material-info-from"));
        expect(from).toContain(">Agent<");
        expect(from).toContain("Arthur");
        expect(from).toContain("put in the work folder by Arthur");
        expect(from).toContain("mockup.html");
        expect(from).toContain("Never opened");
        expect(from).toContain("3 linked files");
        expect(from).toContain(">Copy<");
    });
});

describe("'To find it again'", () => {
    it("gives the ticket with its title, the about line and who gave it, the keywords and the text", () => {
        const html = render(material());
        expect(html).toContain("#2969");
        expect(html).toContain("Work folder in Materials");
        expect(html).toContain("Mockup of the groups by ticket.");
        expect(html).toContain("given by Arthur");
        expect(html).toContain('data-testid="material-keyword"');
        expect(html).toContain("“Mockup #2969” and 7 headings");
        expect(html).toContain("4,812 words, read on this computer");
        expect(html).toContain("See the text");
        expect(html).toContain("Indexed on this computer only");
    });

    it("shows the ticket's number alone when no title is known (AC2)", () => {
        const html = render(material({ tickettitle: undefined }));
        expect(html).toContain("#2969");
        expect(html).not.toContain("title read from the folder");
        expect(html).not.toContain("Work folder in Materials");
    });

    it("has no ticket row for a material of no ticket", () => {
        expect(render(material({ ticket: undefined, tickettitle: undefined }))).not.toContain(
            'data-testid="material-info-ticket"'
        );
    });

    it("says there is no about line rather than leaving the row out", () => {
        const html = render(material({ about: undefined }));
        expect(html).toContain('data-testid="material-info-about"');
        expect(html).toContain("No line");
    });

    it("does not show the text row of a kind that has no text (AC3)", () => {
        const html = render(material({ kind: "image", index: undefined }));
        expect(html).not.toContain('data-testid="material-info-text"');
        expect(html).not.toContain("See the text");
    });

    it("says a PDF's pages", () => {
        const html = render(
            material({ kind: "pdf", index: { version: 1, words: 1230, pages: 6, lead: "Test report" } })
        );
        expect(html).toContain("“Test report”, 6 pages");
    });
});

describe("a file refused for a possible secret (AC8)", () => {
    const refused = material({
        copy: "secret",
        tags: ["leak"],
        about: "A line about the leak",
        index: { version: 1, words: 40, lead: "Leaked credentials" },
    });

    it("has no 'To find it again' block, so none of its metadata", () => {
        const html = render(refused);
        expect(html).not.toContain("material-info-find");
        expect(html).not.toContain("To find it again");
        expect(html).not.toContain("leak");
        expect(html).not.toContain("Leaked credentials");
        expect(html).not.toContain("material-keyword");
    });

    it("keeps 'Where it comes from', which is what the registry knew without reading the file", () => {
        expect(render(refused)).toContain('data-testid="material-info-from"');
    });
});

describe("the keywords (AC5)", () => {
    const html = (keywords: string[]) =>
        renderToStaticMarkup(
            <MaterialKeywords keywords={keywords} known={known} onAdd={() => {}} onRemove={() => {}} />
        );

    it("gives each keyword a remove control that names it, and an Add control after them", () => {
        const markup = html(["mockup", "grouping"]);
        expect(markup.match(/data-testid="material-keyword"/g)).toHaveLength(2);
        expect(markup).toContain('aria-label="Remove mockup"');
        expect(markup).toContain('aria-label="Remove grouping"');
        expect(markup.indexOf("Remove grouping")).toBeLessThan(markup.indexOf('data-testid="material-keyword-add"'));
        expect(markup).toContain(">Add<");
    });

    it("keeps the Add control for a material with no keyword, and no field until it is pressed", () => {
        const markup = html([]);
        expect(markup).not.toContain('data-testid="material-keyword"');
        expect(markup).toContain('data-testid="material-keyword-add"');
        expect(markup).not.toContain('data-testid="material-keyword-input"');
    });

    it("draws the remove control with the kit's icon button, not a button of its own", () => {
        const markup = html(["mockup", "grouping"]);
        const controls = markup.match(/<button[^>]*aria-label="Remove [a-z]+"[^>]*>/g) ?? [];
        expect(controls).toHaveLength(2);
        for (const control of controls) {
            expect(control).toMatch(/class="[^"]*molten-btn-icon[^"]*molten-btn-sm[^"]*mt-mat-kw-x/);
        }
    });

    it("turns the Add control off at the limit, and says why", () => {
        const markup = html(Array.from({ length: 20 }, (_, i) => `k${i}`));
        expect(markup).toMatch(
            /<button[^>]*disabled=""[^>]*data-testid="material-keyword-add"|<button[^>]*data-testid="material-keyword-add"[^>]*disabled=""/
        );
        expect(markup).toContain("A material has at most 20 keywords");
    });
});

// The column writes no word of its own, the separator between two facts included: it is a key, which a language may write
// otherwise. The file is read while the test file is collected, which has no timeout.
const ColumnSource = readFileSync(fileURLToPath(new URL("./material-info.tsx", import.meta.url)), "utf8");

describe("the separators of the column", () => {
    it("are keys of the locale files, not literals of the component", () => {
        expect(ColumnSource).not.toContain("·");
    });

    it("still read 'words · See the text' and 'state · size' in English", () => {
        const text = render(material());
        expect(text).toMatch(/4,812 words, read on this computer ·\s*<button/);
        const withSize = render(material({ copy: "type", size: 38000 }));
        expect(withSize).toContain("Not copied: type · 38");
    });
});

describe("in French", () => {
    it("writes the two blocks, their rows and the keyword control in French", () => {
        const i18n = I18nModel.getInstance();
        i18n.setLanguageSetting("fr");
        try {
            const markup = render(material());
            expect(markup).toContain("Pour le retrouver");
            expect(markup).toContain("D&#x27;où il vient");
            expect(markup).toContain("donné par Arthur");
            expect(markup).toContain("« Mockup #2969 » et 7 titres");
            expect(markup).toContain("Voir le texte");
            expect(markup).toContain("Indexé sur cet ordinateur seulement");
            expect(markup).toContain(">Ajouter<");
            expect(markup).toContain('aria-label="Retirer mockup"');
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});
