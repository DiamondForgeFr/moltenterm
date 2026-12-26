// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's text in the conversation (FR-CONV-002, #3069, plan section 4): it is data. Nothing in it runs, loads or
// navigates; an address is clickable only when it is http or https, and always shows what it is.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConversationMarkdown } from "./conversation-markdown";

const open = () => {};

function md(text: string, onLink: ((url: string) => void) | undefined = open): string {
    return renderToStaticMarkup(<ConversationMarkdown text={text} onLink={onLink} />);
}

describe("the agent's Markdown, read safely", () => {
    it("shows raw HTML as the text the agent wrote, never as markup", () => {
        const html = md(
            'Look: <img src="https://example.invalid/x.png" onerror="alert(1)"> and <script>alert(2)</script> <a href="javascript:alert(3)">x</a>'
        );
        expect(html).not.toMatch(/<img|<script|<a /);
        expect(html).toContain("&lt;img src=");
        expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
        expect(html).toContain("&lt;a href=");
    });

    it("never loads an image: it shows its text", () => {
        const html = md(
            "Here: ![the plan](https://example.invalid/plan.png) and ![](https://example.invalid/blank.png)"
        );
        expect(html).not.toContain("<img");
        expect(html).not.toContain("example.invalid");
        expect(html).toContain("[the plan]");
    });

    it("makes an http or https link a click that opens that address, and shows the address under a different text", () => {
        const html = md("See [the guide](https://example.invalid/guide?a=1).");
        expect(html).toContain('href="https://example.invalid/guide?a=1"');
        expect(html).toContain('rel="noreferrer noopener"');
        expect(html).toContain('data-clickable=""');
        expect(html).toContain('<span class="mt-conv-md-href"> (https://example.invalid/guide?a=1)</span>');
        expect(html.match(/<a /g)).toHaveLength(1);
    });

    it("says a bare address once, and shows an http address as it is written", () => {
        const html = md(
            "Read https://example.invalid/raw. and [http://example.invalid/page](http://example.invalid/page)"
        );
        expect(html.match(/example\.invalid\/raw/g)).toHaveLength(2);
        expect(html).toContain('href="https://example.invalid/raw"');
        expect(html).not.toContain("mt-conv-md-href");
    });

    it("shows the address that opens when the text only looks like it: a look-alike letter in the host", () => {
        // The parser turns the Cyrillic a into the host xn--exmple-4nf.invalid, which is not example.invalid.
        const lookAlike = "http://ex\u0430mple.invalid/login";
        for (const text of [`Open ${lookAlike} now`, `Open [${lookAlike}](${lookAlike}) now`]) {
            const html = md(text);
            expect(html, text).toContain('href="http://xn--exmple-4nf.invalid/login"');
            expect(html, text).toContain('<span class="mt-conv-md-href"> (http://xn--exmple-4nf.invalid/login)</span>');
        }
        // With nothing to open it, the address shows as the parser reads it too: the letter is its escape, not an a.
        const quiet = renderToStaticMarkup(<ConversationMarkdown text={`[${lookAlike}](${lookAlike})`} />);
        expect(quiet).not.toContain("<a ");
        expect(quiet).toContain("(http://ex%D0%B0mple.invalid/login)");
    });

    it("shows the address that opens when the parser rewrites a text that is pure ASCII: a number as a host, a default port", () => {
        for (const [text, opens] of [
            ["Open http://0x7f.1/x now", "http://127.0.0.1/x"],
            ["Open [http://2130706433/x](http://2130706433/x) now", "http://127.0.0.1/x"],
            ["Open [http://example.invalid:80/a](http://example.invalid:80/a) now", "http://example.invalid/a"],
        ]) {
            const html = md(text);
            expect(html, text).toContain(`href="${opens}"`);
            expect(html, text).toContain(`<span class="mt-conv-md-href"> (${opens})</span>`);
        }
    });

    it("says nothing more of a bare host that only gained the slash the parser adds", () => {
        const html = md("Read [https://example.invalid](https://example.invalid) and https://example.invalid/a/b");
        expect(html).not.toContain("mt-conv-md-href");
        expect(html).toContain('href="https://example.invalid/"');
    });

    it("shows any other address as text, never as a click target", () => {
        for (const href of [
            "javascript:alert(1)",
            "JAVASCRIPT:alert(1)",
            "data:text/html;base64,PGI+eDwvYj4=",
            "file:///etc/hosts",
            "vbscript:x",
            "molten://open?x=1",
            "ftp://example.invalid/x",
            "/relative/path",
        ]) {
            const html = md(`[go](${href})`);
            expect(html, href).not.toContain("<a ");
            expect(html, href).not.toContain("href=");
            expect(html, href).toContain('<span class="mt-conv-md-link"');
            // The address shows as written, so the developer sees what the link would have been.
            expect(html, href).toMatch(/go<span class="mt-conv-md-href"> \(/);
            expect(html, href).toContain(href.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"));
        }
    });

    it("makes no link a click target when nothing can open it", () => {
        const html = renderToStaticMarkup(
            <ConversationMarkdown text="See [the guide](https://example.invalid/guide)." />
        );
        expect(html).not.toContain("<a ");
        expect(html).toContain('the guide<span class="mt-conv-md-href"> (https://example.invalid/guide)</span>');
    });

    it("draws headings as strong lines, and tables, quotes, rules, lists and code", () => {
        const html = md(
            "# Plan\n\n> a quote\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n---\n\n1. one\n2. two\n\n```sh\nnpm test\n```\n\nRun `x`."
        );
        expect(html).not.toMatch(/<h[1-6]/);
        expect(html).toContain('<p class="mt-conv-md-h">Plan</p>');
        expect(html).toContain("<blockquote>");
        expect(html).toContain('<div class="mt-conv-md-table"><table>');
        expect(html).toContain("<hr/>");
        expect(html).toContain("<ol>");
        expect(html).toContain("<pre><code");
        expect(html).toContain("<code>x</code>");
    });

    it("shows a task list's boxes as text, never as controls", () => {
        const html = md("- [x] done\n- [ ] to do");
        expect(html).not.toContain("<input");
        expect(html).toContain("[x] ");
        expect(html).toContain("[ ] ");
        expect(html).toContain("done");
    });

    it("draws nothing for no text", () => {
        expect(md("")).toBe("");
        expect(renderToStaticMarkup(<ConversationMarkdown text={undefined} />)).toBe("");
    });
});
