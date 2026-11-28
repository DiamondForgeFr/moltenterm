// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The real modules pull monaco, streamdown and the AI SDK; the boundary must never evaluate them while rendering its
// fallback.
const loaded = vi.hoisted(() => ({ monaco: 0, streamdown: 0, aipanel: 0 }));
vi.mock("@/app/monaco/monaco-react", () => {
    loaded.monaco++;
    return { MonacoCodeEditor: () => <div>real editor</div>, MonacoDiffViewer: () => <div>real diff</div> };
});
vi.mock("@/app/element/streamdown", () => {
    loaded.streamdown++;
    return { WaveStreamdown: ({ text }: { text: string }) => <div>formatted {text}</div> };
});
vi.mock("@/app/aipanel/aipanel", () => {
    loaded.aipanel++;
    return {
        AIPanel: ({ roundTopLeft }: { roundTopLeft: boolean }) => <div>real AI panel {String(roundTopLeft)}</div>,
    };
});

import { AIPanel } from "./aipanel-lazy";
import { MonacoCodeEditor, MonacoDiffViewer } from "./monaco-lazy";
import { WaveStreamdown } from "./streamdown-lazy";

describe("lazy view boundaries", () => {
    // first, before any render starts loading them
    it("does not load the heavy modules at import time", () => {
        expect(loaded).toEqual({ monaco: 0, streamdown: 0, aipanel: 0 });
    });

    it("shows the editor's loading state until monaco has loaded", () => {
        const html = renderToStaticMarkup(<MonacoCodeEditor text="x" readonly={true} path="p" options={{}} />);
        expect(html).toContain('data-testid="lazy-view-loading"');
        expect(html).toContain("Loading editor…");
        expect(html).not.toContain("real editor");
    });

    it("shows the diff's loading state until monaco has loaded", () => {
        const html = renderToStaticMarkup(<MonacoDiffViewer original="a" modified="b" path="p" options={{}} />);
        expect(html).toContain("Loading diff…");
    });

    it("shows a streamdown message as plain text until streamdown has loaded", () => {
        const html = renderToStaticMarkup(<WaveStreamdown text={"**bold** <tag>"} className="extra" />);
        expect(html).toContain('data-testid="lazy-streamdown-loading"');
        expect(html).toContain("whitespace-pre-wrap");
        expect(html).toContain("extra");
        expect(html).toContain("**bold** &lt;tag&gt;");
    });

    it("renders the real view once the module has loaded", async () => {
        await import("@/app/monaco/monaco-react");
        await new Promise((r) => setTimeout(r, 0));
        const html = renderToStaticMarkup(<MonacoCodeEditor text="x" readonly={true} path="p" options={{}} />);
        expect(html).toContain("real editor");
    });

    // The workspace never mounts the AI panel (MoltentermNoAI); the app builder's window draws nothing in its place
    // until the SDK has loaded (#2616).
    it("draws nothing in place of the AI panel until it has loaded", () => {
        expect(renderToStaticMarkup(<AIPanel roundTopLeft={true} />)).toBe("");
    });

    it("renders Wave's AI panel with its props once it has loaded", async () => {
        await import("@/app/aipanel/aipanel");
        await new Promise((r) => setTimeout(r, 0));
        expect(renderToStaticMarkup(<AIPanel roundTopLeft={true} />)).toContain("real AI panel true");
        expect(loaded.aipanel).toBe(1);
    });
});
