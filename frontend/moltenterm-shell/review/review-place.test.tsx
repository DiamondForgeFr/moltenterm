// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The place of a pull request, drawn (FR-REV-040 AC-3, AC-9): one line per level, the bar of the parts told in words, the
// list of parts folded when the window opens, and a narrow window that keeps its words without a sideways scroll.

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PartsList, PlaceTree } from "./review-place";
import type { PlaceView } from "./review-place-model";

const View: PlaceView = {
    levels: [
        {
            key: "e",
            kind: "epic",
            word: "Epic #3067",
            title: "Invoices",
            count: "2 tickets done of 6",
            me: false,
            depth: 0,
        },
        {
            key: "t",
            kind: "ticket",
            word: "Ticket #3069",
            title: "The logo on the PDF",
            url: "https://example.invalid/o/r/issues/3069",
            count: "3 parts merged of 5",
            me: false,
            depth: 1,
        },
        { key: "p", kind: "pr", word: "PR #3086", title: "Put the logo", count: "Part 4 of 5", me: true, depth: 2 },
    ],
    parts: {
        marks: ["merged", "merged", "merged", "me", "open"],
        rows: [
            { key: "a", mark: "merged", word: "PR #3080", title: "First", state: "Merged" },
            { key: "b", mark: "me", word: "PR #3086", title: "Put the logo", state: "This PR" },
            { key: "c", mark: "open", word: "PR #3087", title: "Last", state: "Draft" },
        ],
        label: "3 parts merged of 5. This pull request is part 4.",
        show: "See the 5 parts",
        hide: "Hide the parts",
    },
    end: "After the merge, ticket #3069 stays open: it misses 1 part.",
};

const draw = (place: PlaceView) => renderToStaticMarkup(<PlaceTree place={place} />);

describe("the place tree", () => {
    it("draws one line per level, in order, with the pull request marked as this one", () => {
        const html = draw(View);
        expect(html.match(/data-testid="place-level"/g)).toHaveLength(3);
        expect(html.indexOf("Epic #3067")).toBeLessThan(html.indexOf("Ticket #3069"));
        expect(html.indexOf("Ticket #3069")).toBeLessThan(html.indexOf("PR #3086"));
        expect(html.match(/data-me="true"/g)).toHaveLength(1);
        expect(html).toContain('data-kind="epic"');
    });

    it("says how far each level is at the end of its line, and hides the words of a level that has none", () => {
        const html = draw(View);
        expect(html).toContain("2 tickets done of 6");
        expect(html).toContain("Part 4 of 5");
        const alone = draw({ levels: [{ ...View.levels[2], count: "" }], end: "" });
        expect(alone).not.toContain('data-testid="place-count"');
    });

    it("keeps the sentence of what the merge leaves under the tree", () => {
        const html = draw(View);
        expect(html).toContain('data-testid="validate-place-end"');
        expect(html).toContain("it misses 1 part.");
        expect(draw({ ...View, end: "" })).not.toContain("validate-place-end");
    });

    it("folds the list of parts when the window opens, and offers it by the bar's own link", () => {
        const html = draw(View);
        expect(html).toContain('data-testid="place-parts-toggle"');
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain("See the 5 parts");
        expect(html).not.toContain('data-testid="place-parts"');
        expect(html).not.toContain("Hide the parts");
    });

    it("draws one mark per part and tells the bar in words for assistive technology", () => {
        const html = draw(View);
        expect(html.match(/data-mark="/g)).toHaveLength(5);
        expect(html).toContain('role="img"');
        expect(html).toContain('aria-label="3 parts merged of 5. This pull request is part 4."');
        const pips = html.slice(
            html.indexOf('data-testid="place-pips"'),
            html.indexOf('data-testid="place-parts-toggle"')
        );
        expect(pips.match(/aria-hidden="true"/g)).toHaveLength(5);
    });

    it("draws no bar for a ticket that is not delivered in parts", () => {
        const html = draw({ levels: View.levels, end: "" });
        expect(html).not.toContain('data-testid="place-bar"');
    });

    it("lists the parts with their state, this one in bold", () => {
        const html = renderToStaticMarkup(<PartsList rows={View.parts.rows} />);
        expect(html.match(/data-testid="place-part"/g)).toHaveLength(3);
        expect(html).toContain("Merged");
        expect(html).toContain("Draft");
        expect(html).toContain('data-mark="me"');
        expect(html).toContain("font-semibold");
    });

    it("draws a level's number as a link only when it has an address", () => {
        const html = draw(View);
        const word = (text: string) =>
            html.slice(html.lastIndexOf("<", html.indexOf(`>${text}<`)), html.indexOf(`>${text}<`));
        expect(word("Ticket #3069")).toMatch(/^<button/);
        expect(word("Epic #3067")).toMatch(/^<span/);
    });

    it("keeps a narrow window readable: titles cut, counts kept for assistive technology, nothing wider than the window", () => {
        const html = draw(View);
        expect(html).toContain("truncate");
        expect(html).toContain("@max-[520px]:sr-only");
        expect(html).toContain("min-w-0");
        expect(html).not.toMatch(/overflow-x-(scroll|auto)/);
    });

    // The addresses are the ticket's and the Epic's, read from GitHub (#663): the page opens only when it is a web page.
    it("opens a level's address through openWebLink, never through openLink", () => {
        const source = readFileSync(new URL("./review-place.tsx", import.meta.url), "utf8");
        expect(source).toMatch(/import \{ openWebLink \} from "\.\.\/open-web-link";/);
        expect(source).toMatch(/fireAndForget\(\(\) => openWebLink\(url\)\)/);
        expect(source).not.toMatch(/\bopenLink\b/);
    });

    it("introduces a ticket the pull request is also for by a word, flat and with no connector, so it never reads as a child (#3141 review)", () => {
        const also = {
            key: "x",
            kind: "ticket" as const,
            word: "Ticket #3119",
            title: "Hide the key in the logs",
            count: "",
            me: false,
            depth: 0,
            also: "Also:",
        };
        const html = draw({
            levels: [{ ...View.levels[1], depth: 0 }, { ...View.levels[2], depth: 1 }, also],
            end: "",
        });
        const rows = html.split("<li ").slice(1);
        const last = rows[rows.length - 1];
        expect(rows).toHaveLength(3);
        expect(last).toContain('data-testid="place-also"');
        expect(last).not.toContain("aria-hidden");
        expect(last.indexOf("Also:")).toBeLessThan(last.indexOf("Ticket #3119"));
        expect(last).toContain("padding-left:0");
        expect(last).not.toContain("border-b border-l");
        expect(rows[0]).not.toContain("place-also");
        expect(rows[1]).toContain("border-b border-l");
    });

    it("tells assistive technology the level of each line, so the relation it hears is the one the eye sees (#3141 review)", () => {
        const also = {
            key: "x",
            kind: "ticket" as const,
            word: "Ticket #3119",
            title: "Hide the key",
            count: "",
            me: false,
            depth: 0,
            also: "Also:",
        };
        const html = draw({ levels: [...View.levels, also], end: "" });
        const rows = html.split("<li ").slice(1);
        expect(rows.map((row) => row.match(/aria-level="(\d+)"/)?.[1])).toEqual(["1", "2", "3", "1"]);
    });

    it("names the group in words, and shows text as text", () => {
        const html = draw({
            levels: [{ ...View.levels[2], title: "<img src=x onerror=alert(1)>" }],
            end: "<b>end</b>",
        });
        expect(html).toContain('aria-label="Place of the pull request in its ticket"');
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<b>end");
        expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    });
});
