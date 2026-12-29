// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MaterialMarkdown } from "./materials-viewer-markdown";

function html(text: string): string {
    return renderToStaticMarkup(<MaterialMarkdown text={text} />);
}

describe("a Markdown material is drawn from its text and reaches nothing (FR-MAT-019 AC4)", () => {
    it("draws headings, lists, code and tables", () => {
        const out = html("# Title\n\n- one\n- two\n\n`code`\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
        expect(out).toContain("<h1>Title</h1>");
        expect(out).toContain("<li>one</li>");
        expect(out).toContain("<code>code</code>");
        expect(out).toContain("<table>");
    });

    it("shows raw HTML as the text written, a script included", () => {
        const out = html('Before <script>alert(1)</script> after\n\n<iframe src="https://evil.example"></iframe>');
        expect(out).not.toContain("<script");
        expect(out).not.toContain("<iframe");
        expect(out).toContain("&lt;script&gt;");
        expect(out).toContain("&lt;iframe");
    });

    it("never loads a picture: it shows its alternative text", () => {
        const out = html("![the chart](https://evil.example/pixel.png)");
        expect(out).not.toContain("<img");
        expect(out).not.toContain("evil.example");
        expect(out).toContain("[the chart]");
    });

    it("never makes a link a click target: it shows the text and the address", () => {
        const out = html("[the plan](https://example.com/plan) and [x](javascript:alert(1))");
        expect(out).not.toContain("<a ");
        expect(out).not.toContain("href=");
        expect(out).toContain("the plan");
        expect(out).toContain("(https://example.com/plan)");
    });

    it("draws no control: a task list keeps its text and loses its checkbox", () => {
        const out = html("- [x] done\n- [ ] todo\n");
        expect(out).not.toContain("<input");
        expect(out).toContain("done");
        expect(out).toContain("todo");
    });
});
