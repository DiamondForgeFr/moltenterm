// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

function source(name: string): string {
    return readFileSync(new URL(name, import.meta.url), "utf8");
}

// An `import type` is erased from the build, so it never brings a module into a chunk.
function staticImports(text: string): string[] {
    return [...text.matchAll(/^import\s(?!type\s)[^;]*?from\s+"([^"]+)";/gm)].map((m) => m[1]);
}

// Code shown only on demand stays behind a dynamic import, out of the JS every tab view loads up front (NFR-PERF-003,
// bundle.initialJsMB). One static import from the entry graph brings it back, and the bundle budget turns red (#2200).
describe("on-demand modules stay out of the entry chunk (#2200)", () => {
    it.each([
        ["../reviews/reviews-launch.tsx", "./reviews-launch-dialogs"],
        ["../reviews/reviews-owners.tsx", "./reviews-owners-menu"],
        ["../view360/view360-carpet.tsx", "./view360-offer-card"],
        // The carpet's tab strip, edge peeks and their captures load when a tab is first drawn in 360 view (#2433).
        ["../view360/view360-carpet.tsx", "./view360-radar"],
        // Both chunks are fetched ahead once a tab wants the 360 view, or when the window is idle, by dynamic imports (#2433).
        ["../view360/view360-prefetch.ts", "./view360-radar"],
        ["../view360/view360-prefetch.ts", "./view360-places-chooser"],
        // The chooser "Visible panels on the right" loads the first time a header button opens it (#2433).
        ["../view360/view360-places.tsx", "./view360-places-chooser"],
        ["../../molten/molten-start.ts", "./molten-validate"],
        // Brokk's thought in 3D (FR-BOSS-010 AC19, NFR-BOSS-009, #2246): three.js and the scene load when the mode first
        // opens, never with the window.
        ["../brainstorm/brainstorm-stage.tsx", "./brainstorm-scene"],
        // What the layer draws loads the first time the mode opens, and the mode's model the first time it is needed;
        // the entry keeps only the watch (brainstorm-boot.ts).
        ["../brainstorm/brainstorm-layer.tsx", "./brainstorm-view"],
        ["../brainstorm/brainstorm-boot.ts", "./brainstorm-store"],
        // The questions about the folders load into his talk window the first time one is asked (#2248).
        ["../boss/brokk-talk.tsx", "../brainstorm/brainstorm-prompts"],
        // The brainstorm panel loads into his group the first time the mode opens (#2285).
        ["../boss/brokk-group.tsx", "../brainstorm/brainstorm-panel"],
        // Brokk's Agents panel and the agent queue it lists (FR-MC-056, #2995) load the first time the panel opens.
        ["../boss/brokk-group.tsx", "./brokk-agents-panel"],
        // Brokk's question about the queue and the priorities his agent proposed (FR-MC-055, #2986) load into his talk window
        // the first time one stands before the developer.
        ["../boss/brokk-talk.tsx", "./brokk-queue-card"],
        // The usage block under Brokk's square (the grid, the providers not used lately, a row's menu) loads once the window
        // is up; the rules that tell which plan usage calls him load when a reading first comes; the use of each agent
        // over 7 days loads when the hub or the group asks for it (#2341).
        ["../boss/brokk-group.tsx", "./brokk-usage-block"],
        ["../boss/brokk-hub-feed-store.ts", "./brokk-usage-visit"],
        ["../boss/boss-usage.ts", "./boss-usage-use"],
        // The scripted replay's script and player load when the palette plays it (dev and local builds).
        ["../palette/palette-actions.ts", "../brainstorm/brainstorm-replay"],
        // The annotate mode of the web page panel (#2327): its layer, model and painting load the first time it starts.
        ["../browser/browser-view.tsx", "./annotate-layer"],
        // The Materials viewer's Markdown renderer (react-markdown and its plugins, FR-MAT-019, #3004) loads the first time
        // a Markdown file is shown in the viewer.
        ["../library/materials-viewer-stages.tsx", "./materials-viewer-markdown"],
        // The pick of who looks at a log watch card (FR-BOSS-012, NFR-BOSS-010): the notification host registers the
        // card's actions, and the picker loads the first time a pick is needed.
        ["../logwatch/logwatch-gestures.ts", "./logwatch-pick"],
        // The security fix block of the Integration list (FR-REV-036 AC17, #2591) loads when a dependency scan fails on
        // advisories no pull request caused.
        ["../reviews/reviews-view.tsx", "./reviews-security-fix"],
        // The client of a pull request's explanation (FR-REV-039, #3129) loads the first time a Validate window reads or asks.
        ["../review/review-explanation-wire.ts", "./explanation-client"],
        // The code that tells wavesrv which pull requests are ready to merge, so that their explanations are written before
        // a window opens (FR-REV-039, #3140), loads once the window is up, never with the startup.
        ["../review/explanation-ahead-boot.ts", "./explanation-ahead"],
        // Wave's AI panel brings the AI SDK and zod (#2616): the workspace never mounts it, the app builder draws it.
        ["../lazy/aipanel-lazy.tsx", "@/app/aipanel/aipanel"],
        // The sysinfo chart's libraries, d3 with them, load when the first chart mounts (#2616).
        ["../lazy/plot-lazy.ts", "./plot-libs"],
        // The Markdown renderers (react-markdown, the plugins, highlight.js, parse5) load with the first Markdown drawn (#2846).
        ["../lazy/markdown-lazy.tsx", "@/app/element/markdown"],
        ["../lazy/markdown-lazy.tsx", "../boss/brokk-markdown"],
        ["../companion/companion-view.tsx", "./companion-dashboard"],
        ["../companion/companion-view.tsx", "./companion-no-session"],
        ["../releases/release-notes-host.tsx", "./release-notes-window"],
        // The sign-in sheet of an AI account (#2904): the terminal and browser it hosts load with the first sign-in.
        ["../settings/agent-accounts-signin-sheet-host.tsx", "./agent-accounts-signin-sheet"],
        // css-tree loads with the first background that names a URL, and with the vdom view (#2846).
        ["../lazy/css-tree-lazy.ts", "css-tree"],
        ["../../app/view/vdom/vdom-model.tsx", "@/app/view/vdom/vdom"],
        // Wave's file panel (directory table, CSV and image views, editors) loads with the first file panel (#2846).
        ["../../app/view/preview/preview-model.tsx", "./preview"],
        // Each view's component loads when the first block of its view mounts; the model stays in the entry (#2846).
        ["../browser/browser-view-model.ts", "./browser-view"],
        ["../companion/companion-view-model.ts", "./companion-view"],
        ["../mission/cicd-view-model.ts", "./cicd-view"],
        ["../mission/line-map-view-model.ts", "./line-map-view"],
        ["../mission/pipeline-tab-view-model.ts", "./pipeline-tab-view"],
        ["../morph-design/morph-design-view-model.ts", "./morph-design-view"],
        ["../project/project-view-model.ts", "./project-view"],
        ["../review/review-ai-view-model.ts", "./review-ai-view"],
        ["../review/review-view-model.ts", "./review-view"],
        ["../reviews/reviews-view-model.ts", "./reviews-view"],
        ["../sessions/sessions-view-model.ts", "./sessions-view"],
        ["../tips/tips-view-model.ts", "./tips-view"],
        ["../../moltenterm-onboarding/onboarding-view-model.ts", "./onboarding-view"],
        // What the first paint does not draw (#3022). The mod host starts once the workspace is on screen, and the app
        // builder is the code of its own window.
        ["../../wave.ts", "./molten/molten-start"],
        ["../../wave.ts", "@/builder/builder-app"],
        // Wave's onboarding and the builder's dialogs load when their modal is first drawn.
        ["../../app/modals/modalregistry.tsx", "@/app/onboarding/onboarding"],
        ["../../app/modals/modalregistry.tsx", "@/builder/builder-apppanel"],
        ["../../app/modals/modalregistry.tsx", "@/builder/tabs/builder-secrettab"],
        // The settings screen and its secrets list load with the first settings block.
        ["../../app/view/waveconfig/waveconfig-model.ts", "../../../moltenterm-shell/settings/settings-view"],
        ["../../app/view/waveconfig/waveconfig-model.ts", "@/app/view/waveconfig/secretscontent"],
        // The connections menu loads with the first click on the header's icon.
        ["../agent-links/agent-links-button.tsx", "./agent-links-menu"],
        // The image of a dragged panel loads with the first drag.
        ["../../layout/lib/TileLayout.tsx", "html-to-image"],
    ])("%s imports %s on demand only", (file, mod) => {
        const text = source(file);
        expect(staticImports(text)).not.toContain(mod);
        expect(text).toContain(`import("${mod}")`);
    });

    // The registry holds the on-demand modals under the name each component sets as its displayName, which is what
    // `modalsModel.pushModal` pushes: the component is not loaded to read it (#3022).
    it.each([
        ["NewInstallOnboardingModal", "../../app/onboarding/onboarding.tsx"],
        ["PublishAppModal", "../../builder/builder-apppanel.tsx"],
        ["RenameFileModal", "../../builder/tabs/builder-filestab.tsx"],
        ["DeleteFileModal", "../../builder/tabs/builder-filestab.tsx"],
        ["SetSecretDialog", "../../builder/tabs/builder-secrettab.tsx"],
    ])("the modal registry key %s is the displayName its component sets", (key, file) => {
        expect(source(file)).toContain(`${key}.displayName = "${key}";`);
        expect(source("../../app/modals/modalregistry.tsx")).toContain(`${key}: onDemandComponent(`);
    });

    // The Wave modules that drew them take them through those wrappers only (#2616).
    it.each([
        ["../../app/workspace/workspace.tsx", "@/app/aipanel/aipanel", "../../moltenterm-shell/lazy/aipanel-lazy"],
        ["../../builder/builder-workspace.tsx", "@/app/aipanel/aipanel", "../moltenterm-shell/lazy/aipanel-lazy"],
        ["../../app/view/sysinfo/sysinfo.tsx", "@observablehq/plot", "../../../moltenterm-shell/lazy/plot-lazy"],
        ["../../app/view/sysinfo/sysinfo.tsx", "htl", "../../../moltenterm-shell/lazy/plot-lazy"],
    ])("%s takes %s through its on-demand wrapper", (file, mod, wrapper) => {
        const imports = staticImports(source(file));
        expect(imports).not.toContain(mod);
        expect(imports).toContain(wrapper);
    });

    // Read here, while the file is collected: collection has no timeout, and a loaded machine stretches this scan of
    // every source past a test's 5 s (#2274). The tests below only read the result.
    const shellImports = shellSources().map((file) => ({
        file: file.slice(file.indexOf("moltenterm-shell")),
        imports: staticImports(readFileSync(file, "utf8")),
    }));
    const ownersOf = (isPkg: (mod: string) => boolean) =>
        shellImports.filter((s) => s.imports.some(isPkg)).map((s) => s.file);
    const threeOwners = ownersOf(isThree);
    const plotOwners = ownersOf(isPlot);

    // three.js comes only through the scene: no module the window loads up front imports it, and the entry guard of the
    // build refuses it in the entry chunk (entry-guard.ts HeavyPackages).
    it("three.js is imported by the brainstorm scene alone", () => {
        expect(threeOwners).toEqual(["moltenterm-shell/brainstorm/brainstorm-scene.ts"]);
    });

    // Observable Plot and htl come only through the chart's on-demand module (#2616).
    it("Observable Plot and htl are imported by the chart's on-demand module alone", () => {
        expect(plotOwners).toEqual(["moltenterm-shell/lazy/plot-libs.ts"]);
    });

    // The whole frontend, read here for the same reason (#2274): the Markdown renderers and css-tree are Wave's own and
    // MoltenTerm's code, so the scan covers both (#2846).
    const frontendImports = frontendSources().map((file) => ({
        file: file.replace(/\\/g, "/").slice(file.replace(/\\/g, "/").lastIndexOf("/frontend/") + "/frontend/".length),
        imports: staticImports(readFileSync(file, "utf8")),
    }));
    const frontendOwnersOf = (isMod: (mod: string) => boolean) =>
        frontendImports.filter((s) => s.imports.some(isMod)).map((s) => s.file);

    // Every surface that draws Markdown takes it through lazy/markdown-lazy.tsx. The two that import the renderer
    // themselves are chunks that load on demand already (the companion's dashboard, the release notes' window), and the
    // build guard refuses the renderer in the entry whoever imports it.
    it("the Markdown renderers are imported by the surfaces that load on demand alone", () => {
        expect(frontendOwnersOf(isMarkdownRenderer)).toEqual([
            "moltenterm-shell/companion/companion-dashboard.tsx",
            "moltenterm-shell/releases/release-notes-window.tsx",
        ]);
    });

    it("css-tree is imported by no module: it comes through lazy/css-tree-lazy.ts", () => {
        expect(frontendOwnersOf((mod) => mod === "css-tree")).toEqual([]);
    });

    // What loads on demand reaches the page through a dynamic import alone (#3022): the builder's window, the mod host,
    // the settings screen and the image library of a dragged panel.
    it.each([
        ["the app builder's window", /(^|\/)builder-app$/],
        ["the mod host's start", /(^|\/)molten-start$/],
        ["the settings screen", /(^|\/)settings-view$/],
        ["the image library", /^html-to-image$/],
        ["the explanations written ahead", /(^|\/)explanation-ahead$/],
    ])("%s is imported statically by no module", (_name, isMod) => {
        expect(frontendOwnersOf((mod) => isMod.test(mod))).toEqual([]);
    });

    // The connections menu is a chunk of the header's icon; the agent window, which loads on demand itself, shows it too.
    it("the connections menu is imported statically by the agent window alone", () => {
        expect(frontendOwnersOf((mod) => /(^|\/)agent-links-menu$/.test(mod))).toEqual([
            "moltenterm-shell/agent-info/agent-info-window.tsx",
        ]);
    });
});

function isMarkdownRenderer(mod: string): boolean {
    return /(^|\/)element\/markdown$/.test(mod) || /(^|\/)brokk-markdown$/.test(mod);
}

function frontendSources(): string[] {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    // The component preview server (frontend/preview) is not part of the app's bundle.
    return (readdirSync(root, { recursive: true }) as string[])
        .filter(
            (rel) =>
                /\.(ts|tsx)$/.test(rel) &&
                !/\.test\.tsx?$/.test(rel) &&
                !/^(preview|node_modules)[\\/]/.test(rel)
        )
        .map((rel) => join(root, rel))
        .sort();
}

function isThree(mod: string): boolean {
    return mod === "three" || mod.startsWith("three/");
}

function isPlot(mod: string): boolean {
    return mod === "@observablehq/plot" || mod === "htl";
}

function shellSources(): string[] {
    const root = fileURLToPath(new URL("..", import.meta.url));
    return (readdirSync(root, { recursive: true }) as string[])
        .filter((rel) => /\.(ts|tsx)$/.test(rel) && !/\.test\.tsx?$/.test(rel))
        .map((rel) => join(root, rel));
}
