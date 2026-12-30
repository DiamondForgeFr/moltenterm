// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The names of the options in what a restart asks (#3041): each one stays whole on its line, and nothing else changes.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OptionNames } from "./option-names";

function draw(text: string) {
    const html = renderToStaticMarkup(<OptionNames text={text} />);
    return { html, names: Array.from(html.matchAll(/data-option-name="">([^<]*)</g), (m) => m[1]) };
}

describe("the names of the options a restart loses", () => {
    it.each([
        ["The restart does not repeat --tools or --permission-mode: it", ["--tools", "--permission-mode:"]],
        ["Le redémarrage ne reprend pas --add-dir\u00a0: il", ["--add-dir\u00a0:"]],
        ["The options it was started with: --model, -c.", ["--model,", "-c."]],
        ["--strict-mcp-config can limit it", ["--strict-mcp-config"]],
    ])("keeps each name whole, with what touches it: %s", (text, names) => {
        expect(draw(text).names).toEqual(names);
    });

    it("takes no other dash for a name", () => {
        expect(draw("Il pourra peut-être faire plus, ses sous-agents - 2 -- aussi, -1 et --.").names).toEqual([]);
    });

    it("keeps the sentence as it is, and lets a name wider than its place be cut", () => {
        const text = "It loses --tools, --model and -c.";
        const { html } = draw(text);
        expect(html.replace(/<[^>]*>/g, "")).toBe(text);
        expect(html).toContain('class="inline-block max-w-full wrap-anywhere"');
    });
});
