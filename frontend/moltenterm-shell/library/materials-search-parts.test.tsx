// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the search of the Materials section draws (FR-MAT-018, #3003): the field with its labels, the words marked where they
// were found, the line that says where, the line over the list, the rows of the suggestions, and the line shown when
// nothing matches (AC6): one line, one button, no picture.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import type { Material } from "./materials-model";
import { type MaterialsSearch, type SearchContext } from "./materials-search";
import { MaterialsSearchField } from "./materials-search-field";
import { HitLine, Marked, NoMatch, SearchSummary, SuggestionRows } from "./materials-search-parts";

const Dir = __dirname;
const Css = readFileSync(join(Dir, "materials-search.css"), "utf8");

const context: SearchContext = {
    agents: ["Élodie"],
    kindWord: (kind) => (kind === "pdf" ? "PDF" : kind),
};

function material(id: string, over: Partial<Material> = {}): Material {
    return { id, project: "p", title: id, kind: "page", source: "work", created: 1, updated: 1, ...over };
}

afterEach(() => {
    I18nModel.getInstance().setLanguageSetting("en");
});

describe("the matched words (AC5)", () => {
    it("marks the spans given, and leaves the rest of the text as it is", () => {
        const html = renderToStaticMarkup(
            <Marked
                text="Compte rendu de la réunion"
                ranges={[
                    [0, 6],
                    [19, 26],
                ]}
            />
        );
        expect(html).toBe(
            '<mark class="mt-mat-mark">Compte</mark> rendu de la <mark class="mt-mat-mark">réunion</mark>'
        );
        expect(renderToStaticMarkup(<Marked text="Aucune" ranges={[]} />)).toBe("Aucune");
    });

    it("names the place of a match in the title by its name alone, and the others with what they hold", () => {
        const title = renderToStaticMarkup(<HitLine hit={{ place: "title", snippet: "", marks: [] }} />);
        expect(title).toContain('data-place="title"');
        expect(title).toContain(">title<");
        expect(title).not.toContain("«");
        const keyword = renderToStaticMarkup(
            <HitLine hit={{ place: "keyword", snippet: "regroupement", marks: [[2, 7]] }} />
        );
        expect(keyword).toContain('data-place="keyword"');
        expect(keyword).toContain(">keyword<");
        expect(keyword).toContain("«re<mark");
        expect(keyword).toContain(">group</mark>");
        const text = renderToStaticMarkup(<HitLine hit={{ place: "text", snippet: "synthèse", marks: [[0, 8]] }} />);
        expect(text).toContain(">in the text<");
    });

    it("says the place in French when the language is French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        const html = renderToStaticMarkup(<HitLine hit={{ place: "keyword", snippet: "synthèse", marks: [] }} />);
        expect(html).toContain(">mot-clé<");
        expect(html).toContain("« synthèse »");
    });
});

describe("the line over the list and the line when nothing matches (AC4, AC6)", () => {
    it("counts the materials and says what narrows them", () => {
        const html = renderToStaticMarkup(
            <SearchSummary
                count={2}
                parts={[
                    { kind: "filter", text: "Arthur" },
                    { kind: "text", text: "groupe" },
                ]}
            />
        );
        expect(html).toContain("<b>2 materials</b>");
        expect(html).toContain("Arthur");
        expect(html).toContain("«groupe»");
        expect(renderToStaticMarkup(<SearchSummary count={1} parts={[]} />)).toContain("<b>1 material</b>");
    });

    it("draws one line and one button when nothing matches, with no picture", () => {
        const html = renderToStaticMarkup(<NoMatch query="kanban" onClear={() => {}} />);
        expect(html).toContain("No match for «kanban»");
        expect(html).toContain("Clear the search");
        expect(html.match(/<button/g)).toHaveLength(1);
        expect(html).not.toContain("<img");
        expect(html).not.toContain("illustration");
    });

    it("says it in French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        const html = renderToStaticMarkup(<NoMatch query="kanban" onClear={() => {}} />);
        expect(html).toContain("Rien ne correspond à « kanban »");
        expect(html).toContain("Effacer la recherche");
    });
});

describe("the suggestions (AC1)", () => {
    it("draws a row per ticket, agent or kind with its count, the highlighted one selected", () => {
        const html = renderToStaticMarkup(
            <SuggestionRows
                id="s"
                active={1}
                onChoose={() => {}}
                suggestions={[
                    { filter: { kind: "ticket", value: 2969 }, name: "#2969", detail: "Work folder", count: 3 },
                    { filter: { kind: "agent", value: "Arthur" }, name: "Arthur", count: 2 },
                    { filter: { kind: "type", value: "pdf" }, name: "PDF", count: 1 },
                ]}
            />
        );
        expect(html.match(/role="option"/g)).toHaveLength(3);
        expect(html).toContain('id="s-0"');
        expect(html).toContain('data-kind="ticket"');
        expect(html).toContain('data-kind="agent"');
        expect(html).toContain('data-kind="type"');
        expect(html).toContain("Work folder");
        expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
        expect(html.indexOf('aria-selected="true"')).toBeGreaterThan(html.indexOf('id="s-1"'));
        expect(html).toContain('<span class="mt-mat-suggest-count">3</span>');
    });
});

describe("the field (AC2)", () => {
    const render = (search: MaterialsSearch) =>
        renderToStaticMarkup(
            <MaterialsSearchField
                materials={[material("a", { agent: "Élodie", ticket: 2969 })]}
                search={search}
                context={context}
                typing={false}
                onTyping={() => {}}
                onSearch={() => {}}
            />
        );

    it("draws a label per filter, each with a remove control that says which, before the input", () => {
        const html = render({
            filters: [
                { kind: "agent", value: "Élodie" },
                { kind: "type", value: "pdf" },
                { kind: "ticket", value: 2969 },
            ],
            text: "groupe",
        });
        expect(html.match(/data-testid="library-materials-label"/g)).toHaveLength(3);
        expect(html).toContain(">agent:Élodie<");
        expect(html).toContain(">type:pdf<");
        expect(html).toContain(">#2969<");
        expect(html).toContain('aria-label="Remove agent:Élodie"');
        expect(html.match(/data-testid="library-materials-label-remove"/g)).toHaveLength(3);
        expect(html.indexOf("library-materials-label")).toBeLessThan(html.indexOf('type="search"'));
        expect(html).toContain('value="groupe"');
        expect(html).toContain('aria-label="Clear the search"');
    });

    it("leaves a plain word as text in the input, with no label, and no clear button when empty", () => {
        const html = render({ filters: [], text: "groupe" });
        expect(html).not.toContain("library-materials-label");
        expect(html).toContain('value="groupe"');
        const empty = render({ filters: [], text: "" });
        expect(empty).toContain('placeholder="Search · text, #ticket, agent:, type:"');
        expect(empty).not.toContain("df-search-clear");
    });

    it("shows its clear button when only labels hold the query", () => {
        expect(render({ filters: [{ kind: "ticket", value: 7 }], text: "" })).toContain("df-search-clear");
    });

    it("draws no suggestions while it has not the focus", () => {
        expect(render({ filters: [], text: "#" })).not.toContain('role="listbox"');
    });
});

describe("the look reads tokens only", () => {
    it("has no raw colour and no literal weight", () => {
        const code = Css.replace(/\/\*[\s\S]*?\*\//g, "");
        expect(code).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
        expect(code).not.toMatch(/font-weight:\s*\d/);
        expect(code).not.toMatch(/(?<![-\w])(white|black)(?![-\w])/);
    });
});
