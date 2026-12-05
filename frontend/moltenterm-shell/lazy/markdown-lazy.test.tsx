// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The real renderers pull react-markdown, the remark and rehype plugins, highlight.js and parse5, about 1.1 MB: they
// load on demand, once for the window, with the first Markdown a surface draws (#2846).
const loaded = vi.hoisted(() => ({ markdown: 0, brokk: 0 }));
vi.mock("@/app/element/markdown", () => {
    loaded.markdown++;
    return { Markdown: ({ text }: { text?: string }) => <div>wave markdown {text}</div> };
});
vi.mock("../boss/brokk-markdown", () => {
    loaded.brokk++;
    return { BrokkMarkdown: ({ text }: { text: string }) => <div>brokk markdown {text}</div> };
});

import {
    BrokkMarkdown,
    loadBrokkMarkdown,
    loadedBrokkMarkdown,
    loadedMarkdown,
    loadMarkdown,
    Markdown,
} from "./markdown-lazy";

describe("the Markdown wrappers", () => {
    // first, before anything asks for the renderers
    it("do not load the renderers at import time", () => {
        expect(loaded).toEqual({ markdown: 0, brokk: 0 });
        expect(loadedMarkdown()).toBeNull();
        expect(loadedBrokkMarkdown()).toBeNull();
    });

    it("draw nothing in place of a Markdown, and his answer as plain paragraphs, until the renderer has loaded", () => {
        expect(renderToStaticMarkup(<Markdown text="# Title" />)).toBe("");
        expect(renderToStaticMarkup(<BrokkMarkdown text={"One.\n\nTwo **bold**."} />)).toBe(
            "<p>One.</p><p>Two **bold**.</p>"
        );
        expect(renderToStaticMarkup(<BrokkMarkdown text={undefined} />)).toBe("");
    });

    it("load each renderer once for every surface that asks", async () => {
        const [first, second] = await Promise.all([loadMarkdown(), loadMarkdown()]);
        expect(first).toBe(second);
        expect(await loadMarkdown()).toBe(first);
        expect(loadedMarkdown()).toBe(first);
        const brokk = await loadBrokkMarkdown();
        expect(await loadBrokkMarkdown()).toBe(brokk);
        expect(loadedBrokkMarkdown()).toBe(brokk);
        expect(loaded).toEqual({ markdown: 1, brokk: 1 });
    });

    it("draw the renderer with the props of a surface that mounts after the load", () => {
        expect(renderToStaticMarkup(<Markdown text="# Title" />)).toBe("<div>wave markdown # Title</div>");
        expect(renderToStaticMarkup(<BrokkMarkdown text="**bold**" />)).toBe("<div>brokk markdown **bold**</div>");
    });
});
