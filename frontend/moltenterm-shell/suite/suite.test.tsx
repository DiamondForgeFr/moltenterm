// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
    BlockChip,
    BlockCount,
    BlockRows,
    BlockTile,
    DominoLoader,
    GlowRing,
    LoadingState,
    nextToggleIndex,
    OptionList,
    OptionRow,
    SectionBlock,
    snapToCycle,
    SuiteSignature,
    suiteTabId,
    ToggleGroup,
} from "./suite";
import { suiteIcon, SuiteIcons } from "./suite-icons";

const KitDir = __dirname;

function kitSources(): { file: string; text: string }[] {
    return readdirSync(KitDir)
        .filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f))
        .map((f) => ({ file: f, text: readFileSync(join(KitDir, f), "utf8") }));
}

describe("DiamondForge suite kit (#658)", () => {
    it("stays extractable: no import but React, Lucide, floating-ui and its own files, no Tailwind class, no app variable", () => {
        for (const { file, text } of kitSources()) {
            const imports = [...text.matchAll(/(?:from|import)\s+"([^"]+)"/g)].map((m) => m[1]);
            for (const spec of imports) {
                expect([file, spec]).toEqual([
                    file,
                    expect.stringMatching(/^(react|lucide-react|@floating-ui\/react|\.\/[\w-]+(\.css)?)$/),
                ]);
            }
            if (file.endsWith(".tsx")) {
                for (const m of text.matchAll(/className="([^"]+)"/g)) {
                    for (const cls of m[1].split(/\s+/)) {
                        expect([file, cls]).toEqual([file, expect.stringMatching(/^(df-|molten-btn)/)]);
                    }
                }
            }
            expect([file, /var\(--mt-|--mt-[\w-]+:/.test(text)]).toEqual([file, false]);
        }
    });

    // #2640: the pieces on a block's line are components, so the suite's block and the companion's are drawn the same way.
    it("draws the tile, the label chip and the count pill of a block as one component each (#2640)", () => {
        expect(renderToStaticMarkup(<BlockTile className="x">i</BlockTile>)).toBe(
            '<span class="df-icon-tile x" aria-hidden="true">i</span>'
        );
        expect(renderToStaticMarkup(<BlockChip id="h">Name</BlockChip>)).toBe(
            '<span class="df-chip"><h3 id="h" class="df-chip-text">Name</h3></span>'
        );
        expect(renderToStaticMarkup(<BlockChip heading="h2">Name</BlockChip>)).toContain("<h2 ");
        expect(renderToStaticMarkup(<BlockCount>3 places</BlockCount>)).toBe('<span class="df-count">3 places</span>');
        expect(
            renderToStaticMarkup(
                <BlockCount data-testid="n" className="y">
                    7
                </BlockCount>
            )
        ).toBe('<span data-testid="n" class="df-count y">7</span>');
    });

    it("draws a SectionBlock's tile and chip with the same components (#2640)", () => {
        const html = renderToStaticMarkup(
            <SectionBlock title="Language" icon={suiteIcon("language")} count={<BlockCount>2</BlockCount>} />
        );
        expect(html).toMatch(/<span class="df-chip"><h3 id="[^"]+" class="df-chip-text">Language<\/h3><\/span>/);
        expect(html).toMatch(/<span class="df-icon-tile" aria-hidden="true"><svg/);
        expect(html).toContain('<span class="df-count">2</span>');
    });

    it("draws the count pill at the label chip's height, in tabular digits, and the chip's outline from slots (#2640, #2645)", () => {
        const css = readFileSync(join(KitDir, "suite.css"), "utf8");
        const count = (css.match(/\.df-count \{[^}]*\}/)?.[0] ?? "").replace(/\s+/g, " ");
        expect(count).toContain("height: var(--df-chip-height);");
        expect(count).toContain("font-variant-numeric: tabular-nums;");
        expect(css).not.toContain("data-mono");
        const chip = (css.match(/\.df-chip \{[^}]*\}/)?.[0] ?? "").replace(/\s+/g, " ");
        expect(chip).toContain(
            "border: 1px solid var(--df-chip-edge, color-mix(in srgb, var(--df-accent) 60%, transparent));"
        );
        expect(chip).toContain("padding: 0 var(--df-chip-pad);");
    });

    it("draws a block with its label chip as a heading on the top border, naming the section", () => {
        const html = renderToStaticMarkup(
            <SectionBlock title="Language" icon={suiteIcon("language")} description="One line." data-section="x">
                <BlockRows>
                    <div>row</div>
                </BlockRows>
            </SectionBlock>
        );
        const id = /<section aria-labelledby="([^"]+)"/.exec(html)?.[1];
        expect(id).toBeTruthy();
        expect(html).toContain(`<h3 id="${id}" class="df-chip-text">Language</h3>`);
        expect(html).toContain('class="df-icon-tile"');
        expect(html).toContain('<p class="df-block-desc">One line.</p>');
        expect(html).toContain('class="df-block-rows"');
        expect(html).toContain('data-section="x"');
        expect(html).toContain('class="df-glow"');
        expect(html).not.toContain("data-on");
    });

    it("lights the turning light only when asked, and tones a danger block", () => {
        expect(renderToStaticMarkup(<GlowRing on />)).toBe(
            '<span class="df-glow" data-on="" aria-hidden="true"></span>'
        );
        const html = renderToStaticMarkup(
            <SectionBlock title="Danger zone" tone="danger" glow>
                x
            </SectionBlock>
        );
        expect(html).toContain('data-tone="danger"');
        expect(html).toContain('data-on=""');
    });

    it("leaves out the pocket of an untitled block and keeps a name's case on request", () => {
        const untitled = renderToStaticMarkup(<SectionBlock aria-label="Rows">x</SectionBlock>);
        expect(untitled).toContain('data-untitled=""');
        expect(untitled).not.toContain("df-pocket");
        expect(renderToStaticMarkup(<SectionBlock title="my_token" titleCase="as-is" />)).toContain(
            'data-chip-case="as-is"'
        );
    });

    // #2641: a folding block's chip is its toggle. A block that is not collapsible is drawn as it always was.
    it("draws a folding block's chip as the toggle, the chevron before the name, and leaves other blocks as they were (#2641)", () => {
        const plain = renderToStaticMarkup(<SectionBlock title="Needs you">x</SectionBlock>);
        const open = renderToStaticMarkup(
            <SectionBlock title="Needs you" collapsible open foldProps={{ "data-testid": "fold" }}>
                x
            </SectionBlock>
        );
        expect(plain).not.toContain("df-chip-fold");
        expect(plain).not.toContain("aria-expanded");
        expect(plain).not.toContain("data-folded");
        expect(plain).not.toContain(' hidden=""');
        expect(plain).toContain('<div class="df-block-body">x</div>');
        const bodyId = /<div id="([^"]+)" class="df-block-body"/.exec(open)?.[1];
        expect(bodyId).toBeTruthy();
        expect(open).toMatch(
            new RegExp(
                `<span class="df-chip" data-fold=""><h3 id="[^"]+" class="df-chip-text"><button data-testid="fold" type="button" class="df-chip-fold" aria-expanded="true" aria-controls="${bodyId}"><svg[^>]*class="[^"]*df-fold-mark[^"]*"[^>]*aria-hidden="true"[^>]*>.*</svg><span class="df-chip-fold-text">Needs you</span></button></h3></span>`
            )
        );
        expect(open).not.toContain("data-folded");
        const aria = /<section aria-labelledby="([^"]+)"/.exec(open)?.[1];
        expect(open).toContain(`<h3 id="${aria}" class="df-chip-text">`);
    });

    it("folds to the line alone: the section is marked, its body is hidden, the chip and the count stay (#2641)", () => {
        const html = renderToStaticMarkup(
            <SectionBlock
                title="In progress"
                icon={suiteIcon("ci")}
                count={<BlockCount>2</BlockCount>}
                summary="2 runs"
                collapsible
                open={false}
            >
                <BlockRows>
                    <div>row</div>
                </BlockRows>
            </SectionBlock>
        );
        expect(html).toContain('data-folded=""');
        expect(html).toContain('aria-expanded="false"');
        expect(html).toMatch(/class="df-block-body" hidden=""/);
        expect(html).toContain('class="df-icon-tile"');
        expect(html).toContain('<span class="df-count">2</span>');
        expect(html).not.toContain("data-summary");
    });

    it("keeps the fold the caller's: a block is collapsible only with a title, and the toggle asks for the opposite state (#2641)", () => {
        const untitled = renderToStaticMarkup(
            <SectionBlock aria-label="Rows" collapsible open={false}>
                x
            </SectionBlock>
        );
        expect(untitled).not.toContain("data-folded");
        expect(untitled).not.toContain("df-chip-fold");
    });

    it("draws the summary as the body's first line, with its whole text as the tip, and marks the block (#2641)", () => {
        const html = renderToStaticMarkup(
            <SectionBlock title="Needs you" summary="2 pull requests wait for you" description="Intro.">
                <BlockRows>
                    <div>row</div>
                </BlockRows>
            </SectionBlock>
        );
        expect(html).toContain('data-summary=""');
        expect(html).toMatch(
            /<div class="df-block-body"><p class="df-block-summary" data-tip="2 pull requests wait for you">2 pull requests wait for you<\/p><p class="df-block-desc">Intro\.<\/p>/
        );
        expect(renderToStaticMarkup(<SectionBlock title="Branches">x</SectionBlock>)).not.toContain("df-block-summary");
    });

    it("reads the summary's look from its five slots only, and the fold's motion from the suite's duration (#2641)", () => {
        const css = readFileSync(join(KitDir, "suite.css"), "utf8");
        const surfaces = readFileSync(join(KitDir, "suite-surfaces.css"), "utf8");
        const rule = (text: string, selector: string) => {
            const start = text.indexOf(`${selector} {`);
            expect(start, selector).toBeGreaterThan(-1);
            return text.slice(start, text.indexOf("}", start)).replace(/\s+/g, " ");
        };
        const summary = rule(css, ".df-block-summary");
        expect(summary).toContain("color: var(--df-block-summary-fg);");
        expect(summary).toContain("font-size: var(--df-block-summary-size);");
        expect(summary).toContain("line-height: var(--df-block-summary-leading);");
        expect(summary).toContain("text-overflow: ellipsis;");
        expect(summary).toContain("white-space: nowrap;");
        expect(rule(css, ".df-block[data-summary]")).toContain(
            "padding-top: calc(var(--df-chip-height) / 2 + var(--df-block-summary-top));"
        );
        for (const slot of ["top", "gap", "size", "leading", "fg"]) {
            expect(css).toContain(`--df-block-summary-${slot}:`);
        }
        expect(css).toContain(".df-block-body > .df-block-summary + .df-block-rows {");
        expect(rule(css, ".df-block-body > .df-block-summary + .df-block-rows")).toContain(
            "margin-top: calc(var(--df-block-summary-gap) - var(--df-block-content-gap));"
        );
        expect(rule(surfaces, '.df-block-body > .df-block-summary + .df-group-header[data-form="band"]')).toContain(
            "margin-top: calc(var(--df-block-summary-gap) - var(--df-block-content-gap));"
        );
        expect(rule(css, ".df-fold-mark")).toContain("transition: transform var(--df-duration-fast) ease;");
        expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.df-fold-mark \{\s*transition: none;/);
    });

    // #2416, #2629: a block's tabs sit in the bar on the right of its line, beside its label. The chosen tab is the bar's
    // button fill (no chip, no liseré), the others are buttons, one tab stop on the chosen one, and the block is named by
    // the caller, not by a heading.
    it("draws tabs in the bar of the line: the chosen one filled, the others plain, a +N button, one tab stop", () => {
        const html = renderToStaticMarkup(
            <SectionBlock
                aria-label="Tasks"
                icon={suiteIcon("tasks")}
                tabs={{
                    label: "Tasks by milestone",
                    panelId: "p1",
                    tabs: [
                        { value: "13", label: "v1.3.0", mark: <i data-mark="" />, title: "Ready" },
                        { value: "14", label: "v1.4.0" },
                    ],
                    selected: "14",
                    onSelect: () => {},
                    more: { label: "+2", title: "2 more milestones", onOpen: () => {} },
                }}
            >
                x
            </SectionBlock>
        );
        expect(html).not.toContain("<h3");
        expect(html).not.toContain("aria-labelledby");
        expect(html).toContain('role="tablist" aria-label="Tasks by milestone"');
        const tabs = [...html.matchAll(/<button type="button" role="tab"([^>]*)>/g)].map((m) => m[1]);
        expect(tabs).toHaveLength(2);
        expect(tabs[0]).toContain('id="p1-tab-13"');
        expect(tabs[0]).toContain('aria-selected="false"');
        expect(tabs[0]).toContain('tabindex="-1"');
        expect(tabs[0]).toContain('class="df-bar-btn df-bar-tab"');
        expect(tabs[1]).toContain('aria-selected="true"');
        expect(tabs[1]).toContain('aria-controls="p1"');
        expect(tabs[1]).toContain('tabindex="0"');
        expect(tabs[1]).toContain('class="df-bar-btn df-bar-tab"');
        expect(html).toContain('<span role="tablist" aria-label="Tasks by milestone" class="df-bar df-bar-tabs">');
        expect(html).toContain('data-mark=""');
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain(">+2</button>");
        expect(html).not.toContain("data-untitled");
        expect(suiteTabId("p1", "13")).toBe("p1-tab-13");
    });

    it("leaves the first tab the stop when none is selected, and draws no more chip without one", () => {
        const html = renderToStaticMarkup(
            <SectionBlock
                tabs={{
                    label: "T",
                    tabs: [
                        { value: "a", label: "A" },
                        { value: "b", label: "B" },
                    ],
                    selected: "z",
                    onSelect: () => {},
                }}
            />
        );
        expect(html.match(/tabindex="0"/g)).toHaveLength(1);
        expect(html).not.toContain("aria-haspopup");
    });

    it("marks the selected option row with its label, as a real radio", () => {
        const html = renderToStaticMarkup(
            <OptionList aria-label="Tab bar">
                <OptionRow name="t" value="top" label="Top" selected selectedLabel="Selected" onSelect={() => {}} />
                <OptionRow
                    name="t"
                    value="left"
                    label="Left"
                    selected={false}
                    selectedLabel="Selected"
                    onSelect={() => {}}
                />
            </OptionList>
        );
        expect(html).toContain('role="radiogroup" aria-label="Tab bar"');
        expect(html.match(/type="radio"/g)).toHaveLength(2);
        expect(html.match(/class="df-option-selected">Selected</g)).toHaveLength(1);
        expect(html).toMatch(/data-selected="" data-option="top"/);
        expect(html).toContain('name="t" checked="" value="top"');
    });

    it("gives a toggle group one tab stop on the chosen option, and moves with the arrows", () => {
        const html = renderToStaticMarkup(
            <ToggleGroup
                label="Icon kind"
                options={[
                    { value: "symbol", label: "Symbol" },
                    { value: "image", label: "Image" },
                ]}
                selected="image"
                onSelect={() => {}}
            />
        );
        expect([...html.matchAll(/aria-checked="(true|false)" tabindex="(-?\d)"/g)].map((m) => [m[1], m[2]])).toEqual([
            ["false", "-1"],
            ["true", "0"],
        ]);
        expect(nextToggleIndex("ArrowRight", 1, 2)).toBe(0);
        expect(nextToggleIndex("ArrowLeft", 0, 3)).toBe(2);
        expect(nextToggleIndex("End", 0, 3)).toBe(2);
        expect(nextToggleIndex("a", 0, 3)).toBe(-1);
    });

    it("signs with the product, its version and the caller's label, or the label alone (#740)", () => {
        const full = renderToStaticMarkup(
            <SuiteSignature product="MoltenTerm" version="1.0.0" label="A DiamondForge product" className="x" />
        );
        expect(full).toBe(
            '<p class="df-signature x" data-suite-signature=""><span class="df-signature-product">MoltenTerm 1.0.0 ·</span> ' +
                '<span class="df-signature-label">A DiamondForge product</span></p>'
        );
        const bare = renderToStaticMarkup(<SuiteSignature label="Un produit DiamondForge" />);
        expect(bare).toBe(
            '<p class="df-signature" data-suite-signature=""><span class="df-signature-label">Un produit DiamondForge</span></p>'
        );
        expect(renderToStaticMarkup(<SuiteSignature product="MoltenTerm" label="L" />)).toContain(
            '<span class="df-signature-product">MoltenTerm ·</span> <span class="df-signature-label">L</span>'
        );
    });

    it("draws the falling dominoes inline or large, a status only when it names what works (#739)", () => {
        const bars = "<span></span>".repeat(8);
        expect(renderToStaticMarkup(<DominoLoader />)).toBe(
            `<span class="df-domino-loader" aria-hidden="true">${bars}</span>`
        );
        expect(renderToStaticMarkup(<DominoLoader size="large" label="Loading" className="x" />)).toBe(
            `<span class="df-dominos x" data-df-waiting="" role="status" aria-label="Loading">${bars}</span>`
        );
        expect(renderToStaticMarkup(<DominoLoader size="card" />)).toContain('data-df-waiting=""');
        expect(renderToStaticMarkup(<DominoLoader />)).not.toContain("data-df-waiting");
    });

    it("draws the loading state: the large dominoes over a caption, one busy status (#1070)", () => {
        const html = renderToStaticMarkup(<LoadingState caption="Reading…" testId="t" />);
        expect(html).toBe(
            '<div class="df-loading-state" role="status" aria-live="polite" aria-busy="true" data-testid="t">' +
                `<span class="df-dominos" data-df-waiting="" aria-hidden="true">${"<span></span>".repeat(8)}</span>` +
                '<p class="df-loading-caption">Reading…</p></div>'
        );
    });

    it("draws the label chip solid: the surface under its gradient, never a see-through end (#1548)", () => {
        const css = readFileSync(join(KitDir, "suite.css"), "utf8");
        const chip = css.match(/\.df-chip \{[^}]*\}/)?.[0] ?? "";
        // The surface is the default of the underlay slot, which a surface whose fill is opaque may clear (#2640).
        expect(chip).toMatch(
            /background:\s*linear-gradient\([^;]*var\(--df-surface\)\)\),\s*var\(--df-chip-under, var\(--df-surface\)\);/
        );
        expect(chip.match(/background:[^;]*;/)?.[0]).not.toContain("transparent");
    });

    // #2629: nothing is painted round what sits on the line in a colour of its host. The line is cut where the items sit
    // (BlockLine's measured mask), so what is behind the block shows through; nothing on the line casts a drop shadow (#2677).
    it("paints no halo in a host colour: the chip, the bar and the tile have no ring of their own (#2629)", () => {
        const css = readFileSync(join(KitDir, "suite.css"), "utf8");
        expect(css).toContain("--df-label-halo-width: 4px;");
        expect(css).not.toContain("var(--df-host");
        const chip = css.match(/\.df-chip \{[^}]*\}/)?.[0] ?? "";
        expect(chip.replace(/\s+/g, " ")).toContain("box-shadow: none;");
        const bar = css.match(/\.df-bar \{[^}]*\}/)?.[0] ?? "";
        expect(bar).toContain("background: var(--df-line-fill);");
        expect(bar).not.toContain("box-shadow");
        // The chosen tab of a bar is its fill, and no liseré (#2629): the one exception to the selected line.
        expect(css).not.toContain("--df-tab-selected-line");
        const selected = css.match(/\.df-bar-btn:hover:not\(:disabled\),[\s\S]*?\{[^}]*\}/)?.[0] ?? "";
        expect(selected).toContain('.df-bar-btn[aria-selected="true"]');
        expect(selected).toContain("background: color-mix(in srgb, var(--df-text) 12%, transparent);");
        const tile = css.match(/\.df-icon-tile \{[^}]*\}/)?.[0] ?? "";
        expect(tile.match(/box-shadow:([^;]*);/)[1]).toContain("var(--df-tile-ring, 0 0 0 0 transparent)");
        const tokens = readFileSync(join(KitDir, "..", "tokens.css"), "utf8");
        expect(tokens).toMatch(/\.df-icon-tile \{\s*--df-tile-ring: 0 0 0 0 transparent;\s*\}/);
        expect(tokens).not.toContain("--df-host");
        expect(tokens).toContain("--df-tab-selected-line: var(--mt-selected-line-action);");
    });

    // #2625 drops #1615's pockets: the outline is whole, the label sits on it one gap after the tile, and the footer
    // on the bottom line, with no mask, notch or U frame.
    it("keeps the block's outline whole and sets the label and the footer on its lines (#2625)", () => {
        const css = readFileSync(join(KitDir, "suite.css"), "utf8");
        const block = css.match(/\.df-block \{[^}]*\}/)?.[0] ?? "";
        expect(block).toContain("border: 1px solid transparent;");
        expect(block).not.toContain("background");
        const fill = css.match(/\.df-block::before \{[^}]*\}/)?.[0] ?? "";
        expect(fill).toContain("background: var(--df-surface);");
        expect(fill).toContain("border: 1px solid var(--df-rule-color, var(--df-line));");
        expect(fill).toContain("clip-path: var(--df-block-clip, none);");
        expect(fill).not.toContain("mask-image");
        expect(css).not.toMatch(/--df-notch|\.df-pocket-bottom::before/);
        const pocket = css.match(/\.df-pocket \{[^}]*\}/)?.[0] ?? "";
        expect(pocket).toMatch(
            /calc\(var\(--df-tile-offset\) \+ var\(--df-tile-size\) \+ var\(--df-tile-label-gap\)\)/
        );
        expect(pocket).toContain("top: calc(var(--df-line-height) / -2 - 0.5px);");
        expect(pocket).toContain("right: -1px;");
        expect(pocket).not.toContain("padding");
        const bottom = css.match(/\.df-pocket-bottom \{[^}]*\}/)?.[0] ?? "";
        expect(bottom).toContain("bottom: calc(var(--df-line-height) / -2 - 0.5px);");
        expect(css).toMatch(/--df-tile-size: 30px;\s*--df-tile-offset: -13px;/);
        expect(css).toContain("--df-text-tile-icon: 15px;");
        expect(css).toContain("--df-label-gap: 8px;");
        expect(css).toContain("--df-tile-label-gap: 16px;");
    });

    it("draws no pocket wrapper with a ref or a measured notch: the block's markup is static (#2625, #2629)", () => {
        const html = renderToStaticMarkup(
            <SectionBlock title="Secrets" icon={suiteIcon("language")} footer={<button type="button">Add</button>}>
                x
            </SectionBlock>
        );
        expect(html).toContain('<span class="df-pocket"><span class="df-chip">');
        expect(html).toContain(
            '<span class="df-pocket df-pocket-bottom"><span class="df-bar"><button type="button">Add</button></span></span>'
        );
        expect(html).not.toContain("style=");
    });

    it("keeps Notulia's dominoes: geometry, 1 s cycle, delays, and still under reduced motion (#739)", () => {
        const css = readFileSync(join(KitDir, "suite.css"), "utf8");
        expect(css).toMatch(/\.df-dominos \{[^}]*width: 110px;\s*height: 44px;/);
        expect(css).toMatch(/\.df-dominos > span \{[^}]*height: 7px;\s*width: 25px;\s*background: var\(--df-accent\);/);
        expect(css).toMatch(/\.df-domino-loader \{[^}]*width: 32px;\s*height: 14px;/);
        expect(css).toMatch(/\.df-domino-loader > span \{[^}]*height: 2px;\s*width: 8px;\s*background: currentColor;/);
        const delays = ["0.915s", "0.79s", "0.665s", "0.54s", "0.425s", "0.3s", "0.125s"];
        for (const kind of ["dominos", "domino-loader"]) {
            expect(css).toMatch(new RegExp(`\\.df-${kind} > span \\{[^}]*animation: df-dominos 1s ease infinite;`));
            delays.forEach((delay, i) => {
                expect(css).toMatch(
                    new RegExp(`\\.df-${kind} > span:nth-child\\(${i + 2}\\) \\{[^}]*animation-delay: ${delay};`)
                );
            });
        }
        expect(css).toMatch(
            /@media \(prefers-reduced-motion: reduce\) \{\s*\.df-dominos > span,\s*\.df-domino-loader > span \{\s*animation: none;/
        );
    });

    it("puts a chain's start back onto the last whole cycle, so every chain falls on one clock (#1399)", () => {
        const anim = (startTime: number, duration: number = 1000) => ({
            startTime: startTime as CSSNumberish,
            effect: { getComputedTiming: () => ({ duration }) } as AnimationEffect,
        });
        for (const [start, want] of [
            [1234.5, 1000],
            [99_999.9, 99_000],
            [50, 0],
            [3000, 3000],
        ]) {
            const a = anim(start);
            snapToCycle(a);
            expect(a.startTime).toBe(want);
        }
        const slower = anim(2500, 2000);
        snapToCycle(slower);
        expect(slower.startTime).toBe(2000);
        const pending = { ...anim(0), startTime: null as CSSNumberish };
        snapToCycle(pending);
        expect(pending.startTime).toBeNull();
        const endless = anim(1234.5, Infinity);
        snapToCycle(endless);
        expect(endless.startTime).toBe(1234.5);
    });

    it("maps each concept to one Lucide icon, Notulia's where it has one", () => {
        expect(SuiteIcons.appearance.source).toBe("notulia");
        expect(SuiteIcons.language.source).toBe("notulia");
        expect(SuiteIcons.wizard.source).toBe("notulia");
        expect(SuiteIcons.terminal.source).toBe("proposed");
        const icons = Object.values(SuiteIcons).map((e) => e.icon);
        expect(icons.every((i) => i != null)).toBe(true);
    });
});
