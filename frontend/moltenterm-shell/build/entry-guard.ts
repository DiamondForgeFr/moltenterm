// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Lean renderer bundle (FR-PERF-007, DS-PERF-006): every tab view, including the hot spare, parses and evaluates the
// entry chunk and everything it imports statically (index.html modulepreloads exactly that set). The heavy libraries
// below must stay behind a dynamic import at the view that needs them; one static import from the entry graph pulls
// megabytes back into every tab view, so the renderer build fails instead of shipping it.

export const HeavyPackages = [
    "monaco-editor",
    "monaco-yaml",
    "@monaco-editor",
    "shiki",
    "@shiki",
    "mermaid",
    "@mermaid-js",
    "katex",
    "cytoscape",
    "streamdown",
    // The JavaScript parser of `molten mod validate` (#2200): about 190 KB, needed only by that command.
    "acorn",
    // Brokk's thought in 3D (FR-BOSS-010 AC19, #2246): about 700 KB, needed only while the brainstorm mode is open.
    "three",
    // The sysinfo chart's libraries (#2616): about 550 KB with d3, needed only once a chart mounts (lazy/plot-lazy.ts).
    "@observablehq/plot",
    "d3",
    "htl",
    // Wave's AI panel and its SDK (#2616): about 400 KB, which the workspace never mounts (lazy/aipanel-lazy.tsx).
    "ai",
    "@ai-sdk",
    "zod",
    // The Markdown renderers (#2846): react-markdown, the remark and rehype plugins (the prefixes cover remark-gfm,
    // rehype-highlight...), highlight.js with its lowlight wrapper, and parse5 for raw HTML, about 1.1 MB, loaded with the
    // first Markdown a surface draws (lazy/markdown-lazy.tsx).
    "react-markdown",
    "remark",
    "rehype",
    "highlight.js",
    "lowlight",
    "parse5",
    // The CSS parser that checks the URLs of a background and a vdom style (#2846): about 0.3 MB, loaded with the first
    // background that names a URL, and with the vdom view (lazy/css-tree-lazy.ts).
    "css-tree",
    // The image of a dragged panel (#3022): about 26 KB, made when the first drag starts (layout/lib/TileLayout.tsx).
    "html-to-image",
];

// The repository's own modules that load on demand (#2846): the components of the views, which a block mounts when its
// view first shows, and the Markdown renderers. Paths are relative to frontend/. The view's model stays in the entry
// (it is light, and the sidebar, the cards and the palette read what it names); the component reaches the page through
// a dynamic import in the model (lazy/view-lazy.ts), and one static import of it from the entry graph pulls the
// component, with everything it imports, into the JS every tab view loads. The same holds for what only such a view
// computes, or the lazy parts of the Project panel's RC (#2914): the line map's builder (line-map-model.ts keeps the
// types and what the startup reads) and the header and block drawn when a release line is open.
export const HeavySources = [
    "app/element/markdown.tsx",
    "moltenterm-shell/boss/brokk-markdown.tsx",
    "moltenterm-shell/boss/brokk-agents-panel.tsx",
    // The clip of Brokk's small faces (#2149): loaded with the first one a message or a notification shows.
    "moltenterm-shell/boss/brokk-face-live.tsx",
    "app/view/preview/preview.tsx",
    "app/view/vdom/vdom.tsx",
    "moltenterm-onboarding/onboarding-view.tsx",
    "moltenterm-shell/browser/browser-view.tsx",
    // The account surfaces (FR-ACCT-015, #2906): the tag, the card's account parts, the pane header's account and the view
    // that reads it, drawn only while an agent has two accounts. The entry reaches them through the one dynamic import of
    // settings/agent-accounts-lazy.tsx.
    "moltenterm-shell/header/header-account.tsx",
    "moltenterm-shell/settings/agent-accounts-surfaces.tsx",
    "moltenterm-shell/settings/agent-accounts-view.tsx",
    "moltenterm-shell/sidebar/sidebar-agent-account.tsx",
    "moltenterm-shell/suite/account-tag.tsx",
    "moltenterm-shell/companion/companion-view.tsx",
    // The conversation of an agent's session (FR-CONV-002, #3069, #3068): its Markdown, its list and its host load the
    // first time a terminal shows its conversation, through the one dynamic import of conversation/conversation-layer.tsx.
    "moltenterm-shell/conversation/conversation-host.tsx",
    "moltenterm-shell/conversation/conversation-markdown.tsx",
    "moltenterm-shell/conversation/conversation-view.tsx",
    // What the view draws of a turn (#3069): its steps, its parts, the state under the list, the images, the starting points
    // and the review of the changes (a dialog, loaded when its control is first used).
    "moltenterm-shell/conversation/conversation-changes.tsx",
    "moltenterm-shell/conversation/conversation-images.tsx",
    "moltenterm-shell/conversation/conversation-live.tsx",
    "moltenterm-shell/conversation/conversation-parts.tsx",
    "moltenterm-shell/conversation/conversation-starts.tsx",
    "moltenterm-shell/conversation/conversation-step.tsx",
    "moltenterm-shell/conversation/conversation-turn.tsx",
    // The lava that pours when the look changes (#3171): loaded at a quiet moment once a conversation has shown
    // (conversation/look-pour.ts).
    "moltenterm-shell/conversation/pour/pour-colours.ts",
    "moltenterm-shell/conversation/pour/pour-draw.ts",
    "moltenterm-shell/conversation/pour/pour-geometry.ts",
    "moltenterm-shell/conversation/pour/pour-play.ts",
    // The mark of an image in a message (#3159), drawn by the conversation and by its message field.
    "moltenterm-shell/conversation/image-mark.tsx",
    // A link of the agent's text (FR-CONV-009, #3172), with the public suffix list it reads (tldts, about 0.1 MB).
    "moltenterm-shell/conversation/conversation-link.tsx",
    "moltenterm-shell/conversation/conversation-links.ts",
    "moltenterm-shell/conversation/conversation-github.ts",
    // The model and effort menu of an agent's bar (#3159): opened by a click on the bar.
    "moltenterm-shell/header/agent-model-menu.tsx",
    "moltenterm-shell/mission/cicd-view.tsx",
    "moltenterm-shell/mission/line-map-build.ts",
    "moltenterm-shell/mission/line-map-view.tsx",
    "moltenterm-shell/mission/pipeline-tab-view.tsx",
    "moltenterm-shell/morph-design/morph-design-view.tsx",
    "moltenterm-shell/project/line-station-header.tsx",
    "moltenterm-shell/project/project-view.tsx",
    "moltenterm-shell/project/rc-block-view.tsx",
    // The list of what the RC ships (FR-REL-011, #2915): opened by a click on the RC's row or the Release menu, which
    // reach it through the line's header only.
    "moltenterm-shell/project/ships-dialog.tsx",
    "moltenterm-shell/project/ships-model.ts",
    "moltenterm-shell/review/review-ai-view.tsx",
    "moltenterm-shell/review/review-view.tsx",
    "moltenterm-shell/reviews/reviews-view.tsx",
    "moltenterm-shell/sessions/sessions-view.tsx",
    "moltenterm-shell/tips/tips-view.tsx",
    // What the first paint does not draw (#3022). The settings screen and the secrets list load with the first settings
    // block; Wave's onboarding and the app builder are drawn by a modal and by the builder's own window; the connections
    // menu opens with a click on the header's icon; the mod host starts once the workspace is on screen.
    "app/onboarding/onboarding.tsx",
    "app/view/waveconfig/secretscontent.tsx",
    "builder/builder-app.tsx",
    "builder/builder-apppanel.tsx",
    "builder/tabs/builder-secrettab.tsx",
    "molten/molten-start.ts",
    "moltenterm-shell/agent-links/agent-links-menu.tsx",
    "moltenterm-shell/settings/settings-view.tsx",
];

const HeavyChunkNameRegex = /^(monaco|shiki|mermaid|katex|cytoscape|streamdown|markdown|css-tree)[-._]/;

export type GuardChunk = {
    type: "chunk";
    fileName: string;
    isEntry: boolean;
    imports: string[];
    moduleIds: string[];
};

export type GuardAsset = { type: "asset"; fileName: string };

export type HeavyHit = { chunk: string; pkg: string; moduleId: string };

export function heavyPackageOf(moduleId: string): string {
    const p = moduleId.replace(/\\/g, "/");
    const idx = p.lastIndexOf("/node_modules/");
    if (idx === -1) {
        return null;
    }
    const rest = p.slice(idx + "/node_modules/".length).split("/");
    const name = rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
    for (const heavy of HeavyPackages) {
        if (name === heavy || name.startsWith(heavy + "/") || name.startsWith(heavy + "-")) {
            return heavy;
        }
    }
    return null;
}

export function heavySourceOf(moduleId: string): string {
    const p = moduleId.replace(/\\/g, "/");
    const idx = p.lastIndexOf("/frontend/");
    if (idx === -1 || p.includes("/node_modules/")) {
        return null;
    }
    const rel = p.slice(idx + "/frontend/".length);
    return HeavySources.includes(rel) ? rel : null;
}

// The chunks every page loading the entry evaluates: the entries and their static imports, transitively.
export function entryStaticChunks(bundle: Record<string, GuardChunk | GuardAsset>): GuardChunk[] {
    const seen = new Set<string>();
    const queue = Object.values(bundle)
        .filter((c): c is GuardChunk => c.type === "chunk" && c.isEntry)
        .map((c) => c.fileName);
    const out: GuardChunk[] = [];
    while (queue.length > 0) {
        const name = queue.shift();
        if (seen.has(name)) {
            continue;
        }
        seen.add(name);
        const chunk = bundle[name];
        if (chunk?.type !== "chunk") {
            continue;
        }
        out.push(chunk);
        queue.push(...chunk.imports);
    }
    return out;
}

export function findHeavyInEntryGraph(bundle: Record<string, GuardChunk | GuardAsset>): HeavyHit[] {
    const hits = new Map<string, HeavyHit>();
    for (const chunk of entryStaticChunks(bundle)) {
        for (const moduleId of chunk.moduleIds) {
            const pkg = heavyPackageOf(moduleId) ?? heavySourceOf(moduleId);
            if (pkg && !hits.has(`${chunk.fileName}|${pkg}`)) {
                hits.set(`${chunk.fileName}|${pkg}`, { chunk: chunk.fileName, pkg, moduleId });
            }
        }
    }
    return [...hits.values()];
}

// The built index.html must not modulepreload a chunk named after a heavy library (FR-PERF-007-AC4).
export function heavyModulePreloads(html: string): string[] {
    const out: string[] = [];
    for (const m of html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)) {
        const file = m[1].split("/").pop();
        if (HeavyChunkNameRegex.test(file)) {
            out.push(m[1]);
        }
    }
    return out;
}

type RollupOutputChunk = {
    type: "chunk";
    fileName: string;
    isEntry: boolean;
    imports: string[];
    modules: Record<string, unknown>;
};
type RollupOutputAsset = { type: "asset"; fileName: string; source: string | Uint8Array };

// Vite plugin for the renderer build. In dev (no bundle) it does nothing.
export function moltentermEntryGuard() {
    return {
        name: "moltenterm-entry-guard",
        apply: "build" as const,
        enforce: "post" as const,
        generateBundle(_options: unknown, bundle: Record<string, RollupOutputChunk | RollupOutputAsset>) {
            const view: Record<string, GuardChunk | GuardAsset> = {};
            for (const [name, item] of Object.entries(bundle)) {
                view[name] =
                    item.type === "chunk"
                        ? {
                              type: "chunk",
                              fileName: item.fileName,
                              isEntry: item.isEntry,
                              imports: item.imports,
                              moduleIds: Object.keys(item.modules),
                          }
                        : { type: "asset", fileName: item.fileName };
            }
            const problems = findHeavyInEntryGraph(view).map(
                (h) => `${h.pkg} is in ${h.chunk}, statically imported by the entry (first module: ${h.moduleId})`
            );
            for (const item of Object.values(bundle)) {
                if (item.type === "asset" && item.fileName.endsWith(".html")) {
                    const html = typeof item.source === "string" ? item.source : new TextDecoder().decode(item.source);
                    for (const href of heavyModulePreloads(html)) {
                        problems.push(`${item.fileName} modulepreloads ${href}`);
                    }
                }
            }
            if (problems.length > 0) {
                (this as { error: (msg: string) => never }).error(
                    "FR-PERF-007: heavy libraries must load on demand (dynamic import at the view boundary):\n  " +
                        problems.join("\n  ")
                );
            }
        },
    };
}
