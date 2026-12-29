// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import {
    entryStaticChunks,
    findHeavyInEntryGraph,
    heavyModulePreloads,
    heavyPackageOf,
    HeavySources,
    heavySourceOf,
    moltentermEntryGuard,
    type GuardAsset,
    type GuardChunk,
} from "./entry-guard";

function chunk(fileName: string, imports: string[], moduleIds: string[], isEntry = false): GuardChunk {
    return { type: "chunk", fileName, isEntry, imports, moduleIds };
}

const App = "/repo/frontend/app/view/term/term.tsx";
const Monaco = "/repo/node_modules/monaco-editor/esm/vs/editor/editor.api.js";
const Mermaid = "/repo/node_modules/mermaid/dist/mermaid.core.mjs";

describe("heavyPackageOf", () => {
    it.each([
        [Monaco, "monaco-editor"],
        ["/repo/node_modules/@shiki/core/dist/index.mjs", "@shiki"],
        ["/repo/node_modules/shiki/dist/bundle-web.mjs", "shiki"],
        ["/repo/node_modules/cytoscape-cose-bilkent/cytoscape-cose-bilkent.js", "cytoscape"],
        ["/repo/node_modules/@mermaid-js/parser/dist/mermaid-parser.core.mjs", "@mermaid-js"],
        ["C:\\repo\\node_modules\\katex\\dist\\katex.mjs", "katex"],
        ["/repo/node_modules/streamdown/dist/index.js", "streamdown"],
        ["/repo/node_modules/acorn/dist/acorn.mjs", "acorn"],
        ["/repo/node_modules/@observablehq/plot/src/plot.js", "@observablehq/plot"],
        ["/repo/node_modules/d3-geo/src/index.js", "d3"],
        ["/repo/node_modules/htl/src/index.js", "htl"],
        ["/repo/node_modules/ai/dist/index.mjs", "ai"],
        ["/repo/node_modules/@ai-sdk/provider-utils/dist/index.mjs", "@ai-sdk"],
        ["/repo/node_modules/zod/v4/core/schemas.js", "zod"],
        // The Markdown renderers and the CSS parser load on demand (#2846).
        ["/repo/node_modules/react-markdown/lib/index.js", "react-markdown"],
        ["/repo/node_modules/remark-gfm/lib/index.js", "remark"],
        ["/repo/node_modules/remark-flexible-toc/dist/index.js", "remark"],
        ["/repo/node_modules/rehype-highlight/lib/index.js", "rehype"],
        ["/repo/node_modules/rehype-raw/lib/index.js", "rehype"],
        ["/repo/node_modules/highlight.js/es/index.js", "highlight.js"],
        ["/repo/node_modules/lowlight/lib/index.js", "lowlight"],
        ["/repo/node_modules/parse5/dist/index.js", "parse5"],
        ["/repo/node_modules/css-tree/lib/index.js", "css-tree"],
        // The image of a dragged panel loads with the first drag (#3022).
        ["/repo/node_modules/html-to-image/es/index.js", "html-to-image"],
        ["/repo/node_modules/remarkable/index.js", null],
        ["/repo/node_modules/airbnb-prop-types/index.js", null],
        ["/repo/node_modules/react/index.js", null],
        ["/repo/node_modules/shikimori/index.js", null],
        [App, null],
    ])("%s -> %s", (id, pkg) => {
        expect(heavyPackageOf(id)).toBe(pkg);
    });
});

describe("heavySourceOf", () => {
    it.each([
        ["/repo/frontend/app/element/markdown.tsx", "app/element/markdown.tsx"],
        ["C:\\repo\\frontend\\moltenterm-shell\\reviews\\reviews-view.tsx", "moltenterm-shell/reviews/reviews-view.tsx"],
        // What the first paint does not draw (#3022).
        ["/repo/frontend/builder/builder-app.tsx", "builder/builder-app.tsx"],
        ["/repo/frontend/app/onboarding/onboarding.tsx", "app/onboarding/onboarding.tsx"],
        ["/repo/frontend/molten/molten-start.ts", "molten/molten-start.ts"],
        ["/repo/frontend/moltenterm-shell/settings/settings-view.tsx", "moltenterm-shell/settings/settings-view.tsx"],
        ["/repo/frontend/moltenterm-shell/agent-links/agent-links-menu.tsx", "moltenterm-shell/agent-links/agent-links-menu.tsx"],
        ["/repo/frontend/moltenterm-shell/agent-links/agent-links-button.tsx", null],
        ["/repo/frontend/moltenterm-shell/settings/settings-open.ts", null],
        ["/repo/frontend/moltenterm-shell/reviews/reviews-view-model.ts", null],
        ["/repo/frontend/moltenterm-shell/lazy/markdown-lazy.tsx", null],
        ["/repo/frontend/app/element/markdown-util.ts", null],
        ["/repo/node_modules/some/frontend/app/element/markdown.tsx", null],
    ])("%s -> %s", (id, source) => {
        expect(heavySourceOf(id)).toBe(source);
    });

    // Every component the guard names loads behind its model's dynamic import, so each is a file that exists.
    it("names files that exist in the frontend", () => {
        const root = fileURLToPath(new URL("../..", import.meta.url));
        for (const rel of HeavySources) {
            expect(existsSync(join(root, rel)), rel).toBe(true);
        }
    });
});

describe("findHeavyInEntryGraph", () => {
    it("accepts a heavy library reached only through a dynamic import", () => {
        const bundle = {
            "index.js": chunk("index.js", ["vendor.js"], [App], true),
            "vendor.js": chunk("vendor.js", [], ["/repo/node_modules/react/index.js"]),
            "editor.js": chunk("editor.js", ["vendor.js"], [Monaco]),
        };
        expect(entryStaticChunks(bundle).map((c) => c.fileName)).toEqual(["index.js", "vendor.js"]);
        expect(findHeavyInEntryGraph(bundle)).toEqual([]);
    });

    it("reports a view component or a Markdown renderer that the entry imports statically (#2846)", () => {
        const Reviews = "/repo/frontend/moltenterm-shell/reviews/reviews-view.tsx";
        const ReviewsModel = "/repo/frontend/moltenterm-shell/reviews/reviews-view-model.ts";
        const bundle: Record<string, GuardChunk | GuardAsset> = {
            "index.js": chunk("index.js", ["a.js"], [App, ReviewsModel], true),
            "a.js": chunk("a.js", [], [Reviews, "/repo/frontend/app/element/markdown.tsx"]),
            "reviews.js": chunk("reviews.js", [], [Reviews]),
        };
        expect(findHeavyInEntryGraph(bundle)).toEqual([
            { chunk: "a.js", pkg: "moltenterm-shell/reviews/reviews-view.tsx", moduleId: Reviews },
            { chunk: "a.js", pkg: "app/element/markdown.tsx", moduleId: "/repo/frontend/app/element/markdown.tsx" },
        ]);
    });

    it("reports the Markdown stack and css-tree in the entry (#2846)", () => {
        const bundle: Record<string, GuardChunk | GuardAsset> = {
            "index.js": chunk(
                "index.js",
                [],
                [
                    App,
                    "/repo/node_modules/react-markdown/lib/index.js",
                    "/repo/node_modules/css-tree/lib/index.js",
                ],
                true
            ),
        };
        expect(findHeavyInEntryGraph(bundle).map((h) => h.pkg)).toEqual(["react-markdown", "css-tree"]);
    });

    it("reports a heavy library in the entry or in a chunk the entry imports statically", () => {
        const bundle: Record<string, GuardChunk | GuardAsset> = {
            "index.js": chunk("index.js", ["a.js"], [App, Mermaid], true),
            "a.js": chunk("a.js", ["b.js"], []),
            "b.js": chunk("b.js", [], [Monaco, "/repo/node_modules/monaco-editor/esm/vs/base/common/uri.js"]),
            "style.css": { type: "asset", fileName: "style.css" },
        };
        expect(findHeavyInEntryGraph(bundle)).toEqual([
            { chunk: "index.js", pkg: "mermaid", moduleId: Mermaid },
            { chunk: "b.js", pkg: "monaco-editor", moduleId: Monaco },
        ]);
    });
});

describe("heavyModulePreloads", () => {
    it("lists modulepreloads of heavy chunks only", () => {
        const html = [
            '<script type="module" crossorigin src="./assets/index-abc.js"></script>',
            '<link rel="modulepreload" crossorigin href="./assets/vendor-123.js">',
            '<link rel="modulepreload" crossorigin href="./assets/shiki-BfBl.js">',
            '<link rel="modulepreload" crossorigin href="./assets/monaco-Yh.js">',
            '<link rel="modulepreload" crossorigin href="./assets/markdown-Q1.js">',
        ].join("\n");
        expect(heavyModulePreloads(html)).toEqual([
            "./assets/shiki-BfBl.js",
            "./assets/monaco-Yh.js",
            "./assets/markdown-Q1.js",
        ]);
    });
});

describe("moltentermEntryGuard", () => {
    function run(bundle: Record<string, unknown>) {
        const plugin = moltentermEntryGuard();
        const ctx = {
            error: (msg: string) => {
                throw new Error(msg);
            },
        };
        return () => plugin.generateBundle.call(ctx, {}, bundle as never);
    }

    it("fails the build when the entry imports a heavy library statically", () => {
        const bundle = {
            "index.js": { type: "chunk", fileName: "index.js", isEntry: true, imports: [], modules: { [Monaco]: {} } },
        };
        expect(run(bundle)).toThrow(/monaco-editor is in index.js/);
    });

    it("fails the build when index.html modulepreloads a heavy chunk", () => {
        const bundle = {
            "index.js": { type: "chunk", fileName: "index.js", isEntry: true, imports: [], modules: { [App]: {} } },
            "index.html": {
                type: "asset",
                fileName: "index.html",
                source: '<link rel="modulepreload" crossorigin href="./assets/mermaid-x.js">',
            },
        };
        expect(run(bundle)).toThrow(/modulepreloads \.\/assets\/mermaid-x\.js/);
    });

    it("passes a lean bundle", () => {
        const bundle = {
            "index.js": { type: "chunk", fileName: "index.js", isEntry: true, imports: [], modules: { [App]: {} } },
            "editor.js": { type: "chunk", fileName: "editor.js", isEntry: false, imports: [], modules: { [Monaco]: {} } },
        };
        expect(run(bundle)).not.toThrow();
    });
});
