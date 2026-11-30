// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "fs";
import { join } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GroupHeader, GroupSwatch } from "./group-header";
import { OptionTile } from "./option-tile";
import { PanelToolbar } from "./panel-toolbar";

const css = readFileSync(join(__dirname, "suite-surfaces.css"), "utf8");
const tokens = readFileSync(join(__dirname, "../tokens.css"), "utf8");

function section(from: string, to?: string): string {
    const start = css.indexOf(from);
    return css.slice(start, to == null ? undefined : css.indexOf(to, start + from.length));
}

describe("the suite's panel toolbar (#2656)", () => {
    it("is one line of items, snug, on the panel's own ground, unless it is told otherwise", () => {
        expect(renderToStaticMarkup(<PanelToolbar>words</PanelToolbar>)).toBe(
            '<div class="df-panel-toolbar" data-layout="line" data-density="snug" data-tone="plain">words</div>'
        );
    });

    it("keeps the role, the name and the test id of the surface, and adds its class to its own", () => {
        const html = renderToStaticMarkup(
            <PanelToolbar
                layout="chips"
                density="roomy"
                size="desc"
                role="radiogroup"
                aria-label="Filter"
                data-testid="bar"
                className="leading-4"
            />
        );
        expect(html).toBe(
            '<div role="radiogroup" aria-label="Filter" data-testid="bar" class="df-panel-toolbar leading-4" data-layout="chips" data-density="roomy" data-tone="plain" data-size="desc"></div>'
        );
    });

    it("sinks into the panel as a well or a note", () => {
        expect(renderToStaticMarkup(<PanelToolbar tone="note" density="tight" size="meta" />)).toContain(
            'data-tone="note"'
        );
        expect(renderToStaticMarkup(<PanelToolbar tone="well" />)).toContain('data-tone="well"');
    });

    it("is a flex line under a hairline, with the bars' three heights and its two ways to wrap", () => {
        const bar = section(".df-panel-toolbar {", ".df-panel-toolbar[data-layout");
        expect(bar).toContain("display: flex;");
        expect(bar).toContain("padding: 6px 12px;");
        expect(bar).toContain("border-bottom: 1px solid var(--df-line);");
        expect(css).toMatch(/\[data-layout="wrap"\]\s*\{\s*flex-wrap: wrap;\s*gap: 4px 12px;/);
        expect(css).toMatch(/\[data-layout="chips"\]\s*\{\s*flex-wrap: wrap;\s*align-items: stretch;\s*gap: 6px;/);
        expect(css).toMatch(/\[data-density="tight"\]\s*\{\s*padding-block: 4px;/);
        expect(css).toMatch(/\[data-density="roomy"\]\s*\{\s*padding-block: 8px;/);
    });

    it("reads the slots of the theme only: its well is the sink colour, its note the secondary text", () => {
        const bar = section("Panel toolbar", "Group header");
        expect(bar).toContain("color-mix(in oklab, var(--df-sink) 10%, transparent)");
        expect(bar).toContain("color-mix(in oklab, var(--df-sink) 20%, transparent)");
        expect(bar).toContain("color: var(--df-text-secondary);");
        expect(bar.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|oklch\(/);
        expect(tokens).toContain("--df-sink: var(--mt-sink);");
    });
});

describe("the suite's group header (#2656)", () => {
    it("is a mark, a truncated name, the count in a tag and the word of the place, a row of a table", () => {
        const html = renderToStaticMarkup(
            <GroupHeader
                role="cell"
                className="col-[2/-1]"
                mark={<GroupSwatch color="#e0832a" />}
                title="moltenterm"
                count={4}
                current="This workspace"
            />
        );
        expect(html).toBe(
            '<div role="cell" class="df-group-header col-[2/-1]" data-form="row">' +
                '<span class="df-group-swatch" style="background:#e0832a" aria-hidden="true"></span>' +
                '<span class="df-group-title">moltenterm</span>' +
                '<span class="df-tag" data-tone="neutral">4</span>' +
                '<span class="df-tag" data-tone="neutral">This workspace</span></div>'
        );
    });

    it("lays a node out as it is (a link to the place), puts the count among small caps as a number, and ends on the actions", () => {
        const html = renderToStaticMarkup(
            <GroupHeader
                form="label"
                data-testid="group"
                data-group="ws1"
                title={<button data-testid="chip">Notulia</button>}
                count={5}
                actions={<button data-testid="act">End all</button>}
            />
        );
        expect(html).toBe(
            '<div data-testid="group" data-group="ws1" class="df-group-header" data-form="label">' +
                '<button data-testid="chip">Notulia</button><span class="df-group-count">5</span>' +
                '<button data-testid="act">End all</button></div>'
        );
    });

    it("draws nothing for a count that is left out and a word that is empty", () => {
        const html = renderToStaticMarkup(<GroupHeader title="Group" current="" />);
        expect(html).toBe(
            '<div class="df-group-header" data-form="row"><span class="df-group-title">Group</span></div>'
        );
        expect(renderToStaticMarkup(<GroupHeader title="Group" count={0} />)).toContain(">0</span>");
    });

    it("is a table row's name in the primary text, and small muted capitals in a list of cards", () => {
        const head = section("Group header", "Option tile");
        expect(head).toMatch(
            /\[data-form="row"\] > \.df-group-title\s*\{[^}]*color: var\(--df-text\);[^}]*font-size: var\(--df-text-desc\);/
        );
        expect(head).toMatch(
            /\[data-form="label"\]\s*\{\s*padding: 10px 0 2px;\s*color: var\(--df-text-muted\);\s*font-size: var\(--df-text-meta\);[^}]*letter-spacing: 0\.06em;\s*text-transform: uppercase;/
        );
        expect(head.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|oklch\(/);
    });
});

describe("the suite's option tile (#2656)", () => {
    it("is a radio button that says whether it is checked, with the face and the chosen mark as data", () => {
        expect(renderToStaticMarkup(<OptionTile selected>x</OptionTile>)).toBe(
            '<button type="button" role="radio" aria-checked="true" class="df-option-tile" data-face="bare" data-selected="">x</button>'
        );
        expect(renderToStaticMarkup(<OptionTile selected={false} face="line" />)).toBe(
            '<button type="button" role="radio" aria-checked="false" class="df-option-tile" data-face="line"></button>'
        );
    });

    it("carries the state its role asks for: selected for an option, pressed for a button, none for an image", () => {
        const option = renderToStaticMarkup(<OptionTile as="div" role="option" selected face="card" />);
        expect(option).toBe(
            '<div role="option" aria-selected="true" class="df-option-tile" data-face="card" data-selected=""></div>'
        );
        const button = renderToStaticMarkup(<OptionTile role="button" selected={false} />);
        expect(button).toContain('aria-pressed="false"');
        expect(button).not.toContain("role=");
        const image = renderToStaticMarkup(<OptionTile as="span" role="img" selected aria-label="In use" />);
        expect(image).toBe(
            '<span role="img" aria-label="In use" class="df-option-tile" data-face="bare" data-selected=""></span>'
        );
    });

    it("keeps what the surface passes: the tab stop, the name, the tip, the handlers and its own size", () => {
        let clicked = 0;
        const props = {
            selected: false,
            tabIndex: -1,
            "aria-label": "Square",
            "data-tip": "Square",
            className: "h-8 w-8",
            onClick: () => clicked++,
        };
        const tile = OptionTile(props) as any;
        expect(tile.props.tabIndex).toBe(-1);
        expect(tile.props["aria-label"]).toBe("Square");
        expect(tile.props["data-tip"]).toBe("Square");
        expect(tile.props.className).toBe("df-option-tile h-8 w-8");
        tile.props.onClick();
        expect(clicked).toBe(1);
    });

    it("says it is chosen with the selected liseré over a faint accent wash, and never with an edge of its own colour", () => {
        const tile = section("Option tile");
        const chosen = /\.df-option-tile\[data-selected\]\s*\{([^}]*)\}/.exec(tile)?.[1] ?? "";
        expect(chosen).toContain("box-shadow: var(--df-selected-line, none);");
        expect(chosen).toContain("background: color-mix(in oklab, var(--df-accent) 10%, transparent);");
        expect(chosen).not.toMatch(/border/);
        expect(tile.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|oklch\(/);
        expect(tokens).toContain("--df-selected-line: var(--mt-selected-line-action);");
    });

    it("has its edge at rest only on a line or a card face, and lifts on hover unless it is chosen", () => {
        const tile = section("Option tile");
        expect(tile).toMatch(/\.df-option-tile\s*\{[^}]*border: 1px solid transparent;/);
        expect(tile).toMatch(
            /\[data-face="line"\],\s*\.df-option-tile\[data-face="card"\]\s*\{\s*border-color: var\(--df-line\);/
        );
        expect(tile).toMatch(
            /\[data-face="card"\]\s*\{\s*border-radius: var\(--df-radius-panel\);\s*background: var\(--df-surface\);/
        );
        expect(tile).toContain(".df-option-tile:not([data-selected]):hover");
    });
});
