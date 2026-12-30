// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Pill } from "./pill";

// Read from disk: vitest stubs stylesheet imports.
const headerCss = readFileSync(new URL("./header.css", import.meta.url), "utf8");
const shellCss = readFileSync(new URL("../moltenterm-shell.css", import.meta.url), "utf8");
const chipCss = readFileSync(new URL("../file-select/file-select.css", import.meta.url), "utf8");
const headerTsx = readFileSync(new URL("../../app/block/blockframe-header.tsx", import.meta.url), "utf8");
const termModel = readFileSync(new URL("../../app/view/term/term-model.ts", import.meta.url), "utf8");
const previewModel = readFileSync(new URL("../../app/view/preview/preview-model.tsx", import.meta.url), "utf8");

function rule(css: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

describe("Pill (FR-SHELL-052, DS-SHELL-093)", () => {
    it("is 20 px high, radius 6, 11/500", () => {
        const pill = rule(headerCss, ".molten-pill");
        expect(pill).toContain("height: 20px;");
        expect(pill).toContain("border-radius: var(--mt-radius-panel);");
        expect(pill).toContain("font-size: var(--mt-text-11);");
        expect(pill).toContain("font-weight: var(--mt-weight-medium);");
        expect(pill).toContain("background: var(--mt-surface-3);");
    });

    it("has the warning (straw 15 %), waiting (violet 15 %) and danger (ember 15 %, danger text) tones", () => {
        expect(rule(headerCss, ".molten-pill.is-warning")).toContain(
            "color-mix(in srgb, var(--mt-state-warning) 15%, transparent)"
        );
        expect(rule(headerCss, ".molten-pill.is-waiting")).toContain(
            "color-mix(in srgb, var(--mt-state-waiting) 15%, transparent)"
        );
        expect(rule(headerCss, ".molten-pill.is-waiting .molten-pill-dot")).toContain("box-shadow");
        expect(rule(headerCss, ".molten-pill.is-danger .molten-pill-dot")).toContain("rotate(45deg)");
        const danger = rule(headerCss, ".molten-pill.is-danger");
        expect(danger).toContain("color-mix(in srgb, var(--mt-state-error) 15%, transparent)");
        // The words' contrast on these fills, in both themes, is agent-bar-contrast.test.ts.
        expect(danger).toContain("color: color-mix(in srgb, var(--mt-danger-text) 70%, var(--mt-tone-ink,");
        expect(rule(headerCss, ".molten-pill-dot")).toContain("width: 6px;");
    });

    it("renders a dot, the label and a trailing action of its own", () => {
        const html = renderToStaticMarkup(
            <Pill label="Allow npm test?" tone="warning" dot action="Go" actionLabel="Go to the terminal" title="t" />
        );
        expect(html).toContain('class="molten-pill is-warning"');
        expect(html).toContain('class="molten-pill-dot"');
        expect(html).toContain(">Allow npm test?<");
        expect(html).toMatch(
            /<button type="button" class="molten-pill-action" aria-label="Go to the terminal"[^>]*>Go</
        );
        expect(html).toContain('role="status"');
    });

    it("is a button as a whole when it only has a click, and quiet when neutral", () => {
        const html = renderToStaticMarkup(<Pill label="Durable" icon="shield" onClick={() => {}} />);
        expect(html).toMatch(/^<button type="button" class="molten-pill"/);
        expect(html).not.toContain("role=");
    });
});

describe("header hierarchy (FR-SHELL-052-AC1, AC5)", () => {
    it("draws a 28 px row, the title at 12/600 and 16 px icons", () => {
        expect(shellCss).toContain("--header-font: 600 var(--mt-text-12) / normal var(--mt-ui-font);");
        expect(shellCss).toContain("--header-height: var(--mt-row-28);");
        expect(shellCss).toContain("--header-icon-size: var(--mt-icon-16);");
        expect(rule(headerCss, ".molten-header-context")).toContain("color: var(--mt-text-muted);");
    });

    it("has no shield, connection label, tree chip or offer chip of its own any more", () => {
        for (const gone of [
            "DurableSessionFlyover",
            "ConnectionButton",
            "AgentHeaderLabel",
            "WorktreeHeaderLabel",
            "TermUpdateChip",
        ]) {
            expect(headerTsx).not.toContain(gone);
        }
        expect(headerTsx).toContain("<MoltenHeaderPill");
    });

    it("turns Wave's state labels into the Pill", () => {
        expect(termModel).not.toContain('text: "Multi Input ON"');
        expect(previewModel).not.toContain('text: "Read Only"');
        expect(previewModel).toContain('elemtype: "pill"');
    });
});

describe("the chip of a file panel's gestures keeps its words whole (#2899)", () => {
    const slot = ".block-frame-default-header .block-frame-div > .molten-pill.mt-pill-folds";
    const path = ".block-frame-default-header .block-frame-div > .block-frame-text.preview-filename";

    function queryBody(css: string, query: string): string {
        const start = css.indexOf(query);
        if (start < 0) {
            return "";
        }
        let depth = 0;
        for (let at = css.indexOf("{", start); at < css.length; at++) {
            depth += css[at] === "{" ? 1 : css[at] === "}" ? -1 : 0;
            if (depth === 0) {
                return css.slice(css.indexOf("{", start) + 1, at);
            }
        }
        return "";
    }

    it("lets the path take the squeeze first, and the chip not shrink at all", () => {
        const pathRule = rule(chipCss, path);
        expect(pathRule).toContain("min-width: 0;");
        const pathShrink = Number(/flex-shrink: (\d+);/.exec(pathRule)?.[1]);
        expect(pathShrink).toBeGreaterThan(1);
        const chip = rule(chipCss, slot);
        expect(chip).toContain("flex-shrink: 0;");
        expect(chip).toContain("max-width: 100%;");
    });

    it("keeps the mark alone where its slot has no room for its words, the label kept for assistive technology", () => {
        expect(rule(chipCss, ".block-frame-default-header .block-frame-div:has(> .mt-pill-folds)")).toContain(
            "container-type: inline-size;"
        );
        const narrow = queryBody(chipCss, "@container molten-slot (max-width: 109px)");
        expect(narrow).toContain(".molten-pill.mt-pill-folds .molten-pill-label {");
        expect(narrow).toContain("clip-path: inset(50%);");
        expect(narrow).not.toMatch(/display:\s*none/);
    });

    it("never takes room from the end buttons: the header's text row has no minimum width of its own", () => {
        expect(`${headerCss}\n${chipCss}`).not.toMatch(/block-frame-textelems-wrapper:has\([^)]*mt-pill-folds/);
    });

    it("leaves the header's own folds to the header: no query of the chip is on the header's container", () => {
        expect(headerCss).not.toContain("mt-pill-folds");
        expect(chipCss).not.toContain("@container molten-header");
    });

    it("reaches the header through the pill's class, and the controller names it", () => {
        const blockutil = readFileSync(new URL("../../app/block/blockutil.tsx", import.meta.url), "utf8");
        const transfer = readFileSync(new URL("../file-select/use-file-transfer.ts", import.meta.url), "utf8");
        expect(blockutil).toContain('className={clsx("shrink-0", elem.className)}');
        expect(transfer).toContain('const FoldingPill = "mt-pill-folds";');
        expect(transfer.match(/className: FoldingPill,/g)).toHaveLength(2);
    });
});

describe("working segment (FR-SHELL-052-AC4, NFR-SHELL-027)", () => {
    it("hops a quarter of the width along the bottom edge on the working beat (#473)", () => {
        const segment = rule(headerCss, ".molten-header-working");
        expect(segment).toContain("position: absolute;");
        expect(segment).toContain("height: 2px;");
        expect(segment).toContain("bottom: -1px;");
        const moving = rule(headerCss, ".molten-header-working::after");
        expect(moving).toContain("width: 25%;");
        expect(moving).toContain("display: none;");
        expect(headerCss).not.toMatch(/animation:/);
        expect(rule(headerCss, ':root[data-mt-motion="live"][data-mt-beat] .molten-header-working::after')).toContain(
            "display: block;"
        );
        for (const phase of [1, 2, 3]) {
            expect(
                rule(headerCss, `:root[data-mt-motion="live"][data-mt-beat="${phase}"] .molten-header-working::after`)
            ).toContain(`transform: translateX(${phase * 100}%);`);
        }
    });

    it("lights the whole edge at 40 % without the beat, and nothing but the segment with it (#3159)", () => {
        const still = rule(headerCss, ".molten-header-working::before");
        expect(still).toContain("inset: 0;");
        expect(still).toContain("opacity: 0.4;");
        expect(rule(headerCss, ':root[data-mt-motion="live"][data-mt-beat] .molten-header-working::before')).toContain(
            "display: none;"
        );
        expect(rule(headerCss, ".molten-header-working::after")).toContain(
            "background: linear-gradient(90deg, transparent, var(--mt-state-working), transparent);"
        );
    });

    it("never shifts the layout: the header anchors an overlay (NFR-SHELL-029)", () => {
        expect(rule(headerCss, ".block-frame-default-header")).toContain("position: relative;");
        expect(rule(headerCss, ".molten-has-proposal::after")).toContain("position: absolute;");
    });
});
