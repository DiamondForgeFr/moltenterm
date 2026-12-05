// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KindToggle } from "../review/review-comments-view";
import { SortControl } from "./reviews-order";

// The header's sort and the comment kind are the suite's segmented control (#2644): a radio group, one tab stop on the
// chosen segment, the arrows from the control itself.
describe("SortControl", () => {
    it("draws the two sorts as a radio group, the chosen one checked and the only tab stop", () => {
        const html = renderToStaticMarkup(<SortControl sort="merge" />);
        expect(html).toContain('role="radiogroup"');
        expect(html).toContain('data-testid="reviews-sort"');
        expect([...html.matchAll(/data-testid="reviews-sort-(\w+)"/g)].map((m) => m[1])).toEqual(["state", "merge"]);
        expect(html).toMatch(/aria-checked="false"[^>]*data-testid="reviews-sort-state" tabindex="-1"/);
        expect(html).toMatch(/aria-checked="true"[^>]*data-testid="reviews-sort-merge" tabindex="0"/);
        expect(html).not.toContain("aria-pressed");
    });
});

describe("KindToggle", () => {
    it("draws the comment and the change kinds as a radio group, each with its data-kind", () => {
        const html = renderToStaticMarkup(<KindToggle value="change" onChange={() => {}} />);
        expect(html).toContain('role="radiogroup"');
        expect(html).toContain('data-testid="review-comment-kind"');
        expect([...html.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1])).toEqual(["comment", "change"]);
        expect(html).toMatch(/aria-checked="true"[^>]*data-kind="change"/);
        expect(html).not.toContain("aria-pressed");
    });

    it("disables both kinds while the card is busy", () => {
        const html = renderToStaticMarkup(<KindToggle value="comment" onChange={() => {}} disabled />);
        expect(html.match(/disabled=""/g)).toHaveLength(2);
    });
});
